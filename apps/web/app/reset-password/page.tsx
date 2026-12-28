import Link from "next/link";
import { Alert, AuthShell } from "@/components/ui";
import { ResetForm } from "./reset-form";

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string; error?: string }> }) {
  const { token, error } = await searchParams;
  const usable = token && !error && /^[A-Za-z0-9_-]{10,200}$/.test(token);
  return (
    <AuthShell title="Choose a new password" subtitle="At least 12 characters. A short sentence is easy to remember and hard to guess.">
      {usable ? (
        <ResetForm token={token} />
      ) : (
        <Alert tone="error">
          This reset link has expired or was already used. <Link href="/forgot-password" className="underline">Ask for a new one</Link>.
        </Alert>
      )}
      <p className="mt-4 text-center text-sm">
        <Link href="/sign-in">Back to sign in</Link>
      </p>
    </AuthShell>
  );
}
