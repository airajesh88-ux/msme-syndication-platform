import { redirect } from "next/navigation";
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
  if (s.kind === "terms") redirect("/terms");
  const { reason } = await searchParams;
  const sso = Boolean(process.env.STAFF_OIDC_DISCOVERY_URL);
  return (
    <AuthShell title="Sign in" subtitle="Invitation only. Staff, lenders, borrowers, partners and agencies.">
      {reason && REASONS[reason] && <Alert tone="warn">{REASONS[reason]}</Alert>}
      <SignInForm ssoProviderId={sso ? (process.env.STAFF_OIDC_PROVIDER_ID ?? "staff-sso") : null} />
    </AuthShell>
  );
}
