// globals: true のため vitest からのインポート不要

// Re-import logger for each test to reset state
describe("logger", () => {
  const originalEnv = process.env;
  let consoleSpy: {
    debug: ReturnType<typeof vi.spyOn>;
    info: ReturnType<typeof vi.spyOn>;
    warn: ReturnType<typeof vi.spyOn>;
    error: ReturnType<typeof vi.spyOn>;
  };

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...originalEnv };
    consoleSpy = {
      debug: vi.spyOn(console, "debug").mockImplementation(() => {}),
      info: vi.spyOn(console, "info").mockImplementation(() => {}),
      warn: vi.spyOn(console, "warn").mockImplementation(() => {}),
      error: vi.spyOn(console, "error").mockImplementation(() => {}),
    };
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.restoreAllMocks();
  });

  describe("basic logging", () => {
    it("infoログを出力できる", async () => {
      const { logger } = await import("@/lib/logger");
      logger.info("Test message");
      expect(consoleSpy.info).toHaveBeenCalled();
      expect(consoleSpy.info.mock.calls[0][0]).toContain("INFO: Test message");
    });

    it("errorログを出力できる", async () => {
      const { logger } = await import("@/lib/logger");
      logger.error("Error message");
      expect(consoleSpy.error).toHaveBeenCalled();
      expect(consoleSpy.error.mock.calls[0][0]).toContain("ERROR: Error message");
    });

    it("warnログを出力できる", async () => {
      const { logger } = await import("@/lib/logger");
      logger.warn("Warning message");
      expect(consoleSpy.warn).toHaveBeenCalled();
      expect(consoleSpy.warn.mock.calls[0][0]).toContain("WARN: Warning message");
    });

    it("コンテキスト付きでログを出力できる", async () => {
      const { logger } = await import("@/lib/logger");
      logger.info("Test message", { userId: "user-1", action: "test" });
      expect(consoleSpy.info).toHaveBeenCalled();
      const logOutput = consoleSpy.info.mock.calls[0][0];
      expect(logOutput).toContain("userId");
      expect(logOutput).toContain("user-1");
    });
  });

  describe("structured logging helpers", () => {
    it("job.startでジョブ開始ログを出力できる", async () => {
      const { logger } = await import("@/lib/logger");
      logger.job.start("publish-post", "job-123", { postId: "post-1" });
      expect(consoleSpy.info).toHaveBeenCalled();
      expect(consoleSpy.info.mock.calls[0][0]).toContain("Job started: publish-post");
    });

    it("job.failedでジョブ失敗ログを出力できる", async () => {
      const { logger } = await import("@/lib/logger");
      const error = new Error("Test error");
      logger.job.failed("publish-post", "job-123", error);
      expect(consoleSpy.error).toHaveBeenCalled();
      expect(consoleSpy.error.mock.calls[0][0]).toContain("Job failed: publish-post");
    });

    it("api.requestでAPIリクエストログを出力できる", async () => {
      const { logger } = await import("@/lib/logger");
      logger.api.request("GET", "/api/drafts", "user-1");
      expect(consoleSpy.info).toHaveBeenCalled();
      expect(consoleSpy.info.mock.calls[0][0]).toContain("API Request: GET /api/drafts");
    });

    it("post.publishedで投稿公開ログを出力できる", async () => {
      const { logger } = await import("@/lib/logger");
      logger.post.published("post-1", "tweet-123");
      expect(consoleSpy.info).toHaveBeenCalled();
      expect(consoleSpy.info.mock.calls[0][0]).toContain("Post published");
    });

    it("post.failedで投稿失敗ログを出力できる", async () => {
      const { logger } = await import("@/lib/logger");
      logger.post.failed("post-1", "API error", "AUTH_ERROR");
      expect(consoleSpy.error).toHaveBeenCalled();
      expect(consoleSpy.error.mock.calls[0][0]).toContain("Post publication failed");
    });
  });

  describe("log level filtering", () => {
    it("LOG_LEVEL=errorの場合、infoログは出力されない", async () => {
      process.env.LOG_LEVEL = "error";
      const { logger } = await import("@/lib/logger");
      logger.info("Should not appear");
      expect(consoleSpy.info).not.toHaveBeenCalled();
    });

    it("LOG_LEVEL=debugの場合、すべてのログが出力される", async () => {
      process.env.LOG_LEVEL = "debug";
      const { logger } = await import("@/lib/logger");
      logger.debug("Debug message");
      logger.info("Info message");
      expect(consoleSpy.debug).toHaveBeenCalled();
      expect(consoleSpy.info).toHaveBeenCalled();
    });
  });
});
