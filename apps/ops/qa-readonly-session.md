# Controlled QA read-only session (Track 3)

For the designated test-data Ops host only. Disabled by default; not a
production login alternative. An authorized test-environment operator must
explicitly enable `OPS_QA_READONLY_SESSION_ENABLED=1` with `APP_PROFILE=local`
and a production-mode HTTPS build at `https://ops.residential-agent.com`.
Set `OPS_QA_READONLY_EMAIL` to an existing active SUPPORT or REVIEWER staff
account with verified enrolled TOTP and `OPS_QA_READONLY_TENANT_IDS` to one or
two controlled test tenant UUIDs. The existing access gate password and
session signing secret must already be configured. Do not put secret values,
TOTP seeds, session cookies, or credentials in source, logs, PRs or chat.

1. In the authorized QA HTTPS client, pass the usual `/__access` password
   form; retain its server-issued gate cookie. No direct cookie minting.
2. Same-origin `POST /login/qa-session` with JSON email and the account's
   current enrolled TOTP code. The ordinary database-backed authentication
   checks replay/lockout and records the staff session/login event. Success
   sets a Secure, HttpOnly, Strict cookie for 15 minutes, not a JSON token.
3. Use that client to verify `GET /api/ops/session`, Ops home, staff audit
   (`/staff-audit?tenantId=<controlled UUID>`, API
   `/api/ops/audit?view=staff&tenantId=<controlled UUID>`), and tenant
   directory (`/api/ops/tenants?q=<search>&tier=<tier>`). Audit and tenant
   directory rows are restricted to the configured test tenants; home retains
   the real test-dataset aggregate metrics, but restricts the tenant preview
   and omits abuse report detail. No other business routes or mutations are
   authorized by this restricted session.
4. Same-origin `DELETE /login/qa-session` revokes the exact persisted
   session and clears the cookie. Disabling the opt-in rejects restricted
   sessions. No merchant impersonation or payment configuration changes.

Track 3 #14/#16/#17 can only be upgraded after this code is merged, its exact
release is deployed, an authorized session is provisioned, and the hosted
pages/API are independently exercised against persisted test data. #2/#22
require separate actual merchant A/B sessions; this path does not provide them.
