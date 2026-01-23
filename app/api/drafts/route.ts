import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { validateOrigin } from "@/lib/api-utils";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

const draftSchema = z.object({
  text: z.string().trim().min(1, "テキストは必須です").max(280, "280文字以内で入力してください"),
});

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

// 下書き一覧取得（ページネーション対応）
export async function GET(req: NextRequest) {
  const session = await auth();

  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // クエリパラメータ取得
  const { searchParams } = new URL(req.url);
  const cursor = searchParams.get("cursor");
  const limitParam = searchParams.get("limit");
  const limit = Math.min(
    Math.max(1, parseInt(limitParam ?? String(DEFAULT_LIMIT), 10) || DEFAULT_LIMIT),
    MAX_LIMIT
  );

  // カーソルベースのページネーション（updatedAt + id の複合ソート）
  // cursorは "updatedAt_id" 形式で渡される想定
  let cursorFilter = {};
  if (cursor) {
    const [cursorUpdatedAt, cursorId] = cursor.split("_");
    if (cursorUpdatedAt && cursorId) {
      const cursorDate = new Date(cursorUpdatedAt);
      if (!isNaN(cursorDate.getTime())) {
        cursorFilter = {
          OR: [
            { updatedAt: { lt: cursorDate } },
            {
              updatedAt: cursorDate,
              id: { lt: cursorId },
            },
          ],
        };
      }
    }
  }

  const drafts = await prisma.draft.findMany({
    where: {
      userId: session.user.id,
      status: "DRAFT",
      ...cursorFilter,
    },
    select: {
      id: true,
      text: true,
      status: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take: limit + 1, // 次ページ判定用に1件多く取得
  });

  // 次ページ有無の判定
  const hasNextPage = drafts.length > limit;
  const items = hasNextPage ? drafts.slice(0, limit) : drafts;
  const lastItem = items[items.length - 1];
  const nextCursor = hasNextPage && lastItem
    ? `${lastItem.updatedAt.toISOString()}_${lastItem.id}`
    : null;

  return NextResponse.json({
    items,
    nextCursor,
    hasNextPage,
  });
}

// 新規下書き作成
export async function POST(req: Request) {
  // CSRF/Origin検証
  const csrfError = validateOrigin(req);
  if (csrfError) return csrfError;

  const session = await auth();

  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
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

  const validation = draftSchema.safeParse(body);

  if (!validation.success) {
    return NextResponse.json(
      { error: validation.error.errors },
      { status: 400 }
    );
  }

  const { text } = validation.data;

  // 返却フィールドを限定（内部情報を含めない）
  const draft = await prisma.draft.create({
    data: {
      userId: session.user.id,
      text,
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

  return NextResponse.json(draft, { status: 201 });
}
