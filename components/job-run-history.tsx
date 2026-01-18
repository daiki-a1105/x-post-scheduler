"use client";

import { useQuery } from "@tanstack/react-query";
import { format, parseISO, isValid } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Clock, CheckCircle, XCircle, RefreshCw, AlertTriangle } from "lucide-react";

interface JobRun {
  id: string;
  runAt: string;
  result: "SUCCESS" | "RETRY" | "FAILED";
  errorMessage: string | null;
  errorType: "PERMANENT" | "TEMPORARY" | null;
  httpStatus: number | null;
  retryCount: number;
}

interface JobRunHistoryProps {
  postId: string;
}

function safeFormatDate(dateStr: string | null, formatStr: string): string {
  if (!dateStr) return "-";
  const date = parseISO(dateStr);
  return isValid(date) ? format(date, formatStr) : "-";
}

function getResultBadge(result: JobRun["result"]) {
  switch (result) {
    case "SUCCESS":
      return (
        <Badge variant="success" className="flex items-center gap-1">
          <CheckCircle className="w-3 h-3" />
          成功
        </Badge>
      );
    case "RETRY":
      return (
        <Badge variant="warning" className="flex items-center gap-1">
          <RefreshCw className="w-3 h-3" />
          リトライ
        </Badge>
      );
    case "FAILED":
      return (
        <Badge variant="destructive" className="flex items-center gap-1">
          <XCircle className="w-3 h-3" />
          失敗
        </Badge>
      );
    default:
      return <Badge variant="secondary">不明</Badge>;
  }
}

function getErrorTypeBadge(errorType: JobRun["errorType"]) {
  if (!errorType) return null;

  if (errorType === "PERMANENT") {
    return (
      <span className="text-xs px-1.5 py-0.5 bg-red-100 text-red-700 rounded">
        恒久エラー
      </span>
    );
  }
  return (
    <span className="text-xs px-1.5 py-0.5 bg-yellow-100 text-yellow-700 rounded">
      一時エラー
    </span>
  );
}

export function JobRunHistory({ postId }: JobRunHistoryProps) {
  const { data, isLoading, error } = useQuery<{ jobRuns: JobRun[] }>({
    queryKey: ["jobRuns", postId],
    queryFn: async ({ signal }) => {
      const response = await fetch(`/api/scheduled-posts/${postId}/job-runs`, { signal });
      if (!response.ok) throw new Error("ジョブ履歴の取得に失敗しました");
      return response.json();
    },
    staleTime: 30 * 1000, // 30秒
  });

  if (isLoading) {
    return (
      <div className="text-sm text-gray-500 py-2">
        読み込み中...
      </div>
    );
  }

  if (error) {
    return (
      <div className="text-sm text-red-600 py-2 flex items-center gap-1">
        <AlertTriangle className="w-4 h-4" />
        履歴の取得に失敗しました
      </div>
    );
  }

  const jobRuns = data?.jobRuns ?? [];

  if (jobRuns.length === 0) {
    return (
      <div className="text-sm text-gray-500 py-2">
        実行履歴がありません
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {jobRuns.map((run, index) => (
        <div
          key={run.id}
          className={`p-3 rounded-lg border ${
            run.result === "SUCCESS"
              ? "bg-green-50 border-green-200"
              : run.result === "FAILED"
              ? "bg-red-50 border-red-200"
              : "bg-yellow-50 border-yellow-200"
          }`}
        >
          <div className="flex items-center justify-between mb-1">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-gray-500">
                #{jobRuns.length - index}
              </span>
              {getResultBadge(run.result)}
              {getErrorTypeBadge(run.errorType)}
            </div>
            <div className="flex items-center gap-1 text-xs text-gray-500">
              <Clock className="w-3 h-3" />
              {safeFormatDate(run.runAt, "MM/dd HH:mm:ss")}
            </div>
          </div>

          {run.httpStatus && (
            <p className="text-xs text-gray-600 mt-1">
              HTTPステータス: <code className="bg-gray-100 px-1 rounded">{run.httpStatus}</code>
            </p>
          )}

          {run.errorMessage && (
            <p className="text-xs text-red-700 mt-1 p-2 bg-red-100 rounded">
              {run.errorMessage}
            </p>
          )}

          {run.retryCount > 0 && (
            <p className="text-xs text-gray-500 mt-1">
              この時点でのリトライ回数: {run.retryCount}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}
