#!/usr/bin/env bash
# Server-side fixture helper for the editor drag e2e gate. Installed by root
# on the test server as /usr/local/bin/waimao-e2e-session (mode 755, root:root)
# with a narrow sudoers rule so the runner user can mint/revoke ONLY this:
#
#   ghrunner ALL=(root) NOPASSWD: /usr/local/bin/waimao-e2e-session
#
# It mints a short-lived admin session for one fixed throwaway demo user and
# resets one fixed throwaway page's draft, so CI needs no session secret in
# GitHub and no secret values in the repo. The token is printed to stdout for
# the calling job to capture and mask; it is never written to a file here.
#
# Configuration is read from /etc/waimao-e2e-session.env (root:root 600),
# created by root at install time:
#   E2E_TENANT_ID=...        throwaway demo tenant
#   E2E_USER_EMAIL=...       user with page.edit on that tenant
#   E2E_PAGE_ID=...          dedicated throwaway page (>= 3 top-level blocks)
#   E2E_PSQL=...             command that runs psql against the app database
#                            (same wrapper deploy uses; reads its own secrets)
#
# Usage:
#   waimao-e2e-session mint    -> prints "<session-id> <token> <page-id>"
#   waimao-e2e-session revoke <session-id>
set -euo pipefail
CONF=/etc/waimao-e2e-session.env
[ -r "$CONF" ] || { echo "missing $CONF (root install step, see apps/admin/e2e/README.md)" >&2; exit 2; }
# shellcheck disable=SC1090
. "$CONF"
: "${E2E_TENANT_ID:?}" "${E2E_USER_EMAIL:?}" "${E2E_PAGE_ID:?}" "${E2E_PSQL:?}"
# Values come from a root-owned file, but keep them shape-checked anyway:
# they are interpolated into SQL below.
uuid_re='^[0-9a-fA-F-]{36}$'
[[ $E2E_TENANT_ID =~ $uuid_re && $E2E_PAGE_ID =~ $uuid_re ]] || { echo "bad uuid in $CONF" >&2; exit 2; }
[[ $E2E_USER_EMAIL =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$ ]] || { echo "bad email in $CONF" >&2; exit 2; }

case "${1:-}" in
  mint)
    token=$(head -c 32 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n')
    hash=$(printf %s "$token" | sha256sum | cut -d' ' -f1)
    sid=$($E2E_PSQL -tA -c "insert into session(user_id,app,token_hash,login_method,idle_expires_at,expires_at,active_tenant_id,device_label) select id,'ADMIN','\\x$hash','EMAIL_CODE',now()+interval '30 minutes',now()+interval '30 minutes','$E2E_TENANT_ID','editor-drag-e2e-ci' from user_account where email='$E2E_USER_EMAIL' returning id;")
    [ -n "$sid" ] || { echo "session insert returned nothing (user $E2E_USER_EMAIL not found?)" >&2; exit 1; }
    printf '%s %s %s\n' "$sid" "$token" "$E2E_PAGE_ID"
    ;;
  revoke)
    sid=${2:-}
    [[ $sid =~ $uuid_re ]] || { echo "usage: $0 revoke <session-id>" >&2; exit 2; }
    $E2E_PSQL -tA -c "update session set revoked_at=now(), revoked_reason='LOGOUT' where id='$sid' and device_label='editor-drag-e2e-ci';" >/dev/null
    ;;
  *)
    echo "usage: $0 mint | revoke <session-id>" >&2; exit 2 ;;
esac
