#!/usr/bin/env bash
# Installs ClamAV for the upload scan on the test server. Runs as the deploy user (deploy.sh calls it); no root, no apt:
# the official ClamAV package is unpacked into .tools/clamav (kept by the deploy rsync) and clamd + freshclam run as this
# user's systemd units. clamd listens on a unix socket only. Safe to re-run. A failure here never fails a deploy:
# without a scanner, uploads simply stay "not virus-scanned".
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BASE="$ROOT/.tools/clamav"
VERSION=1.4.6
SHA256=d3ee9e401974855a1edc1761b1425417d126de618d5f0c91cd51209f69f6fcc2
URL="${CLAMAV_URL:-https://github.com/Cisco-Talos/clamav/releases/download/clamav-$VERSION/clamav-$VERSION.linux.x86_64.deb}"
# clamd keeps about 1.5 GB of signatures in memory: a small server is left without a scanner rather than pushed into swap or OOM
MIN_TOTAL_MB="${CLAMAV_MIN_TOTAL_MB:-3500}"
MIN_FREE_MB="${CLAMAV_MIN_FREE_MB:-2000}"

fail() { echo "ClamAV not installed: $*" >&2; exit 1; }
[ "$(id -u)" != 0 ] || fail "run as the deploy user, not root"
[ "$(uname -m)" = x86_64 ] || fail "only x86_64 is supported"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
UNITS="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"

meminfo() { awk -v k="$1:" '$1 == k { print int($2 / 1024) }' /proc/meminfo; }
[ "$(meminfo MemTotal)" -ge "$MIN_TOTAL_MB" ] || fail "server has less than ${MIN_TOTAL_MB} MB of memory"
if ! systemctl --user is-active --quiet waimao-clamd.service 2>/dev/null; then
  [ "$(meminfo MemAvailable)" -ge "$MIN_FREE_MB" ] || fail "less than ${MIN_FREE_MB} MB of memory available"
fi
[ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || true)" = yes ] || fail "linger is off for $(id -un); run deploy-init once"

mkdir -p "$BASE/db" "$BASE/run" "$UNITS"
chmod 700 "$BASE/run"
if [ ! -x "$BASE/$VERSION/usr/local/sbin/clamd" ]; then
  [ "$(df -Pm "$BASE" | awk 'NR == 2 { print $4 }')" -ge 1500 ] || fail "less than 1.5 GB of free disk"
  TMP="$(mktemp -d "$BASE/dl.XXXXXX")"
  trap 'rm -rf "$TMP"' EXIT
  curl -fsSL --retry 2 --max-time 600 -o "$TMP/clamav.deb" "$URL" || fail "download failed"
  echo "$SHA256  $TMP/clamav.deb" | sha256sum -c --quiet - || fail "checksum mismatch"
  dpkg-deb -x "$TMP/clamav.deb" "$TMP/root"
  rm -rf "$TMP/root/usr/local/include" "$TMP/root/usr/local/lib/"*.a "${BASE:?}/$VERSION"
  mv "$TMP/root" "$BASE/$VERSION"
fi
PREFIX="$BASE/$VERSION/usr/local"

cat >"$BASE/clamd.conf" <<CONF
DatabaseDirectory $BASE/db
LocalSocket $BASE/run/clamd.sock
LocalSocketMode 600
FixStaleSocket yes
StreamMaxLength 50M
MaxThreads 4
# one copy of the signatures in memory during an update, at the price of a short pause in scanning
ConcurrentDatabaseReload no
# files clamd could not look inside are reported as such, so they are not marked clean
AlertExceedsMax yes
AlertEncrypted yes
CONF
cat >"$BASE/freshclam.conf" <<CONF
DatabaseDirectory $BASE/db
DatabaseMirror database.clamav.net
Checks 4
NotifyClamd $BASE/clamd.conf
# testing a new database loads a second full copy into memory
TestDatabases no
CONF

unit() { # name, extra [Service] lines, command
  cat >"$UNITS/$1.service" <<UNIT
[Unit]
Description=waimao: $1 (virus scan of uploads)
StartLimitIntervalSec=0

[Service]
Environment=LD_LIBRARY_PATH=$PREFIX/lib CURL_CA_BUNDLE=/etc/ssl/certs/ca-certificates.crt
ExecStart=$3
Restart=always
RestartSec=60
$2

[Install]
WantedBy=default.target
UNIT
}
unit waimao-freshclam $'MemoryMax=512M\nNice=10' "$PREFIX/bin/freshclam --daemon --foreground --stdout --config-file=$BASE/freshclam.conf"
unit waimao-clamd $'MemoryMax=2200M\nOOMScoreAdjust=500\nNice=5' "$PREFIX/sbin/clamd --foreground --config-file=$BASE/clamd.conf"
systemctl --user daemon-reload
systemctl --user enable waimao-freshclam.service waimao-clamd.service
# clamd keeps restarting until freshclam has fetched the first signatures; a running one is left alone
systemctl --user restart waimao-freshclam.service
systemctl --user start waimao-clamd.service
# files stored before the scanner existed, or while it was down, are scanned by this hourly job
cat >"$UNITS/waimao-virus-rescan.service" <<UNIT
[Unit]
Description=waimao: virus scan of files that are still not scanned
ConditionPathExists=$ROOT/.data/secrets.json

[Service]
Type=oneshot
WorkingDirectory=$ROOT
Environment=LC_ALL=C.UTF-8 TZ=UTC APP_PROFILE=local STOREFRONT_STATIC_ROOT=${STOREFRONT_STATIC_ROOT:-/srv/waimao/storefront-static}
ExecStart=/usr/bin/env node apps/admin/scripts/rescan-uploads.ts
TimeoutStartSec=3600
UNIT
cat >"$UNITS/waimao-virus-rescan.timer" <<UNIT
[Unit]
Description=waimao: hourly virus scan of files that are still not scanned

[Timer]
OnActiveSec=10min
OnCalendar=hourly

[Install]
WantedBy=timers.target
UNIT
systemctl --user daemon-reload
systemctl --user enable waimao-virus-rescan.timer
systemctl --user restart waimao-virus-rescan.timer
echo "ClamAV $VERSION installed; socket $BASE/run/clamd.sock"
