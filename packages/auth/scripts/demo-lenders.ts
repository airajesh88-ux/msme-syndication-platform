import { eq } from "drizzle-orm";
import { getFieldCrypto, lenderAgreementText, PROFILE_TEMPLATE, sha256 } from "@msme/core";
import { authUser, getDb, lenderAgreements, lenderProfileVersions, lenders, lenderSignatories, organizations } from "@msme/db";

async function enc(pan: string) {
  const c = getFieldCrypto();
  return { panEnc: await c.encrypt(pan), panHash: c.lookupHash(pan), panLast4: pan.slice(-4) };
}

/**
 * Demo lenders (synthetic), created once:
 * - Demo Bank: verified, agreement signed, requirement profile version 1 active.
 * - Demo NBFC: verified, its agreement waiting for Neha's signature, no profile yet.
 */
export async function seedLenders() {
  const db = getDb();
  let created = 0;
  const plan = [
    { org: "Demo Bank Ltd (synthetic)", code: "LN-BANK1", type: "bank", pan: "AAACB1001A", reg: "RBI-SYN-0001", signer: { name: "Leela Lender", email: "lender.admin@bank.example.test", pan: "AAAPL1001K", designation: "Head of SME lending" }, signed: true },
    { org: "Demo NBFC Finance (synthetic)", code: "LN-NBFC1", type: "nbfc", pan: "AAACN2002B", reg: "RBI-NBFC-SYN-0002", signer: { name: "Neha NBFC", email: "lender.admin@nbfc.example.test", pan: "AAAPN2002K", designation: "Chief credit officer" }, signed: false },
  ] as const;
  for (const p of plan) {
    const [org] = await db.select().from(organizations).where(eq(organizations.name, p.org));
    if (!org) continue;
    const [existing] = await db.select({ id: lenders.id }).from(lenders).where(eq(lenders.orgId, org.id));
    if (existing) continue;
    const now = new Date();
    const [l] = await db
      .insert(lenders)
      .values({ orgId: org.id, code: p.code, lenderType: p.type, legalName: org.name, regulatorRef: p.reg, registeredAddress: "Synthetic address, Mumbai", ...(await enc(p.pan)), kybStatus: "verified", kybCheckedAt: now, feeBps: 50, status: p.signed ? "active" : "pending_agreement", activatedAt: p.signed ? now : null })
      .returning();
    const [s] = await db
      .insert(lenderSignatories)
      .values({ lenderId: l!.id, orgId: org.id, fullName: p.signer.name, designation: p.signer.designation, email: p.signer.email, ...(await enc(p.signer.pan)), authorityRef: "Board resolution (synthetic)", kycStatus: "verified", kycCheckedAt: now })
      .returning();
    const body = lenderAgreementText({ lenderName: org.name, code: p.code, feeBps: 50, nonCircumventionMonths: 24, issuedAt: now, version: 1 });
    const [u] = await db.select({ id: authUser.id }).from(authUser).where(eq(authUser.email, p.signer.email));
    await db.insert(lenderAgreements).values({
      lenderId: l!.id, orgId: org.id, docVersion: 1, feeBps: 50, nonCircumventionMonths: 24, body, sha256: sha256(body),
      ...(p.signed ? { status: "signed", signedAt: now, signedBy: u?.id ?? null, signatoryId: s!.id, signedName: p.signer.name } : {}),
    });
    if (p.signed && u) {
      await db.insert(lenderProfileVersions).values({ lenderId: l!.id, orgId: org.id, versionNo: 1, status: "active", profile: PROFILE_TEMPLATE, changeNote: "Initial profile (synthetic demo)", proposedBy: u.id, decidedAt: now, effectiveFrom: now });
    }
    created++;
  }
  return { lenders: created };
}
