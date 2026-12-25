import { redirect } from "next/navigation";
import { AuthShell } from "@/components/ui";
import { SignOutButton } from "@/components/sign-out-button";
import { StepUpForm } from "@/components/step-up-form";
import { getSessionState } from "@/lib/session";

export default async function VerifyPage() {
  const s = await getSessionState();
  if (s.kind === "anonymous") redirect("/sign-in");
  if (s.kind === "ok") redirect("/");
  if (s.kind === "mfa_enrol") redirect("/security/setup");
  if (s.kind === "no_membership") redirect("/no-access");
  if (s.kind === "applicant") redirect("/welcome");
  if (s.kind === "terms") redirect("/terms");
  return (
    <AuthShell title="Confirm it's you" subtitle="Your role needs a second factor for every sign-in.">
      <StepUpForm next="/" hasTotp={s.user.twoFactorEnabled} hasPasskey={s.user.hasPasskey} />
      {/* Without this, someone whose second factor is on another device is stuck on this page. */}
      <p className="mt-4 text-center text-sm text-slate-600">
        Not you, or your second factor is on another device? <SignOutButton label="Use a different account" />
      </p>
      {!s.user.twoFactorEnabled && s.user.hasPasskey && (
        <p className="mt-2 text-center text-xs text-slate-500">Lost access to your passkey? An admin can reset your second factor after checking who you are.</p>
      )}
    </AuthShell>
  );
}
