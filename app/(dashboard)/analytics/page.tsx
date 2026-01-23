"use client";

import { useState } from "react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { format, parseISO, isValid, differenceInHours } from "date-fns";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RefreshCw, FileText, AlertTriangle, TrendingUp, ChevronDown, ChevronUp, History } from "lucide-react";
import { JobRunHistory } from "@/components/job-run-history";
import { AnalyticsSummary } from "@/components/analytics-summary";

interface PublicMetrics {
  like_count: number;
  retweet_count: number;
  reply_count: number;
  quote_count: number;
}

interface MetricsSnapshot {
  id: string;
  collectedAt: string;
  publicMetrics: PublicMetrics | null;
}

interface Post {
  id: string;
  text: string;
  status: string;
  baseScheduledAt: string;
  plannedPublishAt: string;
  publishedAt: string | null;
  publishedTweetId: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  retryCount: number;
  metrics: MetricsSnapshot[];
}

interface ScheduledPostsResponse {
  items: Post[];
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

// 収集時点のラベルを取得
function getCollectionLabel(publishedAt: string | null, collectedAt: string): string {
  if (!publishedAt) return "不明";
  const published = parseISO(publishedAt);
  const collected = parseISO(collectedAt);
  if (!isValid(published) || !isValid(collected)) return "不明";

  const hours = differenceInHours(collected, published);
  if (hours < 2) return "1h";
  if (hours < 25) return "24h";
  if (hours < 169) return "7d";
  return `${Math.floor(hours / 24)}d`;
}

// 変化を計算
function calculateChange(current: number, previous: number | undefined): { diff: number; percent: string } | null {
  if (previous === undefined || previous === 0) return null;
  const diff = current - previous;
  const percent = ((diff / previous) * 100).toFixed(1);
  return { diff, percent };
}

type PeriodOption = 7 | 30 | 90;

export default function AnalyticsPage() {
  const [activeTab, setActiveTab] = useState<"published" | "failed">("published");
  const [expandedPosts, setExpandedPosts] = useState<Set<string>>(new Set());
  const [expandedJobHistory, setExpandedJobHistory] = useState<Set<string>>(new Set());
  const [selectedPeriod, setSelectedPeriod] = useState<PeriodOption>(30);
  const queryClient = useQueryClient();

  const toggleExpanded = (postId: string) => {
    setExpandedPosts((prev) => {
      const next = new Set(prev);
      if (next.has(postId)) {
        next.delete(postId);
      } else {
        next.add(postId);
      }
      return next;
    });
  };

  const toggleJobHistory = (postId: string) => {
    setExpandedJobHistory((prev) => {
      const next = new Set(prev);
      if (next.has(postId)) {
        next.delete(postId);
      } else {
        next.add(postId);
      }
      return next;
    });
  };

  // 公開済み投稿取得（メトリクスは頻繁に更新されないのでキャッシュを長めに）
  const { data: publishedData, isLoading: publishedLoading } = useQuery<ScheduledPostsResponse>({
    queryKey: ["posts", "PUBLISHED"],
    queryFn: async ({ signal }) => {
      const response = await fetch("/api/scheduled-posts?status=PUBLISHED&metrics=all", { signal });
      if (!response.ok) throw new Error("投稿の取得に失敗しました");
      return response.json();
    },
    staleTime: 5 * 60 * 1000,        // 5分間は再フェッチしない
    gcTime: 30 * 60 * 1000,          // 30分間キャッシュを保持
    refetchOnWindowFocus: false,     // ウィンドウフォーカスでは再取得しない
    refetchOnMount: "always",        // マウント時は常に取得（古いデータでも表示）
  });

  // 失敗投稿取得（こちらは状態変化が多いので短めに）
  const { data: failedData, isLoading: failedLoading } = useQuery<ScheduledPostsResponse>({
    queryKey: ["posts", "FAILED"],
    queryFn: async ({ signal }) => {
      const response = await fetch("/api/scheduled-posts?status=FAILED", { signal });
      if (!response.ok) throw new Error("投稿の取得に失敗しました");
      return response.json();
    },
    staleTime: 1 * 60 * 1000,        // 1分間は再フェッチしない
    gcTime: 10 * 60 * 1000,          // 10分間キャッシュを保持
    refetchOnWindowFocus: true,      // ウィンドウフォーカスで再取得
  });

  // 再試行ミューテーション
  const retryMutation = useMutation({
    mutationFn: async (postId: string) => {
      const response = await fetch(`/api/scheduled-posts/${postId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "retry" }),
      });
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || "再試行に失敗しました");
      }
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["posts"] });
    },
  });

  // 下書き戻しミューテーション
  const revertMutation = useMutation({
    mutationFn: async (postId: string) => {
      const response = await fetch(`/api/scheduled-posts/${postId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "revert_to_draft" }),
      });
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || "下書き戻しに失敗しました");
      }
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["posts"] });
      queryClient.invalidateQueries({ queryKey: ["drafts"] });
    },
  });

  const publishedPosts = publishedData?.items ?? [];
  const failedPosts = failedData?.items ?? [];
  const isLoading = publishedLoading || failedLoading;

  if (isLoading) {
    return <div className="p-6">読み込み中...</div>;
  }

  return (
    <div className="p-6">
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold">分析</h1>
        {/* 期間セレクター */}
        <div className="flex gap-2">
          {([7, 30, 90] as PeriodOption[]).map((period) => (
            <Button
              key={period}
              size="sm"
              variant={selectedPeriod === period ? "default" : "outline"}
              onClick={() => setSelectedPeriod(period)}
            >
              {period}日
            </Button>
          ))}
        </div>
      </div>

      {/* サマリーセクション */}
      <div className="mb-8">
        <AnalyticsSummary days={selectedPeriod} />
      </div>

      {/* タブ切り替え */}
      <div className="flex gap-2 mb-6">
        <Button
          variant={activeTab === "published" ? "default" : "outline"}
          onClick={() => setActiveTab("published")}
          className="flex items-center gap-2"
        >
          公開済み
          {publishedPosts.length > 0 && (
            <span className="bg-green-100 text-green-800 px-2 py-0.5 rounded-full text-xs">
              {publishedPosts.length}
            </span>
          )}
        </Button>
        <Button
          variant={activeTab === "failed" ? "default" : "outline"}
          onClick={() => setActiveTab("failed")}
          className="flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4" />
          失敗
          {failedPosts.length > 0 && (
            <span className="bg-red-100 text-red-800 px-2 py-0.5 rounded-full text-xs">
              {failedPosts.length}
            </span>
          )}
        </Button>
      </div>

      {/* 公開済み投稿 */}
      {activeTab === "published" && (
        <>
          {publishedPosts.length === 0 ? (
            <Card className="p-8 text-center text-gray-500">
              <p>まだ公開済みの投稿がありません</p>
              <p className="text-sm mt-2">
                予約投稿が公開されると、ここにメトリクスが表示されます
              </p>
            </Card>
          ) : (
            <div className="space-y-4">
              {publishedPosts.map((post) => {
                const latestMetrics = post.metrics[post.metrics.length - 1]?.publicMetrics;
                const isExpanded = expandedPosts.has(post.id);
                const hasMultipleSnapshots = post.metrics.length > 1;

                return (
                  <Card key={post.id} className="p-4">
                    <div className="flex justify-between items-start mb-2">
                      <p className="text-gray-800 line-clamp-2">{post.text}</p>
                      <Badge variant="success">公開済み</Badge>
                    </div>

                    <p className="text-sm text-gray-500">
                      公開日時: {safeFormatDate(post.publishedAt, "yyyy/MM/dd HH:mm")}
                    </p>

                    {/* 最新メトリクス */}
                    {latestMetrics && (
                      <div className="flex gap-4 mt-3 text-sm text-gray-600">
                        <span>❤️ {formatNumber(latestMetrics.like_count)}</span>
                        <span>🔁 {formatNumber(latestMetrics.retweet_count)}</span>
                        <span>💬 {formatNumber(latestMetrics.reply_count)}</span>
                        <span>📊 {formatNumber(latestMetrics.quote_count)}</span>
                      </div>
                    )}

                    {/* メトリクス履歴（展開時） */}
                    {hasMultipleSnapshots && (
                      <div className="mt-3">
                        <button
                          onClick={() => toggleExpanded(post.id)}
                          className="flex items-center gap-1 text-sm text-blue-500 hover:underline"
                        >
                          <TrendingUp className="w-4 h-4" />
                          メトリクス履歴 ({post.metrics.length}件)
                          {isExpanded ? (
                            <ChevronUp className="w-4 h-4" />
                          ) : (
                            <ChevronDown className="w-4 h-4" />
                          )}
                        </button>

                        {isExpanded && (
                          <div className="mt-2 overflow-x-auto">
                            <table className="w-full text-xs border-collapse">
                              <thead>
                                <tr className="bg-gray-100">
                                  <th className="p-2 text-left">時点</th>
                                  <th className="p-2 text-right">❤️ いいね</th>
                                  <th className="p-2 text-right">🔁 RT</th>
                                  <th className="p-2 text-right">💬 返信</th>
                                  <th className="p-2 text-right">📊 引用</th>
                                </tr>
                              </thead>
                              <tbody>
                                {post.metrics.map((snapshot, index) => {
                                  const m = snapshot.publicMetrics;
                                  const prev = index > 0 ? post.metrics[index - 1].publicMetrics : undefined;
                                  const label = getCollectionLabel(post.publishedAt, snapshot.collectedAt);

                                  return (
                                    <tr key={snapshot.id} className="border-t">
                                      <td className="p-2">
                                        <span className="font-medium">{label}</span>
                                        <span className="text-gray-400 ml-2">
                                          {safeFormatDate(snapshot.collectedAt, "M/d HH:mm")}
                                        </span>
                                      </td>
                                      <td className="p-2 text-right">
                                        {formatNumber(m?.like_count)}
                                        {prev && m && (
                                          <ChangeIndicator
                                            change={calculateChange(m.like_count, prev.like_count)}
                                          />
                                        )}
                                      </td>
                                      <td className="p-2 text-right">
                                        {formatNumber(m?.retweet_count)}
                                        {prev && m && (
                                          <ChangeIndicator
                                            change={calculateChange(m.retweet_count, prev.retweet_count)}
                                          />
                                        )}
                                      </td>
                                      <td className="p-2 text-right">
                                        {formatNumber(m?.reply_count)}
                                        {prev && m && (
                                          <ChangeIndicator
                                            change={calculateChange(m.reply_count, prev.reply_count)}
                                          />
                                        )}
                                      </td>
                                      <td className="p-2 text-right">
                                        {formatNumber(m?.quote_count)}
                                        {prev && m && (
                                          <ChangeIndicator
                                            change={calculateChange(m.quote_count, prev.quote_count)}
                                          />
                                        )}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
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
        </>
      )}

      {/* 失敗投稿 */}
      {activeTab === "failed" && (
        <>
          {failedPosts.length === 0 ? (
            <Card className="p-8 text-center text-gray-500">
              <p>失敗した投稿はありません</p>
            </Card>
          ) : (
            <div className="space-y-4">
              {failedPosts.map((post) => {
                const isJobHistoryExpanded = expandedJobHistory.has(post.id);

                return (
                  <Card key={post.id} className="p-4 border-red-200 bg-red-50">
                    <div className="flex justify-between items-start mb-2">
                      <p className="text-gray-800 line-clamp-2">{post.text}</p>
                      <Badge variant="destructive">失敗</Badge>
                    </div>

                    <p className="text-sm text-gray-500">
                      予約日時: {safeFormatDate(post.plannedPublishAt, "yyyy/MM/dd HH:mm")}
                    </p>

                    {post.lastErrorMessage && (
                      <div className="mt-2 p-2 bg-red-100 rounded text-sm text-red-700">
                        <strong>エラー:</strong> {post.lastErrorMessage}
                        {post.lastErrorCode && (
                          <span className="ml-2 text-red-500">({post.lastErrorCode})</span>
                        )}
                      </div>
                    )}

                    {post.retryCount > 0 && (
                      <p className="text-xs text-gray-500 mt-1">
                        リトライ回数: {post.retryCount}
                      </p>
                    )}

                    {/* ジョブ実行履歴 */}
                    <div className="mt-3">
                      <button
                        onClick={() => toggleJobHistory(post.id)}
                        className="flex items-center gap-1 text-sm text-blue-600 hover:underline"
                      >
                        <History className="w-4 h-4" />
                        ジョブ実行履歴
                        {isJobHistoryExpanded ? (
                          <ChevronUp className="w-4 h-4" />
                        ) : (
                          <ChevronDown className="w-4 h-4" />
                        )}
                      </button>

                      {isJobHistoryExpanded && (
                        <div className="mt-2 p-3 bg-white rounded-lg border">
                          <JobRunHistory postId={post.id} />
                        </div>
                      )}
                    </div>

                    <div className="flex gap-2 mt-4">
                      <Button
                        size="sm"
                        onClick={() => retryMutation.mutate(post.id)}
                        disabled={retryMutation.isPending}
                        className="flex items-center gap-1"
                      >
                        <RefreshCw className={`w-4 h-4 ${retryMutation.isPending ? "animate-spin" : ""}`} />
                        再試行
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => revertMutation.mutate(post.id)}
                        disabled={revertMutation.isPending}
                        className="flex items-center gap-1"
                      >
                        <FileText className="w-4 h-4" />
                        下書きに戻す
                      </Button>
                    </div>

                    {(retryMutation.isError || revertMutation.isError) && (
                      <p className="text-sm text-red-600 mt-2">
                        {retryMutation.error?.message || revertMutation.error?.message}
                      </p>
                    )}
                  </Card>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// 変化インジケーターコンポーネント
function ChangeIndicator({ change }: { change: { diff: number; percent: string } | null }) {
  if (!change || change.diff === 0) return null;

  const isPositive = change.diff > 0;
  return (
    <span className={`ml-1 text-xs ${isPositive ? "text-green-600" : "text-red-600"}`}>
      {isPositive ? "+" : ""}{change.diff}
    </span>
  );
}
