"use client";

import { Suspense, useState, useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import {
  format,
  parse,
  eachDayOfInterval,
  startOfWeek,
  endOfWeek,
  addWeeks,
  subWeeks,
  isSameDay,
  isValid,
  parseISO,
} from "date-fns";
import { ja } from "date-fns/locale";
import { fromZonedTime } from "date-fns-tz";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ChevronLeft, ChevronRight, X, Edit2 } from "lucide-react";

interface ScheduledPost {
  id: string;
  text: string;
  baseScheduledAt: string;
  status: string;
}

interface ScheduledPostsResponse {
  items: ScheduledPost[];
  nextCursor: string | null;
  hasNextPage: boolean;
}

interface Draft {
  id: string;
  text: string;
}

interface DraftsResponse {
  items: Draft[];
  nextCursor: string | null;
  hasNextPage: boolean;
}

// 安全な日付パース（無効な場合はnullを返す）
function safeParseDate(dateStr: string): Date | null {
  if (!dateStr) return null;
  const date = parseISO(dateStr);
  return isValid(date) ? date : null;
}

// 安全なフォーマット（無効な場合はフォールバック文字列）
function safeFormat(date: Date | null, formatStr: string, fallback = "-"): string {
  if (!date || !isValid(date)) return fallback;
  return format(date, formatStr, { locale: ja });
}

type StatusFilter = "ALL" | "SCHEDULED" | "PUBLISHED" | "FAILED";

function CalendarContent() {
  const searchParams = useSearchParams();
  const preselectedDraftId = searchParams.get("draftId");

  const [weekStart, setWeekStart] = useState<Date>(() => startOfWeek(new Date(), { locale: ja }));
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [selectedTime, setSelectedTime] = useState("09:00");
  const [selectedDraftId, setSelectedDraftId] = useState<string | null>(
    preselectedDraftId
  );
  const [isScheduling, setIsScheduling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // フィルタ用
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [jumpToDate, setJumpToDate] = useState("");

  // 編集モード用
  const [editingPost, setEditingPost] = useState<ScheduledPost | null>(null);
  const [editTime, setEditTime] = useState("");
  const [editDate, setEditDate] = useState("");
  const [editText, setEditText] = useState("");

  const queryClient = useQueryClient();
  const userTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  const {
    data: scheduledPostsData,
    isLoading: isLoadingPosts,
    error: postsError,
  } = useQuery<ScheduledPostsResponse>({
    queryKey: ["scheduledPosts"],
    queryFn: async ({ signal }) => {
      const response = await fetch("/api/scheduled-posts", { signal });
      if (!response.ok) throw new Error("予約投稿の取得に失敗しました");
      return response.json();
    },
  });

  const {
    data: draftsData,
    isLoading: isLoadingDrafts,
    error: draftsError,
  } = useQuery<DraftsResponse>({
    queryKey: ["drafts"],
    queryFn: async ({ signal }) => {
      const response = await fetch("/api/drafts", { signal });
      if (!response.ok) throw new Error("下書きの取得に失敗しました");
      return response.json();
    },
  });

  // キャンセルミューテーション
  const cancelMutation = useMutation({
    mutationFn: async (postId: string) => {
      const response = await fetch(`/api/scheduled-posts/${postId}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || "キャンセルに失敗しました");
      }
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["scheduledPosts"] });
      queryClient.invalidateQueries({ queryKey: ["drafts"] });
    },
  });

  // 再スケジュールミューテーション（時刻変更・テキスト編集）
  const rescheduleMutation = useMutation({
    mutationFn: async ({
      postId,
      scheduledAt,
      text,
    }: {
      postId: string;
      scheduledAt?: string;
      text?: string;
    }) => {
      const response = await fetch(`/api/scheduled-posts/${postId}/reschedule`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(scheduledAt && { scheduledAt }),
          ...(text && { text }),
        }),
      });
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || "更新に失敗しました");
      }
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["scheduledPosts"] });
      setEditingPost(null);
    },
  });

  const scheduledPosts = scheduledPostsData?.items ?? [];
  const drafts = draftsData?.items ?? [];

  // weekStartを基準に週を計算
  const weekDays = useMemo(
    () =>
      eachDayOfInterval({
        start: weekStart,
        end: endOfWeek(weekStart, { locale: ja }),
      }),
    [weekStart]
  );

  // 日付ごとに予約投稿をグルーピング（パフォーマンス改善）
  const postsByDay = useMemo(() => {
    const map = new Map<string, ScheduledPost[]>();
    const filteredPosts = statusFilter === "ALL"
      ? scheduledPosts
      : scheduledPosts.filter((p) => p.status === statusFilter);

    for (const post of filteredPosts) {
      const date = safeParseDate(post.baseScheduledAt);
      if (date) {
        const key = format(date, "yyyy-MM-dd");
        const existing = map.get(key) ?? [];
        existing.push(post);
        map.set(key, existing);
      }
    }
    return map;
  }, [scheduledPosts, statusFilter]);

  // 週ナビゲーション
  const goToPreviousWeek = () => setWeekStart(subWeeks(weekStart, 1));
  const goToNextWeek = () => setWeekStart(addWeeks(weekStart, 1));
  const goToToday = () => setWeekStart(startOfWeek(new Date(), { locale: ja }));

  // 日付ジャンプ
  const handleJumpToDate = () => {
    if (!jumpToDate) return;
    const date = new Date(jumpToDate + "T00:00:00");
    if (isValid(date)) {
      setWeekStart(startOfWeek(date, { locale: ja }));
      setJumpToDate("");
    }
  };

  // 日付入力の検証
  const handleDateChange = (value: string) => {
    if (!value) return;
    const date = new Date(value + "T00:00:00");
    if (isValid(date)) {
      setSelectedDate(date);
    }
  };

  // 時刻入力の検証
  const handleTimeChange = (value: string) => {
    // HH:mm形式を検証
    if (/^([01]?[0-9]|2[0-3]):[0-5][0-9]$/.test(value)) {
      setSelectedTime(value);
    }
  };

  // 編集モード開始
  const startEditing = (post: ScheduledPost) => {
    const date = safeParseDate(post.baseScheduledAt);
    if (date) {
      setEditingPost(post);
      setEditDate(format(date, "yyyy-MM-dd"));
      setEditTime(format(date, "HH:mm"));
      setEditText(post.text);
    }
  };

  // 編集を保存
  const saveEdit = async () => {
    if (!editingPost || !editDate || !editTime) return;

    // テキストのバリデーション
    if (!editText.trim()) {
      setError("投稿内容を入力してください");
      return;
    }
    if (editText.length > 280) {
      setError("投稿内容は280文字以内にしてください");
      return;
    }

    const localDate = parse(`${editDate} ${editTime}`, "yyyy-MM-dd HH:mm", new Date());
    if (!isValid(localDate)) {
      setError("日付・時刻の形式が不正です");
      return;
    }

    const utcDate = fromZonedTime(localDate, userTimezone);

    if (utcDate <= new Date()) {
      setError("予約時刻は現在時刻より後である必要があります");
      return;
    }

    // 変更があるかチェック
    const originalDate = safeParseDate(editingPost.baseScheduledAt);
    const originalUtc = originalDate ? fromZonedTime(originalDate, userTimezone) : null;
    const timeChanged = !originalUtc || utcDate.getTime() !== originalUtc.getTime();
    const textChanged = editText !== editingPost.text;

    if (!timeChanged && !textChanged) {
      setEditingPost(null);
      return;
    }

    rescheduleMutation.mutate({
      postId: editingPost.id,
      ...(timeChanged && { scheduledAt: utcDate.toISOString() }),
      ...(textChanged && { text: editText }),
    });
  };

  const handleSchedule = async () => {
    if (!selectedDraftId) {
      setError("下書きを選択してください");
      return;
    }

    // 日付/時刻の検証
    if (!isValid(selectedDate)) {
      setError("有効な日付を選択してください");
      return;
    }

    if (!/^([01]?[0-9]|2[0-3]):[0-5][0-9]$/.test(selectedTime)) {
      setError("有効な時刻を入力してください");
      return;
    }

    try {
      setIsScheduling(true);
      setError(null);

      const dateStr = format(selectedDate, "yyyy-MM-dd");
      const localDate = parse(
        `${dateStr} ${selectedTime}`,
        "yyyy-MM-dd HH:mm",
        new Date()
      );

      if (!isValid(localDate)) {
        setError("日付・時刻の形式が不正です");
        return;
      }

      const utcDate = fromZonedTime(localDate, userTimezone);

      const response = await fetch("/api/scheduled-posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          draftId: selectedDraftId,
          baseScheduledAt: utcDate.toISOString(),
        }),
      });

      if (!response.ok) {
        let errorMessage = "予約に失敗しました";
        try {
          const errorData = await response.json();
          errorMessage = errorData.error || errorMessage;
        } catch {
          // JSON解析失敗時はデフォルトメッセージ
        }
        throw new Error(errorMessage);
      }

      queryClient.invalidateQueries({ queryKey: ["scheduledPosts"] });
      queryClient.invalidateQueries({ queryKey: ["drafts"] });

      setSelectedDraftId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "エラーが発生しました");
    } finally {
      setIsScheduling(false);
    }
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "SCHEDULED":
        return <Badge variant="secondary">予約済み</Badge>;
      case "PUBLISHED":
        return <Badge variant="success">公開済み</Badge>;
      case "FAILED":
        return <Badge variant="destructive">失敗</Badge>;
      case "CANCELED":
        return <Badge variant="warning">キャンセル</Badge>;
      default:
        return null;
    }
  };

  // ローディング/エラー表示
  if (isLoadingPosts || isLoadingDrafts) {
    return <div className="p-6">読み込み中...</div>;
  }

  if (postsError || draftsError) {
    return (
      <div className="p-6">
        <div className="bg-red-50 border border-red-200 text-red-700 p-3 rounded">
          データの読み込みに失敗しました。ページを再読み込みしてください。
        </div>
      </div>
    );
  }

  return (
    <div className="p-6">
      <h1 className="text-2xl font-bold mb-6">週カレンダー</h1>

      {/* フィルタ・ナビゲーション */}
      <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
        {/* 週ナビゲーション */}
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={goToPreviousWeek}>
            <ChevronLeft className="w-4 h-4" />
            前週
          </Button>
          <Button variant="outline" size="sm" onClick={goToToday}>
            今週
          </Button>
          <Button variant="outline" size="sm" onClick={goToNextWeek}>
            次週
            <ChevronRight className="w-4 h-4" />
          </Button>
        </div>

        {/* 日付ジャンプ */}
        <div className="flex items-center gap-2">
          <Input
            type="date"
            value={jumpToDate}
            onChange={(e) => setJumpToDate(e.target.value)}
            className="w-40"
          />
          <Button variant="outline" size="sm" onClick={handleJumpToDate} disabled={!jumpToDate}>
            移動
          </Button>
        </div>

        <div className="text-lg font-medium">
          {format(weekStart, "yyyy年M月", { locale: ja })}
        </div>
      </div>

      {/* ステータスフィルタ */}
      <div className="flex items-center gap-2 mb-4">
        <span className="text-sm text-gray-600">表示:</span>
        <div className="flex gap-1">
          {([
            { value: "ALL", label: "すべて" },
            { value: "SCHEDULED", label: "予約済み" },
            { value: "PUBLISHED", label: "公開済み" },
            { value: "FAILED", label: "失敗" },
          ] as const).map((option) => (
            <Button
              key={option.value}
              variant={statusFilter === option.value ? "default" : "outline"}
              size="sm"
              onClick={() => setStatusFilter(option.value)}
            >
              {option.label}
            </Button>
          ))}
        </div>
      </div>

      {/* 週表示 */}
      <div className="grid grid-cols-7 gap-2 mb-6">
        {weekDays.map((day) => {
          const dayKey = format(day, "yyyy-MM-dd");
          const dayPosts = postsByDay.get(dayKey) ?? [];
          const isToday = isSameDay(day, new Date());

          return (
            <div
              key={dayKey}
              className={`border rounded p-2 min-h-[150px] ${
                isToday ? "bg-blue-50 border-blue-300" : "bg-white"
              }`}
            >
              <div className={`font-bold text-sm mb-2 ${isToday ? "text-blue-600" : ""}`}>
                {format(day, "M/d (E)", { locale: ja })}
              </div>
              {dayPosts.map((post) => {
                const postDate = safeParseDate(post.baseScheduledAt);
                const canEdit = post.status === "SCHEDULED";

                return (
                  <Card key={post.id} className="p-2 mb-2 text-xs relative group">
                    <div className="font-medium">
                      {safeFormat(postDate, "HH:mm")}
                    </div>
                    <p className="text-gray-600 truncate">
                      {post.text.slice(0, 30)}...
                    </p>
                    <div className="mt-1">{getStatusBadge(post.status)}</div>

                    {/* 編集・キャンセルボタン */}
                    {canEdit && (
                      <div className="absolute top-1 right-1 opacity-0 group-hover:opacity-100 transition-opacity flex gap-1">
                        <button
                          onClick={() => startEditing(post)}
                          className="p-1 bg-gray-100 rounded hover:bg-gray-200"
                          title="時刻を変更"
                        >
                          <Edit2 className="w-3 h-3" />
                        </button>
                        <button
                          onClick={() => cancelMutation.mutate(post.id)}
                          className="p-1 bg-red-100 rounded hover:bg-red-200"
                          title="キャンセル"
                          disabled={cancelMutation.isPending}
                        >
                          <X className="w-3 h-3 text-red-600" />
                        </button>
                      </div>
                    )}
                  </Card>
                );
              })}
            </div>
          );
        })}
      </div>

      {/* 編集モーダル */}
      {editingPost && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <Card className="p-6 w-[480px] max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-bold mb-4">投稿を編集</h3>

            {/* テキスト編集 */}
            <div className="mb-4">
              <label className="text-sm font-medium block mb-1">投稿内容</label>
              <textarea
                value={editText}
                onChange={(e) => setEditText(e.target.value)}
                className="w-full border border-gray-300 rounded p-2 resize-none"
                rows={4}
                maxLength={280}
              />
              <div className="flex justify-end mt-1">
                <span className={`text-xs ${editText.length > 260 ? "text-orange-500" : "text-gray-500"} ${editText.length > 280 ? "text-red-600 font-bold" : ""}`}>
                  {editText.length}/280
                </span>
              </div>
            </div>

            {/* 日付・時刻 */}
            <div className="grid grid-cols-2 gap-4 mb-4">
              <div>
                <label className="text-sm font-medium block mb-1">日付</label>
                <Input
                  type="date"
                  value={editDate}
                  onChange={(e) => setEditDate(e.target.value)}
                />
              </div>
              <div>
                <label className="text-sm font-medium block mb-1">時刻</label>
                <Input
                  type="time"
                  value={editTime}
                  onChange={(e) => setEditTime(e.target.value)}
                />
              </div>
            </div>

            <p className="text-xs text-gray-500 mb-4">
              タイムゾーン: {userTimezone}
            </p>

            {(rescheduleMutation.isError || error) && (
              <p className="text-sm text-red-600 mb-4">
                {rescheduleMutation.error?.message || error}
              </p>
            )}

            <div className="flex gap-2 justify-end">
              <Button variant="outline" onClick={() => { setEditingPost(null); setError(null); }}>
                キャンセル
              </Button>
              <Button
                onClick={saveEdit}
                disabled={rescheduleMutation.isPending}
              >
                {rescheduleMutation.isPending ? "保存中..." : "保存"}
              </Button>
            </div>
          </Card>
        </div>
      )}

      {/* 予約フォーム */}
      <Card className="p-6">
        <h2 className="text-lg font-bold mb-4">新規予約</h2>

        <div className="grid grid-cols-2 gap-4 mb-4">
          <div>
            <label className="text-sm font-medium">日付</label>
            <Input
              type="date"
              value={isValid(selectedDate) ? format(selectedDate, "yyyy-MM-dd") : ""}
              onChange={(e) => handleDateChange(e.target.value)}
            />
          </div>
          <div>
            <label className="text-sm font-medium">時刻</label>
            <Input
              type="time"
              value={selectedTime}
              onChange={(e) => handleTimeChange(e.target.value)}
            />
          </div>
        </div>

        <div className="mb-4">
          <label className="text-sm font-medium">下書きを選択</label>
          <select
            value={selectedDraftId || ""}
            onChange={(e) => setSelectedDraftId(e.target.value || null)}
            className="w-full border border-gray-300 rounded p-2 mt-1"
            disabled={isLoadingDrafts}
          >
            <option value="">-- 選択してください --</option>
            {drafts.map((d) => (
              <option key={d.id} value={d.id}>
                {d.text.slice(0, 50)}...
              </option>
            ))}
          </select>
        </div>

        <p className="text-xs text-gray-500 mb-4">
          タイムゾーン: {userTimezone}
        </p>

        {error && (
          <div
            className="bg-red-50 border border-red-200 text-red-700 p-3 rounded mb-4 text-sm"
            role="alert"
            aria-live="polite"
          >
            {error}
          </div>
        )}

        <Button
          onClick={handleSchedule}
          disabled={isScheduling || !selectedDraftId}
        >
          {isScheduling ? "予約中..." : "予約する"}
        </Button>
      </Card>
    </div>
  );
}

export default function CalendarPage() {
  return (
    <Suspense fallback={<div className="p-6">読み込み中...</div>}>
      <CalendarContent />
    </Suspense>
  );
}
