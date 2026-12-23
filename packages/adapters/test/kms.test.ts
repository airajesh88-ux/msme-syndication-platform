import { describe, expect, it } from "vitest";
import { FieldCrypto, LocalKmsAdapter, scrub } from "../src";

const crypto = new FieldCrypto(new LocalKmsAdapter(Buffer.alloc(32, 7).toString("base64")), "k".repeat(32));

describe("field encryption", () => {
  it("round-trips and never stores plain text", async () => {
    const ct = await crypto.encrypt("+919800000001");
    expect(ct).not.toContain("9800000001");
    expect(await crypto.decrypt(ct)).toBe("+919800000001");
  });
  it("uses a fresh data key per value", async () => {
    expect(await crypto.encrypt("same")).not.toBe(await crypto.encrypt("same"));
  });
  it("detects tampering", async () => {
    const ct = await crypto.encrypt("ABCDE1234F");
    const parts = ct.split(".");
    const body = Buffer.from(parts[3]!, "base64");
    body[body.length - 1] = body[body.length - 1]! ^ 1;
    parts[3] = body.toString("base64");
    await expect(crypto.decrypt(parts.join("."))).rejects.toThrow();
  });
  it("lookup hash is stable and keyed", () => {
    expect(crypto.lookupHash(" ABC ")).toBe(crypto.lookupHash("abc"));
    const other = new FieldCrypto(new LocalKmsAdapter(Buffer.alloc(32, 7).toString("base64")), "z".repeat(32));
    expect(other.lookupHash("abc")).not.toBe(crypto.lookupHash("abc"));
  });
});

describe("log scrubbing", () => {
  it("removes sensitive values", () => {
    expect(JSON.parse(scrub('{"phone":"+919800000001","msg":"ok"}'))).toEqual({ phone: "[redacted]", msg: "ok" });
  });
});

describe("local KMS key formats", () => {
  it("accepts a long phrase as the master key", async () => {
    const c = new FieldCrypto(new LocalKmsAdapter("a-long-random-phrase-of-at-least-32-chars"), "k".repeat(32));
    expect(await c.decrypt(await c.encrypt("x"))).toBe("x");
  });
  it("rejects a short key", () => {
    expect(() => new LocalKmsAdapter("short")).toThrow();
  });
});
