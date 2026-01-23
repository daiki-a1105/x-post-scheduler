import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { NextRequest, NextResponse } from "next/server";

// メトリクス集計サマリーを取得
// 個別の投稿詳細を取得するより軽量
export async function GET(req: NextRequest) {
  const session = await auth();

  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const daysParam = searchParams.get("days");
  const days = Math.min(Math.max(1, parseInt(daysParam ?? "30", 10) || 30), 365);

  const sinceDate = new Date();
  sinceDate.setDate(sinceDate.getDate() - days);

  const sevenDaysAgo = new Date();
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

  // 3つのクエリを並列実行（パフォーマンス最適化）
  const [postCounts, publishedPosts, dailyPosts] = await Promise.all([
    // 投稿数の集計
    prisma.scheduledPost.groupBy({
      by: ["status"],
      where: {
        userId: session.user.id,
        createdAt: { gte: sinceDate },
      },
      _count: true,
    }),
    // 公開済み投稿の総メトリクス（最新のスナップショットのみ）
    prisma.scheduledPost.findMany({
      where: {
        userId: session.user.id,
        status: "PUBLISHED",
        publishedAt: { gte: sinceDate },
      },
      select: {
        id: true,
        metrics: {
          orderBy: { collectedAt: "desc" },
          take: 1,
          select: {
            publicMetrics: true,
          },
        },
      },
    }),
    // 日別投稿数（過去7日間）
    prisma.$queryRaw<Array<{ date: Date; count: bigint }>>`
      SELECT DATE("publishedAt") as date, COUNT(*) as count
      FROM "scheduled_posts"
      WHERE "userId" = ${session.user.id}
        AND "status" = 'PUBLISHED'
        AND "publishedAt" >= ${sevenDaysAgo}
      GROUP BY DATE("publishedAt")
      ORDER BY date DESC
    `,
  ]);

  // メトリクス合計を計算
  let totalLikes = 0;
  let totalRetweets = 0;
  let totalReplies = 0;
  let totalQuotes = 0;
  let postsWithMetrics = 0;

  for (const post of publishedPosts) {
    const metrics = post.metrics[0]?.publicMetrics as {
      like_count?: number;
      retweet_count?: number;
      reply_count?: number;
      quote_count?: number;
    } | null;

    if (metrics) {
      postsWithMetrics++;
      totalLikes += metrics.like_count ?? 0;
      totalRetweets += metrics.retweet_count ?? 0;
      totalReplies += metrics.reply_count ?? 0;
      totalQuotes += metrics.quote_count ?? 0;
    }
  }

  return NextResponse.json({
    period: {
      days,
      since: sinceDate.toISOString(),
    },
    posts: {
      total: postCounts.reduce((sum, c) => sum + c._count, 0),
      byStatus: Object.fromEntries(
        postCounts.map((c) => [c.status, c._count])
      ),
    },
    metrics: {
      postsWithMetrics,
      totals: {
        likes: totalLikes,
        retweets: totalRetweets,
        replies: totalReplies,
        quotes: totalQuotes,
        engagement: totalLikes + totalRetweets + totalReplies + totalQuotes,
      },
      averages: postsWithMetrics > 0
        ? {
            likes: Math.round(totalLikes / postsWithMetrics * 10) / 10,
            retweets: Math.round(totalRetweets / postsWithMetrics * 10) / 10,
            replies: Math.round(totalReplies / postsWithMetrics * 10) / 10,
            quotes: Math.round(totalQuotes / postsWithMetrics * 10) / 10,
          }
        : null,
    },
    dailyActivity: dailyPosts.map((d) => ({
      date: d.date.toISOString().split("T")[0],
      count: Number(d.count),
    })),
  });
}
