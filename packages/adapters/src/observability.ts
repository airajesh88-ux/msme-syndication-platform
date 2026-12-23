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

export function scrub(s: string): string {
  return s.replace(SENSITIVE, "$1\"[redacted]\"");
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
    logger.error(err instanceof Error ? err.message : String(err), { ...context, stack: err instanceof Error ? err.stack : undefined });
  },
});
