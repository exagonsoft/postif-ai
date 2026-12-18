import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth";
import { completePayPalCreditPack, requestCreditPack, withdrawCreditPacks } from "@/lib/credit-packs";
import { BillingError } from "@/lib/paypal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

/** Extra AI credits: start a purchase, finish a PayPal purchase after approval, or withdraw a manual request. */
export async function POST(request: Request) {
  try {
    const ctx = await getAuthContext();
    if (!ctx?.workspace) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
    if (ctx.memberRole !== "owner") return NextResponse.json({ error: "Only the workspace owner can buy AI credits." }, { status: 403, headers });
    const body = await request.json().catch(() => null) as { action?: unknown; packId?: unknown; orderId?: unknown } | null;
    if (body?.action === "buy") return NextResponse.json(await requestCreditPack(ctx.workspace.id, ctx.user.email, body.packId), { headers });
    if (body?.action === "complete" && typeof body.orderId === "string") return NextResponse.json(await completePayPalCreditPack(body.orderId, ctx.workspace.id), { headers });
    if (body?.action === "withdraw") return NextResponse.json({ withdrawn: await withdrawCreditPacks(ctx.workspace.id) }, { headers });
    return NextResponse.json({ error: "Unknown credit pack action." }, { status: 400, headers });
  } catch (error) {
    if (!(error instanceof BillingError)) console.error("Credit pack purchase failed", { type: error instanceof Error ? error.name : "unknown" });
    return NextResponse.json({ error: error instanceof BillingError ? error.message : "The purchase could not be started. Nothing was charged; retry." },
      { status: error instanceof BillingError ? error.status : 502, headers });
  }
}
