/**
 * Completes a synthetic borrower's onboarding for a deal: company record, a promoter, identity-check
 * consent, KYC (test adapter), every checklist document uploaded, scanned and accepted.
 * Used by the seed (sample deals) and by tests. Synthetic data only.
 */
import { eq } from "drizzle-orm";
import { syntheticStatementCsv } from "@msme/adapters";
import {
  checklistStatusTx,
  giveConsent,
  loadPrincipal,
  myCompany,
  reviewDocument,
  runCompanyKyc,
  runPersonKyc,
  saveCompanyProfile,
  savePerson,
  uploadDocument,
  type RequestContext,
} from "@msme/core";
import { authUser, deals, getDb, persons, SYSTEM_CONTEXT, withTenant } from "@msme/db";

const BORROWERS: Record<string, { admin: string; finance?: string; legalName: string; pan: string; gstin: string; person: { name: string; email: string; pan: string } }> = {
  "Precision Castings Pvt Ltd (synthetic)": {
    admin: "owner@castings.example.test",
    finance: "accounts@castings.example.test",
    legalName: "Precision Castings Private Limited (synthetic)",
    pan: "AAACC1001A",
    gstin: "27AAACC1001A1Z5",
    person: { name: "Bala Borrower", email: "owner@castings.example.test", pan: "AAAPB1001K" },
  },
  "Shakti Textiles (synthetic)": {
    admin: "owner@textiles.example.test",
    legalName: "Shakti Textiles (synthetic)",
    pan: "AAAFS2002B",
    gstin: "24AAAFS2002B1Z3",
    person: { name: "Tara Textiles", email: "owner@textiles.example.test", pan: "AAAPT2002K" },
  },
};

export function syntheticPdf(label: string) {
  const body = `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n% Synthetic document: ${label}\ntrailer << /Root 1 0 R >>\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

async function ctxOf(email: string): Promise<RequestContext> {
  const [u] = await getDb().select({ id: authUser.id }).from(authUser).where(eq(authUser.email, email));
  const p = await loadPrincipal({ userId: u!.id, mfaVerifiedAt: new Date() });
  return { principal: p!, meta: { requestId: "demo-onboarding", ip: "127.0.0.1" } };
}

export async function completeDemoOnboarding(dealId: string, borrowerOrgName: string) {
  const b = BORROWERS[borrowerOrgName];
  if (!b) throw new Error(`No demo onboarding data for ${borrowerOrgName}`);
  const admin = await ctxOf(b.admin);
  const uploader = await ctxOf(b.finance ?? b.admin);
  const analyst = await ctxOf("analyst@arranger.example.test");
  const company = await myCompany(admin);
  if (!company.profile) await saveCompanyProfile(admin, { legalName: b.legalName, constitution: "Private limited company", pan: b.pan, gstin: b.gstin });
  const [existing] = await getDb().select().from(persons).where(eq(persons.email, b.person.email));
  if (!existing) await savePerson(admin, { fullName: b.person.name, email: b.person.email, pan: b.person.pan, isPromoter: true, isDirector: true });
  for (const purpose of ["kyc_verification", "gst_pull", "bank_statement_analysis"] as const) {
    if (!company.consents.some((c) => c.purpose === purpose && c.status === "active")) await giveConsent(admin, { purpose, confirm: true });
  }
  const orgId = admin.principal.activeOrgId;
  await runCompanyKyc(analyst, orgId, dealId);
  for (const p of await getDb().select().from(persons).where(eq(persons.orgId, orgId))) {
    if (p.kycStatus !== "verified" && (p.isPromoter || p.isDirector)) await runPersonKyc(analyst, p.id, dealId);
  }
  const [deal] = await getDb().select().from(deals).where(eq(deals.id, dealId));
  const status = await withTenant(SYSTEM_CONTEXT, (tx) => checklistStatusTx(tx, deal!.id));
  for (const row of status.rows.filter((r) => !r.done)) {
    if (!row.doc || row.doc.reviewStatus === "rejected" || !row.current) {
      const csv = row.item.key === "bank_statements";
      await uploadDocument(uploader, {
        dealId,
        requirementKey: row.item.key,
        filename: csv ? "bank_statements.csv" : `${row.item.key}.pdf`,
        contentType: csv ? "text/csv" : "application/pdf",
        bytes: csv ? Buffer.from(syntheticStatementCsv(b.gstin)) : syntheticPdf(row.item.title),
      });
    }
    const after = await withTenant(SYSTEM_CONTEXT, (tx) => checklistStatusTx(tx, deal!.id));
    const doc = after.rows.find((r) => r.item.key === row.item.key)!.doc!;
    if (doc.reviewStatus !== "accepted") await reviewDocument(analyst, { documentId: doc.id, decision: "accepted" });
  }
}
