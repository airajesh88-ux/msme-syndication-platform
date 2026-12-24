/**
 * Outside data providers behind interfaces (SPEC 8). The PoC ships deterministic mocks that
 * work on synthetic identifiers only; live vendors plug in behind the same interfaces.
 */
export type KycResult = { status: "verified" | "manual_review" | "failed"; reference: string; reason?: string };

export interface KycAdapter {
  readonly name: string;
  verifyCompany(input: { legalName: string; pan: string; cin?: string | null; gstin?: string | null }): Promise<KycResult>;
  verifyPerson(input: { fullName: string; pan: string }): Promise<KycResult>;
}
export interface GstAdapter {
  readonly name: string;
  turnover(gstin: string): Promise<{ months: number; turnoverPaise: string; filingsOnTime: number }>;
}
export interface BureauAdapter {
  readonly name: string;
  score(input: { fullName: string; pan: string }): Promise<{ score: number; activeLoans: number; overdue: boolean }>;
}

const PAN = /^[A-Z]{3}[ABCFGHLJPTK][A-Z][0-9]{4}[A-Z]$/;
const ref = (s: string) => `MOCK-${Buffer.from(s).toString("hex").slice(0, 10).toUpperCase()}`;

/** Mock rules: a malformed PAN fails; a PAN ending in X goes to manual review; anything else verifies. */
export class MockKycAdapter implements KycAdapter {
  readonly name = "mock-kyc";
  async verifyCompany(i: { legalName: string; pan: string }): Promise<KycResult> {
    if (!PAN.test(i.pan)) return { status: "failed", reference: ref(i.pan), reason: "PAN format is not valid" };
    if (!["C", "F", "T", "A", "B", "G", "L", "J"].includes(i.pan[3]!)) return { status: "failed", reference: ref(i.pan), reason: "This PAN belongs to an individual, not an entity" };
    if (i.pan.endsWith("X")) return { status: "manual_review", reference: ref(i.pan), reason: "Name on the PAN record needs a manual check" };
    return { status: "verified", reference: ref(i.pan) };
  }
  async verifyPerson(i: { fullName: string; pan: string }): Promise<KycResult> {
    if (!PAN.test(i.pan)) return { status: "failed", reference: ref(i.pan), reason: "PAN format is not valid" };
    if (i.pan[3] !== "P") return { status: "failed", reference: ref(i.pan), reason: "This PAN does not belong to an individual" };
    if (i.pan.endsWith("X")) return { status: "manual_review", reference: ref(i.pan), reason: "Name on the PAN record needs a manual check" };
    return { status: "verified", reference: ref(i.pan) };
  }
}

export class MockGstAdapter implements GstAdapter {
  readonly name = "mock-gst";
  async turnover(gstin: string) {
    const seed = [...gstin].reduce((a, c) => a + c.charCodeAt(0), 0);
    return { months: 12, turnoverPaise: String(BigInt(50 + (seed % 200)) * 10_000_000n * 100n / 10n), filingsOnTime: 10 + (seed % 3) };
  }
}

export class MockBureauAdapter implements BureauAdapter {
  readonly name = "mock-bureau";
  async score(i: { pan: string }) {
    const seed = [...i.pan].reduce((a, c) => a + c.charCodeAt(0), 0);
    return { score: 650 + (seed % 200), activeLoans: seed % 4, overdue: seed % 11 === 0 };
  }
}

export function isValidPan(pan: string) {
  return PAN.test(pan);
}
