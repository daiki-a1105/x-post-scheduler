"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";

export default function SetupPage() {
  const [consent, setConsent] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  const handleSaveConsent = async () => {
    try {
      setIsLoading(true);
      setError(null);

      const response = await fetch("/api/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ consentScheduling: consent }),
      });

      if (!response.ok) {
        const text = await response.text();
        let errorMessage = "同意の保存に失敗しました";
        if (text) {
          try {
            const errorData = JSON.parse(text);
            errorMessage = errorData.message || errorData.error || errorMessage;
          } catch {
            errorMessage = text || errorMessage;
          }
        }
        throw new Error(errorMessage);
      }

      router.push("/calendar");
    } catch (err) {
      setError(err instanceof Error ? err.message : "エラーが発生しました");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-50 p-4">
      <Card className="w-full max-w-2xl">
        <CardHeader>
          <CardTitle className="text-2xl">自動投稿の設定</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="bg-yellow-50 border border-yellow-200 p-4 rounded">
            <p className="text-sm text-yellow-800">
              このアプリは、あなたが予約した時刻に自動でXに投稿します。
              以下の内容をご確認の上、同意してください。
            </p>
          </div>

          <div className="space-y-4 text-sm text-gray-600">
            <div className="flex items-start gap-3">
              <span className="text-blue-600 font-bold">1.</span>
              <p>
                予約した時刻に、自動的にあなたのXアカウントから投稿が行われます
              </p>
            </div>
            <div className="flex items-start gap-3">
              <span className="text-blue-600 font-bold">2.</span>
              <p>投稿内容は、あなたが下書きとして保存したテキストです</p>
            </div>
            <div className="flex items-start gap-3">
              <span className="text-blue-600 font-bold">3.</span>
              <p>
                いつでも予約をキャンセルしたり、この同意を取り消すことができます
              </p>
            </div>
          </div>

          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              className="w-4 h-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
            />
            <span className="text-sm">上記の内容に同意します</span>
          </label>

          {error && (
            <div className="bg-red-50 border border-red-200 text-red-700 p-3 rounded text-sm">
              {error}
            </div>
          )}

          <Button
            onClick={handleSaveConsent}
            disabled={!consent || isLoading}
            className="w-full"
          >
            {isLoading ? "保存中..." : "次へ"}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
