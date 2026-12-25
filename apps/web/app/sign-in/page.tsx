import { redirect } from "next/navigation";
import Link from "next/link";
import { isFlagEnabled } from "@msme/core";
import { AuthShell, Alert } from "@/components/ui";
import { getSessionState } from "@/lib/session";
import { SignInForm } from "./sign-in-form";

const REASONS: Record<string, string> = {
  idle: "You were signed out after a period of inactivity.",
  expired: "Your session reached its time limit. Sign in again.",
  inactive: "This account is not active.",
};

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ reason?: string }> }) {
  const s = await getSessionState();
  if (s.kind === "ok") redirect("/");
  if (s.kind === "mfa_verify") redirect("/sign-in/verify");
  if (s.kind === "mfa_enrol") redirect("/security/setup");
  if (s.kind === "applicant") redirect("/welcome");
  if (s.kind === "terms") redirect("/terms");
  const { reason } = await searchParams;
  const sso = Boolean(process.env.STAFF_OIDC_DISCOVERY_URL);
  const signupOpen = await isFlagEnabled("auth.self_signup");
  return (
    <AuthShell title="Sign in" subtitle="For borrowers, lenders, referral partners, agencies and staff.">
      {reason && REASONS[reason] && <Alert tone="warn">{REASONS[reason]}</Alert>}
      <SignInForm ssoProviderId={sso ? (process.env.STAFF_OIDC_PROVIDER_ID ?? "staff-sso") : null} />
      {signupOpen && (
        <p className="border-t border-slate-200 pt-4 text-center text-sm text-slate-600">
          New here? <Link href="/register" className="font-medium text-blue-800 underline">Create an account</Link> as a borrower, lender or referral partner.
        </p>
      )}
    </AuthShell>
  );
}
