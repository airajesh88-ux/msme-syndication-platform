"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient, startStaffSso } from "@/lib/auth-client";
import { Alert, btnCls, btnSecondaryCls, Field, inputCls } from "@/components/ui";

// One answer for a wrong password and for a locked or inactive account, so the page never tells
// anyone which accounts exist or what state they are in.
const REFUSED = "Email or password is not right. After 5 wrong tries an account is locked for 15 minutes, so wait, or use Forgot your password.";

export function SignInForm({ ssoProviderId }: { ssoProviderId: string | null }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setPending(true);
    const fd = new FormData(e.currentTarget);
    const { data, error } = await authClient.signIn.email({ email: String(fd.get("email")), password: String(fd.get("password")) });
    setPending(false);
    if (error) return setError(error.status === 401 ? REFUSED : (error.message ?? REFUSED));
    if ((data as { twoFactorRedirect?: boolean })?.twoFactorRedirect) return router.push("/sign-in/two-factor");
    router.push("/");
    router.refresh();
  }

  async function passkey() {
    setError(null);
    const r = await authClient.signIn.passkey();
    if (r?.error) return setError(r.error.message ?? "Passkey sign-in did not complete");
    router.push("/");
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <form onSubmit={onSubmit} className="space-y-3">
        <Field label="Email">
          <input name="email" type="email" autoComplete="username webauthn" required className={inputCls} />
        </Field>
        <Field label="Password">
          <input name="password" type="password" autoComplete="current-password" required minLength={12} className={inputCls} />
        </Field>
        <button className={`${btnCls} w-full`} disabled={pending}>{pending ? "Signing in…" : "Sign in"}</button>
        <p className="text-right text-sm"><Link href="/forgot-password" className="text-blue-800 underline">Forgot your password?</Link></p>
      </form>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="grid gap-2">
        <button type="button" onClick={passkey} className={btnSecondaryCls}>Sign in with a passkey</button>
        <Link href="/sign-in/code" className={btnSecondaryCls}>Borrowers: email me a one-time code</Link>
        {ssoProviderId && (
          <button type="button" className={btnSecondaryCls} onClick={() => startStaffSso(ssoProviderId)}>
            Staff single sign-on
          </button>
        )}
      </div>
    </div>
  );
}
