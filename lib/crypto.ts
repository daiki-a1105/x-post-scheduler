// トークン暗号化ユーティリティ（AES-256-GCM）

import crypto from "crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12; // GCM推奨の12バイト
const AUTH_TAG_LENGTH = 16; // 128ビット

function isHexString(value: string): boolean {
  return value.length > 0 && value.length % 2 === 0 && /^[0-9a-f]+$/i.test(value);
}

// KEYをメモ化（初回のみ評価、以降はキャッシュ）
let cachedKey: Buffer | null = null;

function getKey(): Buffer {
  if (cachedKey) return cachedKey;

  const keyHex = process.env.ENCRYPTION_KEY;
  if (!keyHex) {
    throw new Error("ENCRYPTION_KEY environment variable is required");
  }
  if (!isHexString(keyHex)) {
    throw new Error("ENCRYPTION_KEY must be a non-empty hex string");
  }
  const key = Buffer.from(keyHex, "hex");
  if (key.length !== 32) {
    throw new Error("ENCRYPTION_KEY must be 32 bytes (64 hex characters)");
  }
  cachedKey = key;
  return key;
}

export function encryptToken(token: string): string {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, getKey(), iv);

  let encrypted = cipher.update(token, "utf8", "hex");
  encrypted += cipher.final("hex");

  const authTag = cipher.getAuthTag();

  // iv + authTag + encrypted を連結
  return iv.toString("hex") + ":" + authTag.toString("hex") + ":" + encrypted;
}

export function decryptToken(encryptedData: string): string {
  const parts = encryptedData.split(":");
  if (parts.length !== 3) {
    throw new Error("Invalid encrypted data");
  }
  const [ivHex, authTagHex, encrypted] = parts;

  // 必須チェック
  if (!ivHex || !authTagHex || !encrypted) {
    throw new Error("Invalid encrypted data");
  }

  // hex形式チェック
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

  const decipher = crypto.createDecipheriv(ALGORITHM, getKey(), iv);
  decipher.setAuthTag(authTag);

  let decrypted = decipher.update(encrypted, "hex", "utf8");
  decrypted += decipher.final("utf8");

  return decrypted;
}
