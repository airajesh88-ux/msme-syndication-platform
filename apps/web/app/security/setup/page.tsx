import { redirect } from "next/navigation";
import { AuthShell } from "@/components/ui";
import { getSessionState } from "@/lib/session";
import { TotpSetup } from "../totp-setup";

export default async function SetupPage() {
  const s = await getSessionState();
  if (s.kind === "anonymous") redirect("/sign-in");
  if (s.kind === "ok" || s.kind === "mfa_verify" || s.kind === "terms") redirect("/security");
  return (
    <AuthShell title="Set up your second factor" subtitle="Your role requires an authenticator app or a passkey before you can continue.">
      <TotpSetup forced />
    </AuthShell>
  );
}
