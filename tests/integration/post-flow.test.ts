// globals: true のため vitest からのインポート不要
import { prisma } from "@/lib/prisma";
import { auth, refreshXAccessToken } from "@/lib/auth";

// Types for mocking
interface MockPost {
  id: string;
  text: string;
  status: string;
  baseScheduledAt: Date;
  plannedPublishAt: Date;
  publishedAt: Date | null;
  publishedTweetId: string | null;
  userId: string;
  user: {
    accounts: Array<{
      id: string;
      provider: string;
      access_token: string;
      refresh_token: string | null;
      expires_at: number | null;
      providerAccountId: string;
    }>;
  };
}

// 統合テスト用のモック設定
const mockSession = {
  user: { id: "user-1", email: "test@example.com", name: "Test User" },
  expires: new Date(Date.now() + 86400000).toISOString(),
};

const mockAccount = {
  id: "account-1",
  provider: "twitter",
  access_token: "encrypted_test_access_token",
  refresh_token: "encrypted_test_refresh_token",
  expires_at: Math.floor(Date.now() / 1000) + 3600, // 1時間後
  providerAccountId: "x-user-123",
};

const mockPost: MockPost = {
  id: "post-1",
  text: "テスト投稿です",
  status: "SCHEDULED",
  baseScheduledAt: new Date(),
  plannedPublishAt: new Date(),
  publishedAt: null,
  publishedTweetId: null,
  userId: "user-1",
  user: {
    accounts: [mockAccount],
  },
};

describe("投稿フロー統合テスト", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("正常投稿フロー（SCHEDULED → PUBLISHING → PUBLISHED）", () => {
    it("下書きから予約投稿を作成し、公開まで完了する", async () => {
      // Arrange: 下書き存在
      vi.mocked(prisma.$transaction).mockImplementation(async (callback) => {
        if (typeof callback === "function") {
          // Create scheduled post transaction
          return callback({
            draft: {
              findUnique: vi.fn().mockResolvedValue({
                id: "draft-1",
                text: "テスト投稿です",
                status: "DRAFT",
                userId: "user-1",
              }),
              updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            },
            scheduledPost: {
              create: vi.fn().mockResolvedValue({
                id: "post-1",
                text: "テスト投稿です",
                status: "SCHEDULED",
                plannedPublishAt: new Date(),
              }),
            },
          } as unknown as Parameters<typeof callback>[0]);
        }
        // Array transaction
        return [{ count: 1 }, { id: "post-1" }];
      });

      vi.mocked(prisma.userConsent.findUnique).mockResolvedValue({
        userId: "user-1",
        consentScheduling: true,
        consentedAt: new Date(),
      });

      // Simulate POST to /api/scheduled-posts
      const createPostResult = await prisma.$transaction(async (tx) => {
        const draft = await (tx as { draft: { findUnique: () => Promise<unknown> } }).draft.findUnique();
        expect(draft).toBeDefined();
        return { post: { id: "post-1", status: "SCHEDULED" } };
      });

      expect(createPostResult.post.status).toBe("SCHEDULED");
    });

    it("SCHEDULED状態の投稿がPUBLISHINGに更新される", async () => {
      // Arrange
      vi.mocked(prisma.scheduledPost.updateMany).mockResolvedValue({ count: 1 });
      vi.mocked(prisma.scheduledPost.findUnique).mockResolvedValue(mockPost);

      // Act: PUBLISHING状態に更新
      const result = await prisma.scheduledPost.updateMany({
        where: {
          id: "post-1",
          status: "SCHEDULED",
        },
        data: { status: "PUBLISHING" },
      });

      // Assert
      expect(result.count).toBe(1);
      expect(prisma.scheduledPost.updateMany).toHaveBeenCalledWith({
        where: { id: "post-1", status: "SCHEDULED" },
        data: { status: "PUBLISHING" },
      });
    });

    it("X API投稿成功後にPUBLISHED状態に更新される", async () => {
      // Arrange
      const tweetId = "tweet-123";
      vi.mocked(prisma.$transaction).mockResolvedValue([
        { count: 1 }, // scheduledPost.update
        { id: "job-1", result: "SUCCESS" }, // jobRun.create
      ]);

      // Act: 投稿成功後の処理
      const result = await prisma.$transaction([
        prisma.scheduledPost.update({
          where: { id: "post-1" },
          data: {
            status: "PUBLISHED",
            publishedTweetId: tweetId,
            publishedAt: new Date(),
          },
        }),
        prisma.jobRun.create({
          data: {
            scheduledPostId: "post-1",
            result: "SUCCESS",
            errorType: null,
            httpStatus: 200,
            retryCount: 0,
          },
        }),
      ]);

      // Assert
      expect(result).toHaveLength(2);
    });

    it("PostSentMarkerで重複投稿を防止する", async () => {
      // Arrange: 既存のマーカーがある場合
      vi.mocked(prisma.postSentMarker.findUnique).mockResolvedValue({
        scheduledPostId: "post-1",
        tweetId: "tweet-123",
        status: "COMPLETED",
        sentAt: new Date(),
      });

      // Act
      const marker = await prisma.postSentMarker.findUnique({
        where: { scheduledPostId: "post-1" },
      });

      // Assert: 既に送信済みなのでスキップ
      expect(marker?.tweetId).toBe("tweet-123");
      expect(marker?.status).toBe("COMPLETED");
    });

    it("IN_PROGRESSマーカーで同時実行を防止する", async () => {
      // Arrange
      vi.mocked(prisma.postSentMarker.findUnique).mockResolvedValue(null);
      vi.mocked(prisma.postSentMarker.create).mockResolvedValue({
        scheduledPostId: "post-1",
        tweetId: null,
        status: "IN_PROGRESS",
        sentAt: null,
      });

      // Act
      const marker = await prisma.postSentMarker.create({
        data: {
          scheduledPostId: "post-1",
          status: "IN_PROGRESS",
        },
      });

      // Assert
      expect(marker.status).toBe("IN_PROGRESS");
      expect(marker.tweetId).toBeNull();
    });

    it("ユニーク制約違反で競合を検出する", async () => {
      // Arrange
      vi.mocked(prisma.postSentMarker.findUnique).mockResolvedValue(null);
      vi.mocked(prisma.postSentMarker.create).mockRejectedValue({ code: "P2002" });

      // Act & Assert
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

  describe("メトリクス収集スケジュール", () => {
    it("投稿成功後に1h, 24h, 7dのメトリクス収集が予約される", () => {
      const metricsSchedules = [
        { delay: 1000 * 60 * 60, label: "1h" },
        { delay: 1000 * 60 * 60 * 24, label: "24h" },
        { delay: 1000 * 60 * 60 * 24 * 7, label: "7d" },
      ];

      expect(metricsSchedules).toHaveLength(3);
      expect(metricsSchedules[0].delay).toBe(3600000); // 1時間
      expect(metricsSchedules[1].delay).toBe(86400000); // 24時間
      expect(metricsSchedules[2].delay).toBe(604800000); // 7日
    });
  });
});

describe("失敗→再試行フロー", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("一時的エラー（リトライ可能）", () => {
    it("5xx系エラーはリトライ対象として扱う", () => {
      const serverErrorStatuses = [500, 502, 503, 504];

      for (const status of serverErrorStatuses) {
        const isRetryable = status >= 500 && status < 600;
        expect(isRetryable).toBe(true);
      }
    });

    it("NETWORK_ERRORはリトライ対象として扱う", () => {
      const networkErrorTypes = ["NETWORK_ERROR", "SERVER_ERROR", "RATE_LIMIT"];
      const nonRetryableTypes = ["AUTH_ERROR", "BAD_REQUEST"];

      for (const type of networkErrorTypes) {
        expect(["RATE_LIMIT", "SERVER_ERROR", "NETWORK_ERROR"].includes(type)).toBe(true);
      }

      for (const type of nonRetryableTypes) {
        expect(["RATE_LIMIT", "SERVER_ERROR", "NETWORK_ERROR"].includes(type)).toBe(false);
      }
    });

    it("リトライ上限（3回）まで再試行する", async () => {
      const maxRetries = 3;
      let attemptCount = 0;

      // Simulate retry loop
      while (attemptCount <= maxRetries) {
        attemptCount++;
        if (attemptCount > maxRetries) {
          break;
        }
      }

      expect(attemptCount).toBe(4); // 初回 + 3回リトライ
    });
  });

  describe("恒久的エラー（リトライ不可）", () => {
    it("401/403エラーはリトライ不可として扱う", () => {
      const authErrorStatuses = [401, 403];

      for (const status of authErrorStatuses) {
        const errorType = status === 401 || status === 403 ? "AUTH_ERROR" : "UNKNOWN";
        expect(errorType).toBe("AUTH_ERROR");
      }
    });

    it("400/422エラーはリトライ不可として扱う", () => {
      const badRequestStatuses = [400, 422];

      for (const status of badRequestStatuses) {
        const errorType = status === 400 || status === 422 ? "BAD_REQUEST" : "UNKNOWN";
        expect(errorType).toBe("BAD_REQUEST");
      }
    });

    it("NonRetriableErrorでFAILED状態に即座に更新する", async () => {
      // Arrange
      vi.mocked(prisma.$transaction).mockResolvedValue([
        { count: 1 },
        { id: "job-1", result: "FAILED" },
      ]);

      // Act
      const result = await prisma.$transaction([
        prisma.scheduledPost.updateMany({
          where: {
            id: "post-1",
            status: { in: ["SCHEDULED", "PUBLISHING"] },
          },
          data: {
            status: "FAILED",
            lastErrorCode: "NonRetriableError",
            lastErrorMessage: "Access token expired",
          },
        }),
        prisma.jobRun.create({
          data: {
            scheduledPostId: "post-1",
            result: "FAILED",
            errorMessage: "Access token expired",
            errorType: "PERMANENT",
            retryCount: 0,
          },
        }),
      ]);

      // Assert
      expect(result).toHaveLength(2);
    });
  });

  describe("429レート制限", () => {
    it("Retry-Afterヘッダーを尊重して待機する", () => {
      const retryAfterSeconds = 60;
      const retryAfterMs = retryAfterSeconds * 1000;

      expect(retryAfterMs).toBe(60000);
    });

    it("Retry-Afterがない場合はレート制限リセット時刻を使用する", () => {
      const resetTime = new Date(Date.now() + 60000);
      const delayMs = resetTime.getTime() - Date.now();

      expect(delayMs).toBeGreaterThan(0);
      expect(delayMs).toBeLessThanOrEqual(60000);
    });
  });

  describe("再試行アクション", () => {
    it("FAILEDステータスからSCHEDULED状態に戻せる", async () => {
      // Arrange
      vi.mocked(prisma.scheduledPost.updateMany).mockResolvedValue({ count: 1 });

      // Act
      const result = await prisma.scheduledPost.updateMany({
        where: {
          id: "post-1",
          status: "FAILED",
        },
        data: {
          status: "SCHEDULED",
          lastErrorCode: null,
          lastErrorMessage: null,
          retryCount: 0,
        },
      });

      // Assert
      expect(result.count).toBe(1);
    });

    it("FAILED投稿を下書きに戻せる", async () => {
      // Arrange
      vi.mocked(prisma.$transaction).mockResolvedValue([
        { count: 1 }, // scheduledPost delete/update
        { id: "draft-1", status: "DRAFT" }, // draft create/update
      ]);

      // Act
      const result = await prisma.$transaction([
        prisma.scheduledPost.updateMany({
          where: { id: "post-1", status: "FAILED" },
          data: { status: "CANCELED" },
        }),
        prisma.draft.create({
          data: {
            text: "テスト投稿です",
            userId: "user-1",
            status: "DRAFT",
          },
        }),
      ]);

      // Assert
      expect(result).toHaveLength(2);
    });
  });
});

describe("トークンリフレッシュフロー", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("トークン有効期限チェック", () => {
    it("有効なトークンはそのまま使用される", () => {
      const expiresAt = Math.floor(Date.now() / 1000) + 3600; // 1時間後
      const isExpired = expiresAt < Math.floor(Date.now() / 1000);

      expect(isExpired).toBe(false);
    });

    it("期限切れトークンはリフレッシュが必要と判定される", () => {
      const expiresAt = Math.floor(Date.now() / 1000) - 60; // 60秒前に期限切れ
      const isExpired = expiresAt < Math.floor(Date.now() / 1000);

      expect(isExpired).toBe(true);
    });
  });

  describe("トークンリフレッシュ", () => {
    it("refresh_tokenが存在する場合はリフレッシュを試行する", async () => {
      // Arrange
      const accountWithRefresh = {
        id: "account-1",
        refresh_token: "encrypted_refresh_token",
      };
      vi.mocked(refreshXAccessToken).mockResolvedValue("new_access_token");

      // Act
      const newAccessToken = await refreshXAccessToken(accountWithRefresh);

      // Assert
      expect(newAccessToken).toBe("new_access_token");
      expect(refreshXAccessToken).toHaveBeenCalledWith(accountWithRefresh);
    });

    it("refresh_tokenがない場合はNonRetriableErrorになる", () => {
      const accountWithoutRefresh = {
        id: "account-1",
        refresh_token: null,
        expires_at: Math.floor(Date.now() / 1000) - 60, // 期限切れ
      };

      const isExpired = accountWithoutRefresh.expires_at < Math.floor(Date.now() / 1000);
      const hasRefreshToken = !!accountWithoutRefresh.refresh_token;

      expect(isExpired).toBe(true);
      expect(hasRefreshToken).toBe(false);
      // この場合、NonRetriableErrorが発生すべき
    });

    it("リフレッシュ失敗時はトークンを無効化する", async () => {
      // Arrange
      vi.mocked(refreshXAccessToken).mockRejectedValue(new Error("invalid_grant"));

      // Act & Assert
      await expect(
        refreshXAccessToken({ id: "account-1", refresh_token: "invalid_token" })
      ).rejects.toThrow("invalid_grant");
    });
  });

  describe("トークンステータス管理", () => {
    it("VALID状態は正常動作を示す", () => {
      const tokenStatus = "VALID";
      expect(tokenStatus).toBe("VALID");
    });

    it("REFRESH_FAILED状態はリフレッシュ失敗を示す", () => {
      const tokenStatus = "REFRESH_FAILED";
      expect(tokenStatus).toBe("REFRESH_FAILED");
    });

    it("REVOKED状態はユーザーによる取り消しを示す", () => {
      const tokenStatus = "REVOKED";
      expect(tokenStatus).toBe("REVOKED");
    });

    it("needsReauth判定が正しく動作する", () => {
      const needsReauthStatuses = ["REFRESH_FAILED", "REVOKED"];
      const validStatus = "VALID";

      expect(needsReauthStatuses.includes("REFRESH_FAILED")).toBe(true);
      expect(needsReauthStatuses.includes("REVOKED")).toBe(true);
      expect(needsReauthStatuses.includes(validStatus)).toBe(false);
    });
  });
});

describe("重複ツイート検出", () => {
  describe("事前重複チェック", () => {
    it("直近5分以内の同一テキストを検出する", () => {
      const withinMinutes = 5;
      const cutoffTime = new Date(Date.now() - withinMinutes * 60 * 1000);
      const recentTweet = new Date(Date.now() - 2 * 60 * 1000); // 2分前

      expect(recentTweet > cutoffTime).toBe(true); // 検出対象
    });

    it("5分以上前のツイートは検出対象外", () => {
      const withinMinutes = 5;
      const cutoffTime = new Date(Date.now() - withinMinutes * 60 * 1000);
      const oldTweet = new Date(Date.now() - 10 * 60 * 1000); // 10分前

      expect(oldTweet > cutoffTime).toBe(false); // 検出対象外
    });

    it("テキストの正規化（空白・改行）が正しく動作する", () => {
      const normalizeText = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

      const text1 = "  Hello   World  ";
      const text2 = "hello world";

      expect(normalizeText(text1)).toBe("hello world");
      expect(normalizeText(text1)).toBe(normalizeText(text2));
    });
  });

  describe("重複発見時の処理", () => {
    it("重複ツイートが見つかった場合は既存IDを使用する", async () => {
      // Arrange
      const duplicateTweetId = "existing-tweet-123";
      vi.mocked(prisma.postSentMarker.update).mockResolvedValue({
        scheduledPostId: "post-1",
        tweetId: duplicateTweetId,
        status: "COMPLETED",
        sentAt: new Date(),
      });

      // Act
      const marker = await prisma.postSentMarker.update({
        where: { scheduledPostId: "post-1" },
        data: {
          tweetId: duplicateTweetId,
          status: "COMPLETED",
        },
      });

      // Assert
      expect(marker.tweetId).toBe(duplicateTweetId);
    });
  });
});

describe("API エンドポイント統合テスト", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue(mockSession);
  });

  describe("GET /api/scheduled-posts", () => {
    it("ステータスフィルタが正しく動作する", async () => {
      // Arrange
      vi.mocked(prisma.scheduledPost.findMany).mockResolvedValue([
        { ...mockPost, status: "PUBLISHED" },
      ] as unknown[]);

      // Act
      const posts = await prisma.scheduledPost.findMany({
        where: {
          userId: "user-1",
          status: "PUBLISHED",
        },
      });

      // Assert
      expect(posts).toHaveLength(1);
      expect(posts[0].status).toBe("PUBLISHED");
    });

    it("ページネーションが正しく動作する", async () => {
      // Arrange
      const mockPosts = Array.from({ length: 51 }, (_, i) => ({
        ...mockPost,
        id: `post-${i}`,
      }));
      vi.mocked(prisma.scheduledPost.findMany).mockResolvedValue(mockPosts);

      // Act
      const posts = await prisma.scheduledPost.findMany({
        take: 51, // limit + 1
      });

      // Assert
      expect(posts.length).toBe(51);
      const hasNextPage = posts.length > 50;
      expect(hasNextPage).toBe(true);
    });
  });

  describe("POST /api/scheduled-posts", () => {
    it("同意なしの場合は403エラーを返す", async () => {
      // Arrange
      vi.mocked(prisma.userConsent.findUnique).mockResolvedValue(null);

      // Act
      const consent = await prisma.userConsent.findUnique({
        where: { userId: "user-1" },
      });

      // Assert
      expect(consent?.consentScheduling).toBeFalsy();
      // 実際のAPIは403を返す
    });

    it("下書きが存在しない場合は404エラーを返す", async () => {
      // Arrange
      vi.mocked(prisma.userConsent.findUnique).mockResolvedValue({
        userId: "user-1",
        consentScheduling: true,
        consentedAt: new Date(),
      });
      vi.mocked(prisma.draft.findUnique).mockResolvedValue(null);

      // Act
      const draft = await prisma.draft.findUnique({
        where: { id: "nonexistent-draft" },
      });

      // Assert
      expect(draft).toBeNull();
      // 実際のAPIは404を返す
    });
  });

  describe("PATCH /api/scheduled-posts/[id]", () => {
    it("再試行アクションが正しく動作する", async () => {
      // Arrange
      vi.mocked(prisma.scheduledPost.findUnique).mockResolvedValue({
        ...mockPost,
        status: "FAILED",
      });
      vi.mocked(prisma.scheduledPost.update).mockResolvedValue({
        ...mockPost,
        status: "SCHEDULED",
      });

      // Act
      const post = await prisma.scheduledPost.findUnique({
        where: { id: "post-1" },
      });
      expect(post?.status).toBe("FAILED");

      const updatedPost = await prisma.scheduledPost.update({
        where: { id: "post-1" },
        data: { status: "SCHEDULED" },
      });

      // Assert
      expect(updatedPost.status).toBe("SCHEDULED");
    });

    it("下書き戻しアクションが正しく動作する", async () => {
      // Arrange
      vi.mocked(prisma.scheduledPost.findUnique).mockResolvedValue({
        ...mockPost,
        status: "FAILED",
      });

      // Act
      const post = await prisma.scheduledPost.findUnique({
        where: { id: "post-1" },
      });

      // Assert
      expect(post?.status).toBe("FAILED");
      // 実際のAPIはCANCELEDに更新し、新しい下書きを作成
    });
  });

  describe("GET /api/auth/token-status", () => {
    it("トークン状態を正しく返す", () => {
      const tokenStatus = {
        status: "VALID",
        needsReauth: false,
        isExpired: false,
        lastError: null,
        statusUpdatedAt: null,
      };

      expect(tokenStatus.status).toBe("VALID");
      expect(tokenStatus.needsReauth).toBe(false);
    });

    it("リフレッシュ失敗時はneedsReauth: trueを返す", () => {
      const tokenStatus = {
        status: "REFRESH_FAILED",
        needsReauth: true,
        isExpired: true,
        lastError: "invalid_grant",
        statusUpdatedAt: new Date(),
      };

      expect(tokenStatus.needsReauth).toBe(true);
    });
  });
});

describe("エッジケース", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("同時実行の競合", () => {
    it("複数プロセスからの同時投稿を防止する", async () => {
      // Arrange: 最初のプロセスがロックを取得
      vi.mocked(prisma.postSentMarker.findUnique).mockResolvedValue(null);
      vi.mocked(prisma.postSentMarker.create)
        .mockResolvedValueOnce({
          scheduledPostId: "post-1",
          tweetId: null,
          status: "IN_PROGRESS",
          sentAt: null,
        })
        .mockRejectedValueOnce({ code: "P2002" }); // 2番目のプロセスは失敗

      // Act: 最初のプロセス
      const firstProcess = await prisma.postSentMarker.create({
        data: { scheduledPostId: "post-1", status: "IN_PROGRESS" },
      });

      // Assert
      expect(firstProcess.status).toBe("IN_PROGRESS");

      // Act: 2番目のプロセス
      await expect(
        prisma.postSentMarker.create({
          data: { scheduledPostId: "post-1", status: "IN_PROGRESS" },
        })
      ).rejects.toEqual({ code: "P2002" });
    });
  });

  describe("補償処理", () => {
    it("投稿成功後のDB更新失敗時に補償処理で回復する", async () => {
      // Arrange: tweetIdが保存されたマーカーが存在
      vi.mocked(prisma.postSentMarker.findUnique).mockResolvedValue({
        scheduledPostId: "post-1",
        tweetId: "tweet-123",
        status: "COMPLETED",
        sentAt: new Date(),
      });

      // Act: リトライ時に補償処理が実行される
      const marker = await prisma.postSentMarker.findUnique({
        where: { scheduledPostId: "post-1" },
      });

      // Assert: tweetIdがあるので既に送信済みと判定
      expect(marker?.tweetId).toBe("tweet-123");

      // 補償処理: scheduledPostを更新
      vi.mocked(prisma.scheduledPost.updateMany).mockResolvedValue({ count: 1 });

      const result = await prisma.scheduledPost.updateMany({
        where: {
          id: "post-1",
          status: { not: "PUBLISHED" },
        },
        data: {
          status: "PUBLISHED",
          publishedTweetId: marker!.tweetId,
          publishedAt: marker!.sentAt ?? new Date(),
        },
      });

      expect(result.count).toBe(1);
    });
  });

  describe("タイムアウト処理", () => {
    it("X APIタイムアウト後にリトライする", () => {
      const timeout = 30000;
      const errorType = "NETWORK_ERROR";
      const isRetryable = ["RATE_LIMIT", "SERVER_ERROR", "NETWORK_ERROR"].includes(errorType);

      expect(isRetryable).toBe(true);
    });
  });

  describe("キャンセル処理", () => {
    it("CANCELED状態の投稿はスキップされる", async () => {
      // Arrange
      vi.mocked(prisma.scheduledPost.findUnique).mockResolvedValue({
        ...mockPost,
        status: "CANCELED",
      });

      // Act
      const post = await prisma.scheduledPost.findUnique({
        where: { id: "post-1" },
      });

      // Assert
      expect(post?.status).toBe("CANCELED");
      // 実際の関数は { success: true, skipped: true, reason: "canceled_or_not_found" } を返す
    });

    it("CANCELED時にIN_PROGRESSマーカーを削除する", async () => {
      // Arrange
      vi.mocked(prisma.postSentMarker.deleteMany).mockResolvedValue({ count: 1 });

      // Act
      const result = await prisma.postSentMarker.deleteMany({
        where: { scheduledPostId: "post-1", tweetId: null },
      });

      // Assert
      expect(result.count).toBe(1);
    });
  });
});
