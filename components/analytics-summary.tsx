"use client";

import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import {
  Heart,
  Repeat2,
  MessageCircle,
  Quote,
  TrendingUp,
  FileText,
  CheckCircle,
  XCircle,
} from "lucide-react";

interface AnalyticsSummary {
  period: {
    days: number;
    since: string;
  };
  posts: {
    total: number;
    byStatus: Record<string, number>;
  };
  metrics: {
    postsWithMetrics: number;
    totals: {
      likes: number;
      retweets: number;
      replies: number;
      quotes: number;
      engagement: number;
    };
    averages: {
      likes: number;
      retweets: number;
      replies: number;
      quotes: number;
    } | null;
  };
  dailyActivity: Array<{
    date: string;
    count: number;
  }>;
}

interface SummaryCardProps {
  title: string;
  value: string | number;
  subValue?: string;
  icon: React.ReactNode;
  color: string;
}

function SummaryCard({ title, value, subValue, icon, color }: SummaryCardProps) {
  return (
    <Card className="p-4">
      <div className="flex items-center gap-3">
        <div className={`p-2 rounded-lg ${color}`}>{icon}</div>
        <div>
          <p className="text-sm text-gray-500">{title}</p>
          <p className="text-2xl font-bold">{value.toLocaleString()}</p>
          {subValue && <p className="text-xs text-gray-400">{subValue}</p>}
        </div>
      </div>
    </Card>
  );
}

interface AnalyticsSummaryProps {
  days?: number;
}

export function AnalyticsSummary({ days = 30 }: AnalyticsSummaryProps) {
  const { data, isLoading, error } = useQuery<AnalyticsSummary>({
    queryKey: ["analytics-summary", days],
    queryFn: async ({ signal }) => {
      const response = await fetch(`/api/analytics/summary?days=${days}`, {
        signal,
      });
      if (!response.ok) throw new Error("サマリーの取得に失敗しました");
      return response.json();
    },
    staleTime: 5 * 60 * 1000,
  });

  if (isLoading) {
    return (
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 animate-pulse">
        {[...Array(4)].map((_, i) => (
          <Card key={i} className="p-4 h-24 bg-gray-100" />
        ))}
      </div>
    );
  }

  if (error || !data) {
    return (
      <Card className="p-4 text-red-600 text-sm">
        サマリーの取得に失敗しました
      </Card>
    );
  }

  const { posts, metrics, dailyActivity } = data;
  const averages = metrics.averages;

  // 過去7日間のデータを補完（データがない日は0で埋める）
  const last7Days = getLast7Days();
  const chartData = last7Days.map((date) => {
    const found = dailyActivity.find((d) => d.date === date);
    return {
      date: formatChartDate(date),
      count: found?.count ?? 0,
    };
  });

  return (
    <div className="space-y-6">
      {/* メトリクスサマリーカード */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <SummaryCard
          title="総エンゲージメント"
          value={metrics.totals.engagement}
          subValue={`${metrics.postsWithMetrics}件の投稿`}
          icon={<TrendingUp className="w-5 h-5 text-white" />}
          color="bg-blue-500"
        />
        <SummaryCard
          title="いいね"
          value={metrics.totals.likes}
          subValue={averages ? `平均 ${averages.likes}` : undefined}
          icon={<Heart className="w-5 h-5 text-white" />}
          color="bg-pink-500"
        />
        <SummaryCard
          title="リポスト"
          value={metrics.totals.retweets}
          subValue={averages ? `平均 ${averages.retweets}` : undefined}
          icon={<Repeat2 className="w-5 h-5 text-white" />}
          color="bg-green-500"
        />
        <SummaryCard
          title="返信"
          value={metrics.totals.replies}
          subValue={averages ? `平均 ${averages.replies}` : undefined}
          icon={<MessageCircle className="w-5 h-5 text-white" />}
          color="bg-purple-500"
        />
      </div>

      {/* 投稿数サマリー */}
      <div className="grid grid-cols-3 md:grid-cols-4 gap-4">
        <SummaryCard
          title="総投稿数"
          value={posts.total}
          icon={<FileText className="w-5 h-5 text-white" />}
          color="bg-gray-500"
        />
        <SummaryCard
          title="公開済み"
          value={posts.byStatus.PUBLISHED ?? 0}
          icon={<CheckCircle className="w-5 h-5 text-white" />}
          color="bg-green-600"
        />
        <SummaryCard
          title="失敗"
          value={posts.byStatus.FAILED ?? 0}
          icon={<XCircle className="w-5 h-5 text-white" />}
          color="bg-red-500"
        />
        <SummaryCard
          title="引用"
          value={metrics.totals.quotes}
          subValue={averages ? `平均 ${averages.quotes}` : undefined}
          icon={<Quote className="w-5 h-5 text-white" />}
          color="bg-orange-500"
        />
      </div>

      {/* 日別投稿チャート */}
      <Card className="p-4">
        <h3 className="text-sm font-medium text-gray-700 mb-4">
          過去7日間の投稿数
        </h3>
        <div className="h-48">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData}>
              <XAxis
                dataKey="date"
                tick={{ fontSize: 12 }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fontSize: 12 }}
                axisLine={false}
                tickLine={false}
                width={30}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: "#fff",
                  border: "1px solid #e5e7eb",
                  borderRadius: "8px",
                  fontSize: "12px",
                }}
                formatter={(value) => [`${value}件`, "投稿数"]}
              />
              <Bar
                dataKey="count"
                fill="#3b82f6"
                radius={[4, 4, 0, 0]}
                maxBarSize={40}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Card>
    </div>
  );
}

// 過去7日間の日付リストを取得
function getLast7Days(): string[] {
  const dates: string[] = [];
  for (let i = 6; i >= 0; i--) {
    const date = new Date();
    date.setDate(date.getDate() - i);
    dates.push(date.toISOString().split("T")[0]);
  }
  return dates;
}

// チャート用の日付フォーマット
function formatChartDate(dateStr: string): string {
  const date = new Date(dateStr);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}
