import Link from "next/link";
import { AuthShell } from "@/components/ui";
import { ForgotForm } from "./forgot-form";

export default function ForgotPasswordPage() {
  return (
    <AuthShell title="Reset your password" subtitle="We'll email a link to set a new password. It works once, for one hour.">
      <ForgotForm />
      <p className="mt-4 text-center text-sm">
        <Link href="/sign-in">Back to sign in</Link>
      </p>
    </AuthShell>
  );
}
