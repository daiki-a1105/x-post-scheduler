// globals: true のため vitest からのインポート不要
import crypto from "crypto";

describe("Crypto Module - Key Rotation", () => {
  const originalEnv = { ...process.env };

  // テスト用のキー（32バイト = 64hex文字）
  const TEST_KEY_1 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const TEST_KEY_2 = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
  const TEST_LEGACY_KEY = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";

  // 動的インポート用のヘルパー
  async function getCryptoModule() {
    vi.doUnmock("@/lib/crypto");
    vi.resetModules();
    return await import("@/lib/crypto");
  }

  beforeEach(() => {
    // 環境変数をリセット
    delete process.env.ENCRYPTION_KEY;
    delete process.env.ENCRYPTION_KEYS;
    delete process.env.ENCRYPTION_ACTIVE_KEY_ID;
    vi.doUnmock("@/lib/crypto");
    vi.resetModules();
  });

  afterEach(() => {
    // 環境変数を復元
    Object.keys(process.env).forEach((key) => {
      if (!(key in originalEnv)) {
        delete process.env[key];
      }
    });
    Object.assign(process.env, originalEnv);
    vi.resetModules();
  });

  describe("Legacy format (ENCRYPTION_KEY only)", () => {
    test("should encrypt and decrypt with legacy key", async () => {
      process.env.ENCRYPTION_KEY = TEST_LEGACY_KEY;

      const cryptoModule = await getCryptoModule();

      const plaintext = "test-token-123";
      const encrypted = cryptoModule.encryptToken(plaintext);

      // 新形式（v1:...）で暗号化される
      expect(encrypted).toMatch(/^v1:legacy:/);

      const decrypted = cryptoModule.decryptToken(encrypted);
      expect(decrypted).toBe(plaintext);
    });

    test("should decrypt legacy format tokens", async () => {
      process.env.ENCRYPTION_KEY = TEST_LEGACY_KEY;

      const cryptoModule = await getCryptoModule();

      // レガシー形式の暗号化データを手動で作成
      // iv(12bytes=24hex):authTag(16bytes=32hex):cipher
      const key = Buffer.from(TEST_LEGACY_KEY, "hex");
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      let encrypted = cipher.update("legacy-token", "utf8", "hex");
      encrypted += cipher.final("hex");
      const authTag = cipher.getAuthTag();

      const legacyFormat = `${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted}`;

      const decrypted = cryptoModule.decryptToken(legacyFormat);
      expect(decrypted).toBe("legacy-token");
    });
  });

  describe("New format (ENCRYPTION_KEYS)", () => {
    test("should encrypt with active key in v1 format", async () => {
      process.env.ENCRYPTION_KEYS = JSON.stringify({
        key1: TEST_KEY_1,
        key2: TEST_KEY_2,
      });
      process.env.ENCRYPTION_ACTIVE_KEY_ID = "key1";

      const cryptoModule = await getCryptoModule();

      const plaintext = "new-format-token";
      const encrypted = cryptoModule.encryptToken(plaintext);

      // v1:keyId:iv:authTag:cipher 形式
      expect(encrypted).toMatch(/^v1:key1:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/i);

      const decrypted = cryptoModule.decryptToken(encrypted);
      expect(decrypted).toBe(plaintext);
    });

    test("should decrypt tokens encrypted with different keys", async () => {
      process.env.ENCRYPTION_KEYS = JSON.stringify({
        key1: TEST_KEY_1,
        key2: TEST_KEY_2,
      });
      process.env.ENCRYPTION_ACTIVE_KEY_ID = "key1";

      let cryptoModule = await getCryptoModule();

      // key1で暗号化
      const encrypted1 = cryptoModule.encryptToken("token-with-key1");
      expect(encrypted1).toMatch(/^v1:key1:/);

      // アクティブキーをkey2に変更
      process.env.ENCRYPTION_ACTIVE_KEY_ID = "key2";
      cryptoModule = await getCryptoModule();

      // key2で暗号化
      const encrypted2 = cryptoModule.encryptToken("token-with-key2");
      expect(encrypted2).toMatch(/^v1:key2:/);

      // 両方のトークンが復号可能
      const decrypted1 = cryptoModule.decryptToken(encrypted1);
      const decrypted2 = cryptoModule.decryptToken(encrypted2);

      expect(decrypted1).toBe("token-with-key1");
      expect(decrypted2).toBe("token-with-key2");
    });

    test("should re-encrypt token with active key", async () => {
      process.env.ENCRYPTION_KEYS = JSON.stringify({
        key1: TEST_KEY_1,
        key2: TEST_KEY_2,
      });
      process.env.ENCRYPTION_ACTIVE_KEY_ID = "key1";

      let cryptoModule = await getCryptoModule();

      // key1で暗号化
      const original = cryptoModule.encryptToken("rotate-me");
      expect(cryptoModule.getEncryptionKeyId(original)).toBe("key1");

      // アクティブキーをkey2に変更
      process.env.ENCRYPTION_ACTIVE_KEY_ID = "key2";
      cryptoModule = await getCryptoModule();

      // 再暗号化
      const reencrypted = cryptoModule.reencryptToken(original);
      expect(cryptoModule.getEncryptionKeyId(reencrypted)).toBe("key2");

      // 復号結果は同じ
      const decrypted = cryptoModule.decryptToken(reencrypted);
      expect(decrypted).toBe("rotate-me");
    });
  });

  describe("isEncryptedWithActiveKey", () => {
    test("should return true for tokens encrypted with active key", async () => {
      process.env.ENCRYPTION_KEYS = JSON.stringify({
        key1: TEST_KEY_1,
      });
      process.env.ENCRYPTION_ACTIVE_KEY_ID = "key1";

      const cryptoModule = await getCryptoModule();

      const encrypted = cryptoModule.encryptToken("test");
      expect(cryptoModule.isEncryptedWithActiveKey(encrypted)).toBe(true);
    });

    test("should return false for tokens encrypted with non-active key", async () => {
      process.env.ENCRYPTION_KEYS = JSON.stringify({
        key1: TEST_KEY_1,
        key2: TEST_KEY_2,
      });
      process.env.ENCRYPTION_ACTIVE_KEY_ID = "key1";

      let cryptoModule = await getCryptoModule();

      const encrypted = cryptoModule.encryptToken("test");

      // アクティブキーを変更
      process.env.ENCRYPTION_ACTIVE_KEY_ID = "key2";
      cryptoModule = await getCryptoModule();

      expect(cryptoModule.isEncryptedWithActiveKey(encrypted)).toBe(false);
    });
  });

  describe("Backward compatibility with ENCRYPTION_KEY fallback", () => {
    test("should use ENCRYPTION_KEY as fallback when ENCRYPTION_KEYS is not set", async () => {
      process.env.ENCRYPTION_KEY = TEST_LEGACY_KEY;

      const cryptoModule = await getCryptoModule();

      const encrypted = cryptoModule.encryptToken("fallback-test");

      // レガシーキーがlegacyというkeyIdで使用される
      expect(cryptoModule.getEncryptionKeyId(encrypted)).toBe("legacy");
      expect(cryptoModule.getActiveKeyId()).toBe("legacy");

      const decrypted = cryptoModule.decryptToken(encrypted);
      expect(decrypted).toBe("fallback-test");
    });

    test("should decrypt legacy format with ENCRYPTION_KEY when ENCRYPTION_KEYS is set", async () => {
      // 両方の環境変数を設定
      process.env.ENCRYPTION_KEY = TEST_LEGACY_KEY;
      process.env.ENCRYPTION_KEYS = JSON.stringify({
        key1: TEST_KEY_1,
      });
      process.env.ENCRYPTION_ACTIVE_KEY_ID = "key1";

      const cryptoModule = await getCryptoModule();

      // レガシー形式のトークンを作成
      const legacyKey = Buffer.from(TEST_LEGACY_KEY, "hex");
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", legacyKey, iv);
      let encrypted = cipher.update("legacy-data", "utf8", "hex");
      encrypted += cipher.final("hex");
      const authTag = cipher.getAuthTag();
      const legacyFormat = `${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted}`;

      // レガシー形式も復号可能
      const decrypted = cryptoModule.decryptToken(legacyFormat);
      expect(decrypted).toBe("legacy-data");

      // 新しい暗号化はkey1で行われる
      const newEncrypted = cryptoModule.encryptToken("new-data");
      expect(cryptoModule.getEncryptionKeyId(newEncrypted)).toBe("key1");
    });
  });

  describe("Error handling", () => {
    test("should throw error when no encryption key is configured", async () => {
      const cryptoModule = await getCryptoModule();

      expect(() => cryptoModule.encryptToken("test")).toThrow(
        /ENCRYPTION_KEYS.*ENCRYPTION_KEY.*required/
      );
    });

    test("should throw error when ENCRYPTION_KEYS is invalid JSON", async () => {
      process.env.ENCRYPTION_KEYS = "not-valid-json";

      const cryptoModule = await getCryptoModule();

      expect(() => cryptoModule.encryptToken("test")).toThrow(
        /ENCRYPTION_KEYS must be valid JSON/
      );
    });

    test("should throw error when key is not valid hex or wrong length", async () => {
      // 無効なhex文字列の場合
      process.env.ENCRYPTION_KEYS = JSON.stringify({
        key1: "tooshort",
      });
      process.env.ENCRYPTION_ACTIVE_KEY_ID = "key1";

      let cryptoModule = await getCryptoModule();

      expect(() => cryptoModule.encryptToken("test")).toThrow(
        /valid hex string/
      );

      // 長さが32バイトでない場合（有効なhexだが短い）
      process.env.ENCRYPTION_KEYS = JSON.stringify({
        key1: "0123456789abcdef", // 8バイト
      });
      cryptoModule = await getCryptoModule();

      expect(() => cryptoModule.encryptToken("test")).toThrow(
        /32 bytes/
      );
    });

    test("should throw error when active key ID not found", async () => {
      process.env.ENCRYPTION_KEYS = JSON.stringify({
        key1: TEST_KEY_1,
      });
      process.env.ENCRYPTION_ACTIVE_KEY_ID = "nonexistent";

      const cryptoModule = await getCryptoModule();

      expect(() => cryptoModule.encryptToken("test")).toThrow(
        /not found in ENCRYPTION_KEYS/
      );
    });
  });
});
