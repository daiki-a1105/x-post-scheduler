// Auth.js v5 設定

import NextAuth from "next-auth";
import { PrismaAdapter } from "@auth/prisma-adapter";
import Twitter from "next-auth/providers/twitter";
import type { AdapterAccount } from "next-auth/adapters";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { encryptToken, decryptToken } from "@/lib/crypto";
import { logger } from "@/lib/logger";

// 環境変数の必須チェック（ランタイムのみ、ビルド時はスキップ）
function validateEnvVars() {
  const requiredEnvVars = ["AUTH_TWITTER_ID", "AUTH_TWITTER_SECRET"] as const;
  for (const envVar of requiredEnvVars) {
    if (!process.env[envVar]) {
      throw new Error(`Missing required environment variable: ${envVar}`);
    }
  }
  // 本番環境でのセキュリティ必須チェック
  if (process.env.NODE_ENV === "production" && !process.env.AUTH_SECRET) {
    throw new Error(
      "AUTH_SECRET is required in production. " +
      "Generate with: openssl rand -base64 32"
    );
  }
}

// 本番環境では起動時に必須環境変数を検証
// ビルドフェーズ（NEXT_PHASE）とプレビュー環境は除外
const isRuntimeProduction =
  process.env.NODE_ENV === "production" &&
  process.env.VERCEL_ENV !== "preview" &&
  !process.env.NEXT_PHASE; // ビルド中はNEXT_PHASEが設定される
if (isRuntimeProduction) {
  validateEnvVars();
}

// トークンレスポンスのスキーマ検証
const tokenResponseSchema = z.object({
  access_token: z.string(),
  expires_in: z.coerce.number().int().positive(),
  refresh_token: z.string().optional(),
});

// 暗号化トークンのパターン
// 新形式: v1:keyId:iv:authTag:ciphertext（鍵ローテーション対応）
// 旧形式: iv:authTag:ciphertext（後方互換性）
// IV: 12bytes(24hex)、AuthTag: 16bytes(32hex)
const ENCRYPTED_TOKEN_PATTERN_V1 = /^v1:[a-zA-Z0-9_-]+:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/i;
const ENCRYPTED_TOKEN_PATTERN_LEGACY = /^[0-9a-f]{24,32}:[0-9a-f]{32}:[0-9a-f]+$/i;
const ENCRYPTED_TOKEN_PATTERN = new RegExp(
  `(${ENCRYPTED_TOKEN_PATTERN_V1.source})|(${ENCRYPTED_TOKEN_PATTERN_LEGACY.source})`,
  "i"
);

type EncryptableAccountTokens = {
  access_token?: string | null;
  refresh_token?: string | null;
  id_token?: string | null;
};

// トークンが既に暗号化されているか判定
function isEncrypted(token: string | null | undefined): boolean {
  return !!token && ENCRYPTED_TOKEN_PATTERN.test(token);
}

// アカウントトークンを暗号化（既に暗号化済みの場合はスキップ）
function encryptAccountTokens<T extends EncryptableAccountTokens>(account: T): T {
  const encrypted = { ...account } as T;
  if (encrypted.access_token && !isEncrypted(encrypted.access_token)) {
    encrypted.access_token = encryptToken(encrypted.access_token);
  }
  if (encrypted.refresh_token && !isEncrypted(encrypted.refresh_token)) {
    encrypted.refresh_token = encryptToken(encrypted.refresh_token);
  }
  if (encrypted.id_token && !isEncrypted(encrypted.id_token)) {
    encrypted.id_token = encryptToken(encrypted.id_token);
  }
  return encrypted;
}

// トークン復号（暗号化されていない場合はそのまま返す、失敗時はnull）
function decryptTokenSafe(token: string): string | null {
  if (!ENCRYPTED_TOKEN_PATTERN.test(token)) {
    return token;
  }
  try {
    return decryptToken(token);
  } catch (error) {
    console.error("Token decryption failed:", error);
    return null;
  }
}

// Prisma Adapterを拡張して書き込み時に暗号化
const baseAdapter = PrismaAdapter(prisma);
const adapter = {
  ...baseAdapter,
  // 新規アカウント連携時
  async linkAccount(account: AdapterAccount) {
    const encryptedAccount = encryptAccountTokens(account);
    await baseAdapter.linkAccount!(encryptedAccount);
    return encryptedAccount;
  },
  // トークン更新時（再サインイン、リフレッシュ等）
  async updateAccount(
    account: Partial<AdapterAccount> & Pick<AdapterAccount, "provider" | "providerAccountId">
  ) {
    const encryptedAccount = encryptAccountTokens(account);
    // @ts-expect-error - PrismaAdapter may not have updateAccount in type definition
    if (baseAdapter.updateAccount) {
      // @ts-expect-error - same as above
      return baseAdapter.updateAccount(encryptedAccount);
    }
    // Fallback: 直接Prisma更新
    return prisma.account.update({
      where: {
        provider_providerAccountId: {
          provider: encryptedAccount.provider,
          providerAccountId: encryptedAccount.providerAccountId,
        },
      },
      data: encryptedAccount,
    });
  },
};

export const { handlers, signIn, signOut, auth } = NextAuth({
  adapter,
  providers: [
    Twitter({
      clientId: process.env.AUTH_TWITTER_ID!,
      clientSecret: process.env.AUTH_TWITTER_SECRET!,
      authorization: {
        url: "https://twitter.com/i/oauth2/authorize",
        params: {
          scope: "tweet.read tweet.write users.read offline.access",
        },
      },
    }),
  ],
  callbacks: {
    async session({ session, user, token }) {
      // user（DB戦略）またはtoken.sub（JWT戦略）から安全に取得
      const userId = user?.id ?? token?.sub;
      if (session.user && userId) {
        session.user.id = userId;
      }
      return session;
    },
  },
  events: {
    async signIn({ user, isNewUser }) {
      // 新規ユーザーのみ同意を作成（ログインごとの不要なDB更新を回避）
      if (user.id && isNewUser) {
        try {
          await prisma.userConsent.create({
            data: {
              userId: user.id,
              consentScheduling: true,
              consentedAt: new Date(),
            },
          });
        } catch (error) {
          // 同意作成失敗はログイン自体をブロックしない
          logger.error("Failed to create user consent", {
            userId: user.id,
            error: error instanceof Error ? error.message : "Unknown error",
          });
        }
      }
    },
    async linkAccount({ account, profile }) {
      // X固有情報（username）のみ更新（トークンはadapter.linkAccountで暗号化済み）
      const username = (profile as { data?: { username?: string } })?.data?.username;
      if (username) {
        try {
          await prisma.account.update({
            where: {
              provider_providerAccountId: {
                provider: account.provider,
                providerAccountId: account.providerAccountId,
              },
            },
            data: { username },
          });
        } catch (error) {
          // username更新失敗はアカウント連携自体をブロックしない
          logger.error("Failed to update account username", {
            provider: account.provider,
            error: error instanceof Error ? error.message : "Unknown error",
          });
        }
      }
    },
  },
  pages: {
    signIn: "/login",
  },
});

// トークンリフレッシュ関数
export async function refreshXAccessToken(account: {
  id: string;
  refresh_token: string | null;
}) {
  // 環境変数チェック
  validateEnvVars();

  logger.auth.tokenRefresh(account.id, false); // 開始ログ

  if (!account.refresh_token) {
    await markTokenAsInvalid(account.id, "No refresh token available");
    const err = new Error("No refresh token available") as Error & { name: string };
    err.name = "NonRetriableError";
    throw err;
  }

  // 暗号化トークンの復号
  const decryptedRefreshToken = decryptTokenSafe(account.refresh_token);
  if (!decryptedRefreshToken) {
    await markTokenAsInvalid(account.id, "Failed to decrypt refresh token");
    const err = new Error("Failed to decrypt refresh token. Re-authentication required.") as Error & { name: string };
    err.name = "NonRetriableError";
    throw err;
  }

  const response = await fetch("https://api.x.com/2/oauth2/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${Buffer.from(
        `${process.env.AUTH_TWITTER_ID}:${process.env.AUTH_TWITTER_SECRET}`
      ).toString("base64")}`,
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: decryptedRefreshToken,
      client_id: process.env.AUTH_TWITTER_ID!,
    }),
  });

  // レスポンスのJSON解析
  let tokenResponse: unknown;
  try {
    tokenResponse = await response.json();
  } catch {
    tokenResponse = null;
  }

  // HTTPエラーハンドリング（429/5xxはリトライ可能）
  if (!response.ok) {
    const errorMessage = `Token refresh failed with status ${response.status}`;
    logger.error("Token refresh failed", {
      accountId: account.id,
      httpStatus: response.status,
      response: JSON.stringify(tokenResponse).substring(0, 200),
    });

    const err = new Error("Failed to refresh token") as Error & { httpStatus?: number; name: string };
    err.httpStatus = response.status;

    if (response.status === 429 || response.status >= 500) {
      // リトライ可能なエラー（トークン状態は更新しない）
      throw err;
    }

    // 400/401/403などは恒久的エラー → トークン状態を更新
    await markTokenAsInvalid(account.id, errorMessage);
    err.name = "NonRetriableError";
    throw err;
  }

  // トークンレスポンスのスキーマ検証
  const parsedTokens = tokenResponseSchema.safeParse(tokenResponse);
  if (!parsedTokens.success) {
    await markTokenAsInvalid(account.id, "Invalid token response format");
    const err = new Error("Invalid token response") as Error & { name: string; issues?: z.ZodIssue[] };
    err.name = "NonRetriableError";
    err.issues = parsedTokens.error.issues;
    throw err;
  }

  const tokens = parsedTokens.data;

  // 楽観ロック：古いrefresh_tokenを条件に含めて更新（競合検出）
  const updated = await prisma.account.updateMany({
    where: {
      id: account.id,
      refresh_token: account.refresh_token, // 古いトークンと一致する場合のみ更新
    },
    data: {
      access_token: encryptToken(tokens.access_token),
      refresh_token: tokens.refresh_token
        ? encryptToken(tokens.refresh_token)
        : account.refresh_token,
      expires_at: Math.floor(Date.now() / 1000) + tokens.expires_in,
      // トークン状態をVALIDにリセット
      tokenStatus: "VALID",
      tokenStatusUpdatedAt: new Date(),
      lastTokenError: null,
    },
  });

  if (updated.count === 0) {
    logger.warn("Token was already refreshed by another process", { accountId: account.id });
    // 最新のトークンを再取得
    const latestAccount = await prisma.account.findUnique({
      where: { id: account.id },
      select: { access_token: true },
    });
    if (latestAccount?.access_token) {
      const decrypted = decryptTokenSafe(latestAccount.access_token);
      if (decrypted) return decrypted;
    }
    return tokens.access_token;
  }

  logger.auth.tokenRefresh(account.id, true); // 成功ログ
  return tokens.access_token;
}

// トークンを無効状態にマーク
async function markTokenAsInvalid(accountId: string, errorMessage: string) {
  logger.error("Marking token as invalid", { accountId, error: errorMessage });

  try {
    await prisma.account.update({
      where: { id: accountId },
      data: {
        tokenStatus: "REFRESH_FAILED",
        tokenStatusUpdatedAt: new Date(),
        lastTokenError: errorMessage.substring(0, 500),
      },
    });
  } catch (e) {
    logger.error("Failed to update token status", {
      accountId,
      error: e instanceof Error ? e.message : "Unknown",
    });
  }
}

// ユーザーのトークン状態を取得
export async function getTokenStatus(userId: string) {
  const account = await prisma.account.findFirst({
    where: {
      userId,
      provider: "twitter",
    },
    select: {
      id: true,
      tokenStatus: true,
      tokenStatusUpdatedAt: true,
      lastTokenError: true,
      expires_at: true,
    },
  });

  if (!account) {
    return { status: "NOT_CONNECTED" as const, needsReauth: true };
  }

  const isExpired = account.expires_at
    ? account.expires_at < Math.floor(Date.now() / 1000)
    : false;

  return {
    status: account.tokenStatus,
    needsReauth: account.tokenStatus !== "VALID",
    isExpired,
    lastError: account.lastTokenError,
    statusUpdatedAt: account.tokenStatusUpdatedAt,
  };
}

// 再認証後にトークン状態をリセット
export async function resetTokenStatus(accountId: string) {
  logger.info("Resetting token status after re-authentication", { accountId });

  await prisma.account.update({
    where: { id: accountId },
    data: {
      tokenStatus: "VALID",
      tokenStatusUpdatedAt: new Date(),
      lastTokenError: null,
    },
  });
}
