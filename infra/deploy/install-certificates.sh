#!/usr/bin/env bash
# One-time, by the server owner, as root, from a reviewed checkout: sudo bash infra/deploy/install-certificates.sh
# Installs certbot, the root helper and the single sudoers line. Safe to run again (e.g. after the helper changes).
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run with sudo" >&2; exit 1; }
[ -x /usr/bin/node ] || { echo "/usr/bin/node is missing" >&2; exit 1; }
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_USER="${APP_USER:-deploy}"

apt-get install -y -qq certbot >/dev/null
install -d -o root -g root -m 0755 /var/www/waimao-acme
bash "$DIR/nginx-hash-bucket.sh"
install -o root -g root -m 0755 "$DIR/waimao-cert.cjs" /usr/local/sbin/waimao-cert

TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
printf '%s ALL=(root) NOPASSWD: /usr/local/sbin/waimao-cert\n' "$APP_USER" >"$TMP"
visudo -cf "$TMP" >/dev/null
install -o root -g root -m 0440 "$TMP" /etc/sudoers.d/waimao-cert
echo "installed: /usr/local/sbin/waimao-cert and /etc/sudoers.d/waimao-cert"
