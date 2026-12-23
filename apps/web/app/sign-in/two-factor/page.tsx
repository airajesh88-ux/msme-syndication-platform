import { AuthShell } from "@/components/ui";
import { TwoFactorForm } from "./two-factor-form";

export default function TwoFactorPage() {
  return (
    <AuthShell title="Second factor" subtitle="Enter the 6-digit code from your authenticator app.">
      <TwoFactorForm />
    </AuthShell>
  );
}
