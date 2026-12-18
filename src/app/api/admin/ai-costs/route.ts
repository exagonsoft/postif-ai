import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth";
import { evaluateSpendGuard, getAiCostReport, manageSpendGuard } from "@/lib/ai-costs";
import { WorkflowError } from "@/lib/post-policy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store" };

function failure(error: unknown) {
  if (!(error instanceof WorkflowError)) console.error("AI cost administration failed", { type: error instanceof Error ? error.name : "unknown" });
  return NextResponse.json({ error: error instanceof WorkflowError ? error.message : "AI cost administration failed. Nothing was changed; retry." },
    { status: error instanceof WorkflowError ? error.status : 500, headers });
}
export async function GET() {
  try { return NextResponse.json(await getAiCostReport(await getAuthContext()), { headers }); }
  catch (error) { return failure(error); }
}
/** Operator actions on the spend guard: check now, pause, resume (with a note) or change the floor. */
export async function POST(request: Request) {
  try {
    const actor = await getAuthContext();
    if (actor?.user.systemRole !== "operator") throw new WorkflowError("Operator authorization required.", 403);
    const body = await request.json().catch(() => null) as { action?: unknown; floorUsd?: unknown; note?: unknown } | null;
    if (!body) throw new WorkflowError("Invalid JSON.", 400);
    if (body.action === "check") {
      await evaluateSpendGuard({ force: true });
      return NextResponse.json(await getAiCostReport(actor), { headers });
    }
    return NextResponse.json(await manageSpendGuard(actor, body), { headers });
  } catch (error) { return failure(error); }
}
