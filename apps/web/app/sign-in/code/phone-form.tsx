"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, btnCls, Field, inputCls } from "@/components/ui";

async function post(path: string, body: unknown) {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { ok: res.ok, data: (await res.json().catch(() => ({}))) as { error?: string } };
}

/** Sign-in with a code sent by SMS to a mobile number added on the Security page. */
export function PhoneForm() {
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const r = await post("/api/phone-sign-in/send", { phone });
    if (!r.ok) return setError(r.data.error ?? "Could not send a code");
    setSent(true);
  }

  async function verify(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const otp = String(new FormData(e.currentTarget).get("otp")).trim();
    const r = await post("/api/phone-sign-in/verify", { phone, otp });
    if (!r.ok) return setError(r.data.error ?? "That code is not right");
    router.push("/");
    router.refresh();
  }

  return (
    <div className="space-y-3">
      {!sent ? (
        <form onSubmit={send} className="space-y-3">
          <Field label="Mobile number">
            <input type="tel" required inputMode="tel" autoComplete="tel" placeholder="98765 43210" value={phone} onChange={(e) => setPhone(e.target.value)} className={inputCls} />
          </Field>
          <button className={`${btnCls} w-full`}>Text me a code</button>
        </form>
      ) : (
        <form onSubmit={verify} className="space-y-3">
          <Alert tone="info">If this number is on an account, a code is on its way by SMS. It expires in 5 minutes.</Alert>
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
