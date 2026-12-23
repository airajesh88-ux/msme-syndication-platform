import { redirect } from "next/navigation";
import { AuthShell } from "@/components/ui";
import { StepUpForm } from "@/components/step-up-form";
import { getSessionState } from "@/lib/session";

export default async function VerifyPage() {
  const s = await getSessionState();
  if (s.kind === "anonymous") redirect("/sign-in");
  if (s.kind === "ok") redirect("/");
  if (s.kind === "mfa_enrol") redirect("/security/setup");
  if (s.kind === "no_membership") redirect("/no-access");
  return (
    <AuthShell title="Confirm it's you" subtitle="Your role needs a second factor for every sign-in.">
      <StepUpForm next="/" hasTotp={s.user.twoFactorEnabled} hasPasskey={s.user.hasPasskey} />
    </AuthShell>
  );
}
