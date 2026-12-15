import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { auditLogs, brands } from "@/db/schema";
import { getAuthContext } from "@/lib/auth";
import { assertBrandEntitlement } from "@/lib/entitlements";
import { WorkflowError } from "@/lib/post-policy";
import { getRequestLocale } from "@/i18n/server";
import { DISCOVERY_ACTIONS, runDiscoveryAction, type DiscoveryAction } from "@/lib/brand-discovery-api";
import { evidenceOf, groundBrandIntelligence, legacyBrandFields, parseBrandIntelligence } from "@/lib/brand-intelligence";

// Review and edit a brand's intelligence after onboarding. Owners and admins of the workspace only; a brand
// is always looked up inside the caller's workspace, so one tenant can never read or write another's.
// The name is the one place a brand can be renamed after onboarding.
const saveInput = z.object({ action: z.literal("save"), brandId: z.number().int().positive(), intelligence: z.unknown(),
  name: z.string().trim().min(1, "The brand name is required.").max(120, "Use at most 120 characters for the brand name.").optional() });

export async function POST(req: Request) {
  try {
    const ctx = await getAuthContext();
    if (!ctx?.user || !ctx.workspace) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (!["owner", "admin"].includes(ctx.memberRole)) throw new WorkflowError("Only workspace owners and admins can change the brand profile.", 403);
    const raw = await req.text();
    if (raw.length > 200000) throw new WorkflowError("The brand profile is too large.", 413);
    const body = JSON.parse(raw) as { action?: string; brandId?: number };
    const brandId = z.number().int().positive().parse(body.brandId);
    const [brand] = await db.find(brands, { id: brandId, workspaceId: ctx.workspace.id });
    if (!brand) throw new WorkflowError("Brand not found in this workspace.", 404);
    await assertBrandEntitlement(ctx.workspace.id, brand.id);

    if (body.action === "save") {
      const input = saveInput.parse(body);
      const parsed = parseBrandIntelligence(input.intelligence);
      const profile = groundBrandIntelligence(parsed, evidenceOf(parsed), "submitted");
      const renamed = input.name !== undefined && input.name !== brand.name;
      const [saved] = await db.update(brands, { id: brand.id, workspaceId: ctx.workspace.id },
        { ...legacyBrandFields(profile), intelligence: profile, intelligenceUpdatedAt: new Date(), ...(renamed ? { name: input.name } : {}) });
      await db.insert(auditLogs, { workspaceId: ctx.workspace.id, actorEmail: ctx.user.email, action: "brand.intelligence_updated",
        resourceType: "brand", resourceId: String(brand.id), metadata: { offerings: profile.offerings.length, edited: profile.edited, ...(renamed ? { renamedFrom: brand.name, renamedTo: input.name } : {}) } });
      return NextResponse.json({ ok: true, intelligence: saved?.intelligence ?? profile, name: saved?.name ?? brand.name });
    }
    if (!(DISCOVERY_ACTIONS as readonly string[]).includes(body.action ?? "")) return NextResponse.json({ error: "Invalid action" }, { status: 400 });
    const requestKey = z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/).optional().parse(req.headers.get("Idempotency-Key") ?? undefined);
    const result = await runDiscoveryAction(body.action as DiscoveryAction, { ...body, brandName: (body as { brandName?: string }).brandName || brand.name },
      { workspaceId: ctx.workspace.id, userId: ctx.user.id, locale: await getRequestLocale(), requestKey });
    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    if (error instanceof WorkflowError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof z.ZodError || error instanceof SyntaxError) return NextResponse.json({ error: "Invalid brand profile request." }, { status: 400 });
    console.error("Brand intelligence request failed", { type: error instanceof Error ? error.name : "unknown" });
    return NextResponse.json({ error: "The brand profile could not be updated." }, { status: 500 });
  }
}
