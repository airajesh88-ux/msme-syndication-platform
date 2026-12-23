import "server-only";
import { AuthzError } from "@msme/authz";
import { DomainError, logger } from "@msme/core";
import { ZodError } from "zod";
import { requireSession } from "./session";
import type { RequestContext } from "@msme/core";

export type ActionResult<T = unknown> =
  | { ok: true; data?: T; message?: string }
  | { ok: false; error: string; code?: string; stepUp?: boolean };

/**
 * Wraps a server action: session guard, then the service call (which checks the permission,
 * validates input and writes the audit event). Errors become messages the form can show.
 */
export async function runAction<T>(fn: (ctx: RequestContext) => Promise<T>, success?: string): Promise<ActionResult<T>> {
  const s = await requireSession();
  try {
    const data = await fn(s.ctx);
    return { ok: true, data, message: success };
  } catch (err) {
    if (err instanceof AuthzError) {
      return { ok: false, error: err.message, code: err.code, stepUp: err.code === "STEP_UP_REQUIRED" };
    }
    if (err instanceof DomainError) return { ok: false, error: err.message, code: err.code };
    if (err instanceof ZodError) return { ok: false, error: err.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "), code: "INVALID" };
    logger.error("action failed", { error: err instanceof Error ? err.message : String(err), requestId: s.ctx.meta.requestId });
    return { ok: false, error: "Something went wrong. The error has been logged." };
  }
}

export const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
