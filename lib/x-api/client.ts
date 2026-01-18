import { logger } from "@/lib/logger";

// エラー分類
export type XApiErrorType =
  | "RATE_LIMIT"      // 429: レート制限
  | "AUTH_ERROR"      // 401, 403: 認証/権限エラー
  | "BAD_REQUEST"     // 400, 422: リクエスト不正
  | "SERVER_ERROR"    // 500, 502, 503, 504: サーバーエラー
  | "NETWORK_ERROR"   // ネットワーク/タイムアウト
  | "UNKNOWN";

export interface XApiError extends Error {
  type: XApiErrorType;
  httpStatus?: number;
  retryable: boolean;
  retryAfterMs?: number;
  rawResponse?: string;
}

export interface XApiResponse<T> {
  data: T;
  rateLimit: {
    limit: number;
    remaining: number;
    reset: Date;
  } | null;
}

export interface PostTweetRequest {
  text: string;
  reply?: { in_reply_to_tweet_id: string };
  quote_tweet_id?: string;
}

export interface PostTweetResponse {
  data: {
    id: string;
    text: string;
  };
}

export interface GetTweetResponse {
  data?: {
    id: string;
    text: string;
    created_at?: string;
  };
}

export interface UserTimelineResponse {
  data?: Array<{
    id: string;
    text: string;
    created_at?: string;
  }>;
  meta?: {
    result_count: number;
    newest_id?: string;
    oldest_id?: string;
  };
}

// エラー分類関数
export function classifyHttpStatus(status: number): XApiErrorType {
  if (status === 429) return "RATE_LIMIT";
  if (status === 401 || status === 403) return "AUTH_ERROR";
  if (status === 400 || status === 422) return "BAD_REQUEST";
  if (status >= 500 && status < 600) return "SERVER_ERROR";
  return "UNKNOWN";
}

// リトライ可能かどうか判定
export function isRetryable(errorType: XApiErrorType): boolean {
  return errorType === "RATE_LIMIT" || errorType === "SERVER_ERROR" || errorType === "NETWORK_ERROR";
}

// XApiErrorを作成
export function createXApiError(
  message: string,
  type: XApiErrorType,
  options?: {
    httpStatus?: number;
    retryAfterMs?: number;
    rawResponse?: string;
  }
): XApiError {
  const error = new Error(message) as XApiError;
  error.name = "XApiError";
  error.type = type;
  error.retryable = isRetryable(type);
  error.httpStatus = options?.httpStatus;
  error.retryAfterMs = options?.retryAfterMs;
  error.rawResponse = options?.rawResponse;
  return error;
}

// Retry-Afterヘッダーをパース（秒またはHTTP-date形式）
function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;

  // 数値（秒）の場合
  const seconds = parseInt(header, 10);
  if (!isNaN(seconds)) {
    return seconds * 1000; // ミリ秒に変換
  }

  // HTTP-date形式の場合
  const date = new Date(header);
  if (!isNaN(date.getTime())) {
    const delayMs = date.getTime() - Date.now();
    return delayMs > 0 ? delayMs : null;
  }

  return null;
}

// レート制限ヘッダーをパース
function parseRateLimitHeaders(headers: Headers): XApiResponse<unknown>["rateLimit"] {
  const limit = headers.get("x-rate-limit-limit");
  const remaining = headers.get("x-rate-limit-remaining");
  const reset = headers.get("x-rate-limit-reset");

  if (!limit || !remaining || !reset) return null;

  return {
    limit: parseInt(limit, 10),
    remaining: parseInt(remaining, 10),
    reset: new Date(parseInt(reset, 10) * 1000),
  };
}

// 指数バックオフ + ジッター計算
export function calculateBackoff(
  attempt: number,
  options?: {
    baseDelayMs?: number;
    maxDelayMs?: number;
    jitterFactor?: number;
  }
): number {
  const baseDelay = options?.baseDelayMs ?? 1000;
  const maxDelay = options?.maxDelayMs ?? 60000;
  const jitterFactor = options?.jitterFactor ?? 0.3;

  // 指数バックオフ: baseDelay * 2^attempt
  const exponentialDelay = Math.min(baseDelay * Math.pow(2, attempt), maxDelay);

  // ジッター: ±jitterFactor の範囲でランダム化
  const jitter = exponentialDelay * jitterFactor * (Math.random() * 2 - 1);

  return Math.max(0, Math.floor(exponentialDelay + jitter));
}

// X APIクライアント設定
export interface XApiClientConfig {
  accessToken: string;
  timeout?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

// X APIクライアント
export class XApiClient {
  private accessToken: string;
  private timeout: number;
  private maxRetries: number;
  private baseDelayMs: number;
  private maxDelayMs: number;

  constructor(config: XApiClientConfig) {
    this.accessToken = config.accessToken;
    this.timeout = config.timeout ?? 30000;
    this.maxRetries = config.maxRetries ?? 3;
    this.baseDelayMs = config.baseDelayMs ?? 1000;
    this.maxDelayMs = config.maxDelayMs ?? 60000;
  }

  // スリープユーティリティ
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // ツイート投稿
  async postTweet(request: PostTweetRequest): Promise<XApiResponse<PostTweetResponse>> {
    let lastError: XApiError | null = null;
    let attempt = 0;

    while (attempt <= this.maxRetries) {
      try {
        const result = await this.executeRequest<PostTweetResponse>(
          "POST",
          "https://api.x.com/2/tweets",
          request
        );

        // 成功時はレート制限情報をログ
        if (result.rateLimit) {
          logger.debug("X API rate limit status", {
            remaining: result.rateLimit.remaining,
            limit: result.rateLimit.limit,
            resetAt: result.rateLimit.reset.toISOString(),
          });
        }

        return result;
      } catch (error) {
        if (!(error instanceof Error && "type" in error)) {
          throw error;
        }

        const xApiError = error as XApiError;
        lastError = xApiError;

        // リトライ不可能なエラー
        if (!xApiError.retryable) {
          logger.error("X API non-retryable error", {
            type: xApiError.type,
            httpStatus: xApiError.httpStatus,
            message: xApiError.message,
          });
          throw xApiError;
        }

        // リトライ上限到達
        if (attempt >= this.maxRetries) {
          logger.error("X API max retries exceeded", {
            type: xApiError.type,
            attempts: attempt + 1,
          });
          throw xApiError;
        }

        // バックオフ計算
        let delayMs: number;
        if (xApiError.type === "RATE_LIMIT" && xApiError.retryAfterMs) {
          // 429の場合はRetry-Afterを尊重
          delayMs = xApiError.retryAfterMs;
          logger.warn("X API rate limited, waiting", {
            delayMs,
            attempt: attempt + 1,
          });
        } else {
          // それ以外は指数バックオフ
          delayMs = calculateBackoff(attempt, {
            baseDelayMs: this.baseDelayMs,
            maxDelayMs: this.maxDelayMs,
          });
          logger.warn("X API temporary error, retrying", {
            type: xApiError.type,
            delayMs,
            attempt: attempt + 1,
          });
        }

        await this.sleep(delayMs);
        attempt++;
      }
    }

    // ここには到達しないはずだが、型安全のため
    throw lastError ?? new Error("Unknown error");
  }

  // 汎用リクエスト実行
  private async executeRequest<T>(
    method: string,
    url: string,
    body?: unknown
  ): Promise<XApiResponse<T>> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          "Content-Type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (e: unknown) {
      clearTimeout(timeoutId);

      if (e instanceof Error && e.name === "AbortError") {
        throw createXApiError(
          `X API request timed out after ${this.timeout}ms`,
          "NETWORK_ERROR"
        );
      }

      throw createXApiError(
        `X API network error: ${e instanceof Error ? e.message : "Unknown"}`,
        "NETWORK_ERROR"
      );
    } finally {
      clearTimeout(timeoutId);
    }

    const rateLimit = parseRateLimitHeaders(response.headers);

    if (!response.ok) {
      const errorType = classifyHttpStatus(response.status);
      let rawResponse: string;

      try {
        const errorJson = await response.json();
        rawResponse = JSON.stringify(errorJson);
      } catch {
        rawResponse = await response.text();
      }

      // 429の場合はRetry-Afterをパース
      const retryAfterMs = response.status === 429
        ? parseRetryAfter(response.headers.get("Retry-After")) ??
          (rateLimit?.reset ? rateLimit.reset.getTime() - Date.now() : null) ??
          60000 // デフォルト60秒
        : undefined;

      throw createXApiError(
        `X API error (${response.status}): ${rawResponse}`,
        errorType,
        {
          httpStatus: response.status,
          retryAfterMs,
          rawResponse,
        }
      );
    }

    const data = await response.json();
    return { data, rateLimit };
  }

  // ツイート取得（存在確認用）
  async getTweet(tweetId: string): Promise<XApiResponse<GetTweetResponse> | null> {
    try {
      const result = await this.executeRequest<GetTweetResponse>(
        "GET",
        `https://api.x.com/2/tweets/${encodeURIComponent(tweetId)}?tweet.fields=created_at`
      );
      return result;
    } catch (error) {
      // 404の場合はnullを返す（ツイートが存在しない）
      if (error instanceof Error && "httpStatus" in error && (error as XApiError).httpStatus === 404) {
        return null;
      }
      throw error;
    }
  }

  // ユーザーの最近のツイートを取得（重複検出用）
  async getRecentTweets(userId: string, maxResults: number = 10): Promise<XApiResponse<UserTimelineResponse>> {
    return this.executeRequest<UserTimelineResponse>(
      "GET",
      `https://api.x.com/2/users/${encodeURIComponent(userId)}/tweets?max_results=${maxResults}&tweet.fields=created_at`
    );
  }

  // 重複ツイートを検出（直近のツイートでテキストが一致するものを探す）
  async findDuplicateTweet(
    userId: string,
    text: string,
    withinMinutes: number = 5
  ): Promise<{ tweetId: string; text: string } | null> {
    try {
      const response = await this.getRecentTweets(userId, 10);
      const tweets = response.data.data;

      if (!tweets || tweets.length === 0) {
        return null;
      }

      const cutoffTime = new Date(Date.now() - withinMinutes * 60 * 1000);
      const normalizedText = this.normalizeText(text);

      for (const tweet of tweets) {
        // 時間範囲チェック
        if (tweet.created_at) {
          const tweetTime = new Date(tweet.created_at);
          if (tweetTime < cutoffTime) {
            continue; // この時点以前のツイートはスキップ
          }
        }

        // テキスト一致チェック（正規化して比較）
        if (this.normalizeText(tweet.text) === normalizedText) {
          logger.info("Duplicate tweet detected", {
            tweetId: tweet.id,
            originalText: text.substring(0, 50),
          });
          return { tweetId: tweet.id, text: tweet.text };
        }
      }

      return null;
    } catch (error) {
      // 重複検出に失敗しても処理は続行
      logger.warn("Failed to check for duplicate tweets", {
        error: error instanceof Error ? error.message : "Unknown",
      });
      return null;
    }
  }

  // テキスト正規化（空白・改行を統一）
  private normalizeText(text: string): string {
    return text
      .trim()
      .replace(/\s+/g, " ")
      .toLowerCase();
  }
}

// シングルトンファクトリ（トークンごとにインスタンス管理も可能）
export function createXApiClient(accessToken: string, config?: Partial<XApiClientConfig>): XApiClient {
  return new XApiClient({
    accessToken,
    ...config,
  });
}
