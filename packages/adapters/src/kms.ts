import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

/**
 * Key management behind an interface (SPEC 3, 7). The PoC uses a local key from
 * FIELD_ENCRYPTION_KEY; AWS KMS, Azure Key Vault or Cloud KMS replace it later.
 */
export interface KmsAdapter {
  readonly keyId: string;
  /** Wraps a data key with the master key. */
  wrapKey(dataKey: Buffer): Promise<string>;
  unwrapKey(wrapped: string): Promise<Buffer>;
}

function gcmEncrypt(key: Buffer, plain: Buffer) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString("base64");
}
function gcmDecrypt(key: Buffer, payload: string) {
  const buf = Buffer.from(payload, "base64");
  const d = createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]);
}

export class LocalKmsAdapter implements KmsAdapter {
  readonly keyId = "local-v1";
  private master: Buffer;
  constructor(masterKeyBase64: string) {
    this.master = Buffer.from(masterKeyBase64, "base64");
    if (this.master.length !== 32) throw new Error("Local KMS key must be 32 bytes");
  }
  async wrapKey(dataKey: Buffer) {
    return gcmEncrypt(this.master, dataKey);
  }
  async unwrapKey(wrapped: string) {
    return gcmDecrypt(this.master, wrapped);
  }
}

/** Envelope encryption for sensitive fields: a fresh data key per value, wrapped by the KMS key. */
export class FieldCrypto {
  constructor(private kms: KmsAdapter, private hashKey: string) {}

  async encrypt(plain: string): Promise<string> {
    const dataKey = randomBytes(32);
    const wrapped = await this.kms.wrapKey(dataKey);
    const ct = gcmEncrypt(dataKey, Buffer.from(plain, "utf8"));
    return `v1.${this.kms.keyId}.${wrapped}.${ct}`;
  }

  async decrypt(value: string): Promise<string> {
    const [ver, keyId, wrapped, ct] = value.split(".");
    if (ver !== "v1" || keyId !== this.kms.keyId || !wrapped || !ct) throw new Error("Unsupported ciphertext");
    const dataKey = await this.kms.unwrapKey(wrapped);
    return gcmDecrypt(dataKey, ct).toString("utf8");
  }

  /** Keyed hash for equality lookups without decrypting. */
  lookupHash(plain: string): string {
    return createHmac("sha256", this.hashKey).update(plain.trim().toLowerCase()).digest("hex");
  }
}
