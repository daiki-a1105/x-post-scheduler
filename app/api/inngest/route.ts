import { serve } from "inngest/next";
import { inngest } from "@/lib/inngest/client";
import { publishScheduledPost, collectPostMetrics, monitorAlerts } from "@/lib/inngest/functions";

// 本番環境でINNGEST_SIGNING_KEYが未設定の場合は警告
// ビルド時はスキップ、ランタイムでのみ警告を出す
if (
  typeof window === "undefined" &&
  process.env.NODE_ENV === "production" &&
  !process.env.INNGEST_SIGNING_KEY &&
  !process.env.VERCEL_ENV // Vercelビルド中はスキップ
) {
  console.warn(
    "⚠️  INNGEST_SIGNING_KEY is not set in production. " +
    "Set this environment variable to enable request signature verification."
  );
}

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [publishScheduledPost, collectPostMetrics, monitorAlerts],
  // 署名検証はINNGEST_SIGNING_KEYが設定されていれば自動的に有効化される
});
