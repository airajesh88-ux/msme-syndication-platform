import { redirect } from "next/navigation";
import { AuthShell } from "@/components/ui";
import { getSessionState } from "@/lib/session";
import { TotpSetup } from "../totp-setup";

export default async function SetupPage() {
  const s = await getSessionState();
  if (s.kind === "anonymous") redirect("/sign-in");
  if (s.kind === "ok" || s.kind === "mfa_verify" || s.kind === "terms") redirect("/security");
  return (
    <AuthShell title="Protect your account" subtitle="One more step before you start: your role needs a passkey or an authenticator app. It takes under a minute.">
      <TotpSetup forced />
    </AuthShell>
  );
}
