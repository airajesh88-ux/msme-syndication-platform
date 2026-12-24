import { randomUUID } from "node:crypto";
import { scrub, type ErrorReporter, type Logger } from "./observability";

/**
 * Error reporting to Sentry over its plain HTTP envelope API, so no SDK is bundled.
 * Turns on when SENTRY_DSN is set. Messages and stacks go through the same scrubber as the logs,
 * so PAN, account and phone numbers never leave the app. Reporting never throws.
 */
export interface SentryTarget {
  url: string;
  auth: string;
  dsn: string;
}

export function parseDsn(dsn: string): SentryTarget {
  const u = new URL(dsn);
  const key = u.username;
  const projectId = u.pathname.replace(/^\/+|\/+$/g, "").split("/").pop();
  if (!key || !projectId) throw new Error("SENTRY_DSN looks like https://<key>@<host>/<project id>");
  const prefix = u.pathname.replace(/\/+[^/]*\/?$/, "");
  return {
    url: `${u.protocol}//${u.host}${prefix}/api/${projectId}/envelope/`,
    auth: `Sentry sentry_version=7, sentry_key=${key}, sentry_client=msme-syndication/1.0`,
    dsn,
  };
}

export function buildEnvelope(err: unknown, opts: { dsn: string; environment?: string; release?: string; context?: Record<string, unknown> }) {
  const e = err instanceof Error ? err : new Error(String(err));
  const eventId = randomUUID().replace(/-/g, "");
  const event = {
    event_id: eventId,
    timestamp: Date.now() / 1000,
    platform: "node",
    level: "error",
    environment: opts.environment ?? "unknown",
    release: opts.release,
    exception: { values: [{ type: e.name || "Error", value: scrub(e.message) }] },
    extra: { stack: e.stack ? scrub(e.stack) : undefined, ...JSON.parse(scrub(JSON.stringify(opts.context ?? {}))) },
  };
  const header = { event_id: eventId, sent_at: new Date().toISOString(), dsn: opts.dsn };
  return { eventId, body: `${JSON.stringify(header)}\n${JSON.stringify({ type: "event" })}\n${JSON.stringify(event)}\n` };
}

export function sentryReporter(
  dsn: string,
  opts: { environment?: string; release?: string; logger?: Logger; fetchImpl?: typeof fetch } = {},
): ErrorReporter & { flush(): Promise<void> } {
  const target = parseDsn(dsn);
  const pending = new Set<Promise<void>>();
  const doFetch = opts.fetchImpl ?? fetch;
  return {
    capture(err, context) {
      opts.logger?.error(err instanceof Error ? err.message : String(err), { ...context, stack: err instanceof Error ? err.stack : undefined });
      const { body } = buildEnvelope(err, { dsn: target.dsn, environment: opts.environment, release: opts.release, context });
      const p = doFetch(target.url, { method: "POST", headers: { "content-type": "application/x-sentry-envelope", "x-sentry-auth": target.auth }, body, signal: AbortSignal.timeout(3000) })
        .then(() => undefined)
        .catch(() => undefined)
        .finally(() => pending.delete(p));
      pending.add(p);
    },
    async flush() {
      await Promise.all([...pending]);
    },
  };
}
