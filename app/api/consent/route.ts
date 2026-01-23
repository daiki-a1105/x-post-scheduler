import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { validateOrigin } from "@/lib/api-utils";
import { NextResponse } from "next/server";
import { z } from "zod";

const consentSchema = z.object({
  consentScheduling: z.boolean(),
});

// 返却フィールドを固定
const consentSelect = {
  id: true,
  consentScheduling: true,
  consentedAt: true,
  revokedAt: true,
} as const;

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
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const validation = consentSchema.safeParse(body);

  if (!validation.success) {
    return NextResponse.json(
      { error: validation.error.errors },
      { status: 400 }
    );
  }

  const { consentScheduling } = validation.data;

  // 既存レコードを確認して、値が変わる場合のみタイムスタンプを更新
  const existing = await prisma.userConsent.findUnique({
    where: { userId: session.user.id },
    select: { consentScheduling: true },
  });

  const now = new Date();
  const valueChanged = existing?.consentScheduling !== consentScheduling;

  const consent = await prisma.userConsent.upsert({
    where: { userId: session.user.id },
    create: {
      userId: session.user.id,
      consentScheduling,
      consentedAt: consentScheduling ? now : null,
      revokedAt: !consentScheduling ? now : null,
    },
    update: {
      consentScheduling,
      // 値が変わった場合のみタイムスタンプを更新
      ...(valueChanged && consentScheduling && { consentedAt: now }),
      ...(valueChanged && !consentScheduling && { revokedAt: now }),
    },
    select: consentSelect,
  });

  return NextResponse.json(consent);
}

export async function GET() {
  const session = await auth();

  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const consent = await prisma.userConsent.findUnique({
    where: { userId: session.user.id },
    select: consentSelect,
  });

  return NextResponse.json(consent);
}
