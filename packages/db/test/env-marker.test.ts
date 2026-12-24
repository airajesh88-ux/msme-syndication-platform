import { describe, expect, it } from "vitest";
import { decidePreview, normaliseHost } from "../src/env-marker";

describe("preview builds never touch the production database (role review TECH-3)", () => {
  const prod = "ep-calm-sun-123.us-east-2.aws.neon.tech";
  it("treats the pooled and direct addresses of one database as the same host", () => {
    expect(normaliseHost(`postgres://u:p@ep-calm-sun-123-pooler.us-east-2.aws.neon.tech/neondb`)).toBe(prod);
    expect(normaliseHost(`postgres://u:p@${prod}/neondb`)).toBe(prod);
  });
  it("refuses the production database itself", () => {
    expect(decidePreview(prod, { kind: "production", host: prod }).action).toBe("refuse");
  });
  it("wipes and rebuilds a fresh branch copied from production", () => {
    expect(decidePreview("ep-other-456.us-east-2.aws.neon.tech", { kind: "production", host: prod }).action).toBe("reset");
  });
  it("migrates the staging branch it prepared earlier, in place", () => {
    const staging = "ep-other-456.us-east-2.aws.neon.tech";
    expect(decidePreview(staging, { kind: "preview", host: staging }).action).toBe("migrate");
  });
  it("refuses a database with no marker, or another preview's", () => {
    expect(decidePreview(prod, null).action).toBe("refuse");
    expect(decidePreview("ep-a.neon.tech", { kind: "preview", host: "ep-b.neon.tech" }).action).toBe("refuse");
  });
});
