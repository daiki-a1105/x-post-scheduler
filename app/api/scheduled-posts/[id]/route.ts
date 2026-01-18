import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { PrismaTransactionClient } from "@/lib/prisma";
import { NextResponse } from "next/server";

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
