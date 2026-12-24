/** Interfaces for later milestones (documents M5). Mock implementations ship first. */
export interface StorageAdapter {
  readonly name: string;
  put(key: string, body: Uint8Array, opts?: { contentType?: string; writeOnce?: boolean }): Promise<{ key: string; sha256: string }>;
  get(key: string): Promise<Uint8Array>;
}
export interface ScanAdapter {
  scan(body: Uint8Array): Promise<{ clean: boolean; signature?: string }>;
}
export interface KvAdapter {
  incr(key: string, ttlSeconds: number): Promise<number>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}
export class MemoryKvAdapter implements KvAdapter {
  private m = new Map<string, { v: string; exp: number }>();
  async incr(key: string, ttl: number) {
    const cur = await this.get(key);
    const n = (cur ? Number(cur) : 0) + 1;
    const existing = this.m.get(key);
    this.m.set(key, { v: String(n), exp: existing && existing.exp > Date.now() ? existing.exp : Date.now() + ttl * 1000 });
    return n;
  }
  async get(key: string) {
    const e = this.m.get(key);
    if (!e || e.exp < Date.now()) return null;
    return e.v;
  }
  async set(key: string, v: string, ttl: number) {
    this.m.set(key, { v, exp: Date.now() + ttl * 1000 });
  }
}
export class MockScanAdapter implements ScanAdapter {
  async scan(body: Uint8Array) {
    const text = new TextDecoder().decode(body.slice(0, 200));
    return text.includes("EICAR-STANDARD-ANTIVIRUS-TEST-FILE") ? { clean: false, signature: "EICAR" } : { clean: true };
  }
}
