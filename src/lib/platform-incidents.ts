import { db } from "@/db";
import { users } from "@/db/schema";
import { platformIncidents, workerStates } from "@/db/worker-schema";
import { increment } from "@/db/filters";
import { mailReadiness, renderMail, sendMail } from "./mailer";

/** While an incident keeps happening, operators are reminded at most this often. */
export const INCIDENT_REALERT_MS = 6 * 3600_000;
/** The worker runs every minute; without a sweep for this long, scheduled posts and media stop moving. */
export const WORKER_STALE_MS = 10 * 60_000;
const WORKER_INCIDENT = "worker:stale";

export type IncidentSource = "request" | "worker" | "billing" | "publishing" | "media";
export interface IncidentInput { source: IncidentSource; key: string; message: string }

/** Keeps incidents free of secrets and customer data: no query strings, addresses, tokens or long payloads. */
export function sanitizeIncidentMessage(value: unknown) {
  const text = value instanceof Error ? `${value.name}: ${value.message}` : String(value ?? "");
  return text
    .replace(/https?:\/\/[^\s"'<>]+/gi, url => url.split(/[?#]/)[0])
    .replace(/[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}/gi, "[email]")
    .replace(/\b(bearer|token|key|secret|password|authorization)\b([=:\s"]+)[^\s"',;]+/gi, "$1$2[redacted]")
    .replace(/\b(sk|rk|pk)-[A-Za-z0-9_-]{8,}/g, "[redacted]")
    .replace(/\s+/g, " ").trim().slice(0, 300) || "Unknown error";
}

function incidentKey(source: IncidentSource, key: string) {
  return `${source}:${key.replace(/[^\w.:/-]+/g, "_").slice(0, 120)}`;
}

async function alertOperators(incident: { key: string; source: string; message: string; count: number }) {
  if (!mailReadiness()) return;
  const operators = await db.find(users, { systemRole: "operator" }, { projection: { email: 1 } });
  const appUrl = process.env.APP_URL;
  const { text, html } = renderMail({
    heading: "A platform incident needs attention",
    paragraphs: [`Source: ${incident.source}`, `Incident: ${incident.key}`, `Last error: ${incident.message}`,
      `Occurrences so far: ${incident.count}. You will be reminded while it keeps happening; mark it resolved once fixed.`],
    ...(appUrl ? { actionLabel: "Open Worker & Publishing", actionUrl: new URL("/app/admin/operations", appUrl).href } : {}),
  });
  await Promise.allSettled(operators.map(operator => sendMail({ to: operator.email, subject: `POSTIF-AI incident: ${incident.key}`.slice(0, 140), text, html })));
}

/**
 * Records a platform failure and emails the operators when it opens (or reopens) and then at most every
 * INCIDENT_REALERT_MS while it repeats. Never throws: monitoring must not turn one failure into two.
 */
export async function recordIncident(input: IncidentInput) {
  try {
    const key = incidentKey(input.source, input.key);
    const message = sanitizeIncidentMessage(input.message);
    const now = new Date();
    await db.upsert(platformIncidents, "key", { key, source: input.source, message, firstAt: now }, { lastAt: now });
    await db.update(platformIncidents, { key, status: "resolved" }, { status: "open", firstAt: now, count: 0, lastAlertAt: null, resolvedAt: null, resolvedBy: null });
    const [incident] = await db.update(platformIncidents, { key }, { message, lastAt: now, count: increment(1) });
    const [claimed] = await db.update(platformIncidents,
      { key, $or: [{ lastAlertAt: null }, { lastAlertAt: { $lt: new Date(now.getTime() - INCIDENT_REALERT_MS) } }] }, { lastAlertAt: now });
    if (claimed && incident) await alertOperators(incident);
    return incident ?? null;
  } catch (error) {
    console.error("Incident could not be recorded", { source: input.source, type: error instanceof Error ? error.name : "unknown" });
    return null;
  }
}

export async function resolveIncident(id: number, by: string) {
  const [row] = await db.update(platformIncidents, { id, status: "open" }, { status: "resolved", resolvedAt: new Date(), resolvedBy: by.slice(0, 120) });
  return row ?? null;
}

export async function listIncidents({ status = "open", limit = 20 }: { status?: "open" | "resolved"; limit?: number } = {}) {
  return db.find(platformIncidents, { status }, { sort: { lastAt: -1 }, limit, maxTimeMS: 5000 });
}

export async function countOpenIncidents() {
  return db.count(platformIncidents, { status: "open" });
}

/**
 * The worker cannot report that it stopped running, so this is checked from outside it: the public worker health
 * route (polled by an uptime monitor) and the operator console. A stale heartbeat opens an incident; a fresh one
 * resolves it automatically.
 */
export async function checkWorkerHeartbeat(now = Date.now()) {
  const [sweep] = await db.find(workerStates, { key: "sweep" }, { projection: { heartbeatAt: 1 } });
  const heartbeatAt = sweep?.heartbeatAt ?? null;
  const ageMs = heartbeatAt ? now - heartbeatAt.getTime() : null;
  const stale = ageMs === null || ageMs > WORKER_STALE_MS;
  if (stale && process.env.NODE_ENV === "production") {
    await recordIncident({ source: "worker", key: "stale", message: heartbeatAt
      ? `No worker sweep for ${Math.round(ageMs! / 60000)} minutes. Check the scheduler that calls /api/worker.`
      : "The worker has never run. Configure the scheduler that calls /api/worker every minute." });
  } else if (!stale) {
    await db.update(platformIncidents, { key: WORKER_INCIDENT, status: "open" }, { status: "resolved", resolvedAt: new Date(now), resolvedBy: "automatic" });
  }
  return { stale, heartbeatAt, ageMs };
}
