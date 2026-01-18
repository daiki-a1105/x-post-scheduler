import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { NextResponse } from "next/server";

// ジョブ実行履歴取得
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  const { id } = await params;

  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // 投稿の所有者チェック
  const post = await prisma.scheduledPost.findUnique({
    where: { id },
    select: { userId: true },
  });

  if (!post || post.userId !== session.user.id) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // ジョブ履歴取得（最新10件）
  const jobRuns = await prisma.jobRun.findMany({
    where: { scheduledPostId: id },
    orderBy: { runAt: "desc" },
    take: 10,
    select: {
      id: true,
      runAt: true,
      result: true,
      errorMessage: true,
      errorType: true,
      httpStatus: true,
      retryCount: true,
    },
  });

  return NextResponse.json({ jobRuns });
}
