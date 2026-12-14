import { checkWorkerHeartbeat } from "@/lib/platform-incidents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/**
 * For an external uptime monitor: 200 while the background worker is sweeping, 503 when it has stopped. Only the
 * age of the last sweep is disclosed. A stale result also opens a platform incident that emails the operators.
 */
export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  try {
    const { stale, ageMs } = await checkWorkerHeartbeat();
    return Response.json({ ok: !stale, lastSweepSecondsAgo: ageMs === null ? null : Math.round(ageMs / 1000) }, { status: stale ? 503 : 200, headers });
  } catch {
    return Response.json({ ok: false }, { status: 503, headers });
  }
}
