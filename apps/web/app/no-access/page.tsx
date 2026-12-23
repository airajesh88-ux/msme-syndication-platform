import { AuthShell } from "@/components/ui";
import { SignOutButton } from "@/components/sign-out-button";

export default function NoAccess() {
  return (
    <AuthShell title="No active access" subtitle="Your account has no active role in any organisation. Ask your administrator.">
      <SignOutButton />
    </AuthShell>
  );
}
