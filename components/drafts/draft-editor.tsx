"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface DraftEditorProps {
  draftId?: string;
  initialText?: string;
}

export function DraftEditor({ draftId: initialDraftId, initialText = "" }: DraftEditorProps) {
  const [text, setText] = useState(initialText);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [currentDraftId, setCurrentDraftId] = useState<string | undefined>(
    initialDraftId
  );
  const router = useRouter();

  // 最後に保存したテキストを追跡（冗長な保存を防止）
  const lastSavedTextRef = useRef(initialText);
  // アンマウント検出用
  const isMountedRef = useRef(true);
  // AbortController参照
  const abortControllerRef = useRef<AbortController | null>(null);

  const maxLength = 280;
  const isOver = text.length > maxLength;

  // 保存処理を関数化
  const saveText = useCallback(async (textToSave: string, draftId?: string) => {
    // 前回のリクエストをキャンセル
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    abortControllerRef.current = new AbortController();

    const url = draftId
      ? `/api/drafts/${encodeURIComponent(draftId)}`
      : "/api/drafts";
    const method = draftId ? "PUT" : "POST";

    const response = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: textToSave }),
      signal: abortControllerRef.current.signal,
    });

    if (!response.ok) {
      let errorMessage = "保存に失敗しました";
      try {
        const errorData = await response.json();
        errorMessage = errorData.error || errorMessage;
      } catch {
        // JSON解析失敗時はデフォルトメッセージ
      }
      throw new Error(errorMessage);
    }

    return response.json();
  }, []);

  // 自動保存（2秒デバウンス）
  useEffect(() => {
    // 空テキストで新規作成時は保存しない
    if (!text && !currentDraftId) return;

    // 文字数超過時は保存しない（サーバーで拒否されるため）
    if (isOver) return;

    // テキストが変更されていなければ保存しない
    if (text === lastSavedTextRef.current) return;

    const timer = setTimeout(async () => {
      if (!isMountedRef.current) return;

      try {
        setIsSaving(true);
        setError(null);

        const data = await saveText(text, currentDraftId);

        // アンマウント後はstate更新しない
        if (!isMountedRef.current) return;

        // 保存成功時にlastSavedTextを更新
        lastSavedTextRef.current = text;

        if (!currentDraftId && data?.id) {
          setCurrentDraftId(data.id);
          router.replace(`/drafts/${data.id}`, { scroll: false });
        }
      } catch (err) {
        // AbortErrorは無視
        if (err instanceof Error && err.name === "AbortError") return;
        if (!isMountedRef.current) return;
        setError(err instanceof Error ? err.message : "エラーが発生しました");
      } finally {
        if (isMountedRef.current) {
          setIsSaving(false);
        }
      }
    }, 2000);

    return () => clearTimeout(timer);
  }, [text, currentDraftId, isOver, saveText, router]);

  // アンマウント時のクリーンアップ
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

  const handleScheduleClick = () => {
    if (currentDraftId) {
      router.push(`/calendar?draftId=${encodeURIComponent(currentDraftId)}`);
    }
  };

  return (
    <div className="max-w-2xl mx-auto p-6">
      <div className="flex justify-between items-center mb-4">
        <h1 className="text-2xl font-bold">下書き</h1>
        {isSaving && (
          <span className="text-sm text-gray-500">保存中...</span>
        )}
      </div>

      <Textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="投稿内容を入力..."
        className="min-h-[200px] mb-2"
        maxLength={maxLength + 100} // 警告表示用に少し余裕を持たせる
      />

      <div
        className={cn(
          "text-sm",
          isOver ? "text-red-500" : "text-gray-500"
        )}
      >
        {text.length} / {maxLength}
        {isOver && " （制限を超えています）"}
      </div>

      {error && (
        <div
          className="bg-red-50 border border-red-200 text-red-700 p-3 rounded mt-2 text-sm"
          role="alert"
          aria-live="polite"
        >
          {error}
        </div>
      )}

      <div className="flex gap-2 mt-4">
        <Button
          onClick={handleScheduleClick}
          disabled={!currentDraftId || isSaving || isOver}
        >
          予約する
        </Button>
        <Button variant="outline" onClick={() => router.push("/drafts")}>
          一覧へ戻る
        </Button>
      </div>
    </div>
  );
}
