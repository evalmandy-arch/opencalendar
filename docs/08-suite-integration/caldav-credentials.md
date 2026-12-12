# CalDAV credentials for Booking in the suite

Status: design (Track B). Nothing here changes production.

## What exists today

`scripts/bench/provision_tymeslot_caldav.py` runs on the Docker host and:

- reads every Suite user's mailbox app password from User Settings (Frappe Mail),
- writes directly into Tymeslot's Postgres (`calendar_integrations`, `meeting_types`,
  `video_integrations`, `theme_customizations`, onboarding flags) through
  `su postgres -c psql` and `docker exec ... /app/bin/tymeslot rpc`,
- leaves the plaintext credentials briefly inside the container
  (`/app/data/tc_creds.txt`) before encrypting them.

It couples Booking to Tymeslot's private schema, needs host-level database access,
and hands out full mailbox passwords.

## Proposed credential approach

**One app-specific CalDAV credential per user, minted by the suite at first sign-in,
stored encrypted by Booking.**

1. **Mint (suite side).** `ho_tenant` exposes an agent-only endpoint, signed with the
   per-tenant agent secret exactly like `apply_config`:
   `POST /api/method/ho_tenant.api.calendar_credential`
   → `{ server_url, username, password, expires_at }` (password returned once).
   The suite stores only a hash, scoped to CalDAV (VEVENT/VTODO) for that user, and
   can revoke or rotate it. It is not an IMAP/SMTP/admin password.
2. **Fetch (Booking side).** After the first successful Frappe sign-in, a pg-boss
   job (`calendar-credential-provision`, idempotent per user) calls the endpoint and
   stores the result. Sign-in never blocks on it; the job retries with backoff.
3. **Store (Booking side).** The existing `credential` table, payload
   `{ serverUrl, username, password }`, encrypted with AES-256-GCM under
   `ENCRYPTION_KEY` (AAD = `credential.id`, format `v1:<iv>:<tag>:<ciphertext>`).
   Decrypted only inside the CalDAV adapter for the duration of a request; never
   logged, never returned to the browser. `invalid_at` marks a rejected credential.
4. **Use.** The existing CalDAV adapter (`tsdav`, `lib/integrations/caldav.ts`)
   reads busy times and writes events. `ALLOW_PRIVATE_NETWORK_INTEGRATIONS` stays
   false unless the suite is on a private address.
5. **Rotate/revoke.** On `401/403` the adapter sets `invalid_at` and emails the user
   to reconnect. The suite can rotate the password; Booking re-fetches on reconnect.
   `node cli.js rotate-keys` re-encrypts all stored credentials if
   `ENCRYPTION_KEY` changes.

## What replaces the provisioning script

| Old script step | Replacement |
| --- | --- |
| read mailbox password | signed `calendar_credential` endpoint mints a CalDAV-only app credential |
| `psql` inserts into `calendar_integrations` | Booking's own connect flow stores a `credential` row + `connected_calendar` rows |
| `tymeslot rpc` for meeting types / video | Booking's admin settings (Suite Meet can be a link location) |
| theme customization / onboarding flags | normal Booking UI, no cross-service writes |
| host-side plaintext files | one-time HTTPS response, encrypted at rest immediately |

Net effect: the suite owns identity and credential issuance; Booking owns its own
database. No host script, no cross-database writes, no mailbox password sharing.

## Security properties

- Least privilege: CalDAV-only, per user, revocable, expiring.
- Agent transport is HMAC-signed with a timestamp window and replay-safe version,
  the same scheme as `apply_config`.
- At rest: AES-256-GCM with a 32-byte key; a different `ENCRYPTION_KEY` makes the
  rows unreadable rather than silently wrong.
- No credential ever appears in logs, URLs, or the public config payload.

## Open questions

- Does the suite calendar expose a CalDAV endpoint of its own, or does this proxy
  to Frappe Mail's `/dav/cal/`? The credential scope depends on the answer.
- Expiry window and rotation grace period.
- Whether Booking may write events or only read busy times in the first release.
