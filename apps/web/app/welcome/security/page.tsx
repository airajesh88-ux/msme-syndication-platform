import { redirect } from "next/navigation";
import { AuthShell } from "@/components/ui";
import { getSessionState } from "@/lib/session";
import { TotpSetup } from "../../security/totp-setup";

export default async function WelcomeSecurityPage() {
  const s = await getSessionState();
  if (s.kind === "anonymous") redirect("/sign-in");
  if (s.kind !== "applicant") redirect("/security");
  if (s.user.twoFactorEnabled || s.user.hasPasskey) redirect("/welcome");
  return (
    <AuthShell title="Protect your account" subtitle="Choose one. You can add the other later from the Security page.">
      <TotpSetup returnTo="/welcome" />
    </AuthShell>
  );
}
