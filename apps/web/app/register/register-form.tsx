"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, btnCls, Field, inputCls } from "@/components/ui";
import { createAccountAction, sendSignupCodeAction } from "./actions";

type Profile = { key: string; label: string; who: string };

/** Two short steps: confirm the email with a code, then name and password. */
export function RegisterForm({ profiles, initialType }: { profiles: Profile[]; initialType: string }) {
  const router = useRouter();
  const [step, setStep] = useState<"email" | "details">("email");
  const [profileType, setProfileType] = useState(initialType);
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function sendCode(e?: React.FormEvent<HTMLFormElement>) {
    e?.preventDefault();
    setError(null);
    const trap = e ? String(new FormData(e.currentTarget).get("website") ?? "") : "";
    setPending(true);
    const r = await sendSignupCodeAction(email, trap);
    setPending(false);
    if (!r.ok) return setError(r.error);
    setNotice(`We sent a 6-digit code to ${email}. It expires in 10 minutes. If you already have an account, the email says so instead.`);
    setStep("details");
  }

  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const fd = new FormData(e.currentTarget);
    const password = String(fd.get("password"));
    if (password !== String(fd.get("confirm"))) return setError("The two passwords do not match");
    setPending(true);
    const r = await createAccountAction({
      email,
      profileType,
      code: String(fd.get("code") ?? ""),
      name: String(fd.get("name") ?? ""),
      orgName: String(fd.get("orgName") ?? ""),
      password,
    });
    setPending(false);
    if (!r.ok) return setError(r.error);
    router.push("/welcome");
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <ol className="flex gap-2 text-xs text-slate-500" aria-label="Progress">
        <li className={step === "email" ? "font-semibold text-blue-800" : ""}>1. Your email</li>
        <li aria-hidden>›</li>
        <li className={step === "details" ? "font-semibold text-blue-800" : ""}>2. Your account</li>
        <li aria-hidden>›</li>
        <li>3. Your profile</li>
      </ol>
      {step === "email" ? (
        <form onSubmit={sendCode} className="space-y-4">
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-slate-700">I am signing up as</legend>
            {profiles.map((p) => (
              <label key={p.key} className={`flex cursor-pointer gap-3 rounded-md border p-3 text-sm ${profileType === p.key ? "border-blue-600 bg-blue-50" : "border-slate-200"}`}>
                <input type="radio" name="profileType" value={p.key} checked={profileType === p.key} onChange={() => setProfileType(p.key)} className="mt-1" />
                <span><span className="block font-medium">{p.label}</span><span className="text-slate-600">{p.who}</span></span>
              </label>
            ))}
          </fieldset>
          <Field label="Work email">
            <input name="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} />
          </Field>
          {/* Hidden from people; automated sign-ups tend to fill it in. */}
          <div aria-hidden className="absolute left-[-10000px] top-auto h-px w-px overflow-hidden">
            <label>Website<input name="website" tabIndex={-1} autoComplete="off" /></label>
          </div>
          <button className={`${btnCls} w-full`} disabled={pending}>{pending ? "Sending…" : "Email me a code"}</button>
        </form>
      ) : (
        <form onSubmit={create} className="space-y-3">
          {notice && <Alert tone="info">{notice}</Alert>}
          <Field label="6-digit code from the email">
            <input name="code" required inputMode="numeric" pattern="\d{6}" maxLength={6} autoComplete="one-time-code" className={inputCls} />
          </Field>
          <Field label="Your full name">
            <input name="name" required minLength={2} maxLength={120} autoComplete="name" className={inputCls} />
          </Field>
          <Field label="Organisation name" hint="You can change it on the next page.">
            <input name="orgName" maxLength={160} autoComplete="organization" className={inputCls} />
          </Field>
          <Field label="Choose a password" hint="At least 12 characters. A short sentence you can remember works well.">
            <input name="password" type="password" required minLength={12} maxLength={128} autoComplete="new-password" className={inputCls} />
          </Field>
          <Field label="Repeat the password">
            <input name="confirm" type="password" required minLength={12} maxLength={128} autoComplete="new-password" className={inputCls} />
          </Field>
          <button className={`${btnCls} w-full`} disabled={pending}>{pending ? "Creating your account…" : "Create my account"}</button>
          <div className="flex justify-between text-sm">
            <button type="button" className="text-blue-800 underline" onClick={() => { setStep("email"); setNotice(null); setError(null); }}>Use a different email</button>
            <button type="button" className="text-blue-800 underline" disabled={pending} onClick={() => void sendCode()}>Send a new code</button>
          </div>
        </form>
      )}
      {error && <Alert tone="error">{error}</Alert>}
      <p className="text-xs text-slate-500">
        After this you set up a passkey or an authenticator app, tell us about your organisation and send it for review. You can stop and come back at any point.
      </p>
    </div>
  );
}
