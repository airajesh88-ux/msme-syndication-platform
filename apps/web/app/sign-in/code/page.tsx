import { AuthShell } from "@/components/ui";
import { CodeForm } from "./code-form";

export default function CodePage() {
  return (
    <AuthShell title="Sign in with a code" subtitle="We'll email a 6-digit code to the address you were invited with.">
      <CodeForm />
    </AuthShell>
  );
}
