"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { format } from "date-fns";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

interface Draft {
  id: string;
  text: string;
  status: string;
  updatedAt: string;
}

interface DraftsResponse {
  items: Draft[];
  nextCursor: string | null;
  hasNextPage: boolean;
}

export default function DraftsPage() {
  const { data, isLoading, error } = useQuery<DraftsResponse>({
    queryKey: ["drafts"],
    queryFn: async () => {
      const response = await fetch("/api/drafts");
      if (!response.ok) throw new Error("下書きの取得に失敗しました");
      return response.json();
    },
  });

  const drafts = data?.items;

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
      <div className="flex justify-between items-center mb-6">
        <h1 className="text-2xl font-bold">下書き</h1>
        <Link href="/drafts/new">
          <Button>
            <Plus className="w-4 h-4 mr-2" />
            新規作成
          </Button>
        </Link>
      </div>

      {drafts?.length === 0 ? (
        <Card className="p-8 text-center text-gray-500">
          <p>まだ下書きがありません</p>
          <Link href="/drafts/new">
            <Button className="mt-4">最初の下書きを作成</Button>
          </Link>
        </Card>
      ) : (
        <div className="space-y-4">
          {drafts?.map((draft) => (
            <Link key={draft.id} href={`/drafts/${draft.id}`}>
              <Card className="p-4 hover:shadow-md transition-shadow cursor-pointer">
                <p className="line-clamp-2 text-gray-800">{draft.text}</p>
                <p className="text-sm text-gray-500 mt-2">
                  更新: {format(new Date(draft.updatedAt), "yyyy/MM/dd HH:mm")}
                </p>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
