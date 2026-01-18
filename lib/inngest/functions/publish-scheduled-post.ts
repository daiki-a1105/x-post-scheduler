import { inngest } from "../client";
import { prisma } from "@/lib/prisma";
import { refreshXAccessToken } from "@/lib/auth";
import { decryptToken } from "@/lib/crypto";

export const publishScheduledPost = inngest.createFunction(
  {
    id: "publish-scheduled-post",
    retries: 3,
    concurrency: {
      limit: 1,
      key: "event.data.scheduledPostId",
    },
    onFailure: async ({ event, error }) => {
      // 安全なイベントデータ取得（Inngestの失敗イベント構造に対応）
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const eventData = (event as any).data?.event?.data as { scheduledPostId?: string; attempt?: number } | undefined;
      const scheduledPostId = eventData?.scheduledPostId;

      if (!scheduledPostId) {
        console.error("onFailure: scheduledPostId not found in event", event);
        return;
      }

      const errorMessage = String(error?.message ?? error ?? "Unknown error").slice(0, 500);
      const errorName = error?.name ?? "UnknownError";
      const attemptCount = eventData?.attempt ?? 3;

      // FAILED状態に更新
      await prisma.$transaction([
        prisma.scheduledPost.updateMany({
          where: {
            id: scheduledPostId,
            status: { in: ["SCHEDULED", "PUBLISHING"] },
          },
          data: {
            status: "FAILED",
            lastErrorCode: errorName,
            lastErrorMessage: errorMessage,
          },
        }),
        prisma.jobRun.create({
          data: {
            scheduledPostId,
            result: "FAILED",
            errorMessage: errorMessage,
            errorType: errorName === "NonRetriableError" ? "PERMANENT" : "TEMPORARY",
            retryCount: attemptCount,
          },
        }),
      ]);
    },
  },
  { event: "post/scheduled" },
  async ({ event, step }) => {
    const { scheduledPostId, plannedPublishAt } = event.data;

    // Step 1: 予定時刻まで待機
    await step.sleepUntil("wait-until-publish-time", plannedPublishAt);

    // Step 2: 重複投稿チェック + 補償処理 + IN_PROGRESSマーカー作成（冪等性保証）
    const markerStatus = await step.run("check-and-lock-marker", async () => {
      const existingMarker = await prisma.postSentMarker.findUnique({
        where: { scheduledPostId },
      });

      // 既に送信済み（tweetIdあり）→ DB状態を回復してスキップ
      if (existingMarker?.tweetId) {
        console.log(
          `Post ${scheduledPostId} already sent (tweetId: ${existingMarker.tweetId})`
        );
        // 補償処理: scheduledPostがPUBLISHEDでなければ回復
        await prisma.scheduledPost.updateMany({
          where: {
            id: scheduledPostId,
            status: { not: "PUBLISHED" },
          },
          data: {
            status: "PUBLISHED",
            publishedTweetId: existingMarker.tweetId,
            publishedAt: existingMarker.sentAt ?? new Date(),
          },
        });
        return { status: "already_sent", tweetId: existingMarker.tweetId };
      }

      // IN_PROGRESSマーカーを作成（create + ユニーク制約で排他ロック）
      try {
        await prisma.postSentMarker.create({
          data: {
            scheduledPostId,
            status: "IN_PROGRESS",
          },
        });
        return { status: "locked" };
      } catch (e: unknown) {
        // ユニーク制約違反（P2002）= 別プロセスが先にロック
        const prismaError = e as { code?: string };
        if (prismaError.code === "P2002") {
          // 既存マーカーを再確認（tweetIdがあれば補償処理）
          const marker = await prisma.postSentMarker.findUnique({
            where: { scheduledPostId },
          });
          if (marker?.tweetId) {
            // 補償処理: 既に送信済みなのでDB状態を回復
            await prisma.scheduledPost.updateMany({
              where: {
                id: scheduledPostId,
                status: { not: "PUBLISHED" },
              },
              data: {
                status: "PUBLISHED",
                publishedTweetId: marker.tweetId,
                publishedAt: marker.sentAt ?? new Date(),
              },
            });
            return { status: "already_sent", tweetId: marker.tweetId };
          }
          console.log(`Post ${scheduledPostId} lock failed, another process got it`);
          return { status: "lock_failed" };
        }
        // その他のエラーは再スロー（リトライ対象）
        throw e;
      }
    });

    if (markerStatus.status === "already_sent" && "tweetId" in markerStatus) {
      return { success: true, skipped: true, reason: "already_sent", tweetId: markerStatus.tweetId };
    }
    if (markerStatus.status === "lock_failed") {
      // 別プロセスが処理中 → 例外をスローしてリトライ
      throw new Error("Lock acquisition failed, another process is handling this post");
    }

    // Step 3: DB状態確認（accountsはtwitterのみ取得）
    const post = await step.run("check-post-status", async () => {
      const post = await prisma.scheduledPost.findUnique({
        where: { id: scheduledPostId },
        include: {
          user: {
            include: {
              accounts: {
                where: { provider: "twitter" },
                take: 1,
              },
            },
          },
        },
      });

      if (!post || post.status === "CANCELED") {
        // キャンセル/未存在時はマーカーを削除して再処理可能にする
        await prisma.postSentMarker.deleteMany({
          where: { scheduledPostId, tweetId: null },
        });
        return null;
      }

      return post;
    });

    if (!post) {
      return { success: true, skipped: true, reason: "canceled_or_not_found" };
    }

    // Step 4: PUBLISHINGに更新
    await step.run("update-status-publishing", async () => {
      const updated = await prisma.scheduledPost.updateMany({
        where: {
          id: scheduledPostId,
          status: "SCHEDULED",
        },
        data: { status: "PUBLISHING" },
      });

      if (updated.count === 0) {
        throw new Error("Post status is not SCHEDULED");
      }
    });

    // Step 5: トークン取得
    const tokens = await step.run("get-x-tokens", async () => {
      const account = post.user.accounts[0]; // 既にtwitterでフィルタ済み

      if (!account) {
        const err = new Error("No X account found") as Error & { name: string };
        err.name = "NonRetriableError";
        throw err;
      }

      const isExpired =
        account.expires_at && account.expires_at < Math.floor(Date.now() / 1000);

      // 期限切れかつrefresh_tokenなし → 再認証が必要（恒久エラー）
      if (isExpired && !account.refresh_token) {
        const err = new Error("Access token expired and no refresh token available. Re-authentication required.") as Error & { name: string };
        err.name = "NonRetriableError";
        throw err;
      }

      if (isExpired && account.refresh_token) {
        console.log("Access token expired, refreshing...");
        const newAccessToken = await refreshXAccessToken({
          id: account.id,
          refresh_token: account.refresh_token,
        });
        return { accessToken: newAccessToken };
      }

      if (!account.access_token) {
        const err = new Error("No valid X access token") as Error & { name: string };
        err.name = "NonRetriableError";
        throw err;
      }

      return { accessToken: decryptToken(account.access_token) };
    });

    // Step 6: X APIで投稿（30秒タイムアウト）
    const result = await step.run("post-to-x", async () => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 30000);

      let response: Response;
      try {
        response = await fetch("https://api.x.com/2/tweets", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${tokens.accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ text: post.text }),
          signal: controller.signal,
        });
      } catch (e: unknown) {
        clearTimeout(timeoutId);
        if (e instanceof Error && e.name === "AbortError") {
          // タイムアウト → 一時エラーとしてリトライ
          throw new Error("X API request timed out after 30 seconds");
        }
        throw e;
      } finally {
        clearTimeout(timeoutId);
      }

      if (!response.ok) {
        const status = response.status;
        let errorBody: string;
        try {
          const errorJson = await response.json();
          errorBody = JSON.stringify(errorJson);
        } catch {
          errorBody = await response.text();
        }

        if ([400, 401, 403, 422].includes(status)) {
          const err = new Error(
            `X API Permanent Error (${status}): ${errorBody}`
          ) as Error & { name: string; httpStatus: number };
          err.name = "NonRetriableError";
          err.httpStatus = status;
          throw err;
        }

        const err = new Error(
          `X API Temporary Error (${status}): ${errorBody}`
        ) as Error & { httpStatus: number };
        err.httpStatus = status;
        throw err;
      }

      return await response.json();
    });

    // Step 7: tweetIdを即座に保存（補償処理の基盤）
    // これにより、後続のDB更新が失敗しても、リトライ時に補償処理で回復可能
    await step.run("save-tweet-id", async () => {
      await prisma.postSentMarker.update({
        where: { scheduledPostId },
        data: {
          tweetId: result.data.id,
          status: "COMPLETED",
        },
      });
    });

    // Step 8: 成功時の処理（scheduledPost + jobRun）
    await step.run("update-post-success", async () => {
      await prisma.$transaction([
        prisma.scheduledPost.update({
          where: { id: scheduledPostId },
          data: {
            status: "PUBLISHED",
            publishedTweetId: result.data.id,
            publishedAt: new Date(),
          },
        }),
        prisma.jobRun.create({
          data: {
            scheduledPostId,
            result: "SUCCESS",
            errorType: null,
            httpStatus: 200,
            retryCount: 0,
          },
        }),
      ]);
    });

    // Step 9: メトリクス収集ジョブをスケジュール（失敗しても公開処理は成功扱い）
    try {
      await step.sendEvent("schedule-metrics-collection", {
        name: "post/metrics-collect",
        data: {
          scheduledPostId,
          tweetId: result.data.id,
        },
        ts: Date.now() + 1000 * 60 * 60, // 1時間後
      });
    } catch (error) {
      console.error("Failed to schedule metrics collection:", error);
      // メトリクス予約失敗は非致命的 - 公開は成功しているので続行
    }

    return { success: true, tweetId: result.data.id };
  }
);
