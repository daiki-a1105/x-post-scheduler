import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { PrismaTransactionClient } from "@/lib/prisma";
import { inngest } from "@/lib/inngest/client";
import { validateOrigin } from "@/lib/api-utils";
import { NextResponse } from "next/server";
import { z } from "zod";

const rescheduleSchema = z.object({
  scheduledAt: z
    .string()
    .datetime()
    .refine(
      (date) => new Date(date) > new Date(),
      { message: "予約日時は現在時刻より後である必要があります" }
    )
    .optional(),
  text: z
    .string()
    .min(1, { message: "投稿内容は1文字以上必要です" })
    .max(280, { message: "投稿内容は280文字以内にしてください" })
    .optional(),
}).refine(
  (data) => data.scheduledAt !== undefined || data.text !== undefined,
  { message: "scheduledAt または text のいずれかが必要です" }
);

// 予約時刻の変更（再スケジュール）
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

  const validation = rescheduleSchema.safeParse(body);
  if (!validation.success) {
    return NextResponse.json({ error: validation.error.errors }, { status: 400 });
  }

  const { scheduledAt, text } = validation.data;
  const newScheduledAt = scheduledAt ? new Date(scheduledAt) : undefined;

  try {
    const result = await prisma.$transaction(async (tx: PrismaTransactionClient) => {
      // 更新データの構築
      const updateData: {
        baseScheduledAt?: Date;
        plannedPublishAt?: Date;
        text?: string;
      } = {};

      if (newScheduledAt) {
        updateData.baseScheduledAt = newScheduledAt;
        updateData.plannedPublishAt = newScheduledAt;
      }

      if (text) {
        updateData.text = text;
      }

      // 条件付き更新: 所有者チェック + SCHEDULED状態チェック
      const updateResult = await tx.scheduledPost.updateMany({
        where: {
          id,
          userId: session.user.id,
          status: "SCHEDULED",
        },
        data: updateData,
      });

      if (updateResult.count === 0) {
        const existing = await tx.scheduledPost.findUnique({
          where: { id },
          select: { userId: true, status: true },
        });

        if (!existing || existing.userId !== session.user.id) {
          throw { error: "Not found", status: 404 } as const;
        }

        throw { error: `時刻変更はSCHEDULED状態の投稿のみ可能です（現在: ${existing.status}）`, status: 400 } as const;
      }

      return { success: true };
    });

    if (!result.success) {
      return NextResponse.json({ error: "Reschedule failed" }, { status: 500 });
    }

    // 更新後のデータを取得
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

    // Inngestに新しいスケジュールを通知
    // 注: Inngestは sleep.until で待機するため、時刻変更を反映するには
    // 新しいイベントを送信してジョブを再作成する必要がある
    // テキストのみの変更の場合は、ジョブ実行時にDBから最新を取得するため再スケジュール不要
    if (post && newScheduledAt) {
      await inngest.send({
        name: "post/rescheduled",
        data: {
          scheduledPostId: post.id,
          userId: session.user.id,
          plannedPublishAt: post.plannedPublishAt.toISOString(),
          text: post.text,
        },
      });
    }

    return NextResponse.json(post);
  } catch (error) {
    if (error && typeof error === "object" && "error" in error && "status" in error) {
      const txError = error as { error: string; status: number };
      return NextResponse.json({ error: txError.error }, { status: txError.status });
    }
    throw error;
  }
}
