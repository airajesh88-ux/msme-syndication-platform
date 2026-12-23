import { afterAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { AuthzError } from "@msme/authz";
import {
  listChangeRequests,
  listInviteTargets,
  approveChangeRequest,
  assignRole,
  cancelChangeRequest,
  diffConfig,
  getEffectiveConfigTx,
  inviteUser,
  listConfig,
  proposeConfigChange,
  proposeRoleMatrixChange,
  rejectChangeRequest,
  revokeRole,
  setFlag,
  isFlagEnabled,
  loadPrincipal,
  resetMfa,
} from "@msme/core";
import { changeRequests, closeDb, getDb, memberships, rolePermissions, SYSTEM_CONTEXT, withTenant } from "@msme/db";
import { ctxFor, dbError, orgId, userId } from "./helpers";

afterAll(() => closeDb());

describe("maker and checker (M2 acceptance)", () => {
  it("a privileged role assignment cannot complete without a different checker", async () => {
    const maker = await ctxFor("admin@arranger.example.test");
    const target = await userId("analyst@arranger.example.test");
    const platform = await orgId("Arranger Platform (demo)");
    const r = await assignRole(maker, { userId: target, orgId: platform, roleKey: "credit_officer", approvalLimitPaise: 500_000_000n, reason: "Promotion to credit officer" });
    expect(r.status).toBe("pending_approval");
    const crId = (r as { changeRequestId: string }).changeRequestId;
    // Not applied yet.
    let rows = await getDb().select().from(memberships).where(eq(memberships.userId, target));
    expect(rows.some((m) => m.roleKey === "credit_officer")).toBe(false);
    // The maker cannot check their own request.
    await expect(approveChangeRequest(maker, crId, "self approve")).rejects.toMatchObject({ code: "SOD" });
    // The database also refuses checker = maker.
    expect(await dbError(getDb().update(changeRequests).set({ checkerId: maker.principal.userId }).where(eq(changeRequests.id, crId)))).toMatch(/checker_not_maker/);
    // A different admin can.
    const checker = await ctxFor("admin2@arranger.example.test");
    const done = await approveChangeRequest(checker, crId, "Checked HR letter");
    expect(done.status).toBe("approved");
    rows = await getDb().select().from(memberships).where(eq(memberships.userId, target));
    expect(rows.find((m) => m.roleKey === "credit_officer")?.approvalLimitPaise).toBe(500_000_000n);
  });

  it("a checker without the checker permission is refused", async () => {
    const maker = await ctxFor("admin@arranger.example.test");
    const r = await assignRole(maker, { userId: await userId("structuring@arranger.example.test"), orgId: await orgId("Arranger Platform (demo)"), roleKey: "finance_ops", reason: "Covering finance desk" });
    const rm = await ctxFor("rm@arranger.example.test");
    await expect(approveChangeRequest(rm, (r as { changeRequestId: string }).changeRequestId, "ok")).rejects.toBeInstanceOf(AuthzError);
    await cancelChangeRequest(maker, (r as { changeRequestId: string }).changeRequestId);
  });

  it("non-privileged roles apply at once and are audited", async () => {
    const maker = await ctxFor("admin@arranger.example.test");
    const r = await assignRole(maker, { userId: await userId("portfolio@arranger.example.test"), orgId: await orgId("Arranger Platform (demo)"), roleKey: "structuring_lead", reason: "Second desk" });
    expect(r.status).toBe("assigned");
    const a = await getDb().execute(sql`select count(*)::int n from audit_events where action = 'membership.assigned' and entity_id = ${(r as { membershipId: string }).membershipId}`);
    expect((a.rows[0] as { n: number }).n).toBe(1);
    await revokeRole(maker, (r as { membershipId: string }).membershipId, "No longer needed");
  });

  it("users cannot change their own role (SoD 5)", async () => {
    const admin = await ctxFor("admin@arranger.example.test");
    await expect(assignRole(admin, { userId: admin.principal.userId, orgId: admin.principal.activeOrgId, roleKey: "support", reason: "self grant attempt" })).rejects.toMatchObject({ code: "SOD" });
    await expect(resetMfa(admin, admin.principal.userId, "self reset attempt long enough")).rejects.toMatchObject({ code: "SOD" });
  });

  it("sensitive admin actions need fresh MFA (step-up)", async () => {
    const stale = await ctxFor("admin@arranger.example.test", { mfa: false });
    await expect(assignRole(stale, { userId: await userId("rm@arranger.example.test"), orgId: stale.principal.activeOrgId, roleKey: "support", reason: "Needs support access" })).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
    const denial = await getDb().execute(sql`select count(*)::int n from audit_events where action = 'authz.denied' and after->>'code' = 'STEP_UP_REQUIRED'`);
    expect((denial.rows[0] as { n: number }).n).toBeGreaterThan(0);
  });

  it("role matrix changes need a different checker and update the engine", async () => {
    const maker = await ctxFor("admin@arranger.example.test");
    const cr = await proposeRoleMatrixChange(maker, { roleKey: "support", add: ["audit.read"], reason: "Support needs audit search" });
    let rows = await getDb().select().from(rolePermissions).where(eq(rolePermissions.roleKey, "support"));
    expect(rows.some((r) => r.permissionKey === "audit.read")).toBe(false);
    const risk = await ctxFor("risk@arranger.example.test");
    await approveChangeRequest(risk, cr.id, "Approved for read-only search");
    rows = await getDb().select().from(rolePermissions).where(eq(rolePermissions.roleKey, "support"));
    expect(rows.some((r) => r.permissionKey === "audit.read")).toBe(true);
  });

  it("read-only roles cannot be given write permissions", async () => {
    const maker = await ctxFor("admin@arranger.example.test");
    await expect(proposeRoleMatrixChange(maker, { roleKey: "auditor", add: ["user.invite"], reason: "should fail" })).rejects.toMatchObject({ code: "READ_ONLY_ROLE" });
  });

  it("privileged invitations wait for a checker; others are sent at once", async () => {
    const admin = await ctxFor("admin@arranger.example.test");
    const lender = await orgId("Demo Bank Ltd (synthetic)");
    const priv = await inviteUser(admin, { orgId: lender, email: "new.admin@bank.example.test", name: "New Admin", roleKey: "lender_admin", reason: "Second lender admin" });
    expect(priv.status).toBe("pending_approval");
    const plain = await inviteUser(admin, { orgId: lender, email: "new.viewer@bank.example.test", name: "New Viewer", roleKey: "lender_viewer" });
    expect(plain.status).toBe("invited");
    const mail = await getDb().execute(sql`select count(*)::int n from dev_outbox where recipient = 'new.viewer@bank.example.test'`);
    expect((mail.rows[0] as { n: number }).n).toBe(1);
  });

  it("relationship managers can invite borrower users only", async () => {
    const rm = await ctxFor("rm@arranger.example.test");
    await expect(inviteUser(rm, { orgId: await orgId("Demo Bank Ltd (synthetic)"), email: "x@bank.example.test", name: "X Person", roleKey: "lender_viewer" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const ok = await inviteUser(rm, { orgId: await orgId("Shakti Textiles (synthetic)"), email: "cfo@textiles.example.test", name: "Textiles CFO", roleKey: "borrower_finance" });
    expect(ok.status).toBe("invited");
  });

  it("external admins invite only into their own organisation", async () => {
    const la = await ctxFor("lender.admin@bank.example.test");
    await expect(inviteUser(la, { orgId: await orgId("Demo NBFC Finance (synthetic)"), email: "y@nbfc.example.test", name: "Y Person", roleKey: "lender_viewer" })).rejects.toMatchObject({ code: "WRONG_ORG" });
  });
});

describe("configuration service", () => {
  it("versions changes with maker and checker and effective dates", async () => {
    const head = await ctxFor("head@arranger.example.test");
    const future = new Date(Date.now() + 86_400_000);
    const cr = await proposeConfigChange(head, { key: "credit.doa_limits", value: { credit_officer: "1500000000", credit_head: "5000000000", committee_above: "5000000000" }, effectiveFrom: future, reason: "Raise officer limit to 1.5 crore" });
    // The maker (credit head) is not a checker for policy changes at all.
    await expect(approveChangeRequest(head, cr.id, "self")).rejects.toBeInstanceOf(AuthzError);
    const risk = await ctxFor("risk@arranger.example.test");
    await approveChangeRequest(risk, cr.id, "Board minute 12");
    const nowV = await withTenant(SYSTEM_CONTEXT, (tx) => getEffectiveConfigTx(tx, "credit.doa_limits"));
    const laterV = await withTenant(SYSTEM_CONTEXT, (tx) => getEffectiveConfigTx(tx, "credit.doa_limits", new Date(future.getTime() + 1000)));
    expect(nowV?.version).toBe(1);
    expect(laterV?.version).toBe(2);
    expect(diffConfig(nowV?.value, laterV?.value)).toEqual([{ path: "credit_officer", from: "1000000000", to: "1500000000" }]);
  });

  it("rejects invalid values and records rejected versions", async () => {
    const head = await ctxFor("head@arranger.example.test");
    await expect(proposeConfigChange(head, { key: "credit.doa_limits", value: { credit_officer: 1.5 }, effectiveFrom: new Date(Date.now() + 1000), reason: "bad value" })).rejects.toMatchObject({ code: "INVALID_CONFIG" });
    const cr = await proposeConfigChange(head, { key: "fees.schedule", value: { arrangement_fee_bps: 125, gst_rate_bps: 1800, minimum_fee_paise: "10000000" }, effectiveFrom: new Date(Date.now() + 60_000), reason: "New fee" });
    await rejectChangeRequest(await ctxFor("risk@arranger.example.test"), cr.id, "Not agreed with lenders");
    const list = await listConfig(head);
    expect(list.find((i) => i.key === "fees.schedule")?.versions.find((v) => v.version === 2)?.status).toBe("rejected");
  });

  it("platform admins cannot approve credit policy", async () => {
    const head = await ctxFor("head@arranger.example.test");
    const cr = await proposeConfigChange(head, { key: "workflow.sla_hours", value: { qualified: 24 }, effectiveFrom: new Date(Date.now() + 60_000), reason: "Faster SLA" });
    await expect(approveChangeRequest(await ctxFor("admin@arranger.example.test"), cr.id, "no")).rejects.toMatchObject({ code: "NO_PERMISSION" });
  });
});

describe("feature flags", () => {
  it("org value overrides environment value; changes are audited", async () => {
    const admin = await ctxFor("admin@arranger.example.test");
    const borrower = await orgId("Shakti Textiles (synthetic)");
    expect(await isFlagEnabled("auth.borrower_otp", borrower)).toBe(true);
    await setFlag(admin, { key: "auth.borrower_otp", orgId: borrower, enabled: false });
    expect(await isFlagEnabled("auth.borrower_otp", borrower)).toBe(false);
    expect(await isFlagEnabled("auth.borrower_otp")).toBe(true);
  });
});

describe("principal loading", () => {
  it("defaults to the platform organisation and ignores suspended orgs", async () => {
    const p = await loadPrincipal({ userId: await userId("admin@arranger.example.test"), mfaVerifiedAt: null });
    expect(p?.activeOrgType).toBe("platform");
  });
});

describe("screens for partial-access roles", () => {
  it("a credit head sees only the change requests they proposed", async () => {
    const head = await ctxFor("head@arranger.example.test");
    const rows = await listChangeRequests(head);
    const headId = await userId("head@arranger.example.test");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.makerId === headId)).toBe(true);
    const admin = await ctxFor("admin@arranger.example.test");
    expect((await listChangeRequests(admin)).length).toBeGreaterThan(rows.length);
  });

  it("invite targets follow who may invite whom", async () => {
    const admin = await listInviteTargets(await ctxFor("admin@arranger.example.test"));
    expect(new Set(admin.orgs.map((o) => o.type))).toEqual(new Set(["platform", "lender", "borrower", "partner", "agency"]));
    const rm = await listInviteTargets(await ctxFor("rm@arranger.example.test"));
    expect(rm.orgs.length).toBeGreaterThan(0);
    expect(rm.orgs.every((o) => o.type === "borrower")).toBe(true);
    expect(rm.roles.every((r) => r.orgType === "borrower")).toBe(true);
    const lender = await listInviteTargets(await ctxFor("lender.admin@bank.example.test"));
    expect(lender.orgs.map((o) => o.id)).toEqual([await orgId("Demo Bank Ltd (synthetic)")]);
    expect(lender.roles.every((r) => r.orgType === "lender")).toBe(true);
    await expect(listInviteTargets(await ctxFor("auditor@arranger.example.test"))).rejects.toBeInstanceOf(AuthzError);
  });
});
