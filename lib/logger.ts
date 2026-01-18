type LogLevel = "debug" | "info" | "warn" | "error";

interface LogContext {
  [key: string]: unknown;
}

interface LogEntry {
  timestamp: string;
  level: LogLevel;
  message: string;
  context?: LogContext;
}

const LOG_LEVELS: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

const currentLogLevel = (process.env.LOG_LEVEL as LogLevel) || "info";

function shouldLog(level: LogLevel): boolean {
  return LOG_LEVELS[level] >= LOG_LEVELS[currentLogLevel];
}

function formatLogEntry(entry: LogEntry): string {
  const base = `[${entry.timestamp}] ${entry.level.toUpperCase()}: ${entry.message}`;
  if (entry.context && Object.keys(entry.context).length > 0) {
    return `${base} ${JSON.stringify(entry.context)}`;
  }
  return base;
}

function log(level: LogLevel, message: string, context?: LogContext): void {
  if (!shouldLog(level)) return;

  const entry: LogEntry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    context,
  };

  const formatted = formatLogEntry(entry);

  switch (level) {
    case "debug":
      console.debug(formatted);
      break;
    case "info":
      console.info(formatted);
      break;
    case "warn":
      console.warn(formatted);
      break;
    case "error":
      console.error(formatted);
      break;
  }
}

export const logger = {
  debug: (message: string, context?: LogContext) => log("debug", message, context),
  info: (message: string, context?: LogContext) => log("info", message, context),
  warn: (message: string, context?: LogContext) => log("warn", message, context),
  error: (message: string, context?: LogContext) => log("error", message, context),

  // 構造化ログ用のヘルパー
  job: {
    start: (jobName: string, jobId: string, data?: LogContext) =>
      log("info", `Job started: ${jobName}`, { jobId, ...data }),
    success: (jobName: string, jobId: string, data?: LogContext) =>
      log("info", `Job completed: ${jobName}`, { jobId, ...data }),
    failed: (jobName: string, jobId: string, error: Error | string, data?: LogContext) =>
      log("error", `Job failed: ${jobName}`, {
        jobId,
        error: error instanceof Error ? error.message : error,
        stack: error instanceof Error ? error.stack : undefined,
        ...data,
      }),
    retry: (jobName: string, jobId: string, attempt: number, maxAttempts: number) =>
      log("warn", `Job retrying: ${jobName}`, { jobId, attempt, maxAttempts }),
  },

  api: {
    request: (method: string, path: string, userId?: string) =>
      log("info", `API Request: ${method} ${path}`, { userId }),
    response: (method: string, path: string, statusCode: number, durationMs?: number) =>
      log("info", `API Response: ${method} ${path}`, { statusCode, durationMs }),
    error: (method: string, path: string, error: Error | string, statusCode?: number) =>
      log("error", `API Error: ${method} ${path}`, {
        statusCode,
        error: error instanceof Error ? error.message : error,
      }),
  },

  auth: {
    login: (userId: string, provider: string) =>
      log("info", "User logged in", { userId, provider }),
    logout: (userId: string) =>
      log("info", "User logged out", { userId }),
    tokenRefresh: (userId: string, success: boolean) =>
      log(success ? "info" : "warn", "Token refresh", { userId, success }),
  },

  post: {
    scheduled: (postId: string, userId: string, scheduledAt: string) =>
      log("info", "Post scheduled", { postId, userId, scheduledAt }),
    published: (postId: string, tweetId: string) =>
      log("info", "Post published", { postId, tweetId }),
    failed: (postId: string, error: string, errorCode?: string) =>
      log("error", "Post publication failed", { postId, error, errorCode }),
    canceled: (postId: string, userId: string) =>
      log("info", "Post canceled", { postId, userId }),
  },
};

export default logger;
