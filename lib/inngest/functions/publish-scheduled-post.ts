import { inngest } from "../client";
import { prisma } from "@/lib/prisma";
import { refreshXAccessToken } from "@/lib/auth";
import { decryptToken } from "@/lib/crypto";
import { createXApiClient, XApiError } from "@/lib/x-api/client";
import { logger } from "@/lib/logger";

export const publishScheduledPost = inngest.createFunction(
  {
    id: "publish-scheduled-post",
    retries: 3,
    // イベント冪等性: 同じscheduledPostIdのイベントは1回だけ処理
    idempotency: "event.data.scheduledPostId",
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
        return {
          accessToken: newAccessToken,
          providerAccountId: account.providerAccountId,
        };
      }

      if (!account.access_token) {
        const err = new Error("No valid X access token") as Error & { name: string };
        err.name = "NonRetriableError";
        throw err;
      }

      return {
        accessToken: decryptToken(account.access_token),
        providerAccountId: account.providerAccountId, // X user ID
      };
    });

    // Step 5.5: 事前重複チェック（タイムアウト後のリトライ対策）
    // 直近5分以内に同じテキストのツイートが投稿されていないか確認
    const duplicateCheck = await step.run("check-duplicate-tweet", async () => {
      const client = createXApiClient(tokens.accessToken, {
        timeout: 10000,
        maxRetries: 1,
      });

      const duplicate = await client.findDuplicateTweet(
        tokens.providerAccountId,
        post.text,
        5 // 5分以内
      );

      if (duplicate) {
        logger.info("Duplicate tweet found, skipping post", {
          scheduledPostId,
          existingTweetId: duplicate.tweetId,
        });
        return { found: true, tweetId: duplicate.tweetId };
      }

      return { found: false };
    });

    // 重複が見つかった場合は既存のツイートIDを使用
    if (duplicateCheck.found && "tweetId" in duplicateCheck) {
      // マーカーを更新して完了状態にする
      await step.run("save-duplicate-tweet-id", async () => {
        await prisma.postSentMarker.update({
          where: { scheduledPostId },
          data: {
            tweetId: duplicateCheck.tweetId,
            status: "COMPLETED",
          },
        });
      });

      // 成功処理へスキップ
      await step.run("update-post-success-duplicate", async () => {
        await prisma.$transaction([
          prisma.scheduledPost.update({
            where: { id: scheduledPostId },
            data: {
              status: "PUBLISHED",
              publishedTweetId: duplicateCheck.tweetId,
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

      return { success: true, tweetId: duplicateCheck.tweetId, deduped: true };
    }

    // Step 6: X APIで投稿（レート制御＋指数バックオフ対応）
    const result = await step.run("post-to-x", async () => {
      const client = createXApiClient(tokens.accessToken, {
        timeout: 30000,
        maxRetries: 3,      // クライアント内で3回リトライ
        baseDelayMs: 1000,  // 初回1秒
        maxDelayMs: 60000,  // 最大60秒
      });

      logger.job.start("post-to-x", scheduledPostId, { textLength: post.text.length });

      try {
        const response = await client.postTweet({ text: post.text });

        logger.job.success("post-to-x", scheduledPostId, {
          tweetId: response.data.data.id,
          rateLimitRemaining: response.rateLimit?.remaining,
        });

        return response.data;
      } catch (error) {
        if (error instanceof Error && "type" in error) {
          const xApiError = error as XApiError;

          logger.job.failed("post-to-x", scheduledPostId, error, {
            errorType: xApiError.type,
            httpStatus: xApiError.httpStatus,
          });

          // リトライ不可エラーをInngestに伝播（NonRetriableError）
          if (!xApiError.retryable) {
            const err = new Error(xApiError.message) as Error & { name: string; httpStatus?: number };
            err.name = "NonRetriableError";
            err.httpStatus = xApiError.httpStatus;
            throw err;
          }
        }

        // リトライ可能エラーはそのまま再スロー
        throw error;
      }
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

    // Step 9: メトリクス収集ジョブをスケジュール（1h, 24h, 7d）
    // 失敗しても公開処理は成功扱い
    try {
      const metricsSchedules = [
        { delay: 1000 * 60 * 60, label: "1h" },           // 1時間後
        { delay: 1000 * 60 * 60 * 24, label: "24h" },     // 24時間後
        { delay: 1000 * 60 * 60 * 24 * 7, label: "7d" },  // 7日後
      ];

      for (const schedule of metricsSchedules) {
        await step.sendEvent(`schedule-metrics-${schedule.label}`, {
          name: "post/metrics-collect",
          data: {
            scheduledPostId,
            tweetId: result.data.id,
            collectAt: schedule.label,
          },
          ts: Date.now() + schedule.delay,
        });
      }
    } catch (error) {
      console.error("Failed to schedule metrics collection:", error);
      // メトリクス予約失敗は非致命的 - 公開は成功しているので続行
    }

    return { success: true, tweetId: result.data.id };
  }
);
