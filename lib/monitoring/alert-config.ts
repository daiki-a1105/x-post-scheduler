/**
 * アラート設定・閾値管理
 *
 * 各アラートタイプの閾値とクールダウン期間を定義
 */

// アラートタイプの定義
export const AlertType = {
  FAILURE_RATE: 'FAILURE_RATE',
  RATE_LIMIT_429: 'RATE_LIMIT_429',
  QUEUE_BACKLOG: 'QUEUE_BACKLOG',
  MISSED_POST: 'MISSED_POST',
} as const;

export type AlertTypeKey = keyof typeof AlertType;
export type AlertTypeValue = (typeof AlertType)[AlertTypeKey];

// アラート設定の型定義
export interface AlertConfig {
  /** アラートタイプ */
  type: AlertTypeValue;
  /** 閾値 */
  threshold: number;
  /** 集計期間（分） */
  windowMinutes: number;
  /** クールダウン期間（分）- 同じアラートを再度発火するまでの待機時間 */
  cooldownMinutes: number;
  /** アラートの説明 */
  description: string;
  /** 深刻度 */
  severity: 'warning' | 'critical';
}

/**
 * アラート設定一覧
 *
 * FAILURE_RATE: 直近1時間で失敗率20%以上
 * RATE_LIMIT_429: 直近15分で429エラー3件以上
 * QUEUE_BACKLOG: 予定時刻を5分以上超過が2件以上
 * MISSED_POST: SCHEDULED状態で予定時刻を1時間以上超過
 */
export const ALERT_CONFIGS: Record<AlertTypeValue, AlertConfig> = {
  [AlertType.FAILURE_RATE]: {
    type: AlertType.FAILURE_RATE,
    threshold: 20, // 20%
    windowMinutes: 60, // 直近1時間
    cooldownMinutes: 30, // 30分間は再通知しない
    description: '投稿失敗率が閾値を超えました',
    severity: 'critical',
  },
  [AlertType.RATE_LIMIT_429]: {
    type: AlertType.RATE_LIMIT_429,
    threshold: 3, // 3件以上
    windowMinutes: 15, // 直近15分
    cooldownMinutes: 15, // 15分間は再通知しない
    description: 'X API レート制限（429）が頻発しています',
    severity: 'warning',
  },
  [AlertType.QUEUE_BACKLOG]: {
    type: AlertType.QUEUE_BACKLOG,
    threshold: 2, // 2件以上
    windowMinutes: 5, // 5分以上遅延
    cooldownMinutes: 10, // 10分間は再通知しない
    description: '投稿キューに遅延が発生しています',
    severity: 'warning',
  },
  [AlertType.MISSED_POST]: {
    type: AlertType.MISSED_POST,
    threshold: 1, // 1件以上（即座にアラート）
    windowMinutes: 60, // 1時間以上超過
    cooldownMinutes: 60, // 60分間は再通知しない
    description: '予定時刻を大幅に超過した未投稿があります',
    severity: 'critical',
  },
};

/**
 * 指定したアラートタイプの設定を取得
 */
export function getAlertConfig(alertType: AlertTypeValue): AlertConfig {
  const config = ALERT_CONFIGS[alertType];
  if (!config) {
    throw new Error(`Unknown alert type: ${alertType}`);
  }
  return config;
}

/**
 * 全アラートタイプの配列を取得
 */
export function getAllAlertTypes(): AlertTypeValue[] {
  return Object.values(AlertType);
}

/**
 * クールダウン期限を計算
 */
export function calculateCooldownUntil(alertType: AlertTypeValue): Date {
  const config = getAlertConfig(alertType);
  const cooldownUntil = new Date();
  cooldownUntil.setMinutes(cooldownUntil.getMinutes() + config.cooldownMinutes);
  return cooldownUntil;
}

/**
 * クールダウン中かどうかを判定
 */
export function isInCooldown(cooldownUntil: Date | null): boolean {
  if (!cooldownUntil) {
    return false;
  }
  return new Date() < cooldownUntil;
}
