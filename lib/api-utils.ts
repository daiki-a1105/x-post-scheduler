import { NextResponse } from "next/server";

/**
 * CSRF/Origin検証ヘルパー
 * 変更系API（POST/PUT/PATCH/DELETE）で使用
 */
export function validateOrigin(req: Request): NextResponse | null {
  // GETリクエストは検証不要
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
    return null;
  }

  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");

  // 開発環境ではlocalhostを許可
  if (process.env.NODE_ENV === "development") {
    if (!origin || origin.includes("localhost") || origin.includes("127.0.0.1")) {
      return null;
    }
  }

  // Originヘッダーが存在しない場合（same-origin requestの一部）
  // ブラウザからのリクエストでOriginがない場合は許可
  if (!origin) {
    return null;
  }

  // OriginとHostの整合性チェック
  try {
    const originUrl = new URL(origin);
    const expectedHost = host?.split(":")[0]; // ポート番号を除去

    if (originUrl.hostname !== expectedHost) {
      console.warn("Origin mismatch", {
        origin: originUrl.hostname,
        host: expectedHost,
      });
      return NextResponse.json(
        { error: "Invalid origin" },
        { status: 403 }
      );
    }
  } catch {
    return NextResponse.json(
      { error: "Invalid origin format" },
      { status: 403 }
    );
  }

  return null;
}
