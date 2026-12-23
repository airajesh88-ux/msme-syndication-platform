import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { AuthzError } from "@msme/authz";
import {
  addAllowlistEntry,
  adminIpAllowed,
  createOrg,
  DomainError,
  exportAudit,
  forceSignOut,
  inviteUser,
  listInvitations,
  listOwnSessions,
  loadPrincipal,
  removeAllowlistEntry,
  retryJob,
  revokeInvitation,
  revokeOwnSession,
  revokeSession,
  runJobNow,
  searchAudit,
  securityOverview,
  setOrgStatus,
  systemHealth,
  verifyChainNow,
} from "@msme/core";
import { authSession, closeDb, getDb, organizations } from "@msme/db";
import { ctxFor, orgId, userId } from "./helpers";
import { Browser } from "./http";

const PW = "Synthetic-Pass-2026!";
afterAll(() => closeDb());

async function signedInSession(email: string) {
  const b = new Browser(`192.0.2.${Math.floor(Math.random() * 200) + 1}`);
  const r = await b.call("/sign-in/email", { email, password: PW });
  expect(r.status).toBe(200);
  const rows = await getDb().select().from(authSession).where(eq(authSession.userId, await userId(email)));
  return rows.at(-1)!;
}

describe("organisations", () => {
  it("admins create and suspend organisations; suspended members lose access; others are refused", async () => {
    const admin = await ctxFor("admin@arranger.example.test");
    const org = await createOrg(admin, { name: "Test Lender For Suspension (synthetic)", type: "lender" });
    expect(org.isSynthetic).toBe(true);
    await expect(createOrg(admin, { name: "Second platform", type: "platform" })).rejects.toBeInstanceOf(DomainError);
    await expect(createOrg(await ctxFor("risk@arranger.example.test"), { name: "Nope Org", type: "lender" })).rejects.toBeInstanceOf(AuthzError);
    await expect(setOrgStatus(admin, org.id, "suspended", "no")).rejects.toBeInstanceOf(DomainError);
    await expect(setOrgStatus(admin, await orgId("Arranger Platform (demo)"), "suspended", "testing it")).rejects.toBeInstanceOf(DomainError);

    // Suspending a real member organisation removes its users' access until it is reactivated.
    const nbfc = await orgId("Demo NBFC Finance (synthetic)");
    await setOrgStatus(admin, nbfc, "suspended", "Test suspension");
    expect(await loadPrincipal({ userId: await userId("lender.admin@nbfc.example.test"), mfaVerifiedAt: new Date() })).toBeNull();
    await setOrgStatus(admin, nbfc, "active", "Test over");
    expect(await loadPrincipal({ userId: await userId("lender.admin@nbfc.example.test"), mfaVerifiedAt: new Date() })).not.toBeNull();
    const [row] = await getDb().select().from(organizations).where(eq(organizations.id, nbfc));
    expect(row!.status).toBe("active");
  });
});

describe("sessions", () => {
  it("admins see and revoke any session; risk can see but not revoke", async () => {
    const s = await signedInSession("accounts@castings.example.test");
    const risk = await ctxFor("risk@arranger.example.test");
    const overview = await securityOverview(risk);
    expect(overview.sessions.some((x) => x.id === s.id)).toBe(true);
    await expect(revokeSession(risk, s.id)).rejects.toBeInstanceOf(AuthzError);
    await revokeSession(await ctxFor("admin@arranger.example.test"), s.id);
    const left = await getDb().select().from(authSession).where(eq(authSession.id, s.id));
    expect(left).toHaveLength(0);
  });

  it("force sign-out ends every session of a user", async () => {
    await signedInSession("partner@ca.example.test");
    await signedInSession("partner@ca.example.test");
    await forceSignOut(await ctxFor("admin@arranger.example.test"), await userId("partner@ca.example.test"));
    expect(await getDb().select().from(authSession).where(eq(authSession.userId, await userId("partner@ca.example.test")))).toHaveLength(0);
  });

  it("users see and revoke only their own sessions", async () => {
    const mine = await signedInSession("valuer@valuers.example.test");
    const other = await signedInSession("partner@ca.example.test");
    const me = await ctxFor("valuer@valuers.example.test");
    const list = await listOwnSessions(me);
    expect(list.map((x) => x.id)).toContain(mine.id);
    expect(list.map((x) => x.id)).not.toContain(other.id);
    await expect(revokeOwnSession(me, other.id)).rejects.toBeInstanceOf(DomainError);
    await revokeOwnSession(me, mine.id);
    expect(await getDb().select().from(authSession).where(eq(authSession.id, mine.id))).toHaveLength(0);
  });
});

describe("invitations", () => {
  it("open invitations can be withdrawn, and a withdrawn one cannot be withdrawn twice", async () => {
    const admin = await ctxFor("admin@arranger.example.test");
    await inviteUser(admin, { orgId: await orgId("Shakti Textiles (synthetic)"), email: "withdraw.me@textiles.example.test", name: "Withdraw Me", roleKey: "borrower_finance" });
    const inv = (await listInvitations(admin)).find((i) => i.email === "withdraw.me@textiles.example.test")!;
    await revokeInvitation(admin, inv.id);
    const after = (await listInvitations(admin)).find((i) => i.id === inv.id)!;
    expect(after.revokedAt).not.toBeNull();
    await expect(revokeInvitation(admin, inv.id)).rejects.toBeInstanceOf(DomainError);
  });

  it("a lender admin cannot withdraw another organisation's invitation", async () => {
    const admin = await ctxFor("admin@arranger.example.test");
    await inviteUser(admin, { orgId: await orgId("Shakti Textiles (synthetic)"), email: "not.yours@textiles.example.test", name: "Not Yours", roleKey: "borrower_finance" });
    const inv = (await listInvitations(admin)).find((i) => i.email === "not.yours@textiles.example.test")!;
    const lender = await ctxFor("lender.admin@bank.example.test");
    expect((await listInvitations(lender)).some((i) => i.id === inv.id)).toBe(false);
    await expect(revokeInvitation(lender, inv.id)).rejects.toThrow();
  });
});

describe("IP allowlist", () => {
  it("validates entries, applies them, and can be removed", async () => {
    const admin = await ctxFor("admin@arranger.example.test");
    await expect(addAllowlistEntry(admin, { cidr: "not-an-ip", note: "bad" })).rejects.toThrow();
    await expect(addAllowlistEntry(await ctxFor("auditor@arranger.example.test"), { cidr: "203.0.113.0/24", note: "office" })).rejects.toBeInstanceOf(AuthzError);
    expect(await adminIpAllowed("198.51.100.7")).toBe(true); // empty list = not configured
    const row = await addAllowlistEntry(admin, { cidr: "203.0.113.0/24", note: "Office network" });
    expect(await adminIpAllowed("203.0.113.44")).toBe(true);
    expect(await adminIpAllowed("198.51.100.7")).toBe(false);
    expect(await adminIpAllowed(null)).toBe(false);
    await removeAllowlistEntry(admin, row.id);
    expect(await adminIpAllowed("198.51.100.7")).toBe(true);
  });
});

describe("audit log screens", () => {
  it("search filters, chain verification is itself logged, export is formula-safe and needs step-up", async () => {
    const auditor = await ctxFor("auditor@arranger.example.test");
    const found = await searchAudit(auditor, { action: "org." });
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((e) => e.action.startsWith("org."))).toBe(true);
    expect(await verifyChainNow(auditor)).toEqual([]);
    expect((await searchAudit(auditor, { action: "audit.chain_verified", limit: 1 }))).toHaveLength(1);
    // Auditors can read but not export; risk can export but only with a fresh second factor.
    await expect(exportAudit(auditor, {})).rejects.toBeInstanceOf(AuthzError);
    await expect(exportAudit(await ctxFor("risk@arranger.example.test", { mfa: false }), {})).rejects.toBeInstanceOf(AuthzError);
    const csv = await exportAudit(await ctxFor("risk@arranger.example.test"), { action: "org." });
    expect(csv.split("\n")[0]).toContain("seq,occurredAt");
    for (const line of csv.split("\n").slice(1)) {
      for (const cell of line.match(/"(?:[^"]|"")*"/g) ?? []) expect(cell).not.toMatch(/^"[=+\-@\t\r]/);
    }
  });
});

describe("system health and jobs", () => {
  it("shows jobs; admins run and retry them; others cannot", async () => {
    const admin = await ctxFor("admin@arranger.example.test");
    const run = await runJobNow(admin, "audit.verify_chain");
    expect(run.status).toBe("succeeded");
    const health = await systemHealth(admin);
    const job = health.jobs.find((j) => j.name === "audit.verify_chain")!;
    expect(job.last).not.toBeNull();
    await retryJob(admin, job.last!.id);
    await expect(runJobNow(admin, "nope")).rejects.toBeInstanceOf(DomainError);
    await expect(runJobNow(await ctxFor("auditor@arranger.example.test"), "audit.verify_chain")).rejects.toBeInstanceOf(AuthzError);
    await expect(systemHealth(await ctxFor("rm@arranger.example.test"))).rejects.toBeInstanceOf(AuthzError);
  });
});
