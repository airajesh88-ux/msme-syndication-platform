"use client";
import Link from "next/link";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { Alert, btnCls, Field, inputCls } from "@/components/ui";

export function ResetForm({ token }: { token: string }) {
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const fd = new FormData(e.currentTarget);
    const newPassword = String(fd.get("password") ?? "");
    if (newPassword !== String(fd.get("confirm") ?? "")) return setError("The two passwords are not the same");
    setBusy(true);
    const r = await authClient.resetPassword({ newPassword, token });
    setBusy(false);
    if (r.error) return setError(r.error.message ?? "Could not change the password. Ask for a new link.");
    setDone(true);
  }

  if (done) {
    return (
      <Alert tone="success">
        Your password is changed, and you were signed out everywhere. <Link href="/sign-in" className="underline">Sign in</Link> with the new password.
      </Alert>
    );
  }
  return (
    <form onSubmit={save} className="space-y-3">
      <Field label="New password">
        <input name="password" type="password" required minLength={12} maxLength={128} autoComplete="new-password" className={inputCls} />
      </Field>
      <Field label="New password again">
        <input name="confirm" type="password" required minLength={12} maxLength={128} autoComplete="new-password" className={inputCls} />
      </Field>
      <button disabled={busy} className={`${btnCls} w-full`}>Save the new password</button>
      {error && <Alert tone="error">{error}</Alert>}
    </form>
  );
}
