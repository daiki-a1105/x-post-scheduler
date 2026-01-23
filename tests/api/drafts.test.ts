// globals: true のため vitest からのインポート不要
import { GET, POST } from "@/app/api/drafts/route";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { NextRequest } from "next/server";

describe("GET /api/drafts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("未認証の場合は401を返す", async () => {
    vi.mocked(auth).mockResolvedValue(null);

    const req = new NextRequest("http://localhost/api/drafts");
    const res = await GET(req);

    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json.error).toBe("Unauthorized");
  });

  it("認証済みの場合は下書き一覧を返す", async () => {
    const mockDrafts = [
      { id: "1", text: "テスト1", status: "DRAFT", createdAt: new Date(), updatedAt: new Date() },
      { id: "2", text: "テスト2", status: "DRAFT", createdAt: new Date(), updatedAt: new Date() },
    ];

    vi.mocked(auth).mockResolvedValue({
      user: { id: "user-1", name: "Test User" },
      expires: new Date().toISOString(),
    });
    vi.mocked(prisma.draft.findMany).mockResolvedValue(mockDrafts);

    const req = new NextRequest("http://localhost/api/drafts");
    const res = await GET(req);

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.items).toHaveLength(2);
    expect(json.hasNextPage).toBe(false);
  });

  it("ページネーションが正しく動作する", async () => {
    const fixedDate = new Date("2024-01-01T00:00:00.000Z");
    const mockDrafts = Array.from({ length: 51 }, (_, i) => ({
      id: `draft-${i}`,
      text: `テスト${i}`,
      status: "DRAFT",
      createdAt: fixedDate,
      updatedAt: fixedDate,
    }));

    vi.mocked(auth).mockResolvedValue({
      user: { id: "user-1", name: "Test User" },
      expires: new Date().toISOString(),
    });
    vi.mocked(prisma.draft.findMany).mockResolvedValue(mockDrafts);

    const req = new NextRequest("http://localhost/api/drafts?limit=50");
    const res = await GET(req);

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.items).toHaveLength(50);
    expect(json.hasNextPage).toBe(true);
    expect(json.nextCursor).toBe(`${fixedDate.toISOString()}_draft-49`);
  });
});

describe("POST /api/drafts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("未認証の場合は401を返す", async () => {
    vi.mocked(auth).mockResolvedValue(null);

    const req = new Request("http://localhost/api/drafts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "テスト" }),
    });
    const res = await POST(req);

    expect(res.status).toBe(401);
  });

  it("空のテキストは400エラーを返す", async () => {
    vi.mocked(auth).mockResolvedValue({
      user: { id: "user-1", name: "Test User" },
      expires: new Date().toISOString(),
    });

    const req = new Request("http://localhost/api/drafts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "" }),
    });
    const res = await POST(req);

    expect(res.status).toBe(400);
  });

  it("280文字を超えるテキストは400エラーを返す", async () => {
    vi.mocked(auth).mockResolvedValue({
      user: { id: "user-1", name: "Test User" },
      expires: new Date().toISOString(),
    });

    const req = new Request("http://localhost/api/drafts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "a".repeat(281) }),
    });
    const res = await POST(req);

    expect(res.status).toBe(400);
  });

  it("有効なテキストで下書きを作成する", async () => {
    const mockDraft = {
      id: "draft-1",
      userId: "user-1",
      text: "テスト投稿",
      status: "DRAFT",
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    vi.mocked(auth).mockResolvedValue({
      user: { id: "user-1", name: "Test User" },
      expires: new Date().toISOString(),
    });
    vi.mocked(prisma.draft.create).mockResolvedValue(mockDraft);

    const req = new Request("http://localhost/api/drafts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "テスト投稿" }),
    });
    const res = await POST(req);

    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.id).toBe("draft-1");
    expect(json.text).toBe("テスト投稿");
  });

  it("不正なJSONは400エラーを返す", async () => {
    vi.mocked(auth).mockResolvedValue({
      user: { id: "user-1", name: "Test User" },
      expires: new Date().toISOString(),
    });

    const req = new Request("http://localhost/api/drafts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "invalid json",
    });
    const res = await POST(req);

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toBe("Invalid JSON");
  });
});
