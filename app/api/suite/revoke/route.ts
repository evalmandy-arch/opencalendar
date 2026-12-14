import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { revokeSessionsForUser } from "@/lib/auth/revoke";
import { verifySuiteSignature } from "@/lib/auth/suite-webhook";

export const dynamic = "force-dynamic";

/**
 * Suite -> Booking revoke call, sent when a user is disabled in the suite.
 * HMAC-authenticated (no session), and it only ever deletes that user's
 * sessions. Disabling the local `disabledAt` row is the second line of
 * defence; this makes existing sessions die immediately.
 */
export async function POST(request: Request) {
  const body = await request.text();
  const env = getEnv();
  if (!env.SUITE_WEBHOOK_SECRET || !verifySuiteSignature(request.headers, body, env.SUITE_WEBHOOK_SECRET)) {
    return new Response("invalid signature", { status: 401 });
  }
  let userId: unknown;
  try {
    userId = (JSON.parse(body) as { userId?: unknown }).userId;
  } catch {
    return new Response("invalid payload", { status: 400 });
  }
  if (typeof userId !== "string" || !userId) return new Response("invalid payload", { status: 400 });
  await revokeSessionsForUser(getDb(), userId);
  return Response.json({ revoked: true });
}
