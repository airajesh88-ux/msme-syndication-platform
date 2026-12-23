import { lookupInvitation } from "@msme/auth";
import { ROLES, type RoleKey } from "@msme/authz";
import { AuthShell, Alert } from "@/components/ui";
import { AcceptForm } from "./accept-form";

const MESSAGES = {
  expired: "This invitation has expired. Invitations last 72 hours; ask for a new one.",
  used: "This invitation has already been used. Sign in instead.",
  revoked: "This invitation was withdrawn.",
  not_found: "This invitation link is not valid.",
};

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const { state, invitation } = await lookupInvitation(token);
  if (state !== "valid" || !invitation) {
    return (
      <AuthShell title="Invitation">
        <Alert tone="error">{MESSAGES[state as keyof typeof MESSAGES]}</Alert>
      </AuthShell>
    );
  }
  return (
    <AuthShell title={`Join ${invitation.orgName}`} subtitle={`${invitation.name} · ${invitation.email} · ${ROLES[invitation.roleKey as RoleKey]?.name ?? invitation.roleKey}`}>
      <AcceptForm token={token} needsCode={invitation.orgType === "borrower"} />
    </AuthShell>
  );
}
