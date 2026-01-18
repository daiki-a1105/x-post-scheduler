/**
 * 通知送信モジュール
 *
 * Slack/Discord Webhook を使用してアラート通知を送信
 */

import { AlertConfig, AlertType, AlertTypeValue } from './alert-config';

// 環境変数から Webhook URL を取得
const ALERT_WEBHOOK_URL = process.env.ALERT_WEBHOOK_URL;

/**
 * 通知ペイロードの型定義
 */
export interface AlertNotification {
  /** アラートタイプ */
  alertType: AlertTypeValue;
  /** アラート設定 */
  config: AlertConfig;
  /** 現在の値 */
  currentValue: number;
  /** 追加の詳細情報 */
  details?: Record<string, unknown>;
  /** タイムスタンプ */
  timestamp: Date;
}

/**
 * Webhook タイプの判定
 */
type WebhookType = 'slack' | 'discord' | 'unknown';

function detectWebhookType(url: string): WebhookType {
  if (url.includes('hooks.slack.com')) {
    return 'slack';
  }
  if (url.includes('discord.com/api/webhooks')) {
    return 'discord';
  }
  return 'unknown';
}

/**
 * 深刻度に応じた色を取得
 */
function getSeverityColor(severity: 'warning' | 'critical'): number {
  return severity === 'critical' ? 0xff0000 : 0xffa500; // 赤 or オレンジ
}

/**
 * アラートタイプの絵文字を取得
 */
function getAlertEmoji(alertType: AlertTypeValue): string {
  switch (alertType) {
    case AlertType.FAILURE_RATE:
      return ':x:';
    case AlertType.RATE_LIMIT_429:
      return ':warning:';
    case AlertType.QUEUE_BACKLOG:
      return ':hourglass:';
    case AlertType.MISSED_POST:
      return ':alarm_clock:';
    default:
      return ':bell:';
  }
}

/**
 * Slack 用ペイロードを生成
 */
function buildSlackPayload(notification: AlertNotification): object {
  const { alertType, config, currentValue, details, timestamp } = notification;
  const emoji = getAlertEmoji(alertType);
  const color = config.severity === 'critical' ? '#ff0000' : '#ffa500';

  return {
    attachments: [
      {
        color,
        blocks: [
          {
            type: 'header',
            text: {
              type: 'plain_text',
              text: `${emoji} [${config.severity.toUpperCase()}] ${alertType}`,
              emoji: true,
            },
          },
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text: config.description,
            },
          },
          {
            type: 'section',
            fields: [
              {
                type: 'mrkdwn',
                text: `*現在値:*\n${currentValue}`,
              },
              {
                type: 'mrkdwn',
                text: `*閾値:*\n${config.threshold}`,
              },
              {
                type: 'mrkdwn',
                text: `*集計期間:*\n${config.windowMinutes}分`,
              },
              {
                type: 'mrkdwn',
                text: `*発生時刻:*\n${timestamp.toISOString()}`,
              },
            ],
          },
          ...(details
            ? [
                {
                  type: 'section',
                  text: {
                    type: 'mrkdwn',
                    text: `*詳細:*\n\`\`\`${JSON.stringify(details, null, 2)}\`\`\``,
                  },
                },
              ]
            : []),
        ],
      },
    ],
  };
}

/**
 * Discord 用ペイロードを生成
 */
function buildDiscordPayload(notification: AlertNotification): object {
  const { alertType, config, currentValue, details, timestamp } = notification;
  const color = getSeverityColor(config.severity);

  return {
    embeds: [
      {
        title: `[${config.severity.toUpperCase()}] ${alertType}`,
        description: config.description,
        color,
        fields: [
          {
            name: '現在値',
            value: String(currentValue),
            inline: true,
          },
          {
            name: '閾値',
            value: String(config.threshold),
            inline: true,
          },
          {
            name: '集計期間',
            value: `${config.windowMinutes}分`,
            inline: true,
          },
          ...(details
            ? [
                {
                  name: '詳細',
                  value: `\`\`\`json\n${JSON.stringify(details, null, 2)}\n\`\`\``,
                  inline: false,
                },
              ]
            : []),
        ],
        timestamp: timestamp.toISOString(),
        footer: {
          text: 'X Post Scheduler Alert',
        },
      },
    ],
  };
}

/**
 * 汎用 Webhook 用ペイロードを生成
 */
function buildGenericPayload(notification: AlertNotification): object {
  const { alertType, config, currentValue, details, timestamp } = notification;

  return {
    alert: alertType,
    severity: config.severity,
    description: config.description,
    currentValue,
    threshold: config.threshold,
    windowMinutes: config.windowMinutes,
    details: details || null,
    timestamp: timestamp.toISOString(),
  };
}

/**
 * 通知を送信
 *
 * @param notification - 送信するアラート通知
 * @returns 送信成功の場合 true、失敗またはスキップの場合 false
 */
export async function sendNotification(
  notification: AlertNotification
): Promise<boolean> {
  // Webhook URL が設定されていない場合はスキップ
  if (!ALERT_WEBHOOK_URL) {
    console.warn(
      '[Notifier] ALERT_WEBHOOK_URL is not configured. Skipping notification.'
    );
    return false;
  }

  const webhookType = detectWebhookType(ALERT_WEBHOOK_URL);

  // ペイロードを生成
  let payload: object;
  switch (webhookType) {
    case 'slack':
      payload = buildSlackPayload(notification);
      break;
    case 'discord':
      payload = buildDiscordPayload(notification);
      break;
    default:
      payload = buildGenericPayload(notification);
  }

  try {
    const response = await fetch(ALERT_WEBHOOK_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => 'Unknown error');
      console.error(
        `[Notifier] Failed to send notification: ${response.status} ${response.statusText}`,
        errorText
      );
      return false;
    }

    console.log(
      `[Notifier] Alert notification sent successfully: ${notification.alertType}`
    );
    return true;
  } catch (error) {
    console.error('[Notifier] Error sending notification:', error);
    return false;
  }
}

/**
 * テスト通知を送信
 *
 * Webhook 設定の確認用
 */
export async function sendTestNotification(): Promise<boolean> {
  const testNotification: AlertNotification = {
    alertType: AlertType.FAILURE_RATE,
    config: {
      type: AlertType.FAILURE_RATE,
      threshold: 20,
      windowMinutes: 60,
      cooldownMinutes: 30,
      description: 'これはテスト通知です',
      severity: 'warning',
    },
    currentValue: 0,
    details: { test: true },
    timestamp: new Date(),
  };

  return sendNotification(testNotification);
}
