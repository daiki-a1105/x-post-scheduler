// Auth.js v5 設定

import NextAuth from "next-auth";
import { PrismaAdapter } from "@auth/prisma-adapter";
import Twitter from "next-auth/providers/twitter";
import type { AdapterAccount } from "next-auth/adapters";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { encryptToken, decryptToken } from "@/lib/crypto";

// 環境変数の必須チェック（ランタイムのみ、ビルド時はスキップ）
function validateEnvVars() {
  const requiredEnvVars = ["AUTH_TWITTER_ID", "AUTH_TWITTER_SECRET"] as const;
  for (const envVar of requiredEnvVars) {
    if (!process.env[envVar]) {
      throw new Error(`Missing required environment variable: ${envVar}`);
    }
  }
}

// トークンレスポンスのスキーマ検証
const tokenResponseSchema = z.object({
  access_token: z.string(),
  expires_in: z.coerce.number().int().positive(),
  refresh_token: z.string().optional(),
});

// 暗号化トークンのパターン（iv:authTag:ciphertext形式）
// IV: 12bytes(24hex) または 16bytes(32hex) を許容（後方互換性）
const ENCRYPTED_TOKEN_PATTERN = /^[0-9a-f]{24,32}:[0-9a-f]{32}:[0-9a-f]+$/i;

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
    async linkAccount({ account, profile }) {
      // X固有情報（username）のみ更新（トークンはadapter.linkAccountで暗号化済み）
      const username = (profile as { data?: { username?: string } })?.data?.username;
      if (username) {
        await prisma.account.update({
          where: {
            provider_providerAccountId: {
              provider: account.provider,
              providerAccountId: account.providerAccountId,
            },
          },
          data: { username },
        });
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

  if (!account.refresh_token) {
    const err = new Error("No refresh token available") as Error & { name: string };
    err.name = "NonRetriableError";
    throw err;
  }

  // 暗号化トークンの復号
  const decryptedRefreshToken = decryptTokenSafe(account.refresh_token);
  if (!decryptedRefreshToken) {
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
    const err = new Error("Failed to refresh token") as Error & { httpStatus?: number; name: string };
    err.httpStatus = response.status;
    if (response.status === 429 || response.status >= 500) {
      // リトライ可能なエラー
      throw err;
    }
    // 400/401/403などは恒久的エラー
    err.name = "NonRetriableError";
    throw err;
  }

  // トークンレスポンスのスキーマ検証
  const parsedTokens = tokenResponseSchema.safeParse(tokenResponse);
  if (!parsedTokens.success) {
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
    },
  });

  if (updated.count === 0) {
    console.warn("Token was already refreshed by another process");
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

  return tokens.access_token;
}
