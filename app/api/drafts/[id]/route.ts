import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { validateOrigin } from "@/lib/api-utils";
import { NextResponse } from "next/server";
import { z } from "zod";

const draftSchema = z.object({
  text: z.string().trim().min(1, "テキストは必須です").max(280, "280文字以内で入力してください"),
});

// 返却フィールドを固定
const draftSelect = {
  id: true,
  text: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} as const;

// 下書き取得
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  const { id } = await params;

  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const draft = await prisma.draft.findUnique({
    where: { id },
    select: { ...draftSelect, userId: true },
  });

  // 存在しない or 他ユーザーの下書き
  if (!draft || draft.userId !== session.user.id) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // userIdは返却しない
  const { userId: _, ...result } = draft;
  return NextResponse.json(result);
}

// 下書き更新
export async function PUT(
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

  // 不正JSON対応
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const validation = draftSchema.safeParse(body);

  if (!validation.success) {
    return NextResponse.json(
      { error: validation.error.errors },
      { status: 400 }
    );
  }

  const { text } = validation.data;

  // 原子的更新：所有者チェック + DRAFT状態チェックを含む
  const updateResult = await prisma.draft.updateMany({
    where: {
      id,
      userId: session.user.id,
      status: "DRAFT", // 予約済み/キャンセル済みは更新不可
    },
    data: { text },
  });

  if (updateResult.count === 0) {
    // 存在確認
    const existing = await prisma.draft.findUnique({
      where: { id },
      select: { userId: true, status: true },
    });

    if (!existing || existing.userId !== session.user.id) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    return NextResponse.json(
      { error: `Cannot update draft with status: ${existing.status}` },
      { status: 400 }
    );
  }

  // 更新後のデータを取得
  const draft = await prisma.draft.findUnique({
    where: { id },
    select: draftSelect,
  });

  return NextResponse.json(draft);
}

// 下書き削除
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

  // 原子的削除：所有者チェック + DRAFT状態チェックを含む
  const deleteResult = await prisma.draft.deleteMany({
    where: {
      id,
      userId: session.user.id,
      status: "DRAFT", // 予約済み/キャンセル済みは削除不可
    },
  });

  if (deleteResult.count === 0) {
    // 存在確認
    const existing = await prisma.draft.findUnique({
      where: { id },
      select: { userId: true, status: true },
    });

    if (!existing || existing.userId !== session.user.id) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    return NextResponse.json(
      { error: `Cannot delete draft with status: ${existing.status}` },
      { status: 400 }
    );
  }

  return NextResponse.json({ success: true });
}
