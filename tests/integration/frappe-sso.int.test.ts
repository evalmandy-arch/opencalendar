import { createServer, type Server } from "node:http";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { account, session, user } from "@/db/schema";
import { revokeSessionsForUser } from "@/lib/auth/revoke";
import { resetDatabase, testAuth, testDatabase } from "./helpers";

/**
 * First-login behaviour through a mock Frappe provider: the same endpoints
 * Frappe exposes (authorize, token, userinfo), so the real Generic OAuth flow
 * runs - state cookie, token exchange and profile mapping included.
 */

const { db, close } = testDatabase();
afterAll(close);
beforeEach(() => resetDatabase(db));

type Idp = { server: Server; baseUrl: string; profile: Record<string, unknown> };

async function startIdp(profile: Record<string, unknown>): Promise<Idp> {
  const idp = { profile } as Idp;
  idp.server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", idp.baseUrl);
    // The same paths Frappe's OAuth provider exposes.
    if (url.pathname === "/api/method/frappe.integrations.oauth2.authorize") {
      const redirect = new URL(url.searchParams.get("redirect_uri") ?? "");
      redirect.searchParams.set("code", "test-code");
      redirect.searchParams.set("state", url.searchParams.get("state") ?? "");
      response.writeHead(302, { location: redirect.toString() });
      return response.end();
    }
    if (url.pathname === "/api/method/frappe.integrations.oauth2.get_token") {
      response.setHeader("content-type", "application/json");
      return response.end(
        JSON.stringify({ access_token: "access-token", token_type: "Bearer", expires_in: 3600, scope: "openid email profile" }),
      );
    }
    if (url.pathname === "/api/method/frappe.integrations.oauth2.openid_profile") {
      response.setHeader("content-type", "application/json");
      return response.end(JSON.stringify(idp.profile));
    }
    response.statusCode = 404;
    response.end();
  });
  await new Promise<void>((resolve) => idp.server.listen(0, "127.0.0.1", resolve));
  const address = idp.server.address();
  idp.baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  // Frappe sets `iss` to the suite's server URL; default the mock to its own.
  idp.profile.iss ??= idp.baseUrl;
  return idp;
}

const running: Idp[] = [];
afterEach(async () => {
  for (const idp of running.splice(0)) {
    await new Promise<void>((resolve) => idp.server.close(() => resolve()));
  }
});

async function withIdp(profile: Record<string, unknown>): Promise<Idp> {
  const idp = await startIdp(profile);
  running.push(idp);
  return idp;
}

/** Runs the real OAuth round-trip and returns the callback response. */
async function signInThroughFrappe(idp: Idp, auth: ReturnType<typeof testAuth>["auth"]) {
  const start = await auth.api.signInSocial({
    body: { provider: "frappe", callbackURL: "/" },
    asResponse: true,
  });
  const body = (await start.json()) as { url?: string };
  expect(body.url, "provider was configured").toBeTruthy();
  const cookie = start.headers.getSetCookie().join("; ");
  const authorize = await fetch(body.url as string, { redirect: "manual" });
  const callback = authorize.headers.get("location");
  expect(callback, "authorize redirected to the callback").toBeTruthy();
  return auth.handler(new Request(callback as string, { headers: { cookie } }));
}

describe("suite sign-in through Frappe", () => {
  it("creates the account on first login when the address is verified", async () => {
    const idp = await withIdp({
      sub: "suite-user-1",
      email: "A@Example.com",
      email_verified: true,
      name: "Ada",
      roles: ["System Manager"],
    });
    const { auth } = testAuth(db, { frappeSsoBaseUrl: idp.baseUrl });

    const response = await signInThroughFrappe(idp, auth);
    expect(response.status).toBe(302);

    const rows = await db.select({ email: user.email, emailVerified: user.emailVerified, role: user.role }).from(user);
    // Admin comes from the suite's role claim, not from being the first user.
    expect(rows).toEqual([{ email: "a@example.com", emailVerified: true, role: "admin" }]);
  });

  it("makes the first suite user a regular user without an admin claim", async () => {
    const idp = await withIdp({ sub: "suite-user-0", email: "plain@example.com", email_verified: true, roles: ["Employee"] });
    const { auth } = testAuth(db, { frappeSsoBaseUrl: idp.baseUrl });

    await signInThroughFrappe(idp, auth);
    const rows = await db.select({ role: user.role }).from(user);
    expect(rows).toEqual([{ role: "user" }]);
  });

  it("refuses an unverified address: no account, no email mapped", async () => {
    const idp = await withIdp({ sub: "suite-user-2", email: "b@example.com", email_verified: false });
    const { auth } = testAuth(db, { frappeSsoBaseUrl: idp.baseUrl });

    await signInThroughFrappe(idp, auth).catch(() => undefined);

    expect(await db.select().from(user)).toHaveLength(0);
  });

  it("links an existing account only when the provider verified the address", async () => {
    // The local account is created before SSO is switched on (local sign-up is
    // disabled once the suite provider is configured).
    const local = testAuth(db);
    await local.auth.handler(
      new Request("http://localhost:3000/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify({ email: "c@example.com", password: "correct horse battery", name: "C" }),
      }),
    );
    expect(await db.select().from(user)).toHaveLength(1);

    const frappeAccounts = () => db.select().from(account).where(eq(account.providerId, "frappe"));

    const unverified = await withIdp({ sub: "suite-user-3", email: "c@example.com", email_verified: false });
    const { auth } = testAuth(db, { frappeSsoBaseUrl: unverified.baseUrl });
    await signInThroughFrappe(unverified, auth).catch(() => undefined);
    expect(await frappeAccounts()).toHaveLength(0);

    const verified = await withIdp({ sub: "suite-user-3", email: "c@example.com", email_verified: true });
    const { auth: verifiedAuth } = testAuth(db, { frappeSsoBaseUrl: verified.baseUrl });
    await signInThroughFrappe(verified, verifiedAuth);
    expect(await frappeAccounts()).toHaveLength(1);
  });

  it("kills a disabled user's sessions through the revoke path", async () => {
    const { auth } = testAuth(db);
    const email = "leave@example.com";
    await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify({ email, password: "correct horse battery", name: "L" }),
      }),
    );
    await db.update(user).set({ emailVerified: true }).where(eq(user.email, email));
    const signIn = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify({ email, password: "correct horse battery" }),
      }),
    );
    expect(signIn.status).toBe(200);
    const [row] = await db.select({ id: user.id }).from(user).where(eq(user.email, email));
    expect(await db.select().from(session)).toHaveLength(1);

    // Disabled in the suite, then the signed revoke call arrives.
    await db.update(user).set({ disabledAt: new Date() }).where(eq(user.id, row.id));
    await revokeSessionsForUser(db, row.id);

    expect(await db.select().from(session)).toHaveLength(0);
  });

  it("disables local sign-up when the suite provider is configured", async () => {
    const idp = await withIdp({ sub: "x", email: "x@example.com", email_verified: true });
    const { auth } = testAuth(db, { frappeSsoBaseUrl: idp.baseUrl });
    const response = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify({ email: "d@example.com", password: "correct horse battery", name: "D" }),
      }),
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await db.select().from(user)).toHaveLength(0);
  });
});
