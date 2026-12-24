import { randomUUID } from "node:crypto";

/**
 * Electronic signatures behind one interface (role review LEG-1). Every place a person signs
 * (mandate letter, NDA, term sheet, lender and partner agreements) goes through getESign(), so a
 * licensed provider (Aadhaar eSign through an eSign service provider, or a DSC) replaces the test
 * signer in one place once a vendor is contracted. Until then the test signer records a typed name,
 * the time, the address and the document's SHA-256, and says plainly that it is a test signature.
 */
export interface SignRequest {
  documentSha256: string;
  signerName: string;
  signerUserId: string;
  ip: string | null;
}
export interface SignResult {
  /** Stored on the record and in the audit trail; "mock_esign" marks a test signature. */
  method: string;
  /** The provider's transaction reference (for the test signer, a local id). */
  reference: string;
}
export interface ESignAdapter {
  readonly name: string;
  /** True only for a licensed provider whose signatures carry legal weight. */
  readonly live: boolean;
  sign(req: SignRequest): Promise<SignResult>;
}

export class TestSignatureAdapter implements ESignAdapter {
  readonly name = "test-signature";
  readonly live = false;
  async sign(req: SignRequest): Promise<SignResult> {
    if (!/^[0-9a-f]{64}$/.test(req.documentSha256)) throw new Error("A signature needs the document's SHA-256");
    return { method: "mock_esign", reference: `test-${randomUUID()}` };
  }
}

let adapter: ESignAdapter = new TestSignatureAdapter();
export const getESign = () => adapter;
/** Called at start-up with the contracted provider's adapter (ESIGN_PROVIDER), and by tests. */
export function setESign(a: ESignAdapter) {
  adapter = a;
}
