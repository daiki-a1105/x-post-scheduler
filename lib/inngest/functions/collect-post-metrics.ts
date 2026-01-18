import { inngest } from "../client";
import { prisma } from "@/lib/prisma";
import { refreshXAccessToken } from "@/lib/auth";
import { decryptToken } from "@/lib/crypto";

export const collectPostMetrics = inngest.createFunction(
  { id: "collect-post-metrics", retries: 3 },
  { event: "post/metrics-collect" },
  async ({ event, step }) => {
    const { scheduledPostId } = event.data;

    // Step 1: 投稿情報取得（tweetIdはDBから取得して整合性保証）
    const postData = await step.run("get-post-data", async () => {
      const post = await prisma.scheduledPost.findUnique({
        where: { id: scheduledPostId },
        select: {
          id: true,
          publishedTweetId: true,
          user: {
            select: {
              accounts: {
                where: { provider: "twitter" },
                take: 1,
                select: {
                  id: true,
                  access_token: true,
                  refresh_token: true,
                  expires_at: true,
                },
              },
            },
          },
        },
      });

      if (!post) {
        const err = new Error("Post not found") as Error & { name: string };
        err.name = "NonRetriableError";
        throw err;
      }

      // DBのtweetIdを使用（eventのtweetIdは信用しない）
      if (!post.publishedTweetId) {
        const err = new Error("Post has no published tweetId") as Error & { name: string };
        err.name = "NonRetriableError";
        throw err;
      }

      return {
        tweetId: post.publishedTweetId,
        account: post.user.accounts[0] ?? null,
      };
    });

    // Step 2: トークン取得
    const tokens = await step.run("get-x-tokens", async () => {
      const { account } = postData;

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

    // Step 3: メトリクス取得（30秒タイムアウト）
    const metrics = await step.run("fetch-metrics", async () => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 30000);

      let response: Response;
      try {
        response = await fetch(
          `https://api.x.com/2/tweets/${postData.tweetId}?tweet.fields=public_metrics`,
          {
            headers: {
              Authorization: `Bearer ${tokens.accessToken}`,
            },
            signal: controller.signal,
          }
        );
      } catch (e: unknown) {
        clearTimeout(timeoutId);
        if (e instanceof Error && e.name === "AbortError") {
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

        // 404/403: ツイート削除/非公開 → 恒久エラー
        // 401: 認証エラー → 恒久エラー
        if ([401, 403, 404].includes(status)) {
          const err = new Error(
            `X API Permanent Error (${status}): ${errorBody}`
          ) as Error & { name: string; httpStatus: number };
          err.name = "NonRetriableError";
          err.httpStatus = status;
          throw err;
        }

        // 429/5xx: 一時エラー → リトライ
        const err = new Error(
          `X API Temporary Error (${status}): ${errorBody}`
        ) as Error & { httpStatus: number };
        err.httpStatus = status;
        throw err;
      }

      const data = await response.json();

      // レスポンス検証（data.data が存在するか）
      if (!data?.data?.public_metrics) {
        // errors がある場合はログ出力
        if (data?.errors) {
          console.error("X API returned errors:", JSON.stringify(data.errors));
        }
        const err = new Error("X API response missing public_metrics") as Error & { name: string };
        err.name = "NonRetriableError";
        throw err;
      }

      return data.data.public_metrics;
    });

    // Step 4: メトリクス保存
    await step.run("save-metrics", async () => {
      await prisma.metricsSnapshot.create({
        data: {
          scheduledPostId,
          tweetId: postData.tweetId,
          publicMetrics: metrics,
        },
      });
    });

    return { success: true, tweetId: postData.tweetId };
  }
);
