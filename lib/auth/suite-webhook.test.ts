import { describe, expect, it } from "vitest";
import { suiteSignature, verifySuiteSignature } from "./suite-webhook";

const SECRET = "suite-secret";
const NOW = 1_800_000_000;
const body = JSON.stringify({ userId: "user-1" });
const headers = (timestamp: string, signature: string) => ({
  get: (name: string) =>
    ({ "x-ho-timestamp": timestamp, "x-ho-signature": signature })[name.toLowerCase()] ?? null,
});

describe("verifySuiteSignature", () => {
  it("accepts a fresh, correctly signed call", () => {
    expect(verifySuiteSignature(headers(String(NOW), suiteSignature(SECRET, String(NOW), body)), body, SECRET, NOW)).toBe(true);
  });

  it("rejects a stale timestamp even with a valid signature", () => {
    const old = String(NOW - 3600);
    expect(verifySuiteSignature(headers(old, suiteSignature(SECRET, old, body)), body, SECRET, NOW)).toBe(false);
  });

  it("rejects a tampered body or a wrong secret", () => {
    const timestamp = String(NOW);
    expect(verifySuiteSignature(headers(timestamp, suiteSignature(SECRET, timestamp, body)), body + "x", SECRET, NOW)).toBe(false);
    expect(verifySuiteSignature(headers(timestamp, suiteSignature("other", timestamp, body)), body, SECRET, NOW)).toBe(false);
  });

  it("rejects missing headers and an empty secret", () => {
    expect(verifySuiteSignature(headers("", ""), body, SECRET, NOW)).toBe(false);
    expect(verifySuiteSignature(headers(String(NOW), suiteSignature("", String(NOW), body)), body, "", NOW)).toBe(false);
  });
});
