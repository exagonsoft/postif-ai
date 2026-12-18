export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NODE_ENV === "production") {
    const { validateRuntimeConfig } = await import("./lib/runtime-config");
    validateRuntimeConfig();
  }
}

/** Unhandled server errors become platform incidents grouped by route, so operators hear about them by email. */
export async function onRequestError(error: unknown, request: { path: string; method: string }, context: { routePath: string; routeType: string }) {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { recordIncident } = await import("./lib/platform-incidents");
  const name = error instanceof Error ? error.name : "Error";
  await recordIncident({ source: "request", key: `${context.routeType}:${request.method}:${context.routePath}:${name}`, message: error instanceof Error ? `${name}: ${error.message}` : String(error) });
}
