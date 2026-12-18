import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth";
import { BillingError } from "@/lib/paypal";
import { clearPayPalCredentials, getPaymentGatewayAdmin, savePaymentSettings, savePayPalCredentials } from "@/lib/payments/settings";
import { getManualPaymentsOverview, recordManualPayment, voidManualPayment } from "@/lib/payments/manual";
import { getCreditPacksOverview, recordCreditPackPayment, voidCreditPackPayment } from "@/lib/credit-packs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store" };

async function snapshot(actor: Awaited<ReturnType<typeof getAuthContext>>) {
  const [gateway, manual, packs] = await Promise.all([getPaymentGatewayAdmin(actor), getManualPaymentsOverview(actor), getCreditPacksOverview(actor)]);
  return { gateway, manual, packs };
}
function failure(error: unknown) {
  if (!(error instanceof BillingError)) console.error("Payment administration failed", { type: error instanceof Error ? error.name : "unknown" });
  return NextResponse.json({ error: error instanceof BillingError ? error.message : "Payment administration failed. Nothing was changed; retry." },
    { status: error instanceof BillingError ? error.status : 500, headers });
}
export async function GET() {
  try { return NextResponse.json(await snapshot(await getAuthContext()), { headers }); }
  catch (error) { return failure(error); }
}
export async function POST(request: Request) {
  try {
    const actor = await getAuthContext();
    if (actor?.user.systemRole !== "operator") throw new BillingError("Operator authorization required.", 403);
    const text = await request.text();
    if (text.length > 16384) throw new BillingError("Request is too large.", 413);
    let body: { action?: unknown; input?: unknown };
    try { body = JSON.parse(text); } catch { throw new BillingError("Invalid JSON.", 400); }
    if (body.action === "save_settings") await savePaymentSettings(actor, body.input);
    else if (body.action === "save_paypal") await savePayPalCredentials(actor, body.input);
    else if (body.action === "clear_paypal") await clearPayPalCredentials(actor);
    else if (body.action === "record_payment") await recordManualPayment(actor, body.input);
    else if (body.action === "void_payment") await voidManualPayment(actor, body.input);
    else if (body.action === "record_pack_payment") await recordCreditPackPayment(actor, body.input);
    else if (body.action === "void_pack_payment") await voidCreditPackPayment(actor, body.input);
    else throw new BillingError("Unknown payment action.", 400);
    return NextResponse.json(await snapshot(actor), { headers });
  } catch (error) { return failure(error); }
}
