import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { ROLES, type RoleKey } from "@msme/authz";
import {
  authUser,
  bankAccounts,
  borrowerProfiles,
  commitments,
  consents,
  dealLenders,
  deals,
  documents,
  invitations,
  invoices,
  keyFactStatements,
  leads,
  lenderAgreements,
  lenders,
  lenderSignatories,
  mandateLetters,
  memberships,
  organizations,
  payees,
  persons,
  referralAgreements,
  referralPartners,
  signupApplications,
  termSheets,
  workflowInstances,
  type Tx,
} from "@msme/db";
import { DomainError, logStaffAccess, read, type RequestContext } from "../context";

/**
 * One page per counterparty (lender, borrower or referral partner) for platform staff: every
 * agreement it has signed or been sent, everyone we deal with there, and its details. Read only.
 * PAN, account and phone numbers are never returned: only their last four digits or whether one is held.
 */

export interface Contact {
  kind: "user" | "invited" | "signatory" | "person" | "lead";
  name: string;
  email: string | null;
  role: string;
  status: string;
  since: Date | null;
  note?: string | null;
}

export interface AgreementRow {
  kind: string;
  title: string;
  version: number | null;
  status: string;
  sentAt: Date | null;
  signedAt: Date | null;
  signedName: string | null;
  sha256: string | null;
  body: string | null;
  dealCode?: string | null;
}

const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function checkId(id: string) {
  if (!uuidRe.test(id)) throw new DomainError("NOT_FOUND", "Not found");
}

/** Everyone with a login in the organisation, and open invitations to it. */
async function orgPeopleTx(tx: Tx, orgId: string): Promise<Contact[]> {
  const users = await tx
    .select({ name: authUser.name, email: authUser.email, roleKey: memberships.roleKey, mStatus: memberships.status, uStatus: authUser.status, since: memberships.createdAt })
    .from(memberships)
    .innerJoin(authUser, eq(authUser.id, memberships.userId))
    .where(eq(memberships.orgId, orgId))
    .orderBy(asc(authUser.name));
  const invites = await tx
    .select({ name: invitations.name, email: invitations.email, roleKey: invitations.roleKey, createdAt: invitations.createdAt, expiresAt: invitations.expiresAt })
    .from(invitations)
    .where(and(eq(invitations.orgId, orgId), isNull(invitations.acceptedAt), isNull(invitations.revokedAt), gt(invitations.expiresAt, new Date())))
    .orderBy(desc(invitations.createdAt));
  const roleName = (k: string) => ROLES[k as RoleKey]?.name ?? k;
  return [
    ...users.map((u) => ({
      kind: "user" as const,
      name: u.name,
      email: u.email,
      role: roleName(u.roleKey),
      status: u.mStatus !== "active" ? "Access removed" : u.uStatus !== "active" ? "Account deactivated" : "Active",
      since: u.since,
    })),
    ...invites.map((i) => ({ kind: "invited" as const, name: i.name, email: i.email, role: roleName(i.roleKey), status: "Invited, not joined yet", since: i.createdAt })),
  ];
}

async function orgOrThrow(tx: Tx, orgId: string, type: "borrower" | "lender" | "partner") {
  const [org] = await tx.select().from(organizations).where(eq(organizations.id, orgId));
  if (!org || org.type !== type) throw new DomainError("NOT_FOUND", "Not found");
  return org;
}

/** How the organisation came to the platform, if through a self sign-up. */
async function signupOf(tx: Tx, orgId: string) {
  const [s] = await tx
    .select({ id: signupApplications.id, status: signupApplications.status, submittedAt: signupApplications.submittedAt, decidedAt: signupApplications.decidedAt, details: signupApplications.details, contactName: signupApplications.contactName, email: signupApplications.email })
    .from(signupApplications)
    .where(eq(signupApplications.orgId, orgId))
    .orderBy(desc(signupApplications.createdAt))
    .limit(1);
  return s ?? null;
}

// ---------------------------------------------------------------- borrowers

export async function listBorrowers(ctx: RequestContext) {
  return read(ctx, "borrower.view", async (tx) => {
    const r = await tx.execute<{ id: string; name: string; status: string; legal_name: string | null; kyb_status: string | null; deals: number; open_deals: number; created_at: Date }>(sql`
      select o.id, o.name, o.status, p.legal_name, p.kyb_status, o.created_at,
        (select count(*)::int from deals d where d.borrower_org_id = o.id) deals,
        (select count(*)::int from deals d join workflow_instances w on w.entity_type = 'deal' and w.entity_id = d.id where d.borrower_org_id = o.id and w.state not in ('closed','declined','withdrawn','dropped_by_lenders')) open_deals
      from organizations o left join borrower_profiles p on p.org_id = o.id
      where o.type = 'borrower' order by o.name limit 500`);
    return r.rows;
  });
}

export async function getBorrowerOverview(ctx: RequestContext, orgId: string) {
  checkId(orgId);
  return read(ctx, "borrower.view", async (tx) => {
    const org = await orgOrThrow(tx, orgId, "borrower");
    await logStaffAccess(tx, ctx, { orgId }, "borrower overview page");
    const [profile] = await tx.select().from(borrowerProfiles).where(eq(borrowerProfiles.orgId, orgId));
    const people = await tx.select().from(persons).where(eq(persons.orgId, orgId)).orderBy(asc(persons.fullName));
    const dealRows = await tx
      .select({ id: deals.id, code: deals.code, name: deals.name, amountPaise: deals.amountPaise, loanType: deals.loanType, state: workflowInstances.state, createdAt: deals.createdAt })
      .from(deals)
      .leftJoin(workflowInstances, and(eq(workflowInstances.entityType, "deal"), eq(workflowInstances.entityId, deals.id)))
      .where(eq(deals.borrowerOrgId, orgId))
      .orderBy(desc(deals.createdAt));
    const dealIds = dealRows.map((d) => d.id);
    const codeOf = new Map(dealRows.map((d) => [d.id, d.code]));
    const leadRows = await tx
      .select({ id: leads.id, code: leads.code, companyName: leads.companyName, contactName: leads.contactName, contactEmail: leads.contactEmail, hasPhone: sql<boolean>`${leads.contactPhoneEnc} is not null`, status: leads.status, source: leads.source, dealId: leads.dealId, createdAt: leads.createdAt })
      .from(leads)
      .where(dealIds.length ? or(inArray(leads.dealId, dealIds), sql`lower(${leads.companyName}) = lower(${org.name})`) : sql`lower(${leads.companyName}) = lower(${org.name})`)
      .orderBy(desc(leads.createdAt));
    const mandates = await tx.select().from(mandateLetters).where(eq(mandateLetters.borrowerOrgId, orgId)).orderBy(desc(mandateLetters.sentAt));
    const sheets = dealIds.length ? await tx.select().from(termSheets).where(inArray(termSheets.dealId, dealIds)).orderBy(desc(termSheets.issuedAt)) : [];
    const kfs = dealIds.length ? await tx.select().from(keyFactStatements).where(inArray(keyFactStatements.dealId, dealIds)).orderBy(desc(keyFactStatements.issuedAt)) : [];
    const consentRows = await tx
      .select({ id: consents.id, purpose: consents.purpose, status: consents.status, givenAt: consents.givenAt, expiresAt: consents.expiresAt, withdrawnAt: consents.withdrawnAt, personName: persons.fullName, text: consents.text, sha256: consents.textSha256 })
      .from(consents)
      .leftJoin(persons, eq(persons.id, consents.subjectPersonId))
      .where(eq(consents.orgId, orgId))
      .orderBy(desc(consents.givenAt));
    const invoiceRows = await tx
      .select({ invoiceNo: invoices.invoiceNo, dealId: invoices.dealId, totalPaise: invoices.totalPaise, status: invoices.status, dueOn: invoices.dueOn, issuedAt: invoices.issuedAt })
      .from(invoices)
      .where(eq(invoices.borrowerOrgId, orgId))
      .orderBy(desc(invoices.issuedAt));
    const docRows = await tx
      .select({ id: documents.id, title: documents.title, category: documents.category, reviewStatus: documents.reviewStatus, currentVersion: documents.currentVersion, dealId: documents.dealId, updatedAt: documents.updatedAt })
      .from(documents)
      .where(eq(documents.orgId, orgId))
      .orderBy(desc(documents.updatedAt))
      .limit(200);

    const agreements: AgreementRow[] = [
      ...mandates.map((m) => ({ kind: "Mandate letter", title: `Mandate letter for ${codeOf.get(m.dealId) ?? "a deal"}`, version: m.docVersion, status: m.status, sentAt: m.sentAt, signedAt: m.signedAt, signedName: m.signedName, sha256: m.sha256, body: m.body, dealCode: codeOf.get(m.dealId) ?? null })),
      ...sheets.map((t) => ({ kind: "Term sheet", title: `Term sheet for ${codeOf.get(t.dealId) ?? "a deal"}`, version: t.versionNo, status: t.status, sentAt: t.issuedAt, signedAt: t.acceptedAt, signedName: t.acceptedName, sha256: t.sha256, body: t.body, dealCode: codeOf.get(t.dealId) ?? null })),
      ...kfs.map((k) => ({ kind: "Key fact statement", title: `Key fact statement for ${codeOf.get(k.dealId) ?? "a deal"}`, version: null, status: k.acknowledgedAt ? "acknowledged" : "issued", sentAt: k.issuedAt, signedAt: k.acknowledgedAt, signedName: null, sha256: k.sha256, body: JSON.stringify(k.body, null, 2), dealCode: codeOf.get(k.dealId) ?? null })),
      ...consentRows.map((c) => ({ kind: "Consent", title: `${c.purpose}${c.personName ? ` (${c.personName})` : ""}`, version: null, status: c.status, sentAt: c.givenAt, signedAt: c.givenAt, signedName: c.personName ?? null, sha256: c.sha256, body: c.text })),
    ];

    const contacts: Contact[] = [
      ...(await orgPeopleTx(tx, orgId)),
      ...people.map((p) => ({
        kind: "person" as const,
        name: p.fullName,
        email: p.email,
        role: [p.isPromoter && "Promoter", p.isDirector && "Director", p.isGuarantor && "Guarantor"].filter(Boolean).join(", ") || "Person",
        status: `Identity check: ${p.kycStatus.replace("_", " ")}`,
        since: p.createdAt,
        note: p.panLast4 ? `PAN ending ${p.panLast4}` : null,
      })),
      ...leadRows.map((l) => ({ kind: "lead" as const, name: l.contactName, email: l.contactEmail, role: `Lead contact (${l.code})`, status: l.status, since: l.createdAt, note: l.hasPhone ? "Phone number on file (shown on the lead page)" : null })),
    ];

    return {
      org,
      profile: profile ? (({ panEnc: _e, panHash: _h, ...p }) => p)(profile) : null,
      signup: await signupOf(tx, orgId),
      deals: dealRows,
      leads: leadRows,
      agreements,
      contacts,
      invoices: invoiceRows.map((i) => ({ ...i, dealCode: codeOf.get(i.dealId) ?? null })),
      documents: docRows.map((d) => ({ ...d, dealCode: d.dealId ? (codeOf.get(d.dealId) ?? null) : null })),
    };
  });
}

// ---------------------------------------------------------------- lenders

/** The parts of a lender's page that getLender does not already give: people, NDAs, commitments. */
export async function getLenderExtras(ctx: RequestContext, lenderId: string) {
  checkId(lenderId);
  return read(ctx, "lender.view", async (tx) => {
    const [l] = await tx.select({ orgId: lenders.orgId }).from(lenders).where(eq(lenders.id, lenderId));
    if (!l) throw new DomainError("NOT_FOUND", "Lender not found");
    const ndas = await tx
      .select({ dealCode: deals.code, dealName: deals.name, status: dealLenders.status, sentAt: dealLenders.teaserSentAt, signedAt: dealLenders.ndaSignedAt, signedName: dealLenders.ndaSignedName, sha256: dealLenders.ndaSha256, body: dealLenders.ndaBody })
      .from(dealLenders)
      .innerJoin(deals, eq(deals.id, dealLenders.dealId))
      .where(eq(dealLenders.lenderId, lenderId))
      .orderBy(desc(dealLenders.createdAt));
    const commits = await tx
      .select({ dealCode: deals.code, dealName: deals.name, amountPaise: commitments.amountPaise, rateBps: commitments.rateBps, tenorMonths: commitments.tenorMonths, status: commitments.status, allocatedPaise: commitments.allocatedPaise, submittedAt: commitments.submittedAt })
      .from(commitments)
      .innerJoin(deals, eq(deals.id, commitments.dealId))
      .where(eq(commitments.lenderId, lenderId))
      .orderBy(desc(commitments.submittedAt));
    const signers = await tx
      .select({ name: lenderSignatories.fullName, email: lenderSignatories.email, designation: lenderSignatories.designation, kycStatus: lenderSignatories.kycStatus, since: lenderSignatories.createdAt, panLast4: lenderSignatories.panLast4 })
      .from(lenderSignatories)
      .where(and(eq(lenderSignatories.lenderId, lenderId), eq(lenderSignatories.status, "active")))
      .orderBy(asc(lenderSignatories.fullName));
    const agreementRows = await tx.select().from(lenderAgreements).where(eq(lenderAgreements.lenderId, lenderId)).orderBy(desc(lenderAgreements.docVersion));
    const lenderAgreementsList: AgreementRow[] = agreementRows.map((a) => ({ kind: "Fee and non-circumvention agreement", title: `Fee ${(a.feeBps / 100).toFixed(2)}%, non-circumvention ${a.nonCircumventionMonths} months`, version: a.docVersion, status: a.status, sentAt: a.createdAt, signedAt: a.signedAt, signedName: a.signedName, sha256: a.sha256, body: a.body }));
    const ndaAgreements: AgreementRow[] = ndas
      .filter((n) => n.body || n.signedAt)
      .map((n) => ({ kind: "Non-disclosure agreement", title: `NDA for ${n.dealCode}`, version: null, status: n.signedAt ? "signed" : "sent", sentAt: n.sentAt, signedAt: n.signedAt, signedName: n.signedName, sha256: n.sha256, body: n.body, dealCode: n.dealCode }));
    const contacts: Contact[] = [
      ...(await orgPeopleTx(tx, l.orgId)),
      ...signers.map((x) => ({ kind: "signatory" as const, name: x.name, email: x.email, role: `Authorised signatory, ${x.designation}`, status: `Identity check: ${x.kycStatus.replace("_", " ")}`, since: x.since, note: x.panLast4 ? `PAN ending ${x.panLast4}` : null })),
    ];
    return { contacts, signup: await signupOf(tx, l.orgId), agreements: [...lenderAgreementsList, ...ndaAgreements], dealsOffered: ndas.map(({ body: _b, sha256: _s, ...n }) => n), commitments: commits };
  });
}

// ---------------------------------------------------------------- partners

export async function getPartnerOverview(ctx: RequestContext, partnerId: string) {
  checkId(partnerId);
  return read(ctx, "partner.view", async (tx) => {
    const [row] = await tx.select({ partner: referralPartners, org: organizations }).from(referralPartners).innerJoin(organizations, eq(organizations.id, referralPartners.orgId)).where(eq(referralPartners.id, partnerId));
    if (!row) throw new DomainError("NOT_FOUND", "Partner not found");
    await orgOrThrow(tx, row.org.id, "partner");
    const agreementRows = await tx.select().from(referralAgreements).where(eq(referralAgreements.partnerId, partnerId)).orderBy(desc(referralAgreements.docVersion));
    const referred = await tx
      .select({ code: leads.code, companyName: leads.companyName, status: leads.status, requestedAmountPaise: leads.requestedAmountPaise, createdAt: leads.createdAt, dealCode: deals.code })
      .from(leads)
      .leftJoin(deals, eq(deals.id, leads.dealId))
      .where(eq(leads.partnerId, partnerId))
      .orderBy(desc(leads.createdAt));
    const accounts = await tx
      .select({ holderName: bankAccounts.holderName, last4: bankAccounts.accountLast4, ifsc: bankAccounts.ifsc, status: bankAccounts.status, createdAt: bankAccounts.createdAt })
      .from(bankAccounts)
      .innerJoin(payees, eq(payees.id, bankAccounts.payeeId))
      .where(eq(payees.orgId, row.org.id))
      .orderBy(desc(bankAccounts.createdAt));
    const agreements: AgreementRow[] = agreementRows.map((a) => ({ kind: "Referral agreement", title: `Referral agreement, fee ${(a.feeBps / 100).toFixed(2)}%`, version: a.docVersion, status: a.status, sentAt: a.createdAt, signedAt: a.acceptedAt, signedName: a.acceptedName, sha256: a.sha256, body: a.body }));
    return { partner: row.partner, org: row.org, agreements, contacts: await orgPeopleTx(tx, row.org.id), referred, bankAccounts: accounts, signup: await signupOf(tx, row.org.id) };
  });
}
