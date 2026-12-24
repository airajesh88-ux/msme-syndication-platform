import { describe, expect, it } from "vitest";
import { buildEnvelope, parseDsn, sentryReporter } from "../src/sentry";

describe("Sentry error reporting (role review TECH-5)", () => {
  it("turns a DSN into the envelope address and auth header", () => {
    const t = parseDsn("https://abc123@o42.ingest.de.sentry.io/4507");
    expect(t.url).toBe("https://o42.ingest.de.sentry.io/api/4507/envelope/");
    expect(t.auth).toContain("sentry_key=abc123");
    expect(() => parseDsn("https://o42.ingest.sentry.io/4507")).toThrow(/SENTRY_DSN/);
  });

  it("scrubs phone numbers, PAN and secrets from what is sent", () => {
    const err = new Error('save failed for {"phone":"+919876543210","pan":"AAAPL1234C"}');
    const { body } = buildEnvelope(err, { dsn: "https://k@h.example/1", environment: "test", context: { otp: "123456", route: "/borrower" } });
    expect(body).not.toContain("9876543210");
    expect(body).not.toContain("AAAPL1234C");
    expect(body).not.toContain("123456");
    expect(body).toContain("/borrower");
    const [header, item, event] = body.trim().split("\n").map((l) => JSON.parse(l));
    expect(header.dsn).toBe("https://k@h.example/1");
    expect(item.type).toBe("event");
    expect(event.environment).toBe("test");
  });

  it("posts the event and never throws, even when Sentry is down", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const ok = sentryReporter("https://k@h.example/7", { fetchImpl: (async (url: string, init: RequestInit) => (calls.push({ url, init }), new Response(""))) as unknown as typeof fetch });
    ok.capture(new Error("boom"), { job: "daily" });
    await ok.flush();
    expect(calls[0]!.url).toBe("https://h.example/api/7/envelope/");
    expect((calls[0]!.init.headers as Record<string, string>)["x-sentry-auth"]).toContain("sentry_key=k");
    const down = sentryReporter("https://k@h.example/7", { fetchImpl: (async () => { throw new Error("network"); }) as unknown as typeof fetch });
    expect(() => down.capture(new Error("boom"))).not.toThrow();
    await down.flush();
  });
});
