import { prisma } from "@/lib/prisma";
import { NextRequest, NextResponse } from "next/server";

interface HealthCheckResult {
  status: "healthy" | "degraded" | "unhealthy";
  timestamp: string;
}

interface DetailedHealthCheckResult extends HealthCheckResult {
  version: string;
  checks: {
    database: {
      status: "up" | "down";
      latencyMs?: number;
      error?: string;
    };
    scheduledPosts: {
      pending: number;
      overdue: number;
      failedLast24h: number;
    };
  };
}

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(req: NextRequest) {
  // 詳細情報はシークレットヘッダーが必要
  const authHeader = req.headers.get("x-health-secret");
  const isAuthorized = authHeader === process.env.HEALTH_CHECK_SECRET;
  let status: "healthy" | "degraded" | "unhealthy" = "healthy";
  let dbStatus: "up" | "down" = "up";
  let dbLatency: number | undefined;
  let dbError: string | undefined;
  let pendingCount = 0;
  let overdueCount = 0;
  let failedCount = 0;

  // データベース接続チェック
  try {
    const dbStart = Date.now();
    await prisma.$queryRaw`SELECT 1`;
    dbLatency = Date.now() - dbStart;
  } catch (error) {
    dbStatus = "down";
    dbError = error instanceof Error ? error.message : "Unknown error";
    status = "unhealthy";
  }

  // スケジュール投稿の状態チェック
  if (dbStatus === "up") {
    try {
      const now = new Date();
      const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      const fiveMinutesAgo = new Date(now.getTime() - 5 * 60 * 1000);

      // 並列でカウント取得
      [pendingCount, overdueCount, failedCount] = await Promise.all([
        prisma.scheduledPost.count({
          where: { status: "SCHEDULED" },
        }),
        prisma.scheduledPost.count({
          where: {
            status: "SCHEDULED",
            plannedPublishAt: { lt: fiveMinutesAgo },
          },
        }),
        prisma.scheduledPost.count({
          where: {
            status: "FAILED",
            updatedAt: { gte: yesterday },
          },
        }),
      ]);

      // ステータス判定
      if (overdueCount > 0 || failedCount >= 10) {
        status = "degraded";
      }
    } catch (error) {
      console.error("Health check - scheduled posts error:", error);
      status = status === "unhealthy" ? "unhealthy" : "degraded";
    }
  }

  // HTTPステータスコードの決定
  const statusCode =
    status === "healthy" ? 200 :
    status === "degraded" ? 200 :
    503;

  // 基本レスポンス（公開情報のみ）
  const basicResult: HealthCheckResult = {
    status,
    timestamp: new Date().toISOString(),
  };

  // 認証済みの場合のみ詳細情報を返す
  if (isAuthorized) {
    const detailedResult: DetailedHealthCheckResult = {
      ...basicResult,
      version: process.env.npm_package_version || "0.1.0",
      checks: {
        database: {
          status: dbStatus,
          ...(dbLatency !== undefined && { latencyMs: dbLatency }),
          ...(dbError && { error: dbError }),
        },
        scheduledPosts: {
          pending: pendingCount,
          overdue: overdueCount,
          failedLast24h: failedCount,
        },
      },
    };
    return NextResponse.json(detailedResult, { status: statusCode });
  }

  return NextResponse.json(basicResult, { status: statusCode });
}
