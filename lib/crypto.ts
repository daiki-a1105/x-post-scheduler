// トークン暗号化ユーティリティ（AES-256-GCM）
// 鍵ローテーション対応版

import crypto from "crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12; // GCM推奨の12バイト
const AUTH_TAG_LENGTH = 16; // 128ビット
const CURRENT_VERSION = "v1";

function isHexString(value: string): boolean {
  return value.length > 0 && value.length % 2 === 0 && /^[0-9a-f]+$/i.test(value);
}

// 鍵キャッシュ
interface KeyCache {
  keys: Map<string, Buffer>;
  activeKeyId: string | null;
  legacyKey: Buffer | null;
}

let keyCache: KeyCache | null = null;

/**
 * 鍵設定を取得・キャッシュ
 * 優先順位:
 * 1. ENCRYPTION_KEYS + ENCRYPTION_ACTIVE_KEY_ID（複数鍵ローテーション対応）
 * 2. ENCRYPTION_KEY（レガシー単一鍵、フォールバック）
 */
function getKeyCache(): KeyCache {
  if (keyCache) return keyCache;

  const keys = new Map<string, Buffer>();
  let activeKeyId: string | null = null;
  let legacyKey: Buffer | null = null;

  // 新形式: ENCRYPTION_KEYS（JSON）+ ENCRYPTION_ACTIVE_KEY_ID
  const encryptionKeysJson = process.env.ENCRYPTION_KEYS;
  const activeKeyIdEnv = process.env.ENCRYPTION_ACTIVE_KEY_ID;

  if (encryptionKeysJson) {
    try {
      const keysObj = JSON.parse(encryptionKeysJson) as Record<string, string>;
      for (const [keyId, keyHex] of Object.entries(keysObj)) {
        if (!isHexString(keyHex)) {
          throw new Error(`ENCRYPTION_KEYS[${keyId}] must be a valid hex string`);
        }
        const keyBuffer = Buffer.from(keyHex, "hex");
        if (keyBuffer.length !== 32) {
          throw new Error(`ENCRYPTION_KEYS[${keyId}] must be 32 bytes (64 hex characters)`);
        }
        keys.set(keyId, keyBuffer);
      }

      if (keys.size === 0) {
        throw new Error("ENCRYPTION_KEYS must contain at least one key");
      }

      if (activeKeyIdEnv) {
        if (!keys.has(activeKeyIdEnv)) {
          throw new Error(`ENCRYPTION_ACTIVE_KEY_ID "${activeKeyIdEnv}" not found in ENCRYPTION_KEYS`);
        }
        activeKeyId = activeKeyIdEnv;
      } else {
        // アクティブキーが指定されていない場合は最初のキーを使用
        activeKeyId = Array.from(keys.keys())[0];
      }
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new Error("ENCRYPTION_KEYS must be valid JSON");
      }
      throw error;
    }
  }

  // レガシー形式: ENCRYPTION_KEY（フォールバック）
  const legacyKeyHex = process.env.ENCRYPTION_KEY;
  if (legacyKeyHex) {
    if (!isHexString(legacyKeyHex)) {
      throw new Error("ENCRYPTION_KEY must be a non-empty hex string");
    }
    const keyBuffer = Buffer.from(legacyKeyHex, "hex");
    if (keyBuffer.length !== 32) {
      throw new Error("ENCRYPTION_KEY must be 32 bytes (64 hex characters)");
    }
    legacyKey = keyBuffer;

    // ENCRYPTION_KEYS が未設定の場合、レガシーキーをデフォルトとして使用
    if (keys.size === 0) {
      keys.set("legacy", keyBuffer);
      activeKeyId = "legacy";
    }
  }

  // 少なくとも1つの鍵が必要
  if (keys.size === 0 && !legacyKey) {
    throw new Error(
      "Either ENCRYPTION_KEYS (with ENCRYPTION_ACTIVE_KEY_ID) or ENCRYPTION_KEY environment variable is required"
    );
  }

  keyCache = { keys, activeKeyId, legacyKey };
  return keyCache;
}

/**
 * アクティブな暗号化キーを取得
 */
function getActiveKey(): { keyId: string; key: Buffer } {
  const cache = getKeyCache();
  if (!cache.activeKeyId) {
    throw new Error("No active encryption key configured");
  }
  const key = cache.keys.get(cache.activeKeyId);
  if (!key) {
    throw new Error(`Active key "${cache.activeKeyId}" not found`);
  }
  return { keyId: cache.activeKeyId, key };
}

/**
 * 指定されたキーIDまたはレガシーキーを取得
 */
function getKeyById(keyId: string | null): Buffer {
  const cache = getKeyCache();

  if (keyId) {
    const key = cache.keys.get(keyId);
    if (key) return key;
  }

  // フォールバック: レガシーキー
  if (cache.legacyKey) {
    return cache.legacyKey;
  }

  throw new Error(`Encryption key "${keyId}" not found`);
}

/**
 * トークンを暗号化（新形式: v1:keyId:iv:tag:cipher）
 */
export function encryptToken(token: string): string {
  const { keyId, key } = getActiveKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  let encrypted = cipher.update(token, "utf8", "hex");
  encrypted += cipher.final("hex");

  const authTag = cipher.getAuthTag();

  // 新形式: v1:keyId:iv:authTag:encrypted
  return `${CURRENT_VERSION}:${keyId}:${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted}`;
}

/**
 * 暗号化形式を判定
 */
type EncryptedFormat =
  | { version: "v1"; keyId: string; iv: string; authTag: string; cipher: string }
  | { version: "legacy"; iv: string; authTag: string; cipher: string };

function parseEncryptedData(encryptedData: string): EncryptedFormat {
  const parts = encryptedData.split(":");

  // 新形式: v1:keyId:iv:authTag:cipher (5パート)
  if (parts.length === 5 && parts[0] === "v1") {
    return {
      version: "v1",
      keyId: parts[1],
      iv: parts[2],
      authTag: parts[3],
      cipher: parts[4],
    };
  }

  // レガシー形式: iv:authTag:cipher (3パート)
  if (parts.length === 3) {
    return {
      version: "legacy",
      iv: parts[0],
      authTag: parts[1],
      cipher: parts[2],
    };
  }

  throw new Error("Invalid encrypted data format");
}

/**
 * トークンを復号（新形式・レガシー形式両対応）
 */
export function decryptToken(encryptedData: string): string {
  const parsed = parseEncryptedData(encryptedData);

  let key: Buffer;
  let ivHex: string;
  let authTagHex: string;
  let encrypted: string;

  if (parsed.version === "v1") {
    key = getKeyById(parsed.keyId);
    ivHex = parsed.iv;
    authTagHex = parsed.authTag;
    encrypted = parsed.cipher;
  } else {
    // レガシー形式: レガシーキーまたはアクティブキーで復号試行
    key = getKeyById(null);
    ivHex = parsed.iv;
    authTagHex = parsed.authTag;
    encrypted = parsed.cipher;
  }

  // バリデーション
  if (!ivHex || !authTagHex || !encrypted) {
    throw new Error("Invalid encrypted data");
  }

  if (!isHexString(ivHex) || !isHexString(authTagHex) || !isHexString(encrypted)) {
    throw new Error("Invalid encrypted data");
  }

  // IV長チェック（12バイト = 24hex文字）
  if (ivHex.length !== IV_LENGTH * 2) {
    throw new Error("Invalid encrypted data");
  }

  // AuthTag長チェック（16バイト = 32hex文字）
  if (authTagHex.length !== AUTH_TAG_LENGTH * 2) {
    throw new Error("Invalid encrypted data");
  }

  const iv = Buffer.from(ivHex, "hex");
  const authTag = Buffer.from(authTagHex, "hex");

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);

  let decrypted = decipher.update(encrypted, "hex", "utf8");
  decrypted += decipher.final("utf8");

  return decrypted;
}

/**
 * 暗号化データのキーIDを取得（ローテーション判定用）
 * @returns keyId（新形式）または "legacy"（旧形式）または null（無効なデータ）
 */
export function getEncryptionKeyId(encryptedData: string): string | null {
  try {
    const parsed = parseEncryptedData(encryptedData);
    if (parsed.version === "v1") {
      return parsed.keyId;
    }
    return "legacy";
  } catch {
    return null;
  }
}

/**
 * 暗号化データがアクティブキーで暗号化されているか判定
 */
export function isEncryptedWithActiveKey(encryptedData: string): boolean {
  const keyId = getEncryptionKeyId(encryptedData);
  if (!keyId) return false;

  const cache = getKeyCache();
  return keyId === cache.activeKeyId;
}

/**
 * アクティブなキーIDを取得
 */
export function getActiveKeyId(): string {
  const cache = getKeyCache();
  if (!cache.activeKeyId) {
    throw new Error("No active encryption key configured");
  }
  return cache.activeKeyId;
}

/**
 * トークンを再暗号化（アクティブキーで暗号化し直す）
 */
export function reencryptToken(encryptedData: string): string {
  const decrypted = decryptToken(encryptedData);
  return encryptToken(decrypted);
}

/**
 * テスト用: キャッシュをクリア
 */
export function clearKeyCache(): void {
  keyCache = null;
}
