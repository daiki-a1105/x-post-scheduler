// globals: true のため vitest からのインポート不要
import { GET, POST } from "@/app/api/scheduled-posts/route";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { inngest } from "@/lib/inngest/client";
import { NextRequest } from "next/server";

describe("GET /api/scheduled-posts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("未認証の場合は401を返す", async () => {
    vi.mocked(auth).mockResolvedValue(null);

    const req = new NextRequest("http://localhost/api/scheduled-posts");
    const res = await GET(req);

    expect(res.status).toBe(401);
  });

  it("認証済みの場合は予約投稿一覧を返す", async () => {
    const mockPosts = [
      {
        id: "post-1",
        text: "テスト投稿",
        status: "SCHEDULED",
        baseScheduledAt: new Date(),
        plannedPublishAt: new Date(),
        publishedAt: null,
        publishedTweetId: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        retryCount: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
        metrics: [],
      },
    ];

    vi.mocked(auth).mockResolvedValue({
      user: { id: "user-1", name: "Test User" },
      expires: new Date().toISOString(),
    });
    vi.mocked(prisma.scheduledPost.findMany).mockResolvedValue(mockPosts);

    const req = new NextRequest("http://localhost/api/scheduled-posts");
    const res = await GET(req);

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.items).toHaveLength(1);
    expect(json.items[0].status).toBe("SCHEDULED");
  });

  it("statusフィルタが正しく動作する", async () => {
    vi.mocked(auth).mockResolvedValue({
      user: { id: "user-1", name: "Test User" },
      expires: new Date().toISOString(),
    });
    vi.mocked(prisma.scheduledPost.findMany).mockResolvedValue([]);

    const req = new NextRequest("http://localhost/api/scheduled-posts?status=PUBLISHED");
    await GET(req);

    expect(prisma.scheduledPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: "user-1",
          status: "PUBLISHED",
        }),
      })
    );
  });
});

describe("POST /api/scheduled-posts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("未認証の場合は401を返す", async () => {
    vi.mocked(auth).mockResolvedValue(null);

    const req = new Request("http://localhost/api/scheduled-posts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ draftId: "draft-1", baseScheduledAt: new Date().toISOString() }),
    });
    const res = await POST(req);

    expect(res.status).toBe(401);
  });

  it("同意がない場合は403を返す", async () => {
    vi.mocked(auth).mockResolvedValue({
      user: { id: "user-1", name: "Test User" },
      expires: new Date().toISOString(),
    });
    vi.mocked(prisma.userConsent.findUnique).mockResolvedValue(null);

    const futureDate = new Date(Date.now() + 1000 * 60 * 60).toISOString();
    const req = new Request("http://localhost/api/scheduled-posts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ draftId: "draft-1", baseScheduledAt: futureDate }),
    });
    const res = await POST(req);

    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.error).toBe("Scheduling consent required");
  });

  it("過去の日時は400エラーを返す", async () => {
    vi.mocked(auth).mockResolvedValue({
      user: { id: "user-1", name: "Test User" },
      expires: new Date().toISOString(),
    });
    vi.mocked(prisma.userConsent.findUnique).mockResolvedValue({
      userId: "user-1",
      consentScheduling: true,
      consentAnalytics: true,
      consentedAt: new Date(),
    });

    const pastDate = new Date(Date.now() - 1000 * 60 * 60).toISOString();
    const req = new Request("http://localhost/api/scheduled-posts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ draftId: "clxxxxxxxxxxxxxxxxxxxx", baseScheduledAt: pastDate }),
    });
    const res = await POST(req);

    expect(res.status).toBe(400);
  });

  it("有効なリクエストで予約投稿を作成する", async () => {
    const futureDate = new Date(Date.now() + 1000 * 60 * 60);
    const mockDraft = {
      id: "clxxxxxxxxxxxxxxxxxxxx",
      text: "テスト投稿",
      status: "DRAFT",
      userId: "user-1",
    };
    const mockPost = {
      id: "post-1",
      userId: "user-1",
      text: "テスト投稿",
      status: "SCHEDULED",
      baseScheduledAt: futureDate,
      plannedPublishAt: futureDate,
      publishedAt: null,
      publishedTweetId: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      retryCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    vi.mocked(auth).mockResolvedValue({
      user: { id: "user-1", name: "Test User" },
      expires: new Date().toISOString(),
    });
    vi.mocked(prisma.userConsent.findUnique).mockResolvedValue({
      userId: "user-1",
      consentScheduling: true,
      consentAnalytics: true,
      consentedAt: new Date(),
    });
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => {
      if (typeof callback === "function") {
        const tx = {
          draft: {
            findUnique: vi.fn().mockResolvedValue(mockDraft),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
          scheduledPost: {
            create: vi.fn().mockResolvedValue(mockPost),
          },
        };
        return callback(tx as unknown as Parameters<typeof callback>[0]);
      }
      return { post: mockPost };
    });
    vi.mocked(inngest.send).mockResolvedValue({ ids: ["event-1"] });

    const req = new Request("http://localhost/api/scheduled-posts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        draftId: "clxxxxxxxxxxxxxxxxxxxx",
        baseScheduledAt: futureDate.toISOString(),
      }),
    });
    const res = await POST(req);

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe("SCHEDULED");
  });
});
