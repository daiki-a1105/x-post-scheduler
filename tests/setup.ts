import { vi } from "vitest";

// Mock NextAuth
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(),
  refreshXAccessToken: vi.fn(),
  getTokenStatus: vi.fn(),
  resetTokenStatus: vi.fn(),
  markTokenAsInvalid: vi.fn(),
}));

// Mock Prisma
vi.mock("@/lib/prisma", () => ({
  prisma: {
    draft: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
    },
    scheduledPost: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
      groupBy: vi.fn(),
      count: vi.fn(),
    },
    userConsent: {
      findUnique: vi.fn(),
    },
    postSentMarker: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      deleteMany: vi.fn(),
    },
    jobRun: {
      findMany: vi.fn(),
      create: vi.fn(),
    },
    account: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    metricsSnapshot: {
      findMany: vi.fn(),
      create: vi.fn(),
    },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
  },
}));

// Mock Inngest
vi.mock("@/lib/inngest/client", () => ({
  inngest: {
    send: vi.fn(),
    createFunction: vi.fn(),
  },
}));

// Mock crypto
vi.mock("@/lib/crypto", () => ({
  encryptToken: vi.fn((token: string) => `encrypted_${token}`),
  decryptToken: vi.fn((token: string) => token.replace("encrypted_", "")),
  reencryptToken: vi.fn((token: string) => `encrypted_${token.replace("encrypted_", "")}`),
  getEncryptionKeyId: vi.fn((token: string) => token.startsWith("v1:") ? token.split(":")[1] : "legacy"),
  isEncryptedWithActiveKey: vi.fn(() => true),
  getActiveKeyId: vi.fn(() => "key1"),
  clearKeyCache: vi.fn(),
}));

// Global fetch mock
global.fetch = vi.fn();
