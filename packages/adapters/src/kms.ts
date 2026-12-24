import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";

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
  readonly keyId: string;
  private master: Buffer;
  /** Accepts 32 bytes in base64, or any phrase of 32+ characters (stretched with SHA-256). */
  constructor(secret: string, keyId = "local-v1") {
    if (!/^[a-z0-9-]{1,40}$/.test(keyId)) throw new Error("Key id must be lower-case letters, digits and dashes");
    this.keyId = keyId;
    const raw = /^[A-Za-z0-9+/]{43}=$/.test(secret) ? Buffer.from(secret, "base64") : null;
    if (raw && raw.length === 32) this.master = raw;
    else if (secret.length >= 32) this.master = createHash("sha256").update(`msme-local-kms:${secret}`).digest();
    else throw new Error("Local KMS key must be 32 bytes in base64 or a phrase of 32+ characters");
  }
  async wrapKey(dataKey: Buffer) {
    return gcmEncrypt(this.master, dataKey);
  }
  async unwrapKey(wrapped: string) {
    return gcmDecrypt(this.master, wrapped);
  }
}

/**
 * Envelope encryption for sensitive fields: a fresh data key per value, wrapped by the KMS key.
 * Older keys can be kept for reading during a key rotation; new values always use the current key,
 * and rewrap() moves a value to the current key without touching its ciphertext.
 */
export class FieldCrypto {
  private older = new Map<string, KmsAdapter>();
  constructor(private kms: KmsAdapter, private hashKey: string, previous: KmsAdapter[] = []) {
    for (const k of previous) if (k.keyId !== kms.keyId) this.older.set(k.keyId, k);
  }

  get currentKeyId() {
    return this.kms.keyId;
  }

  private keyFor(keyId: string) {
    const k = keyId === this.kms.keyId ? this.kms : this.older.get(keyId);
    if (!k) throw new Error(`No key "${keyId}" is loaded`);
    return k;
  }

  /** Re-wraps the value's data key with the current key; the ciphertext stays the same. */
  async rewrap(value: string): Promise<string> {
    const [ver, keyId, wrapped, ct] = value.split(".");
    if (ver !== "v1" || !keyId || !wrapped || !ct) throw new Error("Unsupported ciphertext");
    if (keyId === this.kms.keyId) return value;
    const dataKey = await this.keyFor(keyId).unwrapKey(wrapped);
    return `v1.${this.kms.keyId}.${await this.kms.wrapKey(dataKey)}.${ct}`;
  }

  async encrypt(plain: string): Promise<string> {
    const dataKey = randomBytes(32);
    const wrapped = await this.kms.wrapKey(dataKey);
    const ct = gcmEncrypt(dataKey, Buffer.from(plain, "utf8"));
    return `v1.${this.kms.keyId}.${wrapped}.${ct}`;
  }

  async decrypt(value: string): Promise<string> {
    const [ver, keyId, wrapped, ct] = value.split(".");
    if (ver !== "v1" || !keyId || !wrapped || !ct) throw new Error("Unsupported ciphertext");
    const dataKey = await this.keyFor(keyId).unwrapKey(wrapped);
    return gcmDecrypt(dataKey, ct).toString("utf8");
  }

  /** Keyed hash for equality lookups without decrypting. */
  lookupHash(plain: string): string {
    return createHmac("sha256", this.hashKey).update(plain.trim().toLowerCase()).digest("hex");
  }
}
