"use client";
import QRCode from "qrcode";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { Alert, btnCls, btnSecondaryCls, Field, inputCls } from "@/components/ui";

/**
 * Second factor set-up. A passkey comes first because it is one tap with the device's own
 * fingerprint, face or PIN; the authenticator app is the alternative, in numbered steps.
 */
export function TotpSetup({ forced = false, returnTo }: { forced?: boolean; returnTo?: string }) {
  const router = useRouter();
  const done = returnTo ?? (forced ? "/" : "/security");
  const [mode, setMode] = useState<"choose" | "password" | "scan" | "codes">("choose");
  const [qr, setQr] = useState<string>("");
  const [secret, setSecret] = useState<string>("");
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function addPasskey() {
    setError(null);
    setPending(true);
    const r = await authClient.passkey.addPasskey({ name: "My passkey" });
    setPending(false);
    if (r?.error) return setError(passkeyMessage(r.error.message));
    router.push(done);
    router.refresh();
  }

  async function start(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const password = String(new FormData(e.currentTarget).get("password"));
    setPending(true);
    const r = await authClient.twoFactor.enable({ password });
    setPending(false);
    if (r.error || !r.data || !("totpURI" in r.data)) return setError(r.error?.message ?? "Could not start set-up");
    const uri = r.data.totpURI;
    setSecret(new URL(uri).searchParams.get("secret") ?? "");
    setQr(await QRCode.toDataURL(uri, { margin: 1, width: 220 }));
    setBackupCodes(r.data.backupCodes);
    setMode("scan");
  }

  async function confirm(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const code = String(new FormData(e.currentTarget).get("code")).replace(/\s/g, "");
    setPending(true);
    const res = await fetch("/api/step-up", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
    setPending(false);
    const body = (await res.json()) as { ok: boolean; message?: string };
    if (!body.ok) return setError(body.message ?? "That code is not right. Check the time on your phone is set automatically, then try the newest code.");
    setMode("codes");
  }

  function finish() {
    router.push(done);
    router.refresh();
  }

  function download() {
    const blob = new Blob([`MSME Syndication backup codes\nEach code works once if you lose your device.\n\n${backupCodes.join("\n")}\n`], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "msme-syndication-backup-codes.txt";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <div className="space-y-4">
      {mode === "choose" && (
        <>
          <div className="rounded-md border border-blue-200 bg-blue-50 p-4">
            <p className="text-sm font-medium">Recommended: a passkey</p>
            <p className="mt-1 text-sm text-slate-700">Your phone or computer confirms it is you with your fingerprint, face or screen lock PIN. Nothing to type, and it cannot be phished.</p>
            <button type="button" onClick={addPasskey} disabled={pending} className={`${btnCls} mt-3 w-full`}>{pending ? "Waiting for your device…" : "Create a passkey"}</button>
          </div>
          <div className="rounded-md border border-slate-200 p-4">
            <p className="text-sm font-medium">Or: an authenticator app</p>
            <p className="mt-1 text-sm text-slate-600">Google Authenticator, Microsoft Authenticator, 1Password or similar shows a 6-digit code each time you sign in.</p>
            <button type="button" onClick={() => setMode("password")} className={`${btnSecondaryCls} mt-3 w-full`}>Use an authenticator app</button>
          </div>
        </>
      )}

      {mode === "password" && (
        <form onSubmit={start} className="space-y-3">
          <p className="text-sm text-slate-600"><strong>Step 1 of 3.</strong> Confirm your password so we know it is you setting this up.</p>
          <Field label="Your password">
            <input name="password" type="password" required autoComplete="current-password" className={inputCls} autoFocus />
          </Field>
          <button className={`${btnCls} w-full`} disabled={pending}>{pending ? "Starting…" : "Continue"}</button>
          <button type="button" onClick={() => setMode("choose")} className="w-full text-sm text-blue-800 underline">Back</button>
        </form>
      )}

      {mode === "scan" && (
        <form onSubmit={confirm} className="space-y-3">
          <p className="text-sm text-slate-600"><strong>Step 2 of 3.</strong> Open your authenticator app, tap <em>Add</em> or <em>+</em>, and scan this code with your phone&apos;s camera.</p>
          <img src={qr} alt="QR code for your authenticator app" className="mx-auto h-52 w-52 rounded border border-slate-200 p-2" />
          <details className="text-center text-xs text-slate-600">
            <summary className="cursor-pointer text-blue-800 underline">Can&apos;t scan? Type a key instead</summary>
            <p className="mt-2">Choose &ldquo;enter a setup key&rdquo; in the app, name it MSME Syndication, and type:</p>
            <code data-testid="totp-secret" className="mt-1 block select-all break-all rounded bg-slate-100 p-2 font-mono text-sm">{secret}</code>
          </details>
          <Field label="Then type the 6-digit code the app shows">
            <input name="code" required pattern="\d{6}" inputMode="numeric" maxLength={6} autoComplete="one-time-code" className={inputCls} />
          </Field>
          <button className={`${btnCls} w-full`} disabled={pending}>{pending ? "Checking…" : "Check the code"}</button>
        </form>
      )}

      {mode === "codes" && (
        <div className="space-y-3">
          <p className="text-sm text-slate-600"><strong>Step 3 of 3.</strong> Your authenticator app is set up. Keep these backup codes somewhere safe; each one gets you in once if you lose your phone.</p>
          <div className="grid grid-cols-2 gap-1 rounded bg-slate-50 p-3 text-center font-mono text-sm" data-testid="backup-codes">
            {backupCodes.map((c) => <span key={c}>{c}</span>)}
          </div>
          <div className="flex gap-2">
            <button type="button" className={`${btnSecondaryCls} flex-1`} onClick={() => void navigator.clipboard?.writeText(backupCodes.join("\n"))}>Copy</button>
            <button type="button" className={`${btnSecondaryCls} flex-1`} onClick={download}>Download</button>
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I have saved my backup codes</label>
          <button type="button" className={`${btnCls} w-full`} disabled={!saved} onClick={finish}>Finish</button>
        </div>
      )}

      {error && <Alert tone="error">{error}</Alert>}
    </div>
  );
}

function passkeyMessage(raw?: string) {
  if (!raw) return "The passkey was not created. Try again, or use an authenticator app.";
  if (/cancel|abort|not allowed/i.test(raw)) return "The passkey was not created (the request was cancelled or timed out). Try again, or use an authenticator app.";
  return raw;
}
