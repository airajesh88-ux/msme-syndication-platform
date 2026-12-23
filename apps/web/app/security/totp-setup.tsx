"use client";
import QRCode from "qrcode";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { Alert, btnCls, btnSecondaryCls, Field, inputCls } from "@/components/ui";

export function TotpSetup({ forced = false }: { forced?: boolean }) {
  const router = useRouter();
  const [step, setStep] = useState<"password" | "scan">("password");
  const [qr, setQr] = useState<string>("");
  const [secret, setSecret] = useState<string>("");
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  async function start(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const password = String(new FormData(e.currentTarget).get("password"));
    const r = await authClient.twoFactor.enable({ password });
    if (r.error || !r.data || !("totpURI" in r.data)) return setError(r.error?.message ?? "Could not start set-up");
    const uri = r.data.totpURI;
    setSecret(new URL(uri).searchParams.get("secret") ?? "");
    setQr(await QRCode.toDataURL(uri));
    setBackupCodes(r.data.backupCodes);
    setStep("scan");
  }

  async function confirm(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const code = String(new FormData(e.currentTarget).get("code")).trim();
    const res = await fetch("/api/step-up", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
    const body = (await res.json()) as { ok: boolean; message?: string };
    if (!body.ok) return setError(body.message ?? "That code is not right");
    router.push(forced ? "/" : "/security");
    router.refresh();
  }

  async function addPasskey() {
    setError(null);
    const r = await authClient.passkey.addPasskey({ name: "My passkey" });
    if (r?.error) return setError(r.error.message ?? "Passkey set-up did not complete");
    router.push(forced ? "/sign-in/verify" : "/security");
    router.refresh();
  }

  return (
    <div className="space-y-4">
      {step === "password" ? (
        <form onSubmit={start} className="space-y-3">
          <p className="text-sm text-slate-600">Authenticator app (Google Authenticator, Microsoft Authenticator, 1Password and similar).</p>
          <Field label="Confirm your password">
            <input name="password" type="password" required autoComplete="current-password" className={inputCls} />
          </Field>
          <button className={`${btnCls} w-full`}>Set up an authenticator app</button>
        </form>
      ) : (
        <form onSubmit={confirm} className="space-y-3">
          <img src={qr} alt="QR code for your authenticator app" className="mx-auto h-44 w-44" />
          <p className="text-center text-xs text-slate-600">
            Or enter this key: <code data-testid="totp-secret">{secret}</code>
          </p>
          <Alert tone="warn">
            Save these backup codes somewhere safe. Each works once if you lose your device:
            <span className="mt-1 block font-mono text-xs" data-testid="backup-codes">{backupCodes.join("  ")}</span>
          </Alert>
          <Field label="Enter the 6-digit code from the app">
            <input name="code" required pattern="\d{6}" inputMode="numeric" autoComplete="one-time-code" className={inputCls} />
          </Field>
          <button className={`${btnCls} w-full`}>Confirm and finish</button>
        </form>
      )}
      <div className="border-t border-slate-200 pt-3">
        <button type="button" onClick={addPasskey} className={`${btnSecondaryCls} w-full`}>Use a passkey instead</button>
      </div>
      {error && <Alert tone="error">{error}</Alert>}
    </div>
  );
}
