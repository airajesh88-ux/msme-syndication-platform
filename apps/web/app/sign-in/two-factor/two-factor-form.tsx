"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { Alert, btnCls, Field, inputCls } from "@/components/ui";

export function TwoFactorForm() {
  const router = useRouter();
  const [backup, setBackup] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setPending(true);
    setError(null);
    const code = String(new FormData(e.currentTarget).get("code")).trim();
    const r = backup ? await authClient.twoFactor.verifyBackupCode({ code }) : await authClient.twoFactor.verifyTotp({ code });
    setPending(false);
    if (r.error) return setError(r.error.message ?? "That code is not right");
    router.push("/");
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="space-y-3">
      <Field label={backup ? "Backup code" : "Authenticator code"}>
        <input name="code" required autoComplete="one-time-code" inputMode={backup ? "text" : "numeric"} className={inputCls} autoFocus />
      </Field>
      <button className={`${btnCls} w-full`} disabled={pending}>Verify</button>
      {error && <Alert tone="error">{error}</Alert>}
      <button type="button" className="text-sm text-blue-700 underline" onClick={() => setBackup(!backup)}>
        {backup ? "Use my authenticator app" : "Use a backup code instead"}
      </button>
    </form>
  );
}
