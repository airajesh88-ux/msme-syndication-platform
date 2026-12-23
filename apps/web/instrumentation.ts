/** Runs once per server start: fail fast on bad config, then optional OpenTelemetry. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { loadEnv } = await import("@msme/config");
  loadEnv();
  if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
    // Exporter wiring lives behind the observability adapter; see docs/OBSERVABILITY.md.
    console.log(JSON.stringify({ level: "info", msg: "OpenTelemetry endpoint configured" }));
  }
}
