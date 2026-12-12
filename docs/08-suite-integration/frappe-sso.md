# Suite sign-in: Generic OAuth vs SSO plugin

Status: prototype in `lib/auth/frappe-sso.ts` (Track B).
Sources: Better Auth docs for [Generic OAuth](https://www.better-auth.com/docs/plugins/generic-oauth)
and [SSO](https://www.better-auth.com/docs/plugins/sso), plus `docs/adr/0004-auth-better-auth.md`.

## Comparison for one Frappe provider

| | Generic OAuth (`genericOAuth`) | SSO (`@better-auth/sso`) |
| --- | --- | --- |
| Providers | fixed in code (`config[]`) | registered at runtime in the `ssoProvider` table, or `defaultSSO` |
| Protocols | OAuth 2.0 / OIDC | OIDC and SAML 2.0 |
| Extra package | none (part of `better-auth/plugins`) | `@better-auth/sso` (+ client plugin) |
| Database | no new tables | `ssoProvider` table and a migration |
| Sign-in call | `signIn.social({ provider: "frappe" })` | `signIn.sso({ ... })` |
| Email → existing user | links when the provider asserts a verified address (or the provider is trusted) | by default does **not** link by email: needs domain verification or `resolveUser` |
| Provisioning hooks | `mapProfileToUser`, `user.validateUserInfo`, `accountSubject` | `provisionUser`, `resolveUser`, organization provisioning |
| Multi-organization, SAML | no | yes |

**Decision: Generic OAuth.** The suite has exactly one identity provider, configured
at deploy time, and no SAML or per-organization IdPs. Generic OAuth needs no extra
package, no schema migration and no runtime registration, and its
`mapProfileToUser`/`validateUserInfo` hooks are exactly the seams needed for the
verified-email rule. SSO would be the right choice only if each tenant brought its
own IdP or SAML were required.

## Prototype behaviour

Configured with `FRAPPE_OAUTH_BASE_URL`, `FRAPPE_OAUTH_CLIENT_ID`,
`FRAPPE_OAUTH_CLIENT_SECRET` (all three or the provider is absent). Endpoints are
Frappe's explicit URLs (Frappe publishes no discovery document):

- authorize `/api/method/frappe.integrations.oauth2.authorize`
- token `/api/method/frappe.integrations.oauth2.get_token`
- userinfo `/api/method/frappe.integrations.oauth2.openid_profile`

Rules enforced in code:

1. **Local sign-up off**: `emailAndPassword.disableSignUp` is set and magic-link
   sign-in (which also creates accounts) is not registered while the provider is on.
2. **Account creation on first login**: the normal Better Auth OAuth flow creates
   the user on the first callback; the first user still becomes the administrator
   through the existing `promoteIfNoAdmin` bootstrap.
3. **Email only when verified**: `email_verified` must be explicitly true (boolean
   or `"true"`). `mapProfileToUser` maps no address otherwise, and
   `user.validateUserInfo` rejects the identity before create, link or sign-in with
   `email_not_verified`. Account linking stays on Better Auth's default, which
   requires the provider's verified address - the Frappe provider is deliberately
   *not* added to `trustedProviders`.
4. **Stable subject**: `accountSubject` uses Frappe's `sub`, falling back to the
   verified address (Frappe's `sub` comes from "User Social Login" and can be null).

## Gap to close in the suite

Frappe 16.64.0's userinfo (`frappe/oauth.py:get_userinfo`) returns `sub`, `name`,
`given_name`, `family_name`, `email`, `picture`, `roles`, `iss` - **no
`email_verified`** and a possibly-null `sub`. Until the suite's provider asserts
`email_verified` (only for accounts whose address is actually verified) and a
stable `sub`, every sign-in is rejected by design.

## Verification

- Unit: `lib/auth/frappe-sso.test.ts` (settings, mapping, rejection).
- Integration (Postgres + mock Frappe endpoints): first login creates the
  account, unverified is rejected, linking happens only when verified, local
  sign-up is refused.
