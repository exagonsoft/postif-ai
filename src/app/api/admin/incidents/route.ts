import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth";
import { resolveIncident } from "@/lib/platform-incidents";
import { db } from "@/db";
import { auditLogs } from "@/db/schema";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store" };

/** Marks an open platform incident as resolved. Operators only. */
export async function POST(request: Request) {
  try {
    const actor = await getAuthContext();
    if (actor?.user.systemRole !== "operator") return NextResponse.json({ error: "Operator authorization required." }, { status: 403, headers });
    const body = await request.json().catch(() => null) as { id?: unknown } | null;
    const id = Number(body?.id);
    if (!Number.isSafeInteger(id) || id < 1) return NextResponse.json({ error: "Invalid incident." }, { status: 400, headers });
    const incident = await resolveIncident(id, actor.user.email);
    if (!incident) return NextResponse.json({ error: "Incident not found or already resolved." }, { status: 404, headers });
    await db.insert(auditLogs, { workspaceId: null, actorEmail: actor.user.email, action: "platform.incident_resolved", resourceType: "platform_incident", resourceId: String(id), metadata: { key: incident.key } });
    return NextResponse.json({ resolved: true }, { headers });
  } catch (error) {
    console.error("Incident resolution failed", { type: error instanceof Error ? error.name : "unknown" });
    return NextResponse.json({ error: "Incident could not be resolved. Retry." }, { status: 500, headers });
  }
}
