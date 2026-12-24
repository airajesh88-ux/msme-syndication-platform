/**
 * Shared helpers for the role test suites (docs/review/ROLE_REVIEW.md).
 *
 * Each suite is one tester's view of the platform from a business role. A case written with `gap()`
 * describes behaviour the role wants that the platform does not have yet: it is expected to fail
 * today (vitest `it.fails`), so CI stays green, and it starts to fail the run once someone builds the
 * enhancement, which is the signal to turn it into a normal test. Gap IDs match the review.
 */
import { it } from "vitest";
import { and, asc, desc, eq } from "drizzle-orm";
import { authUser, getDb, lenderProfileVersions, lenders, memberships, organizations, workflowInstances } from "@msme/db";
import { loadPrincipal, type RequestContext } from "@msme/core";
import { runDemoDeal, type DemoDeal } from "../../scripts/demo-memo";
import { ctxFor, orgId, userId } from "../helpers";

export { ctxFor, orgId, userId };

export const A = {
  admin: "admin@arranger.example.test",
  admin2: "admin2@arranger.example.test",
  risk: "risk@arranger.example.test",
  auditor: "auditor@arranger.example.test",
  head: "head@arranger.example.test",
  rm: "rm@arranger.example.test",
  support: "support@arranger.example.test",
  analyst: "analyst@arranger.example.test",
  officer: "officer@arranger.example.test",
  committee: "committee@arranger.example.test",
  structuring: "structuring@arranger.example.test",
  portfolio: "portfolio@arranger.example.test",
  finance: "finance@arranger.example.test",
  finance2: "finance2@arranger.example.test",
  bankAdmin: "lender.admin@bank.example.test",
  bankCredit: "lender.credit@bank.example.test",
  nbfcAdmin: "lender.admin@nbfc.example.test",
  owner: "owner@castings.example.test",
  accounts: "accounts@castings.example.test",
  textiles: "owner@textiles.example.test",
  partner: "partner@ca.example.test",
  valuer: "valuer@valuers.example.test",
} as const;

export const PLATFORM = "Arranger Platform (demo)";
export const CASTINGS = "Precision Castings Pvt Ltd (synthetic)";

const stamp = Date.now().toString(36);
let n = 0;
export const uniq = (label: string) => `${label} ${stamp}-${++n}`;

/** A fresh user with one membership, signed in with a fresh second factor unless `mfa: false`. */
export async function newUser(org: string, role: string, label: string, opts: { mfa?: boolean } = {}): Promise<RequestContext> {
  const db = getDb();
  const email = `${label.replace(/\W/g, "").toLowerCase()}-${stamp}-${++n}@roles.example.test`;
  const [u] = await db.insert(authUser).values({ id: crypto.randomUUID(), name: label, email }).returning();
  await db.insert(memberships).values({ userId: u!.id, orgId: org, roleKey: role });
  const p = await loadPrincipal({ userId: u!.id, mfaVerifiedAt: opts.mfa === false ? null : new Date() });
  return { principal: p!, meta: { requestId: "roles", ip: "10.9.9.9" } };
}

export async function newOrg(type: "borrower" | "lender" | "partner" | "agency", label: string) {
  const [o] = await getDb().insert(organizations).values({ type, name: `${uniq(label)} (synthetic)`, isSynthetic: true }).returning();
  return o!.id;
}

/**
 * Other test files change Demo Bank's requirement profile (for example a higher minimum DSCR), and
 * files run in any order. Before a demo deal goes to the deal room, put the bank back on its seeded
 * profile as a new active version, so the role suites do not depend on what ran before them.
 */
export async function resetDemoBankProfile() {
  const db = getDb();
  const [bank] = await db.select().from(lenders).where(eq(lenders.code, "LN-BANK1"));
  if (!bank) return;
  const versions = await db.select().from(lenderProfileVersions).where(eq(lenderProfileVersions.lenderId, bank.id)).orderBy(asc(lenderProfileVersions.versionNo));
  const seeded = versions[0];
  const active = versions.find((v) => v.status === "active");
  if (!seeded || (active && JSON.stringify(active.profile) === JSON.stringify(seeded.profile))) return;
  const [last] = await db.select().from(lenderProfileVersions).where(eq(lenderProfileVersions.lenderId, bank.id)).orderBy(desc(lenderProfileVersions.versionNo)).limit(1);
  await db.transaction(async (tx) => {
    for (const v of versions.filter((x) => x.status === "active" || x.status === "pending")) {
      await tx.update(lenderProfileVersions).set({ status: v.status === "active" ? "superseded" : "withdrawn" }).where(and(eq(lenderProfileVersions.id, v.id)));
    }
    await tx.insert(lenderProfileVersions).values({ lenderId: bank.id, orgId: bank.orgId, versionNo: last!.versionNo + 1, status: "active", profile: seeded.profile, changeNote: "Role suites: back to the seeded profile", proposedBy: await userId(A.structuring) });
  });
}

/** A synthetic deal for Precision Castings driven through the real services (see scripts/demo-memo.ts). */
export async function demoDeal(label: string, opts: Omit<DemoDeal, "name" | "amountRupees" | "collateral"> & { amountRupees?: number; collateral?: number } = {}) {
  if (opts.toRoom) await resetDemoBankProfile();
  return runDemoDeal({ name: `${uniq(label)} (synthetic)`, amountRupees: opts.amountRupees ?? 30_000_000, collateral: opts.collateral ?? 70_000_000, ...opts });
}

export async function stateOf(dealId: string) {
  const [w] = await getDb().select().from(workflowInstances).where(eq(workflowInstances.entityId, dealId));
  return w!.state;
}

/** Force a deal's stage (test set-up only, to reach a stage without replaying every gate). */
export async function forceState(dealId: string, state: string) {
  await getDb().update(workflowInstances).set({ state }).where(eq(workflowInstances.entityId, dealId));
}

/** A known gap from the review: written for the wanted behaviour, expected to fail today. */
// ROLE_GAPS_SHOW=1 runs gap and defect cases as plain tests, to read why each one fails.
const expectFail = process.env.ROLE_GAPS_SHOW === "1" ? it : it.fails;

export function gap(id: string, title: string, fn: () => Promise<unknown> | unknown, timeout?: number) {
  return expectFail(`[known gap ${id}] ${title}`, fn as () => Promise<void>, timeout);
}

/** Rejects with an error whose `code` is one of the given codes (AuthzError or DomainError). */
export async function refused(p: Promise<unknown>, ...codes: string[]): Promise<string> {
  try {
    await p;
  } catch (e) {
    const code = (e as { code?: string }).code ?? "";
    if (codes.length && !codes.includes(code)) throw new Error(`expected one of ${codes.join(", ")}, got ${code}: ${(e as Error).message}`);
    return code;
  }
  throw new Error(`expected a refusal (${codes.join(", ") || "any"}), but it succeeded`);
}

/** A defect found by a role tester: the platform claims this behaviour and does not deliver it. Expected to fail until fixed. */
export function defect(id: string, title: string, fn: () => Promise<unknown> | unknown, timeout?: number) {
  return expectFail(`[defect ${id}] ${title}`, fn as () => Promise<void>, timeout);
}

/** JSON text of any value, BigInt included, for "contains" checks. */
export const show = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

/** A new deal created by a platform user (usually the RM) for a seeded borrower. */
export async function createDealFor(email: string, borrowerName: string, label: string, amountRupees = 20_000_000) {
  const { createDeal } = await import("@msme/core");
  return createDeal(await ctxFor(email), { name: `${uniq(label)} (synthetic)`, borrowerOrgId: await orgId(borrowerName), amountRupees, loanType: "Term loan" });
}
