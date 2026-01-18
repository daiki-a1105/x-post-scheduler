import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  AlertType,
  ALERT_CONFIGS,
  getAlertConfig,
  getAllAlertTypes,
  calculateCooldownUntil,
  isInCooldown,
} from "@/lib/monitoring/alert-config";
import { sendNotification, sendTestNotification, AlertNotification } from "@/lib/monitoring/notifier";

describe("alert-config", () => {
  describe("AlertType", () => {
    it("should have all expected alert types", () => {
      expect(AlertType.FAILURE_RATE).toBe("FAILURE_RATE");
      expect(AlertType.RATE_LIMIT_429).toBe("RATE_LIMIT_429");
      expect(AlertType.QUEUE_BACKLOG).toBe("QUEUE_BACKLOG");
      expect(AlertType.MISSED_POST).toBe("MISSED_POST");
    });
  });

  describe("ALERT_CONFIGS", () => {
    it("should have config for all alert types", () => {
      const allTypes = Object.values(AlertType);
      for (const type of allTypes) {
        expect(ALERT_CONFIGS[type]).toBeDefined();
        expect(ALERT_CONFIGS[type].type).toBe(type);
        expect(ALERT_CONFIGS[type].threshold).toBeGreaterThan(0);
        expect(ALERT_CONFIGS[type].windowMinutes).toBeGreaterThan(0);
        expect(ALERT_CONFIGS[type].cooldownMinutes).toBeGreaterThan(0);
        expect(ALERT_CONFIGS[type].description).toBeTruthy();
        expect(["warning", "critical"]).toContain(ALERT_CONFIGS[type].severity);
      }
    });

    it("FAILURE_RATE should be critical severity", () => {
      expect(ALERT_CONFIGS[AlertType.FAILURE_RATE].severity).toBe("critical");
    });

    it("RATE_LIMIT_429 should be warning severity", () => {
      expect(ALERT_CONFIGS[AlertType.RATE_LIMIT_429].severity).toBe("warning");
    });
  });

  describe("getAlertConfig", () => {
    it("should return config for valid alert type", () => {
      const config = getAlertConfig(AlertType.FAILURE_RATE);
      expect(config.type).toBe(AlertType.FAILURE_RATE);
      expect(config.threshold).toBe(20);
    });

    it("should throw for unknown alert type", () => {
      expect(() => getAlertConfig("UNKNOWN" as never)).toThrow("Unknown alert type");
    });
  });

  describe("getAllAlertTypes", () => {
    it("should return all alert types", () => {
      const types = getAllAlertTypes();
      expect(types).toHaveLength(4);
      expect(types).toContain(AlertType.FAILURE_RATE);
      expect(types).toContain(AlertType.RATE_LIMIT_429);
      expect(types).toContain(AlertType.QUEUE_BACKLOG);
      expect(types).toContain(AlertType.MISSED_POST);
    });
  });

  describe("calculateCooldownUntil", () => {
    it("should calculate correct cooldown time", () => {
      const before = new Date();
      const cooldownUntil = calculateCooldownUntil(AlertType.FAILURE_RATE);
      const after = new Date();

      // FAILURE_RATE has 30 minutes cooldown
      const expectedMin = new Date(before.getTime() + 30 * 60 * 1000);
      const expectedMax = new Date(after.getTime() + 30 * 60 * 1000);

      expect(cooldownUntil.getTime()).toBeGreaterThanOrEqual(expectedMin.getTime());
      expect(cooldownUntil.getTime()).toBeLessThanOrEqual(expectedMax.getTime());
    });
  });

  describe("isInCooldown", () => {
    it("should return false for null", () => {
      expect(isInCooldown(null)).toBe(false);
    });

    it("should return false for past date", () => {
      const pastDate = new Date(Date.now() - 1000);
      expect(isInCooldown(pastDate)).toBe(false);
    });

    it("should return true for future date", () => {
      const futureDate = new Date(Date.now() + 60000);
      expect(isInCooldown(futureDate)).toBe(true);
    });
  });
});

describe("notifier", () => {
  const originalEnv = process.env;
  const mockFetch = vi.fn();

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...originalEnv };
    global.fetch = mockFetch;
    mockFetch.mockReset();
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe("sendNotification", () => {
    it("should return false when ALERT_WEBHOOK_URL is not set", async () => {
      delete process.env.ALERT_WEBHOOK_URL;

      const notification: AlertNotification = {
        alertType: AlertType.FAILURE_RATE,
        config: ALERT_CONFIGS[AlertType.FAILURE_RATE],
        currentValue: 25,
        timestamp: new Date(),
      };

      const result = await sendNotification(notification);
      expect(result).toBe(false);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("should send Slack notification when URL contains hooks.slack.com", async () => {
      process.env.ALERT_WEBHOOK_URL = "https://hooks.slack.com/services/xxx";
      mockFetch.mockResolvedValueOnce({ ok: true });

      const notification: AlertNotification = {
        alertType: AlertType.FAILURE_RATE,
        config: ALERT_CONFIGS[AlertType.FAILURE_RATE],
        currentValue: 25,
        timestamp: new Date(),
      };

      const result = await sendNotification(notification);
      expect(result).toBe(true);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://hooks.slack.com/services/xxx",
        expect.objectContaining({
          method: "POST",
          headers: { "Content-Type": "application/json" },
        })
      );

      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.attachments).toBeDefined();
    });

    it("should send Discord notification when URL contains discord.com", async () => {
      process.env.ALERT_WEBHOOK_URL = "https://discord.com/api/webhooks/xxx";
      mockFetch.mockResolvedValueOnce({ ok: true });

      const notification: AlertNotification = {
        alertType: AlertType.RATE_LIMIT_429,
        config: ALERT_CONFIGS[AlertType.RATE_LIMIT_429],
        currentValue: 5,
        timestamp: new Date(),
      };

      const result = await sendNotification(notification);
      expect(result).toBe(true);

      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.embeds).toBeDefined();
    });

    it("should return false when fetch fails", async () => {
      process.env.ALERT_WEBHOOK_URL = "https://example.com/webhook";
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: "Internal Server Error",
        text: () => Promise.resolve("Error"),
      });

      const notification: AlertNotification = {
        alertType: AlertType.FAILURE_RATE,
        config: ALERT_CONFIGS[AlertType.FAILURE_RATE],
        currentValue: 25,
        timestamp: new Date(),
      };

      const result = await sendNotification(notification);
      expect(result).toBe(false);
    });

    it("should return false when fetch throws", async () => {
      process.env.ALERT_WEBHOOK_URL = "https://example.com/webhook";
      mockFetch.mockRejectedValueOnce(new Error("Network error"));

      const notification: AlertNotification = {
        alertType: AlertType.FAILURE_RATE,
        config: ALERT_CONFIGS[AlertType.FAILURE_RATE],
        currentValue: 25,
        timestamp: new Date(),
      };

      const result = await sendNotification(notification);
      expect(result).toBe(false);
    });

    it("should include details in notification when provided", async () => {
      process.env.ALERT_WEBHOOK_URL = "https://hooks.slack.com/services/xxx";
      mockFetch.mockResolvedValueOnce({ ok: true });

      const notification: AlertNotification = {
        alertType: AlertType.QUEUE_BACKLOG,
        config: ALERT_CONFIGS[AlertType.QUEUE_BACKLOG],
        currentValue: 3,
        details: { pendingPosts: ["post1", "post2", "post3"] },
        timestamp: new Date(),
      };

      await sendNotification(notification);

      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      const blocks = body.attachments[0].blocks;
      const detailsBlock = blocks.find((b: { type: string; text?: { text: string } }) =>
        b.type === "section" && b.text?.text?.includes("詳細")
      );
      expect(detailsBlock).toBeDefined();
    });
  });

  describe("sendTestNotification", () => {
    it("should send a test notification", async () => {
      process.env.ALERT_WEBHOOK_URL = "https://hooks.slack.com/services/xxx";
      mockFetch.mockResolvedValueOnce({ ok: true });

      const result = await sendTestNotification();
      expect(result).toBe(true);
      expect(mockFetch).toHaveBeenCalled();

      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.attachments[0].blocks).toBeDefined();
    });
  });
});
