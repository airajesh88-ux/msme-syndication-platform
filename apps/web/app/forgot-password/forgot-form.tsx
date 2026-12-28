"use client";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { Alert, btnCls, Field, inputCls } from "@/components/ui";

export function ForgotForm() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const r = await authClient.requestPasswordReset({ email, redirectTo: "/reset-password" });
    setBusy(false);
    if (r.error) return setError(r.error.status === 429 ? "Too many requests. Wait a minute and try again." : (r.error.message ?? "Could not send the link. Try again."));
    setSent(true);
  }

  if (sent) {
    // The same answer whether or not the address has an account.
    return <Alert tone="info">If {email} has an account, a reset link is on its way. It works once, for one hour. Check your spam folder if it does not arrive.</Alert>;
  }
  return (
    <form onSubmit={send} className="space-y-3">
      <Field label="Email">
        <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} />
      </Field>
      <button disabled={busy} className={`${btnCls} w-full`}>Email me a reset link</button>
      {error && <Alert tone="error">{error}</Alert>}
    </form>
  );
}
