import { auth, getTokenStatus } from "@/lib/auth";
import { NextResponse } from "next/server";

// トークン状態を取得
export async function GET() {
  const session = await auth();

  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const tokenStatus = await getTokenStatus(session.user.id);

  return NextResponse.json({
    status: tokenStatus.status,
    needsReauth: tokenStatus.needsReauth,
    isExpired: tokenStatus.isExpired,
    lastError: tokenStatus.lastError,
    statusUpdatedAt: tokenStatus.statusUpdatedAt,
  });
}
