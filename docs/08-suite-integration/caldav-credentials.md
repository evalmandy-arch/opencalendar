# Calendar integration for Booking in the suite

Status: decided (Track B). Nothing here changes production.

## Why not a CalDAV credential

`User Settings.app_password` in the suite is the **mailbox** secret, not a
calendar-only secret:

- `suite_core/desk_admin.py:_link_mailbox` writes the Stalwart mailbox password
  into `User Settings.app_password`;
- `_mirror_mail_lock` / `_set_mailbox_password` change that password on the mail
  server;
- the mail app authenticates with it (JMAP), and the same account secret serves
  SMTP and DAV.

So handing it to Booking would give away full mailbox access, and rotating it
to revoke Booking would break the user's mail clients. There is also no
evidence in this deployment that Stalwart issues per-app, calendar-scoped
passwords. The CalDAV-credential design is therefore dropped in favour of the
ICS + webhooks fallback (recorded in the suite's `docs/DECISIONS.md` #30).

## Chosen design: ICS read + signed webhooks write

- **Read (busy times):** the user's Calendar ICS feed URL, configured as
  `suite_calendar_ics_url`, is returned by `ho_tenant.calendar.calendar_access`
  and polled by Booking like any other ICS feed it already supports.
- **Write (new bookings):** each user has a webhook secret owned by
  `ho_tenant` (stored in a Password field, one record per user). Booking posts
  `{user, title, starts_on, ends_on, description?, booking_uid?}` to
  `ho_tenant.calendar.booking_webhook` with `X-HO-Signature: HMAC-SHA256(body,
  secret)`. The suite verifies the signature, checks the user is enabled, and
  creates a Calendar `Event` with that user as participant (idempotent per
  subject + start).
- **Auth of the minting endpoint:** the caller's own OAuth access token
  (`frappe.session.user`) - no agent secret, no caller-supplied user id.
- **Revocation:** `revoke_calendar_access` clears the secret and marks the
  record revoked; old signatures stop verifying immediately.

## What the scratch test proves

In `tenant-verify` (stock Frappe + `ho_tenant`):

- no token -> 403;
- token A and token B get different secrets, one per user;
- a signed webhook creates an Event for the booking user;
- a bad signature -> 403;
- after revoking A, A's old signature -> 403, while B still works.

No mailbox credential is read, returned or rotated anywhere in the flow.
