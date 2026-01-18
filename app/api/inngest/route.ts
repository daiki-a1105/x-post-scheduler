import { serve } from "inngest/next";
import { inngest } from "@/lib/inngest/client";
import { publishScheduledPost, collectPostMetrics, monitorAlerts } from "@/lib/inngest/functions";

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [publishScheduledPost, collectPostMetrics, monitorAlerts],
});
