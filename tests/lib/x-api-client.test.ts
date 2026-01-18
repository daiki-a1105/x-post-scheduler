// globals: true のため vitest からのインポート不要
import {
  classifyHttpStatus,
  isRetryable,
  createXApiError,
  calculateBackoff,
  XApiClient,
} from "@/lib/x-api/client";

describe("X API Client", () => {
  describe("classifyHttpStatus", () => {
    it("429をRATE_LIMITに分類する", () => {
      expect(classifyHttpStatus(429)).toBe("RATE_LIMIT");
    });

    it("401をAUTH_ERRORに分類する", () => {
      expect(classifyHttpStatus(401)).toBe("AUTH_ERROR");
    });

    it("403をAUTH_ERRORに分類する", () => {
      expect(classifyHttpStatus(403)).toBe("AUTH_ERROR");
    });

    it("400をBAD_REQUESTに分類する", () => {
      expect(classifyHttpStatus(400)).toBe("BAD_REQUEST");
    });

    it("422をBAD_REQUESTに分類する", () => {
      expect(classifyHttpStatus(422)).toBe("BAD_REQUEST");
    });

    it("500をSERVER_ERRORに分類する", () => {
      expect(classifyHttpStatus(500)).toBe("SERVER_ERROR");
    });

    it("502をSERVER_ERRORに分類する", () => {
      expect(classifyHttpStatus(502)).toBe("SERVER_ERROR");
    });

    it("503をSERVER_ERRORに分類する", () => {
      expect(classifyHttpStatus(503)).toBe("SERVER_ERROR");
    });

    it("504をSERVER_ERRORに分類する", () => {
      expect(classifyHttpStatus(504)).toBe("SERVER_ERROR");
    });

    it("その他のステータスをUNKNOWNに分類する", () => {
      expect(classifyHttpStatus(418)).toBe("UNKNOWN");
    });
  });

  describe("isRetryable", () => {
    it("RATE_LIMITはリトライ可能", () => {
      expect(isRetryable("RATE_LIMIT")).toBe(true);
    });

    it("SERVER_ERRORはリトライ可能", () => {
      expect(isRetryable("SERVER_ERROR")).toBe(true);
    });

    it("NETWORK_ERRORはリトライ可能", () => {
      expect(isRetryable("NETWORK_ERROR")).toBe(true);
    });

    it("AUTH_ERRORはリトライ不可", () => {
      expect(isRetryable("AUTH_ERROR")).toBe(false);
    });

    it("BAD_REQUESTはリトライ不可", () => {
      expect(isRetryable("BAD_REQUEST")).toBe(false);
    });

    it("UNKNOWNはリトライ不可", () => {
      expect(isRetryable("UNKNOWN")).toBe(false);
    });
  });

  describe("createXApiError", () => {
    it("正しいプロパティでエラーを作成する", () => {
      const error = createXApiError("Test error", "RATE_LIMIT", {
        httpStatus: 429,
        retryAfterMs: 60000,
        rawResponse: '{"error": "too many requests"}',
      });

      expect(error.message).toBe("Test error");
      expect(error.type).toBe("RATE_LIMIT");
      expect(error.retryable).toBe(true);
      expect(error.httpStatus).toBe(429);
      expect(error.retryAfterMs).toBe(60000);
      expect(error.rawResponse).toBe('{"error": "too many requests"}');
    });

    it("リトライ不可エラーを正しく作成する", () => {
      const error = createXApiError("Auth failed", "AUTH_ERROR", {
        httpStatus: 401,
      });

      expect(error.retryable).toBe(false);
      expect(error.type).toBe("AUTH_ERROR");
    });
  });

  describe("calculateBackoff", () => {
    it("attempt=0で基本遅延に近い値を返す", () => {
      // ジッターがあるので範囲でチェック
      const delays = Array.from({ length: 100 }, () =>
        calculateBackoff(0, { baseDelayMs: 1000, jitterFactor: 0.3 })
      );
      const avg = delays.reduce((a, b) => a + b, 0) / delays.length;

      expect(avg).toBeGreaterThan(700);
      expect(avg).toBeLessThan(1300);
    });

    it("attempt増加で遅延が指数的に増加する", () => {
      const delay0 = calculateBackoff(0, { baseDelayMs: 1000, jitterFactor: 0 });
      const delay1 = calculateBackoff(1, { baseDelayMs: 1000, jitterFactor: 0 });
      const delay2 = calculateBackoff(2, { baseDelayMs: 1000, jitterFactor: 0 });

      expect(delay1).toBeGreaterThan(delay0);
      expect(delay2).toBeGreaterThan(delay1);
    });

    it("最大遅延を超えない", () => {
      const delay = calculateBackoff(10, {
        baseDelayMs: 1000,
        maxDelayMs: 10000,
        jitterFactor: 0,
      });

      expect(delay).toBeLessThanOrEqual(10000);
    });
  });

  describe("XApiClient", () => {
    let client: XApiClient;

    beforeEach(() => {
      vi.clearAllMocks();
      vi.restoreAllMocks();
      // global.fetchを新しいモックに置き換え
      global.fetch = vi.fn();
      client = new XApiClient({
        accessToken: "test-token",
        timeout: 5000,
        maxRetries: 2,
        baseDelayMs: 10,
        maxDelayMs: 100,
      });
    });

    it("成功時にデータを返す", async () => {
      const mockResponse = {
        data: { id: "tweet-123", text: "Hello world" },
      };

      vi.mocked(global.fetch).mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(mockResponse),
        headers: new Headers({
          "x-rate-limit-limit": "300",
          "x-rate-limit-remaining": "299",
          "x-rate-limit-reset": String(Math.floor(Date.now() / 1000) + 900),
        }),
      } as Response);

      const result = await client.postTweet({ text: "Hello world" });

      expect(result.data).toEqual(mockResponse);
      expect(result.rateLimit).not.toBeNull();
      expect(result.rateLimit?.remaining).toBe(299);
    });

    it("401エラーでリトライせずに失敗する", async () => {
      vi.mocked(global.fetch).mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: () => Promise.resolve({ error: "Unauthorized" }),
        headers: new Headers(),
      } as Response);

      await expect(client.postTweet({ text: "test" })).rejects.toMatchObject({
        type: "AUTH_ERROR",
        retryable: false,
        httpStatus: 401,
      });

      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it("500エラーでリトライする", async () => {
      vi.mocked(global.fetch)
        .mockResolvedValueOnce({
          ok: false,
          status: 500,
          json: () => Promise.resolve({ error: "Internal error" }),
          headers: new Headers(),
        } as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ data: { id: "tweet-123", text: "test" } }),
          headers: new Headers(),
        } as Response);

      const result = await client.postTweet({ text: "test" });

      expect(result.data.data.id).toBe("tweet-123");
      expect(global.fetch).toHaveBeenCalledTimes(2);
    });

    it("429エラーでRetry-Afterを尊重する", async () => {
      vi.mocked(global.fetch)
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          json: () => Promise.resolve({ error: "Too many requests" }),
          headers: new Headers({
            "Retry-After": "1", // 1秒
          }),
        } as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ data: { id: "tweet-123", text: "test" } }),
          headers: new Headers(),
        } as Response);

      const startTime = Date.now();
      const result = await client.postTweet({ text: "test" });
      const elapsed = Date.now() - startTime;

      expect(result.data.data.id).toBe("tweet-123");
      expect(elapsed).toBeGreaterThanOrEqual(900); // 少なくとも0.9秒待つ
    });

    it("最大リトライ回数を超えると失敗する", async () => {
      vi.mocked(global.fetch).mockResolvedValue({
        ok: false,
        status: 500,
        json: () => Promise.resolve({ error: "Internal error" }),
        headers: new Headers(),
      } as Response);

      await expect(client.postTweet({ text: "test" })).rejects.toMatchObject({
        type: "SERVER_ERROR",
        retryable: true,
      });

      // maxRetries=2なので、初回+2リトライ=3回
      expect(global.fetch).toHaveBeenCalledTimes(3);
    });
  });
});
