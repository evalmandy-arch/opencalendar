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
  clientId: string;
  clientSecret: string;
};

/** Null unless all three values are set: the provider is then simply absent. */
export function frappeOAuthSettings(config: {
  FRAPPE_OAUTH_BASE_URL?: string;
  FRAPPE_OAUTH_CLIENT_ID?: string;
  FRAPPE_OAUTH_CLIENT_SECRET?: string;
}): FrappeOAuthSettings | null {
  const baseUrl = config.FRAPPE_OAUTH_BASE_URL?.trim();
  const clientId = config.FRAPPE_OAUTH_CLIENT_ID?.trim();
  const clientSecret = config.FRAPPE_OAUTH_CLIENT_SECRET?.trim();
  if (!baseUrl || !clientId || !clientSecret) return null;
  return { baseUrl: baseUrl.replace(/\/+$/, ""), clientId, clientSecret };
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

/** Maps only verified addresses; unverified profiles carry no email at all. */
export function mapFrappeProfile(profile: Record<string, unknown>) {
  const email = frappeProfileEmail(profile);
  const name = typeof profile.name === "string" && profile.name.trim() ? profile.name.trim() : undefined;
  return {
    ...(email ? { email } : {}),
    emailVerified: Boolean(email),
    ...(name ? { name } : {}),
  };
}

export type FrappeUserInfoSource = {
  method: string;
  oauth?: { providerId: string; profile?: Record<string, unknown> };
};

/**
 * Rejects unverified Frappe identities before Better Auth creates or links a
 * user. Runs for create-user, link-account and sign-in; the profile is the
 * fresh provider response, never the stored row.
 */
export function validateFrappeUserInfo(source: FrappeUserInfoSource) {
  if (source.oauth?.providerId !== FRAPPE_PROVIDER_ID) return;
  if (frappeProfileEmail(source.oauth.profile ?? {})) return;
  return {
    error: "email_not_verified",
    errorDescription: "Verify your email address in the suite before signing in.",
  };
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
        // Frappe's `sub` comes from "User Social Login"; fall back to the
        // verified address so an account key always exists.
        accountSubject: ({ profile }) => {
          if (typeof profile.sub === "string" && profile.sub) return profile.sub;
          const email = frappeProfileEmail(profile as Record<string, unknown>);
          if (email) return email;
          return String(profile.id ?? "");
        },
        mapProfileToUser: (profile) => mapFrappeProfile(profile as Record<string, unknown>),
      },
    ],
  });
}
