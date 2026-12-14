import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Signature for suite -> Booking calls (e.g. "this user was disabled, revoke
 * their sessions"). Same scheme as the suite's booking webhook, in the other
 * direction: HMAC-SHA256 over "<timestamp>.<raw body>".
 */
export const SIGNATURE_WINDOW_SECONDS = 300;

export function suiteSignature(secret: string, timestamp: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

export function verifySuiteSignature(
  headers: { get(name: string): string | null },
  body: string,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  const timestamp = headers.get("x-ho-timestamp") ?? "";
  const signature = headers.get("x-ho-signature") ?? "";
  if (!secret || !timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > SIGNATURE_WINDOW_SECONDS) return false;
  const expected = Buffer.from(suiteSignature(secret, timestamp, body), "utf8");
  const received = Buffer.from(signature, "utf8");
  return expected.length === received.length && timingSafeEqual(expected, received);
}
