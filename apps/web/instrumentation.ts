/** Runs once per server start: fail fast on bad config, then optional error reporting and OpenTelemetry. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { loadEnv } = await import("@msme/config");
  loadEnv();
  if (process.env.SENTRY_DSN) console.log(JSON.stringify({ level: "info", msg: "Sentry error reporting on" }));
  if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
    // Exporter wiring lives behind the observability adapter; see docs/OBSERVABILITY.md.
    console.log(JSON.stringify({ level: "info", msg: "OpenTelemetry endpoint configured" }));
  }
}

/** Next.js calls this for every uncaught server error (pages, actions, route handlers). */
export async function onRequestError(err: unknown, request: { path: string; method: string }, context: { routerKind: string; routePath: string; routeType: string }) {
  if (process.env.NEXT_RUNTIME !== "nodejs" || !process.env.SENTRY_DSN) return;
  const { getErrorReporter } = await import("@msme/core");
  const r = getErrorReporter();
  // The path only, never the query string, which can carry codes or tokens.
  r.capture(err, { method: request.method, path: request.path.split("?")[0], route: context.routePath, routeType: context.routeType });
  await r.flush?.();
}
