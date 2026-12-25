"use server";
import { revalidatePath } from "next/cache";
import {
  addAllowlistEntry,
  approveChangeRequest,
  assignRole,
  setManager,
  cancelChangeRequest,
  createOrg,
  forceSignOut,
  inviteUser,
  proposeConfigChange,
  proposeRoleMatrixChange,
  rejectChangeRequest,
  removeAllowlistEntry,
  resetMfa,
  retryJob,
  revokeInvitation,
  resendInvitation,
  revokeRole,
  revokeSession,
  runJobNow,
  setFlag,
  setOrgStatus,
  setUserStatus,
  verifyChainNow,
} from "@msme/core";
import { runAction, str, type ActionResult } from "@/lib/actions";

const done = (path: string) => (r: ActionResult) => {
  revalidatePath(path);
  return r;
};

export async function inviteAction(_: unknown, fd: FormData) {
  return runAction(
    async (ctx) => {
      const r = await inviteUser(ctx, { orgId: str(fd, "orgId"), email: str(fd, "email"), name: str(fd, "name"), roleKey: str(fd, "roleKey"), reason: str(fd, "reason") || undefined });
      return r;
    },
  ).then((r) => {
    revalidatePath("/admin/users");
    revalidatePath("/admin/invitations");
    if (r.ok) return { ...r, message: (r.data as { status: string }).status === "pending_approval" ? "Privileged role: sent for approval by a second person" : "Invitation sent" };
    return r;
  });
}

export async function assignRoleAction(_: unknown, fd: FormData) {
  const limit = str(fd, "limitRupees");
  return runAction((ctx) =>
    assignRole(ctx, {
      userId: str(fd, "userId"),
      orgId: str(fd, "orgId"),
      roleKey: str(fd, "roleKey"),
      approvalLimitPaise: limit ? BigInt(Math.round(Number(limit))) * 100n : null,
      reason: str(fd, "reason"),
    }),
  ).then((r) => {
    revalidatePath(`/admin/users/${str(fd, "userId")}`);
    if (r.ok) return { ...r, message: (r.data as { status: string }).status === "pending_approval" ? "Privileged role: waiting for a second person to approve" : "Role assigned" };
    return r;
  });
}

export async function revokeRoleAction(_: unknown, fd: FormData) {
  return runAction((ctx) => revokeRole(ctx, str(fd, "membershipId"), str(fd, "reason")), "Role removed").then(done(`/admin/users/${str(fd, "userId")}`));
}

export async function userStatusAction(_: unknown, fd: FormData) {
  const status = str(fd, "status") as "active" | "deactivated";
  return runAction((ctx) => setUserStatus(ctx, str(fd, "userId"), status, str(fd, "reason")), status === "active" ? "User reactivated" : "User deactivated and signed out").then(done(`/admin/users/${str(fd, "userId")}`));
}

export async function forceSignOutAction(_: unknown, fd: FormData) {
  return runAction((ctx) => forceSignOut(ctx, str(fd, "userId")), "Signed out of every session").then(done(`/admin/users/${str(fd, "userId")}`));
}

export async function resetMfaAction(_: unknown, fd: FormData) {
  return runAction((ctx) => resetMfa(ctx, str(fd, "userId"), str(fd, "identityCheck")), "Second factor reset; the user must enrol again").then(done(`/admin/users/${str(fd, "userId")}`));
}

export async function revokeInvitationAction(_: unknown, fd: FormData) {
  return runAction((ctx) => revokeInvitation(ctx, str(fd, "id")), "Invitation withdrawn").then(done("/admin/invitations"));
}

export async function resendInvitationAction(_: unknown, fd: FormData) {
  return runAction((ctx) => resendInvitation(ctx, str(fd, "id")), "Sent again with a new link. The old link no longer works.").then(done("/admin/invitations"));
}

export async function createOrgAction(_: unknown, fd: FormData) {
  return runAction((ctx) => createOrg(ctx, { name: str(fd, "name"), type: str(fd, "type") }), "Organisation created").then(done("/admin/orgs"));
}

export async function orgStatusAction(_: unknown, fd: FormData) {
  return runAction((ctx) => setOrgStatus(ctx, str(fd, "orgId"), str(fd, "status") as "active" | "suspended", str(fd, "reason")), "Organisation updated").then(done("/admin/orgs"));
}

export async function approveAction(_: unknown, fd: FormData) {
  return runAction((ctx) => approveChangeRequest(ctx, str(fd, "id"), str(fd, "comment") || "Approved"), "Approved and applied").then(done("/admin/approvals"));
}

export async function rejectAction(_: unknown, fd: FormData) {
  return runAction((ctx) => rejectChangeRequest(ctx, str(fd, "id"), str(fd, "comment")), "Rejected").then(done("/admin/approvals"));
}

export async function cancelAction(_: unknown, fd: FormData) {
  return runAction((ctx) => cancelChangeRequest(ctx, str(fd, "id")), "Cancelled").then(done("/admin/approvals"));
}

export async function roleMatrixAction(_: unknown, fd: FormData) {
  const list = (k: string) => fd.getAll(k).map(String).filter(Boolean);
  return runAction((ctx) => proposeRoleMatrixChange(ctx, { roleKey: str(fd, "roleKey"), add: list("add"), remove: list("remove"), reason: str(fd, "reason") }), "Change proposed; a second person must approve it").then(done("/admin/roles"));
}

export async function configAction(_: unknown, fd: FormData) {
  return runAction(async (ctx) => {
    let value: unknown;
    try {
      value = JSON.parse(str(fd, "value"));
    } catch {
      throw new (await import("@msme/core")).DomainError("INVALID_JSON", "The value must be valid JSON");
    }
    // The date box has no time zone; read it as India time, matching how dates are shown.
    const raw = str(fd, "effectiveFrom");
    const effectiveFrom = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw) ? `${raw}:00+05:30` : raw || new Date().toISOString();
    return proposeConfigChange(ctx, { key: str(fd, "key"), value, effectiveFrom, reason: str(fd, "reason") });
  }, "New version proposed; a checker must approve it").then(done("/admin/config"));
}

export async function flagAction(_: unknown, fd: FormData) {
  return runAction((ctx) => setFlag(ctx, { key: str(fd, "key"), orgId: str(fd, "orgId") || null, enabled: str(fd, "enabled") === "true" }), "Flag updated").then(done("/admin/flags"));
}

export async function verifyChainAction() {
  return runAction(async (ctx) => {
    const breaks = await verifyChainNow(ctx);
    return breaks;
  }).then((r) => {
    revalidatePath("/admin/audit");
    if (r.ok) {
      const n = (r.data as unknown[]).length;
      return { ...r, message: n === 0 ? "Hash chain intact: every event links to the one before it" : `${n} broken link(s) found; an exception was raised` };
    }
    return r;
  });
}

export async function revokeSessionAction(_: unknown, fd: FormData) {
  return runAction((ctx) => revokeSession(ctx, str(fd, "id")), "Session revoked").then(done("/admin/security"));
}

export async function addAllowlistAction(_: unknown, fd: FormData) {
  return runAction((ctx) => addAllowlistEntry(ctx, { cidr: str(fd, "cidr"), note: str(fd, "note") }), "Allowlist entry added").then(done("/admin/security"));
}

export async function removeAllowlistAction(_: unknown, fd: FormData) {
  return runAction((ctx) => removeAllowlistEntry(ctx, str(fd, "id")), "Allowlist entry removed").then(done("/admin/security"));
}

export async function runJobAction(_: unknown, fd: FormData) {
  return runAction((ctx) => runJobNow(ctx, str(fd, "job")), "Job finished").then(done("/admin/health"));
}

export async function retryJobAction(_: unknown, fd: FormData) {
  return runAction((ctx) => retryJob(ctx, str(fd, "runId")), "Job retried").then(done("/admin/health"));
}

export async function managerAction(_: unknown, fd: FormData) {
  return runAction((ctx) => setManager(ctx, { userId: str(fd, "userId"), orgId: str(fd, "orgId"), managerUserId: str(fd, "managerUserId") || null }), "Manager saved").then(done(`/admin/users/${str(fd, "userId")}`));
}
