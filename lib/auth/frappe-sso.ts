import { genericOAuth } from "better-auth/plugins";

/**
 * Sign in to OpenCalendar through the suite's Frappe OAuth2/OIDC provider.
 *
 * The Generic OAuth plugin is the simpler of the two Better Auth options for a
 * single, fixed identity provider (see docs/design/frappe-sso.md for the
 * comparison with @better-auth/sso): it needs no extra package, no
 * `ssoProvider` table and no runtime provider registration.
 *
 * Frappe exposes explicit endpoints and no OIDC discovery document, so the
 * URLs are built from the suite base URL:
 *   /api/method/frappe.integrations.oauth2.authorize
 *   /api/method/frappe.integrations.oauth2.get_token
 *   /api/method/frappe.integrations.oauth2.openid_profile
 */

export const FRAPPE_PROVIDER_ID = "frappe";

export type FrappeOAuthSettings = {
  baseUrl: string;
  /** Expected `iss` claim: the instance is pinned to this one issuer. */
  issuer: string;
  clientId: string;
  clientSecret: string;
};

/** The suite role that maps to OpenCalendar's administrator. */
export const SUITE_ADMIN_ROLE = "System Manager";

const origin = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
};

/** Null unless all three values are set: the provider is then simply absent. */
export function frappeOAuthSettings(config: {
  FRAPPE_OAUTH_BASE_URL?: string;
  FRAPPE_OAUTH_ISSUER?: string;
  FRAPPE_OAUTH_CLIENT_ID?: string;
  FRAPPE_OAUTH_CLIENT_SECRET?: string;
}): FrappeOAuthSettings | null {
  const baseUrl = config.FRAPPE_OAUTH_BASE_URL?.trim().replace(/\/+$/, "");
  const clientId = config.FRAPPE_OAUTH_CLIENT_ID?.trim();
  // The client secret belongs to this tenant's OAuth client only: it is read
  // from this instance's environment/SecretStore, never shared.
  const clientSecret = config.FRAPPE_OAUTH_CLIENT_SECRET?.trim();
  if (!baseUrl || !clientId || !clientSecret) return null;
  // One provider per instance, pinned by issuer: the issuer must be the same
  // host as the endpoints we call, so a profile from another Frappe site is
  // rejected even if it was signed by a valid client elsewhere.
  const issuer = origin(config.FRAPPE_OAUTH_ISSUER?.trim() || baseUrl);
  if (!issuer || issuer !== origin(baseUrl)) return null;
  return { baseUrl, issuer, clientId, clientSecret };
}

const isVerified = (value: unknown) => value === true || value === "true";

/**
 * The verified email from a Frappe userinfo profile, or null.
 *
 * Frappe (16.x) does not currently send `email_verified` in its userinfo
 * response, so by default no address is mapped: an address is only trusted
 * when the IdP explicitly asserts it. The suite must add that claim (or an
 * equivalent gateway must) before sign-in can create or link an account.
 */
export function frappeProfileEmail(profile: Record<string, unknown>): string | null {
  const email = typeof profile.email === "string" ? profile.email.trim().toLowerCase() : "";
  return isVerified(profile.email_verified) && email ? email : null;
}

/** True when the suite's role claim grants administrator. */
export function isSuiteAdmin(profile: Record<string, unknown>): boolean {
  const roles = profile.roles;
  return Array.isArray(roles) && roles.map(String).includes(SUITE_ADMIN_ROLE);
}

/**
 * Maps only verified addresses (unverified profiles carry no email at all) and
 * the administrator role from the suite's role claim - never from "first user".
 */
export function mapFrappeProfile(profile: Record<string, unknown>) {
  const email = frappeProfileEmail(profile);
  const name = typeof profile.name === "string" && profile.name.trim() ? profile.name.trim() : undefined;
  return {
    ...(email ? { email } : {}),
    emailVerified: Boolean(email),
    role: isSuiteAdmin(profile) ? "admin" : "user",
    ...(name ? { name } : {}),
  };
}

export type FrappeUserInfoSource = {
  method: string;
  oauth?: { providerId: string; profile?: Record<string, unknown> };
};

/**
 * Rejects a Frappe identity that is unverified, has no stable subject, or was
 * issued by another host. Runs for create-user, link-account and sign-in; the
 * profile is the fresh provider response, never the stored row.
 */
export function validateFrappeUserInfo(source: FrappeUserInfoSource, expectedIssuer: string) {
  if (source.oauth?.providerId !== FRAPPE_PROVIDER_ID) return;
  const profile = source.oauth.profile ?? {};
  const issuer = typeof profile.iss === "string" ? origin(profile.iss) : "";
  if (issuer && issuer !== origin(expectedIssuer)) {
    return { error: "issuer_mismatch", errorDescription: "This account belongs to another suite." };
  }
  if (typeof profile.sub !== "string" || !profile.sub) {
    return { error: "missing_subject", errorDescription: "The suite did not identify the account." };
  }
  if (!frappeProfileEmail(profile)) {
    return { error: "email_not_verified", errorDescription: "Verify your email address in the suite before signing in." };
  }
  return;
}

export function frappeOAuthPlugin(settings: FrappeOAuthSettings) {
  const base = settings.baseUrl;
  return genericOAuth({
    config: [
      {
        providerId: FRAPPE_PROVIDER_ID,
        name: "Home Office account",
        clientId: settings.clientId,
        clientSecret: settings.clientSecret,
        authorizationUrl: `${base}/api/method/frappe.integrations.oauth2.authorize`,
        tokenUrl: `${base}/api/method/frappe.integrations.oauth2.get_token`,
        userInfoUrl: `${base}/api/method/frappe.integrations.oauth2.openid_profile`,
        scopes: ["openid", "email", "profile"],
        // Frappe's OAuth2 provider does not advertise PKCE support.
        pkce: false,
        // The suite sends the stable Frappe user ID as `sub`; there is no
        // fallback, so a profile without it is rejected instead of keyed by a
        // changeable address (see validateFrappeUserInfo).
        accountSubject: ({ profile }) => (typeof profile.sub === "string" ? profile.sub : ""),
        mapProfileToUser: (profile) => mapFrappeProfile(profile as Record<string, unknown>),
      },
    ],
  });
}
