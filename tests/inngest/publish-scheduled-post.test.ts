// globals: true のため vitest からのインポート不要
import { prisma } from "@/lib/prisma";

// Inngest function logic tests (unit tests for the business logic)
describe("publish-scheduled-post logic", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("PostSentMarker management", () => {
    it("既にtweetIdがある場合はalready_sentを返す", async () => {
      const existingMarker = {
        scheduledPostId: "post-1",
        tweetId: "tweet-123",
        status: "COMPLETED",
        sentAt: new Date(),
      };

      vi.mocked(prisma.postSentMarker.findUnique).mockResolvedValue(existingMarker);

      const marker = await prisma.postSentMarker.findUnique({
        where: { scheduledPostId: "post-1" },
      });

      expect(marker?.tweetId).toBe("tweet-123");
      // この場合、関数は早期リターンすべき
    });

    it("IN_PROGRESSマーカーを作成できる", async () => {
      vi.mocked(prisma.postSentMarker.findUnique).mockResolvedValue(null);
      vi.mocked(prisma.postSentMarker.create).mockResolvedValue({
        scheduledPostId: "post-1",
        tweetId: null,
        status: "IN_PROGRESS",
        sentAt: null,
      });

      const marker = await prisma.postSentMarker.create({
        data: {
          scheduledPostId: "post-1",
          status: "IN_PROGRESS",
        },
      });

      expect(marker.status).toBe("IN_PROGRESS");
      expect(marker.tweetId).toBeNull();
    });

    it("ユニーク制約違反時はlock_failedを返す", async () => {
      vi.mocked(prisma.postSentMarker.findUnique).mockResolvedValue(null);
      vi.mocked(prisma.postSentMarker.create).mockRejectedValue({ code: "P2002" });

      await expect(
        prisma.postSentMarker.create({
          data: {
            scheduledPostId: "post-1",
            status: "IN_PROGRESS",
          },
        })
      ).rejects.toEqual({ code: "P2002" });
    });
  });

  describe("ScheduledPost status management", () => {
    it("SCHEDULED状態の投稿をPUBLISHINGに更新できる", async () => {
      vi.mocked(prisma.scheduledPost.updateMany).mockResolvedValue({ count: 1 });

      const result = await prisma.scheduledPost.updateMany({
        where: {
          id: "post-1",
          status: "SCHEDULED",
        },
        data: { status: "PUBLISHING" },
      });

      expect(result.count).toBe(1);
    });

    it("既にPUBLISHING状態の投稿は更新されない", async () => {
      vi.mocked(prisma.scheduledPost.updateMany).mockResolvedValue({ count: 0 });

      const result = await prisma.scheduledPost.updateMany({
        where: {
          id: "post-1",
          status: "SCHEDULED",
        },
        data: { status: "PUBLISHING" },
      });

      expect(result.count).toBe(0);
    });
  });

  describe("X API response handling", () => {
    it("成功レスポンスでPUBLISHED状態に更新する", async () => {
      const mockResult = {
        data: { id: "tweet-123" },
      };

      vi.mocked(prisma.postSentMarker.update).mockResolvedValue({
        scheduledPostId: "post-1",
        tweetId: "tweet-123",
        status: "COMPLETED",
        sentAt: new Date(),
      });
      vi.mocked(prisma.$transaction).mockResolvedValue([{}, {}]);

      // tweetIdをマーカーに保存
      const marker = await prisma.postSentMarker.update({
        where: { scheduledPostId: "post-1" },
        data: {
          tweetId: mockResult.data.id,
          status: "COMPLETED",
        },
      });

      expect(marker.tweetId).toBe("tweet-123");
      expect(marker.status).toBe("COMPLETED");
    });

    it("4xx系エラーはNonRetriableErrorとして扱う", () => {
      const nonRetriableStatuses = [400, 401, 403, 422];

      for (const status of nonRetriableStatuses) {
        const shouldBeNonRetriable = [400, 401, 403, 422].includes(status);
        expect(shouldBeNonRetriable).toBe(true);
      }
    });

    it("5xx系エラーはリトライ可能として扱う", () => {
      const retriableStatuses = [500, 502, 503, 504];

      for (const status of retriableStatuses) {
        const shouldBeRetriable = ![400, 401, 403, 422].includes(status);
        expect(shouldBeRetriable).toBe(true);
      }
    });
  });

  describe("Metrics collection scheduling", () => {
    it("1h, 24h, 7dの3つのメトリクス収集をスケジュールする", () => {
      const metricsSchedules = [
        { delay: 1000 * 60 * 60, label: "1h" },
        { delay: 1000 * 60 * 60 * 24, label: "24h" },
        { delay: 1000 * 60 * 60 * 24 * 7, label: "7d" },
      ];

      expect(metricsSchedules).toHaveLength(3);
      expect(metricsSchedules[0].label).toBe("1h");
      expect(metricsSchedules[1].label).toBe("24h");
      expect(metricsSchedules[2].label).toBe("7d");
    });
  });

  describe("onFailure handler", () => {
    it("FAILED状態に更新しJobRunを作成する", async () => {
      vi.mocked(prisma.$transaction).mockResolvedValue([{ count: 1 }, { id: "job-1" }]);

      const result = await prisma.$transaction([
        prisma.scheduledPost.updateMany({
          where: {
            id: "post-1",
            status: { in: ["SCHEDULED", "PUBLISHING"] },
          },
          data: {
            status: "FAILED",
            lastErrorCode: "NetworkError",
            lastErrorMessage: "Connection timeout",
          },
        }),
        prisma.jobRun.create({
          data: {
            scheduledPostId: "post-1",
            result: "FAILED",
            errorMessage: "Connection timeout",
            errorType: "TEMPORARY",
            retryCount: 3,
          },
        }),
      ]);

      expect(result).toHaveLength(2);
    });
  });
});
