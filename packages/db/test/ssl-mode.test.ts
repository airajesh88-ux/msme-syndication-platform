import { describe, expect, it } from "vitest";
import { normaliseSslMode } from "../src/client";

describe("database TLS mode", () => {
  const neon = "postgres://u:p@ep-x.us-east-1.aws.neon.tech/neondb";
  it("upgrades require to verify-full", () => {
    expect(normaliseSslMode(`${neon}?sslmode=require`, "production-poc")).toBe(`${neon}?sslmode=verify-full`);
  });
  it("adds verify-full to a hosted URL that names no mode", () => {
    expect(normaliseSslMode(neon, "staging")).toBe(`${neon}?sslmode=verify-full`);
  });
  it("refuses TLS off outside local and test", () => {
    expect(() => normaliseSslMode(`${neon}?sslmode=disable`, "production-poc")).toThrow(/TLS off/);
    expect(() => normaliseSslMode(`${neon}?sslmode=allow`, "staging")).toThrow(/TLS off/);
  });
  it("leaves a local database alone", () => {
    expect(normaliseSslMode("postgres://postgres:postgres@localhost:5432/msme", "local")).toBe("postgres://postgres:postgres@localhost:5432/msme");
    expect(normaliseSslMode("postgres://postgres:postgres@localhost:5432/msme?sslmode=disable", "test")).toContain("sslmode=disable");
  });
});
