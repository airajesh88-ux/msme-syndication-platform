import Link from "next/link";
import { redirect } from "next/navigation";
import { emailIsLive, isFlagEnabled, SIGNUP_PROFILES } from "@msme/core";
import { Alert, AuthShell } from "@/components/ui";
import { getSessionState } from "@/lib/session";
import { RegisterForm } from "./register-form";

export const metadata = { title: "Create an account · MSME Syndication" };

export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ as?: string }> }) {
  const s = await getSessionState();
  if (s.kind === "applicant") redirect("/welcome");
  if (s.kind !== "anonymous") redirect("/");
  const open = await isFlagEnabled("auth.self_signup");
  const { as } = await searchParams;
  if (!open) {
    return (
      <AuthShell title="Create an account">
        <Alert tone="info">Sign-up is closed at the moment. Ask your contact at the arranger for an invitation.</Alert>
        <p className="text-center text-sm"><Link href="/sign-in" className="font-medium text-blue-800 underline">Back to sign in</Link></p>
      </AuthShell>
    );
  }
  const profiles = Object.entries(SIGNUP_PROFILES).map(([key, p]) => ({ key, label: p.label, who: p.who }));
  return (
    <AuthShell title="Create an account" subtitle="It takes about two minutes. We check every new profile before it can see any deals.">
      {!emailIsLive() && (
        <Alert tone="warn">This is a test version: emails, including your code, go to the platform&apos;s internal outbox rather than your inbox.</Alert>
      )}
      <RegisterForm profiles={profiles} initialType={profiles.some((p) => p.key === as) ? as! : "borrower"} />
      <p className="text-center text-sm text-slate-600">
        Already have an account? <Link href="/sign-in" className="font-medium text-blue-800 underline">Sign in</Link>
      </p>
    </AuthShell>
  );
}
