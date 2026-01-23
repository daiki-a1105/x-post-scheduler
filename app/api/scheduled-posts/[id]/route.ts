import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { PrismaTransactionClient } from "@/lib/prisma";
import { inngest } from "@/lib/inngest/client";
import { validateOrigin } from "@/lib/api-utils";
import { NextResponse } from "next/server";
import { z } from "zod";

// PATCH リクエストのスキーマ
const patchSchema = z.object({
  action: z.enum(["retry", "revert_to_draft"]),
  scheduledAt: z.string().datetime().optional(), // retry時の新しい予約時刻
});

// 予約投稿詳細取得
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  const { id } = await params;

  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const post = await prisma.scheduledPost.findUnique({
    where: { id },
    select: {
      id: true,
      text: true,
      status: true,
      baseScheduledAt: true,
      plannedPublishAt: true,
      publishedAt: true,
      publishedTweetId: true,
      createdAt: true,
      updatedAt: true,
      userId: true,
      metrics: {
        orderBy: { collectedAt: "desc" },
        take: 1,
      },
    },
  });

  // 存在しない or 他ユーザーの投稿
  if (!post || post.userId !== session.user.id) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json(post);
}

// 予約投稿キャンセル
export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  // CSRF/Origin検証
  const csrfError = validateOrigin(req);
  if (csrfError) return csrfError;

  const session = await auth();
  const { id } = await params;

  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // インタラクティブトランザクションで整合性を保証
  // scheduledPost更新成功後にのみdraftを更新
  try {
    const result = await prisma.$transaction(async (tx: PrismaTransactionClient) => {
      // 条件付き更新：所有者チェック + SCHEDULED状態チェックを含む
      const updateResult = await tx.scheduledPost.updateMany({
        where: {
          id,
          userId: session.user.id,
          status: "SCHEDULED",
        },
        data: { status: "CANCELED" },
      });

      // 更新できなかった場合はロールバック
      if (updateResult.count === 0) {
        // 存在確認
        const existing = await tx.scheduledPost.findUnique({
          where: { id },
          select: { userId: true, status: true },
        });

        if (!existing || existing.userId !== session.user.id) {
          throw { error: "Not found", status: 404 } as const;
        }

        throw { error: `Cannot cancel post with status: ${existing.status}`, status: 400 } as const;
      }

      // scheduledPost更新成功後にのみdraftを更新
      await tx.draft.updateMany({
        where: { scheduledPostId: id, userId: session.user.id },
        data: { status: "CANCELED" },
      });

      return { success: true };
    });

    if (!result.success) {
      return NextResponse.json({ error: "Cancel failed" }, { status: 500 });
    }

    // 更新後のデータを取得して返す
    const post = await prisma.scheduledPost.findUnique({
      where: { id },
      select: {
        id: true,
        text: true,
        status: true,
        baseScheduledAt: true,
        plannedPublishAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    return NextResponse.json(post);
  } catch (error) {
    // トランザクションエラーをHTTPレスポンスに変換
    if (error && typeof error === "object" && "error" in error && "status" in error) {
      const txError = error as { error: string; status: number };
      return NextResponse.json({ error: txError.error }, { status: txError.status });
    }
    throw error;
  }
}

// 失敗投稿の復旧（再試行 or 下書き戻し）
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  // CSRF/Origin検証
  const csrfError = validateOrigin(req);
  if (csrfError) return csrfError;

  const session = await auth();
  const { id } = await params;

  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // リクエストボディの解析
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const validation = patchSchema.safeParse(body);
  if (!validation.success) {
    return NextResponse.json({ error: validation.error.errors }, { status: 400 });
  }

  const { action, scheduledAt } = validation.data;

  try {
    if (action === "retry") {
      // 再試行: FAILED -> SCHEDULED に戻し、新しいスケジュールでInngestイベント送信
      const newScheduledAt = scheduledAt ? new Date(scheduledAt) : new Date(Date.now() + 5 * 60 * 1000); // デフォルト: 5分後

      if (newScheduledAt <= new Date()) {
        return NextResponse.json({ error: "予約時刻は現在時刻より後である必要があります" }, { status: 400 });
      }

      const result = await prisma.$transaction(async (tx: PrismaTransactionClient) => {
        // 条件付き更新: 所有者チェック + FAILED状態チェック
        const updateResult = await tx.scheduledPost.updateMany({
          where: {
            id,
            userId: session.user.id,
            status: "FAILED",
          },
          data: {
            status: "SCHEDULED",
            baseScheduledAt: newScheduledAt,
            plannedPublishAt: newScheduledAt,
            retryCount: { increment: 1 },
            lastErrorCode: null,
            lastErrorMessage: null,
          },
        });

        if (updateResult.count === 0) {
          const existing = await tx.scheduledPost.findUnique({
            where: { id },
            select: { userId: true, status: true },
          });

          if (!existing || existing.userId !== session.user.id) {
            throw { error: "Not found", status: 404 } as const;
          }

          throw { error: `再試行はFAILED状態の投稿のみ可能です（現在: ${existing.status}）`, status: 400 } as const;
        }

        // PostSentMarkerをリセット（再投稿可能に）
        await tx.postSentMarker.deleteMany({
          where: { scheduledPostId: id },
        });

        return { success: true };
      });

      if (!result.success) {
        return NextResponse.json({ error: "Retry failed" }, { status: 500 });
      }

      // Inngestイベント送信
      const post = await prisma.scheduledPost.findUnique({
        where: { id },
        select: { id: true, text: true, plannedPublishAt: true },
      });

      if (post) {
        await inngest.send({
          name: "post/scheduled",
          data: {
            scheduledPostId: post.id,
            userId: session.user.id,
            plannedPublishAt: post.plannedPublishAt.toISOString(),
            text: post.text,
          },
        });
      }

      // 更新後のデータを返す
      const updatedPost = await prisma.scheduledPost.findUnique({
        where: { id },
        select: {
          id: true,
          text: true,
          status: true,
          baseScheduledAt: true,
          plannedPublishAt: true,
          retryCount: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      return NextResponse.json(updatedPost);

    } else if (action === "revert_to_draft") {
      // 下書き戻し: FAILED -> 下書きに新規作成 + ScheduledPostを CANCELED に
      const result = await prisma.$transaction(async (tx: PrismaTransactionClient) => {
        // 投稿取得
        const post = await tx.scheduledPost.findUnique({
          where: { id },
          select: { id: true, text: true, status: true, userId: true },
        });

        if (!post || post.userId !== session.user.id) {
          throw { error: "Not found", status: 404 } as const;
        }

        if (post.status !== "FAILED") {
          throw { error: `下書き戻しはFAILED状態の投稿のみ可能です（現在: ${post.status}）`, status: 400 } as const;
        }

        // ScheduledPostをCANCELEDに
        await tx.scheduledPost.update({
          where: { id },
          data: { status: "CANCELED" },
        });

        // 新しい下書きを作成
        const draft = await tx.draft.create({
          data: {
            userId: session.user.id,
            text: post.text,
            status: "DRAFT",
          },
          select: {
            id: true,
            text: true,
            status: true,
            createdAt: true,
            updatedAt: true,
          },
        });

        return { draft };
      });

      return NextResponse.json({
        message: "下書きに戻しました",
        draft: result.draft,
      });
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (error) {
    if (error && typeof error === "object" && "error" in error && "status" in error) {
      const txError = error as { error: string; status: number };
      return NextResponse.json({ error: txError.error }, { status: txError.status });
    }
    throw error;
  }
}
