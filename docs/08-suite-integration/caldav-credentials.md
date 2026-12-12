# CalDAV credentials for Booking in the suite

Status: implemented suite-side endpoint + scratch test (Track B). Nothing here
changes production.

## What exists today

`scripts/bench/provision_tymeslot_caldav.py` runs on the Docker host and:

- reads every Suite user's mailbox app password from User Settings (Frappe Mail),
- writes directly into Tymeslot's Postgres (`calendar_integrations`, `meeting_types`,
  `video_integrations`, `theme_customizations`, onboarding flags) through
  `su postgres -c psql` and `docker exec ... /app/bin/tymeslot rpc`,
- leaves plaintext credentials briefly inside the container.

It couples Booking to Tymeslot's private schema, needs host-level database
access, and hands out full mailbox passwords.

## Implemented credential endpoint (`ho_tenant.calendar`)

- `issue_calendar_credential` is a whitelisted, non-guest method: the caller
  proves who they are with **their own OAuth access token** (Frappe resolves the
  bearer token to `frappe.session.user`). There is no agent secret and no
  caller-supplied user id.
- It rotates the user's mailbox **app password** (`User Settings.app_password`,
  the credential `/dav/cal/` accepts), stores only its SHA-256 hash in the
  per-user `HO Calendar Credential` record, and returns the plaintext once.
- One record per user (`autoname: field:user`), so credentials are scoped to
  that user and never shared.
- `revoke_calendar_credential` rotates the app password again - the old value
  stops working at the mail server, it is not merely hidden - and marks the
  record revoked. A revoked user cannot issue again until an administrator
  re-enables them.

## What replaces the provisioning script

| Old script step | Replacement |
| --- | --- |
| read mailbox password | token-authenticated `issue_calendar_credential` |
| `psql` inserts into `calendar_integrations` | Booking's own connect flow stores a `credential` row + `connected_calendar` rows |
| `tymeslot rpc` for meeting types / video | Booking admin settings (Suite Meet can be a link location) |
| theme customization / onboarding flags | normal Booking UI, no cross-service writes |
| host-side plaintext files | one-time HTTPS response, never stored in plaintext |

Booking stores the returned credential encrypted (AES-256-GCM, `ENCRYPTION_KEY`,
AAD = `credential.id`) and decrypts it only inside the CalDAV adapter.

## What the scratch test proves

In `tenant-verify` (stock Frappe + `ho_tenant`, no production access):

- no token -> HTTP 403;
- token A -> a credential for A only; token B -> a different credential for B;
- after revoking A, A gets 403 while B still works;
- the app-password store really changed on revoke.

**Not yet proved there:** that `/dav/cal/` accepts the credential. That endpoint
belongs to the mail service (`mail.hackabi.com`), which is not part of the
scratch bench, so the test cannot reach it without deploying it. The credential
is the same `User Settings.app_password` the current production script already
uses for `/dav/cal/`, and the rotation path is exercised; an end-to-end DAV
check needs the mail service in the scratch environment.
