// Development-only X OAuth diagnostics. Never logs tokens, codes, secrets or account identifiers.
const enabled = () => process.env.NODE_ENV === "development";

export function reportXScopes(granted: string[] | undefined, requested: string[]) {
  if (!enabled()) return;
  console.warn("[X OAuth]", {
    stage: "token_scopes",
    granted: granted ?? "not returned by X",
    missing: granted ? requested.filter(scope => !granted.includes(scope)) : requested,
  });
}

// Re-reads the profile endpoint after a failure to capture X's error category (e.g. CreditsDepleted, client-not-enrolled).
export async function reportXProfileFailure(accessToken: string) {
  if (!enabled()) return;
  try {
    const response = await fetch("https://api.x.com/2/users/me", { headers: { Authorization: `Bearer ${accessToken}` }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000) });
    const body = await response.json().catch(() => ({})) as { title?: unknown; type?: unknown; detail?: unknown; reason?: unknown; errors?: { message?: unknown }[] };
    const text = (value: unknown) => typeof value === "string" ? value.slice(0, 300) : undefined;
    console.warn("[X OAuth]", { stage: "profile", status: response.status, title: text(body.title), type: text(body.type),
      reason: text(body.reason), detail: text(body.detail), message: text(body.errors?.[0]?.message) });
  } catch {
    console.warn("[X OAuth]", { stage: "profile", status: "request_failed" });
  }
}

export function reportXTokenFailure(error: unknown) {
  if (!enabled()) return;
  const status = typeof error === "object" && error && "status" in error ? (error as { status: unknown }).status : null;
  console.warn("[X OAuth]", { stage: "token_exchange", status, message: error instanceof Error ? error.message.slice(0, 200) : "unknown" });
}
