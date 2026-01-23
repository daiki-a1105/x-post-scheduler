import { serve } from "inngest/next";
import { inngest } from "@/lib/inngest/client";
import { publishScheduledPost, collectPostMetrics, monitorAlerts } from "@/lib/inngest/functions";

// 本番環境では署名検証を必須化（未設定なら起動を失敗させる）
// ビルドフェーズ（NEXT_PHASE）とプレビュー環境は除外
const isRuntimeProduction =
  process.env.NODE_ENV === "production" &&
  process.env.VERCEL_ENV !== "preview" &&
  !process.env.NEXT_PHASE; // ビルド中はNEXT_PHASEが設定される
if (
  typeof window === "undefined" &&
  isRuntimeProduction &&
  !process.env.INNGEST_SIGNING_KEY
) {
  throw new Error(
    "INNGEST_SIGNING_KEY is required in production to verify request signatures."
  );
}

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [publishScheduledPost, collectPostMetrics, monitorAlerts],
  // 署名検証はINNGEST_SIGNING_KEYが設定されていれば自動的に有効化される
});
