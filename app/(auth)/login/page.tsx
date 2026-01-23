"use client";

import { signIn } from "next-auth/react";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";

export default function LoginPage() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-50">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="text-2xl text-center">
            X Post Scheduler
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-center text-gray-600 text-sm">
            Xアカウントでログインして、投稿の予約を開始しましょう
          </p>

          <Button
            className="w-full"
            onClick={() => signIn("twitter", { callbackUrl: "/calendar" })}
          >
            Xアカウントでログイン
          </Button>

          <p className="text-xs text-gray-500 text-center">
            ログインすることで、
            <a href="#" className="text-blue-600 hover:underline">
              利用規約
            </a>
            と
            <a href="#" className="text-blue-600 hover:underline">
              プライバシーポリシー
            </a>
            に同意したことになります
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
