import { describe, expect, it } from "vitest";
import { HttpEmailAdapter, isReservedAddress, RoutingEmailAdapter, type EmailMessage } from "../src";

const msg: EmailMessage = { to: "someone@realco.in", subject: "Hello", text: "Body" };

describe("live email", () => {
  it("knows which addresses can never receive mail", () => {
    expect(isReservedAddress("admin@arranger.example.test")).toBe(true);
    expect(isReservedAddress("a@example.com")).toBe(true);
    expect(isReservedAddress("a@mail.example.org")).toBe(true);
    expect(isReservedAddress("someone@realco.in")).toBe(false);
    expect(isReservedAddress("someone@gmail.com")).toBe(false);
  });

  it("sends through Brevo with the key in a header and the text body", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const a = new HttpEmailAdapter({ provider: "brevo", apiKey: "xkeysib-test-key", from: "hello@realco.in", fetchImpl: (async (url: string, init: RequestInit) => (calls.push({ url, init }), new Response("{}", { status: 201 }))) as never });
    await a.send(msg);
    expect(calls[0]!.url).toBe("https://api.brevo.com/v3/smtp/email");
    expect((calls[0]!.init.headers as Record<string, string>)["api-key"]).toBe("xkeysib-test-key");
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ sender: { email: "hello@realco.in" }, to: [{ email: "someone@realco.in" }], subject: "Hello", textContent: "Body" });
  });

  it("sends through Resend, and a refusal names the status but never the key", async () => {
    const a = new HttpEmailAdapter({ provider: "resend", apiKey: "re_secret_123", from: "hello@realco.in", fetchImpl: (async () => new Response("bad", { status: 403 })) as never });
    const err = await a.send(msg).catch((e: Error) => e);
    expect(String(err)).toContain("HTTP 403");
    expect(String(err)).not.toContain("re_secret_123");
  });

  it("keeps synthetic addresses in the outbox and sends real ones", async () => {
    const live: string[] = [];
    const box: string[] = [];
    const r = new RoutingEmailAdapter({ name: "brevo", send: async (m) => void live.push(m.to) }, { name: "outbox", send: async (m) => void box.push(m.to) });
    await r.send({ ...msg, to: "owner@castings.example.test" });
    await r.send(msg);
    expect(box).toEqual(["owner@castings.example.test"]);
    expect(live).toEqual(["someone@realco.in"]);
  });
});
