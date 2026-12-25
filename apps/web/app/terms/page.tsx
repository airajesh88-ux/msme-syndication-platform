import { redirect } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { SignOutButton } from "@/components/sign-out-button";
import { AuthShell } from "@/components/ui";
import { getSessionState } from "@/lib/session";
import { acceptTermsAction } from "./actions";

export default async function TermsPage() {
  const s = await getSessionState();
  if (s.kind === "anonymous") redirect("/sign-in");
  if (s.kind === "no_membership") redirect("/no-access");
  if (s.kind === "applicant") redirect("/welcome");
  if (s.kind === "mfa_enrol") redirect("/security/setup");
  if (s.kind === "mfa_verify") redirect("/sign-in/verify");
  if (s.kind === "ok") redirect("/");
  return (
    <AuthShell title={s.terms.title} subtitle={s.acceptedVersion ? "The terms have changed since you last accepted them. Read the new version to continue." : "Read and accept these before you use the platform."}>
      <div className="max-h-80 overflow-y-auto whitespace-pre-line rounded border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700" data-testid="terms-body">{s.terms.body}</div>
      <p className="text-xs text-slate-500">Version {s.terms.version}. We record the version you accept and when.</p>
      <ActionForm action={acceptTermsAction} submit="I have read and accept these terms" className="grid gap-2">
        <input type="hidden" name="version" value={s.terms.version} />
      </ActionForm>
      <p className="text-center text-sm text-slate-600">Not ready to accept? <SignOutButton label="Sign out" /></p>
    </AuthShell>
  );
}
