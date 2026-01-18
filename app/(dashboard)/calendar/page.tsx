"use client";

import { Suspense, useState, useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  format,
  parse,
  eachDayOfInterval,
  startOfWeek,
  endOfWeek,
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

function CalendarContent() {
  const searchParams = useSearchParams();
  const preselectedDraftId = searchParams.get("draftId");

  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [selectedTime, setSelectedTime] = useState("09:00");
  const [selectedDraftId, setSelectedDraftId] = useState<string | null>(
    preselectedDraftId
  );
  const [isScheduling, setIsScheduling] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  const scheduledPosts = scheduledPostsData?.items ?? [];
  const drafts = draftsData?.items ?? [];

  // selectedDateを基準に週を計算
  const weekDays = useMemo(
    () =>
      eachDayOfInterval({
        start: startOfWeek(selectedDate, { locale: ja }),
        end: endOfWeek(selectedDate, { locale: ja }),
      }),
    [selectedDate]
  );

  // 日付ごとに予約投稿をグルーピング（パフォーマンス改善）
  const postsByDay = useMemo(() => {
    const map = new Map<string, ScheduledPost[]>();
    for (const post of scheduledPosts) {
      const date = safeParseDate(post.baseScheduledAt);
      if (date) {
        const key = format(date, "yyyy-MM-dd");
        const existing = map.get(key) ?? [];
        existing.push(post);
        map.set(key, existing);
      }
    }
    return map;
  }, [scheduledPosts]);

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

      {/* 週表示 */}
      <div className="grid grid-cols-7 gap-2 mb-6">
        {weekDays.map((day) => {
          const dayKey = format(day, "yyyy-MM-dd");
          const dayPosts = postsByDay.get(dayKey) ?? [];

          return (
            <div
              key={dayKey}
              className="border rounded p-2 min-h-[150px] bg-white"
            >
              <div className="font-bold text-sm mb-2">
                {format(day, "M/d (E)", { locale: ja })}
              </div>
              {dayPosts.map((post) => {
                const postDate = safeParseDate(post.baseScheduledAt);
                return (
                  <Card key={post.id} className="p-2 mb-2 text-xs">
                    <div className="font-medium">
                      {safeFormat(postDate, "HH:mm")}
                    </div>
                    <p className="text-gray-600 truncate">
                      {post.text.slice(0, 30)}...
                    </p>
                    <div className="mt-1">{getStatusBadge(post.status)}</div>
                  </Card>
                );
              })}
            </div>
          );
        })}
      </div>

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
