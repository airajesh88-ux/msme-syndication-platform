"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, btnCls, btnSecondaryCls, Field, inputCls } from "@/components/ui";
import { acceptAction, sendCodeAction } from "./actions";

export function AcceptForm({ token, needsCode }: { token: string; needsCode: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [codeSent, setCodeSent] = useState(false);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const fd = new FormData(e.currentTarget);
    const password = String(fd.get("password"));
    if (password !== String(fd.get("confirm"))) return setError("The two passwords do not match");
    setPending(true);
    const r = await acceptAction(token, password, needsCode ? String(fd.get("code") ?? "") : undefined);
    setPending(false);
    if (!r.ok) return setError(r.error);
    router.push("/");
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="space-y-3">
      {needsCode && (
        <div className="space-y-2">
          <button type="button" className={btnSecondaryCls} onClick={async () => {
            const r = await sendCodeAction(token);
            if (r.ok) setCodeSent(true); else setError(r.error);
          }}>
            {codeSent ? "Send a new code" : "Email me a verification code"}
          </button>
          {codeSent && <Alert tone="info">Code sent to your invitation email. It expires in 10 minutes.</Alert>}
          <Field label="Verification code">
            <input name="code" required inputMode="numeric" autoComplete="one-time-code" className={inputCls} />
          </Field>
        </div>
      )}
      <Field label="Choose a password" hint="At least 12 characters. Avoid common or breached passwords.">
        <input name="password" type="password" required minLength={12} autoComplete="new-password" className={inputCls} />
      </Field>
      <Field label="Repeat the password">
        <input name="confirm" type="password" required minLength={12} autoComplete="new-password" className={inputCls} />
      </Field>
      <button className={`${btnCls} w-full`} disabled={pending}>{pending ? "Creating your account…" : "Accept invitation"}</button>
      {error && <Alert tone="error">{error}</Alert>}
    </form>
  );
}
