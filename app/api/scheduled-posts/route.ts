import { auth } from "@/lib/auth";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { inngest } from "@/lib/inngest/client";
import { validateOrigin } from "@/lib/api-utils";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

const scheduleSchema = z.object({
  draftId: z.string().cuid(),
  baseScheduledAt: z
    .string()
    .datetime()
    .refine(
      (date) => new Date(date) > new Date(),
      { message: "予約日時は現在時刻より後である必要があります" }
    ),
});

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

// 返却フィールドを固定
const scheduledPostSelect = {
  id: true,
  text: true,
  status: true,
  baseScheduledAt: true,
  plannedPublishAt: true,
  publishedAt: true,
  publishedTweetId: true,
  lastErrorCode: true,
  lastErrorMessage: true,
  retryCount: true,
  createdAt: true,
  updatedAt: true,
} as const;

// HTTPエラー用クラス（スタックトレース保持）
class HttpError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message);
    this.name = "HttpError";
  }
}

// 予約投稿一覧取得（ページネーション対応）
export async function GET(req: NextRequest) {
  const session = await auth();

  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const statusParam = searchParams.get("status");
  const cursor = searchParams.get("cursor");
  const limitParam = searchParams.get("limit");
  const startDateParam = searchParams.get("startDate");
  const endDateParam = searchParams.get("endDate");
  const metricsParam = searchParams.get("metrics");
  const limit = Math.min(
    Math.max(1, parseInt(limitParam ?? String(DEFAULT_LIMIT), 10) || DEFAULT_LIMIT),
    MAX_LIMIT
  );

  const validStatuses = ["SCHEDULED", "PUBLISHING", "PUBLISHED", "FAILED", "CANCELED"] as const;
  const status = statusParam && validStatuses.includes(statusParam as typeof validStatuses[number])
    ? (statusParam as typeof validStatuses[number])
    : null;

  // 日付フィルタの検証
  const startDate = startDateParam ? new Date(startDateParam) : null;
  const endDate = endDateParam ? new Date(endDateParam) : null;

  // 無効な日付はnullとして扱う
  const validStartDate = startDate && !isNaN(startDate.getTime()) ? startDate : null;
  const validEndDate = endDate && !isNaN(endDate.getTime()) ? endDate : null;

  // endDateは日の終わりまでを含める
  if (validEndDate) {
    validEndDate.setHours(23, 59, 59, 999);
  }

  // カーソルベースのページネーション（plannedPublishAt + id の複合ソート）
  // cursorは "plannedPublishAt_id" 形式
  let cursorFilter = {};
  if (cursor) {
    const [cursorPublishAt, cursorId] = cursor.split("_");
    if (cursorPublishAt && cursorId) {
      const cursorDate = new Date(cursorPublishAt);
      if (!isNaN(cursorDate.getTime())) {
        cursorFilter = {
          OR: [
            { plannedPublishAt: { gt: cursorDate } },
            {
              plannedPublishAt: cursorDate,
              id: { gt: cursorId },
            },
          ],
        };
      }
    }
  }

  const metricsSelect =
    metricsParam === "all"
      ? {
          orderBy: { collectedAt: "asc" as const },
          select: {
            id: true,
            collectedAt: true,
            publicMetrics: true,
          },
        }
      : {
          orderBy: { collectedAt: "desc" as const },
          take: 1,
          select: {
            id: true,
            collectedAt: true,
            publicMetrics: true,
          },
        };

  const scheduledPosts = await prisma.scheduledPost.findMany({
    where: {
      userId: session.user.id,
      ...(status ? { status } : {}),
      ...(validStartDate || validEndDate ? {
        plannedPublishAt: {
          ...(validStartDate ? { gte: validStartDate } : {}),
          ...(validEndDate ? { lte: validEndDate } : {}),
        },
      } : {}),
      ...cursorFilter,
    },
    select: {
      ...scheduledPostSelect,
      metrics: metricsSelect,
    },
    orderBy: [{ plannedPublishAt: "asc" }, { id: "asc" }],
    take: limit + 1,
  });

  const hasNextPage = scheduledPosts.length > limit;
  const items = hasNextPage ? scheduledPosts.slice(0, limit) : scheduledPosts;
  const lastItem = items[items.length - 1];
  const nextCursor = hasNextPage && lastItem
    ? `${lastItem.plannedPublishAt.toISOString()}_${lastItem.id}`
    : null;

  return NextResponse.json({
    items,
    nextCursor,
    hasNextPage,
  });
}

// 予約投稿作成
export async function POST(req: Request) {
  // CSRF/Origin検証
  const csrfError = validateOrigin(req);
  if (csrfError) return csrfError;

  const session = await auth();

  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // 同意チェック
  const consent = await prisma.userConsent.findUnique({
    where: { userId: session.user.id },
    select: { consentScheduling: true },
  });

  if (!consent?.consentScheduling) {
    return NextResponse.json(
      { error: "Scheduling consent required" },
      { status: 403 }
    );
  }

  // 不正JSON対応
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON" },
      { status: 400 }
    );
  }

  const validation = scheduleSchema.safeParse(body);

  if (!validation.success) {
    return NextResponse.json(
      { error: validation.error.errors },
      { status: 400 }
    );
  }

  const { draftId, baseScheduledAt } = validation.data;

  // トランザクション内で下書き取得・チェック・予約作成を実行（二重予約防止）
  try {
    const result = await prisma.$transaction(async (tx: PrismaTransactionClient) => {
      // 下書き取得（所有者チェック + 状態チェック）
      const draft = await tx.draft.findUnique({
        where: { id: draftId },
        select: { id: true, text: true, status: true, userId: true },
      });

      if (!draft || draft.userId !== session.user.id) {
        throw new HttpError("Draft not found", 404);
      }

      if (draft.status !== "DRAFT") {
        throw new HttpError(`この下書きは既に${draft.status}状態です`, 400);
      }

      // 予約投稿作成
      const post = await tx.scheduledPost.create({
        data: {
          userId: session.user.id,
          text: draft.text,
          baseScheduledAt: new Date(baseScheduledAt),
          plannedPublishAt: new Date(baseScheduledAt), // P0: NPTなし
          status: "SCHEDULED",
        },
        select: scheduledPostSelect,
      });

      // 下書きを予約済みに（条件付き更新で競合防止）
      const updated = await tx.draft.updateMany({
        where: {
          id: draftId,
          userId: session.user.id,
          status: "DRAFT", // 再度チェック
        },
        data: {
          status: "SCHEDULED",
          scheduledPostId: post.id,
        },
      });

      if (updated.count === 0) {
        // 競合発生（別リクエストが先に処理）
        throw new HttpError("Draft was already scheduled by another request", 409);
      }

      return { post };
    });

    const scheduledPost = result.post;

    // Inngestイベント送信（トランザクション外で実行）
    try {
      await inngest.send({
        name: "post/scheduled",
        data: {
          scheduledPostId: scheduledPost.id,
          userId: session.user.id,
          plannedPublishAt: scheduledPost.plannedPublishAt.toISOString(),
          text: scheduledPost.text,
        },
      });
    } catch (error) {
      console.error("Failed to send Inngest event:", error);
      // イベント送信失敗時は状態を一貫して更新
      // ScheduledPostをFAILEDに、DraftをDRAFTに戻す
      await prisma.$transaction([
        prisma.scheduledPost.update({
          where: { id: scheduledPost.id },
          data: {
            status: "FAILED",
            lastErrorMessage: "Failed to queue job for execution",
          },
        }),
        prisma.draft.updateMany({
          where: { scheduledPostId: scheduledPost.id },
          data: {
            status: "DRAFT",
            scheduledPostId: null,
          },
        }),
      ]);
      return NextResponse.json(
        { error: "Failed to schedule post. Please try again." },
        { status: 500 }
      );
    }

    return NextResponse.json(scheduledPost);
  } catch (error) {
    // HttpErrorをHTTPレスポンスに変換
    if (error instanceof HttpError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}
