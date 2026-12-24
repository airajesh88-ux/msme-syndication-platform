import Link from "next/link";
import { AuthShell } from "@/components/ui";
import { CodeForm } from "./code-form";
import { PhoneForm } from "./phone-form";

export default async function CodePage({ searchParams }: { searchParams: Promise<{ by?: string }> }) {
  const byPhone = (await searchParams).by === "phone";
  return (
    <AuthShell
      title="Sign in with a code"
      subtitle={byPhone ? "We'll text a 6-digit code to the mobile number on your account." : "We'll email a 6-digit code to the address you were invited with."}
    >
      {byPhone ? <PhoneForm /> : <CodeForm />}
      <p className="mt-4 text-center text-sm">
        {byPhone ? <Link href="/sign-in/code">Use my email instead</Link> : <Link href="/sign-in/code?by=phone">Use my mobile number instead</Link>}
      </p>
    </AuthShell>
  );
}
