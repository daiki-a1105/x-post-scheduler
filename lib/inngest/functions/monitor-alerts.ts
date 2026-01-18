import { inngest } from "../client";
import { prisma } from "@/lib/prisma";
import {
  AlertType,
  ALERT_CONFIGS,
  getAlertConfig,
  calculateCooldownUntil,
  isInCooldown,
  type AlertTypeValue
} from "@/lib/monitoring/alert-config";
import { sendNotification, type AlertNotification } from "@/lib/monitoring/notifier";
import { logger } from "@/lib/logger";

/**
 * 監視アラート定期実行ジョブ
 * 5分ごとにアラート条件をチェックし、閾値を超えた場合に通知
 */
export const monitorAlerts = inngest.createFunction(
  {
    id: "monitor-alerts",
    retries: 1,
  },
  { cron: "*/5 * * * *" }, // 5分ごと
  async ({ step }) => {
    const results: Record<string, { triggered: boolean; value?: number }> = {};

    // Step 1: 失敗率チェック
    results.FAILURE_RATE = await step.run("check-failure-rate", async () => {
      const config = ALERT_CONFIGS[AlertType.FAILURE_RATE];
      const windowStart = new Date(Date.now() - config.windowMinutes * 60 * 1000);

      // 直近1時間の投稿結果を集計
      const stats = await prisma.scheduledPost.groupBy({
        by: ["status"],
        where: {
          updatedAt: { gte: windowStart },
          status: { in: ["PUBLISHED", "FAILED"] },
        },
        _count: { status: true },
      });

      const published = stats.find(s => s.status === "PUBLISHED")?._count.status ?? 0;
      const failed = stats.find(s => s.status === "FAILED")?._count.status ?? 0;
      const total = published + failed;

      if (total === 0) {
        return { triggered: false };
      }

      const failureRate = (failed / total) * 100;

      if (failureRate >= config.threshold) {
        const shouldNotify = await checkAndUpdateAlertState(
          AlertType.FAILURE_RATE,
          failureRate,
          config.threshold
        );

        if (shouldNotify) {
          await sendAlertNotification(AlertType.FAILURE_RATE, failureRate, {
            failureRate: `${failureRate.toFixed(1)}%`,
            failedCount: failed,
            totalCount: total,
            windowMinutes: config.windowMinutes,
          });
        }

        return { triggered: true, value: failureRate };
      }

      return { triggered: false, value: failureRate };
    });

    // Step 2: 429エラー頻度チェック
    results.RATE_LIMIT_429 = await step.run("check-rate-limit-429", async () => {
      const config = ALERT_CONFIGS[AlertType.RATE_LIMIT_429];
      const windowStart = new Date(Date.now() - config.windowMinutes * 60 * 1000);

      // 直近15分の429エラーをカウント (runAtフィールドを使用)
      const count = await prisma.jobRun.count({
        where: {
          runAt: { gte: windowStart },
          httpStatus: 429,
        },
      });

      if (count >= config.threshold) {
        const shouldNotify = await checkAndUpdateAlertState(
          AlertType.RATE_LIMIT_429,
          count,
          config.threshold
        );

        if (shouldNotify) {
          await sendAlertNotification(AlertType.RATE_LIMIT_429, count, {
            count429: count,
            windowMinutes: config.windowMinutes,
          });
        }

        return { triggered: true, value: count };
      }

      return { triggered: false, value: count };
    });

    // Step 3: キュー遅延チェック
    results.QUEUE_BACKLOG = await step.run("check-queue-backlog", async () => {
      const config = ALERT_CONFIGS[AlertType.QUEUE_BACKLOG];
      const delayThreshold = new Date(Date.now() - config.windowMinutes * 60 * 1000);

      // 予定時刻を5分以上超過しているSCHEDULED投稿をカウント (plannedPublishAtを使用)
      const count = await prisma.scheduledPost.count({
        where: {
          status: "SCHEDULED",
          plannedPublishAt: { lt: delayThreshold },
        },
      });

      if (count >= config.threshold) {
        const shouldNotify = await checkAndUpdateAlertState(
          AlertType.QUEUE_BACKLOG,
          count,
          config.threshold
        );

        if (shouldNotify) {
          await sendAlertNotification(AlertType.QUEUE_BACKLOG, count, {
            delayedCount: count,
            delayMinutes: config.windowMinutes,
          });
        }

        return { triggered: true, value: count };
      }

      return { triggered: false, value: count };
    });

    // Step 4: 未投稿チェック（1時間以上超過）
    results.MISSED_POST = await step.run("check-missed-posts", async () => {
      const config = ALERT_CONFIGS[AlertType.MISSED_POST];
      const missedThreshold = new Date(Date.now() - config.windowMinutes * 60 * 1000);

      // 予定時刻を1時間以上超過しているSCHEDULED投稿をカウント (plannedPublishAtを使用)
      const count = await prisma.scheduledPost.count({
        where: {
          status: "SCHEDULED",
          plannedPublishAt: { lt: missedThreshold },
        },
      });

      if (count >= config.threshold) {
        const shouldNotify = await checkAndUpdateAlertState(
          AlertType.MISSED_POST,
          count,
          config.threshold
        );

        if (shouldNotify) {
          await sendAlertNotification(AlertType.MISSED_POST, count, {
            missedCount: count,
            delayMinutes: config.windowMinutes,
          });
        }

        return { triggered: true, value: count };
      }

      return { triggered: false, value: count };
    });

    return { results };
  }
);

/**
 * アラート状態をチェックし、通知すべきかどうか判定
 * クールダウン中でなければtrueを返し、状態を更新
 */
async function checkAndUpdateAlertState(
  alertType: AlertTypeValue,
  currentValue: number,
  threshold: number
): Promise<boolean> {
  // alertStateテーブルが存在しない場合のフォールバック
  // (マイグレーション前でもエラーにならないように)
  try {
    const alertState = await (prisma as { alertState?: { findUnique: (args: unknown) => Promise<{ cooldownUntil: Date | null } | null> }}).alertState?.findUnique({
      where: { alertType },
    });

    // クールダウン中は通知しない
    if (alertState && isInCooldown(alertState.cooldownUntil)) {
      logger.debug("Alert in cooldown, skipping notification", {
        alertType,
        cooldownUntil: alertState.cooldownUntil,
      });
      return false;
    }

    // アラート状態を更新（upsert）
    const cooldownUntil = calculateCooldownUntil(alertType);
    await (prisma as { alertState?: { upsert: (args: unknown) => Promise<unknown> }}).alertState?.upsert({
      where: { alertType },
      create: {
        alertType,
        lastTriggered: new Date(),
        cooldownUntil,
        currentValue,
        threshold,
      },
      update: {
        lastTriggered: new Date(),
        cooldownUntil,
        currentValue,
      },
    });
  } catch (error) {
    // テーブルが存在しない場合は常に通知を許可
    logger.warn("AlertState table may not exist, proceeding with notification", {
      alertType,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return true;
}

/**
 * アラート通知を送信
 */
async function sendAlertNotification(
  alertType: AlertTypeValue,
  currentValue: number,
  details?: Record<string, unknown>
): Promise<void> {
  const config = getAlertConfig(alertType);

  const notification: AlertNotification = {
    alertType,
    config,
    currentValue,
    details,
    timestamp: new Date(),
  };

  logger.warn("Alert triggered", {
    alertType,
    severity: config.severity,
    currentValue,
    threshold: config.threshold,
  });

  const success = await sendNotification(notification);

  if (!success) {
    logger.error("Failed to send alert notification", {
      alertType,
    });
  }
}
