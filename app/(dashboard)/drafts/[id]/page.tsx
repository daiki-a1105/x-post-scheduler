"use client";

import { useQuery } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { DraftEditor } from "@/components/drafts/draft-editor";

interface Draft {
  id: string;
  text: string;
}

export default function DraftDetailPage() {
  const params = useParams();

  // idの妥当性チェック（配列や空文字を除外）
  const id = typeof params?.id === "string" && params.id ? params.id : null;

  const { data: draft, isLoading, error } = useQuery<Draft | null>({
    queryKey: ["draft", id],
    queryFn: async ({ signal }) => {
      if (!id || id === "new") return null;
      const response = await fetch(`/api/drafts/${encodeURIComponent(id)}`, { signal });
      if (response.status === 404) {
        return null;
      }
      if (!response.ok) throw new Error("下書きの取得に失敗しました");
      return response.json();
    },
    enabled: !!id && id !== "new",
  });

  // idが不正な場合
  if (!id) {
    return (
      <div className="p-6 text-red-500">
        無効な下書きIDです
      </div>
    );
  }

  if (id === "new") {
    return <DraftEditor />;
  }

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

  // 下書きが見つからない場合
  if (!draft) {
    return (
      <div className="p-6 text-yellow-600">
        下書きが見つかりません。削除されたか、アクセス権がありません。
      </div>
    );
  }

  return <DraftEditor key={draft.id} draftId={draft.id} initialText={draft.text} />;
}
