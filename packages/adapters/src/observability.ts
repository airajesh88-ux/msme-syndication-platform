/** Structured JSON logging with request ids. Never log PAN, account or phone numbers. */
type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const SENSITIVE = /("?(password|secret|token|pan|accountNumber|phone|mobile|otp|code)"?\s*[:=]\s*)("[^"]*"|\S+)/gi;

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  child(fields: Record<string, unknown>): Logger;
}

// Drizzle puts the SQL and every bound value in the message of a failed query ("Failed query: ...
// params: ..."): names, emails, phone numbers and password hashes. Never let that text out.
const FAILED_QUERY_RAW = /Failed query: [\s\S]*?\nparams: [^\n]*/g;
const FAILED_QUERY_JSON = /Failed query: (?:\\.|[^"\\])*?\\nparams: (?:\\[^n]|[^"\\])*/g;
const PAN = /\b[A-Z]{5}\d{4}[A-Z]\b/g;
const LONG_DIGITS = /(?<![\w-])\+?\d{10,18}(?![\w-])/g;

export function scrub(s: string): string {
  return s
    .replace(FAILED_QUERY_JSON, "Failed query [query and values hidden]")
    .replace(FAILED_QUERY_RAW, "Failed query [query and values hidden]")
    .replace(SENSITIVE, "$1\"[redacted]\"")
    .replace(PAN, "[pan]")
    .replace(LONG_DIGITS, "[number]");
}

/**
 * A message that is safe to log, store or send to the error reporter. For a failed database query it
 * keeps the database's own reason (code, constraint, message) and drops the query and its values.
 */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    const cause = err.cause as { message?: string; code?: string; constraint?: string } | undefined;
    if (err.message.startsWith("Failed query:")) {
      const parts = ["Database error", cause?.code ? `(${cause.code}${cause.constraint ? ` on ${cause.constraint}` : ""})` : "", cause?.message ? `: ${cause.message}` : ""];
      return scrub(parts.join(" ").replace(/\s+:/, ":").trim());
    }
    return scrub(err.message);
  }
  return scrub(String(err));
}

export function createLogger(base: Record<string, unknown> = {}, level: Level = (process.env.LOG_LEVEL as Level) ?? "info"): Logger {
  const emit = (lvl: Level, msg: string, fields?: Record<string, unknown>) => {
    if (ORDER[lvl] < ORDER[level]) return;
    const line = scrub(JSON.stringify({ ts: new Date().toISOString(), level: lvl, msg, ...base, ...fields }));
    (lvl === "error" ? console.error : console.log)(line);
  };
  return {
    debug: (m, f) => emit("debug", m, f),
    info: (m, f) => emit("info", m, f),
    warn: (m, f) => emit("warn", m, f),
    error: (m, f) => emit("error", m, f),
    child: (f) => createLogger({ ...base, ...f }, level),
  };
}

/** Error reporting behind an interface; Sentry plugs in when SENTRY_DSN is set. */
export interface ErrorReporter {
  capture(err: unknown, context?: Record<string, unknown>): void;
}
export const logErrorReporter = (logger: Logger): ErrorReporter => ({
  capture(err, context) {
    logger.error(errorMessage(err), { ...context, stack: err instanceof Error ? err.stack : undefined });
  },
});
