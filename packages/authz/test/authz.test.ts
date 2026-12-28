import { describe, expect, it } from "vitest";
import {
  ALL_PERMISSIONS,
  ALL_ROLES,
  PERMISSIONS,
  READ_ONLY_PERMISSIONS,
  ROLES,
  SOD_RULES,
  evaluate,
  hasPermissionInActiveOrg,
  seededPermissionsFor,
  type Permission,
  type Principal,
  type RoleKey,
} from "../src";

const ORG = { platform: "00000000-0000-7000-8000-000000000001", lender: "00000000-0000-7000-8000-000000000002", borrower: "00000000-0000-7000-8000-000000000003", partner: "00000000-0000-7000-8000-000000000004", agency: "00000000-0000-7000-8000-000000000005" } as const;
const seeded = new Map(ALL_ROLES.map((r) => [r, new Set<string>(seededPermissionsFor(r))]));
const now = new Date("2026-12-23T10:00:00Z");
const fresh = new Date(now.getTime() - 60_000);
/** Every fact the SoD rules and the delegation limit read, set to "nobody" so only the role grant decides. */
const ALL_FACTS = { amountPaise: 0n, preparedBy: null, memoAuthors: [], originatedBy: null, bankAccountChangedBy: [], createdBy: null, makerId: null, targetUserId: null, raisedBy: null };

function principal(role: RoleKey, over: Partial<Principal> = {}): Principal {
  const orgType = ROLES[role].orgType;
  return {
    userId: "u-actor",
    activeOrgId: ORG[orgType],
    activeOrgType: orgType,
    memberships: [{ orgId: ORG[orgType], orgType, roleKey: role, approvalLimitPaise: 10_000_000_000n }],
    mfaVerifiedAt: fresh,
    rolePermissions: seeded,
    ...over,
  };
}

describe("permission matrix: every role × every permission", () => {
  for (const role of ALL_ROLES) {
    const expected = new Set(seededPermissionsFor(role));
    it(`${role} gets exactly its seeded permissions`, () => {
      for (const perm of ALL_PERMISSIONS) {
        const d = evaluate(principal(role), perm, ALL_FACTS, now);
        expect({ perm, allowed: d.allowed }).toEqual({ perm, allowed: expected.has(perm) });
      }
    });
  }

  it("read-only roles hold only read permissions", () => {
    for (const role of ALL_ROLES) {
      if (!("readOnly" in ROLES[role]) || !(ROLES[role] as { readOnly?: boolean }).readOnly) continue;
      for (const p of seededPermissionsFor(role)) expect(READ_ONLY_PERMISSIONS).toContain(p);
    }
  });

  it("only super_admin holds every permission", () => {
    const all = ALL_ROLES.filter((r) => seededPermissionsFor(r).length === ALL_PERMISSIONS.length);
    expect(all).toEqual(["super_admin"]);
  });

  it("spec 'cannot' column holds", () => {
    const cannot: [RoleKey, Permission][] = [
      ["platform_admin", "memo.approve"], ["platform_admin", "payout.approve"], ["platform_admin", "config.approve"],
      ["relationship_manager", "memo.approve"], ["relationship_manager", "bank_account.change"],
      ["credit_analyst", "memo.approve"], ["structuring_lead", "memo.approve"],
      ["credit_head", "config.approve"], ["risk_compliance", "payout.approve"], ["risk_compliance", "memo.approve"],
      ["support", "deal.create"], ["auditor", "audit.export"],
    ];
    for (const [r, p] of cannot) expect(evaluate(principal(r), p, ALL_FACTS, now).allowed, `${r} ${p}`).toBe(false);
  });

  it("a role only works in an organisation of its own type", () => {
    const p = principal("lender_admin", { activeOrgId: ORG.borrower, activeOrgType: "borrower", memberships: [{ orgId: ORG.borrower, orgType: "borrower", roleKey: "lender_admin" }] });
    expect(evaluate(p, "deal_room.view", {}, now).allowed).toBe(false);
  });

  it("roles in another organisation do not apply to the active one", () => {
    const p = principal("borrower_finance", { memberships: [{ orgId: ORG.lender, orgType: "lender", roleKey: "lender_admin" }, { orgId: ORG.borrower, orgType: "borrower", roleKey: "borrower_finance" }] });
    expect(evaluate(p, "commitment.make", {}, now).allowed).toBe(false);
  });
});

describe("tenant scope and attributes", () => {
  it("external users cannot act on another organisation's records", () => {
    const d = evaluate(principal("borrower_admin"), "document.upload", { orgId: ORG.lender }, now);
    expect(d).toMatchObject({ allowed: false, code: "WRONG_ORG" });
  });
  it("platform staff can act across organisations their role allows", () => {
    expect(evaluate(principal("credit_analyst"), "borrower.view", { orgId: ORG.borrower }, now).allowed).toBe(true);
  });
  it("delegation-of-authority limit blocks approvals above the limit", () => {
    const p = principal("credit_officer");
    expect(evaluate(p, "memo.approve", { ...ALL_FACTS, amountPaise: 10_000_000_000n }, now).allowed).toBe(true);
    expect(evaluate(p, "memo.approve", { ...ALL_FACTS, amountPaise: 10_000_000_001n }, now)).toMatchObject({ code: "OVER_LIMIT" });
  });
  it("an approval checked without the deal amount is refused, not waved through", () => {
    const { amountPaise: _a, ...noAmount } = ALL_FACTS;
    expect(evaluate(principal("credit_officer"), "memo.approve", noAmount, now)).toMatchObject({ code: "OVER_LIMIT" });
  });
  it("committee votes are not capped by an individual approval limit", () => {
    const p = principal("credit_committee_member", { memberships: [{ orgId: ORG.platform, orgType: "platform", roleKey: "credit_committee_member", approvalLimitPaise: null }] });
    expect(evaluate(p, "credit.vote", { ...ALL_FACTS, amountPaise: 50_000_000_000n }, now).allowed).toBe(true);
  });
  it("agency users only work assigned files", () => {
    const p = principal("agency_user");
    expect(evaluate(p, "agency.task.work", { assignedOrgIds: [ORG.agency] }, now).allowed).toBe(true);
    expect(evaluate(p, "agency.task.work", { assignedOrgIds: ["other"] }, now)).toMatchObject({ code: "NOT_ASSIGNED" });
  });
  it("lender deal room access needs an unexpired grant", () => {
    const p = principal("lender_viewer");
    expect(evaluate(p, "deal_room.view", { dealRoomGrantExpiresAt: new Date(now.getTime() + 1000) }, now).allowed).toBe(true);
    expect(evaluate(p, "deal_room.view", { dealRoomGrantExpiresAt: new Date(now.getTime() - 1000) }, now)).toMatchObject({ code: "NO_GRANT" });
    expect(evaluate(p, "deal_room.view", { dealRoomGrantExpiresAt: null }, now)).toMatchObject({ code: "NO_GRANT" });
  });
  it("view-as mode is read-only", () => {
    const p = principal("platform_admin", { viewAsReadOnly: true });
    expect(evaluate(p, "user.view", {}, now).allowed).toBe(true);
    expect(evaluate(p, "user.invite", {}, now)).toMatchObject({ code: "READ_ONLY" });
  });
});

describe("step-up authentication", () => {
  it("sensitive permissions need MFA within 10 minutes", () => {
    for (const perm of ALL_PERMISSIONS.filter((p) => PERMISSIONS[p].stepUp)) {
      const stale = principal("super_admin", { mfaVerifiedAt: new Date(now.getTime() - 11 * 60_000) });
      expect(evaluate(stale, perm, ALL_FACTS, now), perm).toMatchObject({ code: "STEP_UP_REQUIRED" });
      expect(evaluate(principal("super_admin"), perm, ALL_FACTS, now).allowed, perm).toBe(true);
    }
  });
  it("non-sensitive permissions do not", () => {
    const stale = principal("relationship_manager", { mfaVerifiedAt: null });
    expect(evaluate(stale, "lead.manage", {}, now).allowed).toBe(true);
  });
});

describe("segregation of duties (SPEC 5.5): each rule passes and blocks", () => {
  const actor = "u-actor";
  const other = "u-other";
  const cases: { rule: string; role: RoleKey; perm: Permission; blocked: object; allowed: object }[] = [
    { rule: "SOD-1", role: "credit_officer", perm: "memo.approve", blocked: { preparedBy: actor }, allowed: { preparedBy: other } },
    { rule: "SOD-1", role: "credit_committee_member", perm: "credit.vote", blocked: { preparedBy: actor }, allowed: { preparedBy: other } },
    { rule: "SOD-1", role: "credit_officer", perm: "memo.approve", blocked: { preparedBy: other, memoAuthors: [other, actor] }, allowed: { preparedBy: other, memoAuthors: [other] } },
    { rule: "SOD-2", role: "credit_officer", perm: "memo.approve", blocked: { originatedBy: actor }, allowed: { originatedBy: other } },
    { rule: "SOD-3", role: "finance_ops", perm: "payout.approve", blocked: { bankAccountChangedBy: [other, actor] }, allowed: { bankAccountChangedBy: [other] } },
    { rule: "SOD-3b", role: "finance_ops", perm: "payout.approve", blocked: { createdBy: actor }, allowed: { createdBy: other } },
    { rule: "SOD-4", role: "risk_compliance", perm: "config.approve", blocked: { makerId: actor }, allowed: { makerId: other } },
    { rule: "SOD-4", role: "platform_admin", perm: "user.role.approve", blocked: { makerId: actor }, allowed: { makerId: other } },
    { rule: "SOD-5", role: "platform_admin", perm: "user.role.assign", blocked: { targetUserId: actor }, allowed: { targetUserId: other } },
    { rule: "SOD-6", role: "portfolio_analyst", perm: "report.release", blocked: { preparedBy: actor }, allowed: { preparedBy: other } },
    { rule: "SOD-7", role: "credit_officer", perm: "exception.clear", blocked: { raisedBy: actor }, allowed: { raisedBy: other } },
  ];
  for (const c of cases) {
    it(`${c.rule} ${c.perm}: allowed for someone else`, () => {
      expect(evaluate(principal(c.role), c.perm, { ...ALL_FACTS, ...c.allowed }, now).allowed).toBe(true);
    });
    it(`${c.rule} ${c.perm}: blocked for the same person`, () => {
      expect(evaluate(principal(c.role), c.perm, { ...ALL_FACTS, ...c.blocked }, now)).toMatchObject({ allowed: false, code: "SOD", rule: c.rule });
    });
  }
  it("every SoD rule has a test case", () => {
    const tested = new Set(cases.map((c) => c.rule));
    for (const r of SOD_RULES) expect(tested.has(r.id), r.id).toBe(true);
  });
  it("even super_admin is bound by SoD", () => {
    expect(evaluate(principal("super_admin"), "memo.approve", { ...ALL_FACTS, preparedBy: actor }, now)).toMatchObject({ code: "SOD", rule: "SOD-1" });
  });
  it("a check that omits a fact its rule reads is refused (fails closed)", () => {
    for (const r of SOD_RULES) {
      for (const fact of r.facts) {
        const { [fact]: _omitted, ...partial } = ALL_FACTS as Record<string, unknown>;
        expect(evaluate(principal("super_admin"), r.appliesTo[0]!, partial, now), `${r.id} without ${fact}`).toMatchObject({ allowed: false, code: "SOD" });
      }
    }
  });
  it("actions on no single record say so explicitly", () => {
    expect(evaluate(principal("finance_ops"), "payout.approve", { noSubject: true }, now).allowed).toBe(true);
    expect(evaluate(principal("finance_ops"), "payout.approve", {}, now)).toMatchObject({ allowed: false, code: "SOD" });
  });
});

describe("role checks outside evaluate()", () => {
  it("hasPermissionInActiveOrg ignores a role that does not belong to the active organisation's type", () => {
    const p = principal("credit_officer", { activeOrgType: "lender" });
    expect(hasPermissionInActiveOrg(principal("credit_officer"), "memo.approve")).toBe(true);
    expect(hasPermissionInActiveOrg(p, "memo.approve")).toBe(false);
  });
});
