import { describe, it, expect, vi, beforeEach } from "vitest";
import { GET } from "@/app/api/health/route";
import { prisma } from "@/lib/prisma";

// Note: prisma is mocked in setup.ts

describe("GET /api/health", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should return healthy status when database is up", async () => {
    // Mock database query
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ "?column?": 1 }]);

    // Mock scheduled posts counts
    vi.mocked(prisma.scheduledPost.count)
      .mockResolvedValueOnce(5) // pending
      .mockResolvedValueOnce(0) // overdue
      .mockResolvedValueOnce(0); // failed

    const response = await GET();
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.status).toBe("healthy");
    expect(data.checks.database.status).toBe("up");
    expect(data.checks.database.latencyMs).toBeDefined();
    expect(data.checks.scheduledPosts.pending).toBe(5);
    expect(data.checks.scheduledPosts.overdue).toBe(0);
    expect(data.checks.scheduledPosts.failedLast24h).toBe(0);
  });

  it("should return degraded status when there are overdue posts", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ "?column?": 1 }]);
    vi.mocked(prisma.scheduledPost.count)
      .mockResolvedValueOnce(3) // pending
      .mockResolvedValueOnce(2) // overdue
      .mockResolvedValueOnce(1); // failed

    const response = await GET();
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.status).toBe("degraded");
    expect(data.checks.scheduledPosts.overdue).toBe(2);
  });

  it("should return degraded status when there are many failed posts", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ "?column?": 1 }]);
    vi.mocked(prisma.scheduledPost.count)
      .mockResolvedValueOnce(0) // pending
      .mockResolvedValueOnce(0) // overdue
      .mockResolvedValueOnce(15); // failed (>= 10)

    const response = await GET();
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.status).toBe("degraded");
    expect(data.checks.scheduledPosts.failedLast24h).toBe(15);
  });

  it("should return unhealthy status when database is down", async () => {
    vi.mocked(prisma.$queryRaw).mockRejectedValueOnce(new Error("Connection refused"));

    const response = await GET();
    const data = await response.json();

    expect(response.status).toBe(503);
    expect(data.status).toBe("unhealthy");
    expect(data.checks.database.status).toBe("down");
    expect(data.checks.database.error).toBe("Connection refused");
  });

  it("should include timestamp and version", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ "?column?": 1 }]);
    vi.mocked(prisma.scheduledPost.count)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0);

    const response = await GET();
    const data = await response.json();

    expect(data.timestamp).toBeDefined();
    expect(new Date(data.timestamp)).toBeInstanceOf(Date);
    expect(data.version).toBeDefined();
  });
});
