"use client";

import { useQuery } from "@tanstack/react-query";
import { format, parseISO, isValid } from "date-fns";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

interface PublicMetrics {
  like_count: number;
  retweet_count: number;
  reply_count: number;
  quote_count: number;
}

interface MetricsSnapshot {
  publicMetrics: PublicMetrics | null;
}

interface PublishedPost {
  id: string;
  text: string;
  publishedAt: string | null;
  publishedTweetId: string | null;
  metrics: MetricsSnapshot[];
}

interface ScheduledPostsResponse {
  items: PublishedPost[];
  nextCursor: string | null;
  hasNextPage: boolean;
}

// 安全な日付フォーマット
function safeFormatDate(dateStr: string | null, formatStr: string, fallback = "-"): string {
  if (!dateStr) return fallback;
  const date = parseISO(dateStr);
  return isValid(date) ? format(date, formatStr) : fallback;
}

// 数値フォーマット（桁区切り）
function formatNumber(num: number | undefined | null): string {
  if (num == null) return "0";
  return new Intl.NumberFormat("ja-JP").format(num);
}

export default function AnalyticsPage() {
  const { data, isLoading, error } = useQuery<ScheduledPostsResponse>({
    queryKey: ["publishedPosts"],
    queryFn: async ({ signal }) => {
      const response = await fetch("/api/scheduled-posts?status=PUBLISHED", { signal });
      if (!response.ok) throw new Error("投稿の取得に失敗しました");
      return response.json();
    },
  });

  const posts = data?.items ?? [];

  if (isLoading) {
    return <div className="p-6">読み込み中...</div>;
  }

  if (error) {
    return (
      <div className="p-6 text-red-500">
        エラー: {error instanceof Error ? error.message : "エラーが発生しました"}
      </div>
    );
  }

  return (
    <div className="p-6">
      <h1 className="text-2xl font-bold mb-6">分析</h1>

      {posts.length === 0 ? (
        <Card className="p-8 text-center text-gray-500">
          <p>まだ公開済みの投稿がありません</p>
          <p className="text-sm mt-2">
            予約投稿が公開されると、ここにメトリクスが表示されます
          </p>
        </Card>
      ) : (
        <div className="space-y-4">
          {posts.map((post) => {
            const metrics = post.metrics?.[0]?.publicMetrics;

            return (
              <Card key={post.id} className="p-4">
                <div className="flex justify-between items-start mb-2">
                  <p className="text-gray-800 line-clamp-2">{post.text}</p>
                  <Badge variant="success">公開済み</Badge>
                </div>

                <p className="text-sm text-gray-500">
                  公開日時: {safeFormatDate(post.publishedAt, "yyyy/MM/dd HH:mm")}
                </p>

                {metrics && (
                  <div className="flex gap-4 mt-3 text-sm text-gray-600">
                    <span>❤️ {formatNumber(metrics.like_count)}</span>
                    <span>🔁 {formatNumber(metrics.retweet_count)}</span>
                    <span>💬 {formatNumber(metrics.reply_count)}</span>
                    <span>📊 {formatNumber(metrics.quote_count)}</span>
                  </div>
                )}

                {post.publishedTweetId ? (
                  <a
                    href={`https://x.com/i/web/status/${encodeURIComponent(post.publishedTweetId)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs text-blue-500 mt-2 inline-block hover:underline"
                  >
                    Xで見る →
                  </a>
                ) : (
                  <span className="text-xs text-gray-400 mt-2 inline-block">
                    リンクなし
                  </span>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
