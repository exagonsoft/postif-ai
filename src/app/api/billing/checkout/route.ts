import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth";
import { createBillingCheckout } from "@/lib/subscriptions";
import { getActivePaymentProvider } from "@/lib/payments/settings";
import { requestManualPayment } from "@/lib/payments/manual";
import { BillingError } from "@/lib/paypal";
export const runtime = "nodejs";
export async function POST(request: Request) {
  try {
    const ctx = await getAuthContext();
    if (!ctx?.workspace) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (ctx.memberRole !== "owner") return NextResponse.json({ error: "Only the workspace owner can manage subscriptions." }, { status: 403 });
    const body = await request.json();
    if (typeof body.planSlug !== "string" || !["monthly", "annual"].includes(body.billingCycle) || !Number.isSafeInteger(body.catalogVersionId)) return NextResponse.json({ error: "Choose a published paid catalog version and billing cycle." }, { status: 400 });
    const interval = body.billingCycle === "annual" ? "year" : "month";
    const provider = await getActivePaymentProvider();
    if (provider === "none") throw new BillingError("New purchases are paused. Contact support.", 503);
    if (provider === "manual") return NextResponse.json(await requestManualPayment(ctx.workspace.id, ctx.user.email, body.planSlug, interval, body.catalogVersionId));
    const url = await createBillingCheckout(ctx.workspace.id, body.planSlug, interval, body.catalogVersionId, body.replacePaid === true);
    return NextResponse.json({ url });
  } catch (error) {
    return NextResponse.json({ error: error instanceof BillingError ? error.message : "Checkout could not be created. Please retry." }, { status: error instanceof BillingError ? error.status : 502 });
  }
}
