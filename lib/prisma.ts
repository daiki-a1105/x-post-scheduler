// Prisma Client Singleton（開発時のHMR対策）

import { PrismaClient, Prisma } from "@prisma/client";

// globalThis を使用（Edge/非Nodeランタイム互換性）
const globalForPrisma = globalThis as { prisma?: PrismaClient };

export const prisma = globalForPrisma.prisma ?? new PrismaClient();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;

// トランザクションクライアントの型（Prisma公式型を使用）
export type PrismaTransactionClient = Prisma.TransactionClient;
