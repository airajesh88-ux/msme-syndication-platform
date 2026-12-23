import { AuthShell } from "@/components/ui";
import { StepUpForm } from "@/components/step-up-form";
import { requireSession } from "@/lib/session";

export default async function StepUpPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const s = await requireSession();
  const { next } = await searchParams;
  return (
    <AuthShell title="Confirm with your second factor" subtitle="Approvals, role changes, configuration changes and exports need a fresh check (valid for 10 minutes).">
      <StepUpForm next={next ?? "/"} hasTotp={s.user.twoFactorEnabled} hasPasskey={s.user.hasPasskey} />
    </AuthShell>
  );
}
