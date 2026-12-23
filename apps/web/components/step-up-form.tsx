"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { Alert, btnCls, btnSecondaryCls, Field, inputCls } from "./ui";

/** Confirms a fresh second factor for the current session (step-up and post-sign-in verification). */
export function StepUpForm({ next, hasTotp, hasPasskey }: { next: string; hasTotp: boolean; hasPasskey: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const safeNext = next.startsWith("/") && !next.startsWith("//") ? next : "/";

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setPending(true);
    setError(null);
    const code = String(new FormData(e.currentTarget).get("code")).trim();
    const res = await fetch("/api/step-up", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
    const body = (await res.json()) as { ok: boolean; message?: string };
    setPending(false);
    if (!body.ok) return setError(body.message ?? "That code is not right");
    router.push(safeNext);
    router.refresh();
  }

  async function passkey() {
    const r = await authClient.signIn.passkey();
    if (r?.error) return setError(r.error.message ?? "Passkey check did not complete");
    router.push(safeNext);
    router.refresh();
  }

  return (
    <div className="space-y-3">
      {hasTotp && (
        <form onSubmit={onSubmit} className="space-y-3">
          <Field label="Authenticator code">
            <input name="code" required pattern="\d{6}" inputMode="numeric" autoComplete="one-time-code" className={inputCls} autoFocus />
          </Field>
          <button className={`${btnCls} w-full`} disabled={pending}>Confirm</button>
        </form>
      )}
      {hasPasskey && (
        <button type="button" onClick={passkey} className={`${btnSecondaryCls} w-full`}>Confirm with a passkey</button>
      )}
      {error && <Alert tone="error">{error}</Alert>}
    </div>
  );
}
