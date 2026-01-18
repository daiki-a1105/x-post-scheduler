import { prisma } from "@/lib/prisma";
import { NextResponse } from "next/server";

interface HealthCheckResult {
  status: "healthy" | "degraded" | "unhealthy";
  timestamp: string;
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

export async function GET() {
  const startTime = Date.now();
  const result: HealthCheckResult = {
    status: "healthy",
    timestamp: new Date().toISOString(),
    version: process.env.npm_package_version || "0.1.0",
    checks: {
      database: { status: "up" },
      scheduledPosts: {
        pending: 0,
        overdue: 0,
        failedLast24h: 0,
      },
    },
  };

  // データベース接続チェック
  try {
    const dbStart = Date.now();
    await prisma.$queryRaw`SELECT 1`;
    result.checks.database.latencyMs = Date.now() - dbStart;
  } catch (error) {
    result.checks.database.status = "down";
    result.checks.database.error = error instanceof Error ? error.message : "Unknown error";
    result.status = "unhealthy";
  }

  // スケジュール投稿の状態チェック
  if (result.checks.database.status === "up") {
    try {
      const now = new Date();
      const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);

      // 未処理の予約投稿数
      const pendingCount = await prisma.scheduledPost.count({
        where: { status: "SCHEDULED" },
      });

      // 予定時刻を5分以上超過した投稿数
      const fiveMinutesAgo = new Date(now.getTime() - 5 * 60 * 1000);
      const overdueCount = await prisma.scheduledPost.count({
        where: {
          status: "SCHEDULED",
          plannedPublishAt: { lt: fiveMinutesAgo },
        },
      });

      // 過去24時間の失敗投稿数
      const failedCount = await prisma.scheduledPost.count({
        where: {
          status: "FAILED",
          updatedAt: { gte: yesterday },
        },
      });

      result.checks.scheduledPosts = {
        pending: pendingCount,
        overdue: overdueCount,
        failedLast24h: failedCount,
      };

      // ステータス判定
      if (overdueCount > 0 || failedCount >= 10) {
        result.status = "degraded";
      }
    } catch (error) {
      console.error("Health check - scheduled posts error:", error);
      // データベースが動いているならdegradedにする
      result.status = result.status === "unhealthy" ? "unhealthy" : "degraded";
    }
  }

  // HTTPステータスコードの決定
  const statusCode =
    result.status === "healthy" ? 200 :
    result.status === "degraded" ? 200 :
    503;

  return NextResponse.json(result, { status: statusCode });
}
