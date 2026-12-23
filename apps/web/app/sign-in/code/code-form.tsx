"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { Alert, btnCls, Field, inputCls } from "@/components/ui";

export function CodeForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const r = await authClient.emailOtp.sendVerificationOtp({ email, type: "sign-in" });
    if (r.error) return setError(r.error.message ?? "Could not send a code");
    setSent(true);
  }

  async function verify(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const otp = String(new FormData(e.currentTarget).get("otp")).trim();
    const r = await authClient.signIn.emailOtp({ email, otp });
    if (r.error) return setError(r.error.message ?? "That code is not right");
    router.push("/");
    router.refresh();
  }

  return (
    <div className="space-y-3">
      {!sent ? (
        <form onSubmit={send} className="space-y-3">
          <Field label="Email">
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} />
          </Field>
          <button className={`${btnCls} w-full`}>Email me a code</button>
        </form>
      ) : (
        <form onSubmit={verify} className="space-y-3">
          <Alert tone="info">If {email} has an account, a code is on its way. It expires in 5 minutes.</Alert>
          <Field label="Code">
            <input name="otp" required inputMode="numeric" autoComplete="one-time-code" className={inputCls} autoFocus />
          </Field>
          <button className={`${btnCls} w-full`}>Sign in</button>
        </form>
      )}
      {error && <Alert tone="error">{error}</Alert>}
    </div>
  );
}
