import type { Permission } from "./catalog";

/**
 * Segregation-of-duties rules (SPEC 5.5). Each rule reads facts about the resource
 * and returns a denial reason, or null when the actor is allowed.
 */
export interface SodFacts {
  preparedBy?: string | null; // memo or report preparer (for a deal, who sent it for approval)
  memoAuthors?: string[]; // everyone who saved a version of the deal's credit memo
  originatedBy?: string | null; // RM who originated the deal
  bankAccountChangedBy?: (string | null)[]; // users who created or changed the payee account
  makerId?: string | null; // maker of a change request
  targetUserId?: string | null; // user whose role or permissions change
  raisedBy?: string | null; // user who caused an exception
  createdBy?: string | null; // maker of a payout
  /**
   * Set only by actions that act on no single record (for example exporting every approved payout),
   * where the record-level SoD facts do not exist. Everything else must pass every fact its rules read.
   */
  noSubject?: boolean;
}

export interface SodRule {
  id: string;
  description: string;
  appliesTo: Permission[];
  /** Facts the rule reads. Each must be passed (null is fine, meaning "nobody"); a missing one fails closed. */
  facts: (keyof SodFacts)[];
  check: (actorId: string, facts: SodFacts) => string | null;
}

export const SOD_RULES: SodRule[] = [
  {
    id: "SOD-1",
    description: "The person who prepared a memo cannot approve it or vote on it",
    appliesTo: ["memo.approve", "credit.vote"],
    facts: ["preparedBy", "memoAuthors"],
    check: (a, f) =>
      (f.preparedBy && f.preparedBy === a) || (f.memoAuthors ?? []).includes(a) ? "You prepared this memo, so you cannot approve it or vote on it" : null,
  },
  {
    id: "SOD-2",
    description: "The RM who originated a deal cannot approve its credit",
    appliesTo: ["memo.approve", "credit.vote"],
    facts: ["originatedBy"],
    check: (a, f) => (f.originatedBy && f.originatedBy === a ? "You originated this deal, so you cannot approve its credit" : null),
  },
  {
    id: "SOD-3",
    description: "The person who created or changed a payee bank account cannot approve a payout to it",
    appliesTo: ["payout.approve"],
    facts: ["bankAccountChangedBy"],
    check: (a, f) =>
      f.bankAccountChangedBy?.includes(a) ? "You created or changed this payee's bank account, so you cannot approve payouts to it" : null,
  },
  {
    id: "SOD-3b",
    description: "The maker of a payout cannot approve it",
    appliesTo: ["payout.approve"],
    facts: ["createdBy"],
    check: (a, f) => (f.createdBy && f.createdBy === a ? "You created this payout, so you cannot approve it" : null),
  },
  {
    id: "SOD-4",
    description: "The maker of any configuration or controlled change cannot be its checker",
    appliesTo: ["config.approve", "role.matrix.approve", "user.role.approve"],
    facts: ["makerId"],
    check: (a, f) => (f.makerId && f.makerId === a ? "You proposed this change, so someone else must check it" : null),
  },
  {
    id: "SOD-5",
    description: "A user cannot change their own role or permissions",
    appliesTo: ["user.role.assign", "user.role.approve", "user.mfa.reset", "user.deactivate"],
    facts: ["targetUserId"],
    check: (a, f) => (f.targetUserId && f.targetUserId === a ? "You cannot change your own access" : null),
  },
  {
    id: "SOD-6",
    description: "A lender report's preparer cannot release the same report",
    appliesTo: ["report.release"],
    facts: ["preparedBy"],
    check: (a, f) => (f.preparedBy && f.preparedBy === a ? "You prepared this report, so someone else must release it" : null),
  },
  {
    id: "SOD-7",
    description: "A user cannot clear an exception they caused",
    appliesTo: ["exception.clear"],
    facts: ["raisedBy"],
    check: (a, f) => (f.raisedBy && f.raisedBy === a ? "You caused this exception, so someone else must clear it" : null),
  },
];

export function checkSod(permission: Permission, actorId: string, facts: SodFacts): { rule: string; reason: string } | null {
  for (const rule of SOD_RULES) {
    if (!rule.appliesTo.includes(permission)) continue;
    // Fail closed: a caller that forgot to load a fact must not pass the rule by accident.
    if (!facts.noSubject && rule.facts.some((f) => facts[f] === undefined)) {
      return { rule: rule.id, reason: "This action could not be checked against the separation-of-duties rules, so it was refused" };
    }
    const reason = rule.check(actorId, facts);
    if (reason) return { rule: rule.id, reason };
  }
  return null;
}
