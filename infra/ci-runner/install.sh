#!/usr/bin/env bash
# Installs GitHub Actions runners for CI on the TEST server. Read README.md first.
#   sudo ./install.sh install     asks for the registration token (input is hidden)
#   sudo ./install.sh selftest    runs CI's container step under the same limits (install does this too)
#   sudo ./install.sh status
#   sudo ./install.sh remove
# Settings (environment variables, defaults in brackets):
#   RUNNERS [4]  CORES_PER_RUNNER [4]  RESERVE_MEM_GB [8]  RUNNER_VERSION [latest]  RUNNER_SHA256 [from the release]
set -euo pipefail

REPO=zscnyirui-code/saas-waimao-zhanqun
CI_USER=waimao-ci
BASE=${CI_BASE:-/srv/waimao-ci}
UNIT_DIR=${CI_UNIT_DIR:-/etc/systemd/system}
RUNNERS=${RUNNERS:-4}
CORES_PER_RUNNER=${CORES_PER_RUNNER:-4}
RESERVE_MEM_GB=${RESERVE_MEM_GB:-8}
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

say() { printf '==> %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
as_ci() { runuser -u "$CI_USER" -- "$@"; }
ids() { seq 1 "$RUNNERS"; }

check() {
  [ "$(id -u)" = 0 ] || die 'run this with sudo'
  [ "$(uname -m)" = x86_64 ] || die 'only x86_64 is supported'
  for n in "$RUNNERS" "$CORES_PER_RUNNER" "$RESERVE_MEM_GB"; do [[ $n =~ ^[1-9][0-9]*$ ]] || die "not a positive number: $n"; done
}

# The token never appears on a command line, in a file or in the output.
ask_token() {
  local t
  read -rsp "Registration token (hidden): " t; echo
  [ -n "$t" ] || die 'no token given'
  export ACTIONS_RUNNER_INPUT_TOKEN=$t
}

packages() {
  say 'Installing packages'
  # Never restart or upgrade what the test site is using.
  export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
  apt-get update -qq
  apt-get install -y -qq --no-upgrade ca-certificates curl git tar xz-utils unzip python3 podman uidmap slirp4netns fuse-overlayfs >/dev/null
}

create_user() {
  if ! id "$CI_USER" >/dev/null 2>&1; then
    say "Creating user $CI_USER (no login, no sudo, not in the docker group)"
    useradd --system --home-dir "$BASE" --no-create-home --shell /usr/sbin/nologin "$CI_USER"
  fi
  grep -q "^$CI_USER:" /etc/subuid || usermod --add-subuids 400000-465535 --add-subgids 400000-465535 "$CI_USER"
  install -d -o root -g "$CI_USER" -m 0750 "$BASE"
  install -d -o root -g root -m 0755 "$BASE/bin"
  install -o root -g root -m 0755 "$HERE/job-started.sh" "$BASE/bin/job-started.sh"
  # CI calls `docker run` for the static analysis. Rootless podman answers it, so CI never reaches the server's Docker daemon.
  ln -sfn /usr/bin/podman "$BASE/bin/docker"
}

download() {
  local version=${RUNNER_VERSION:-} sha=${RUNNER_SHA256:-} api meta
  if [ -z "$sha" ]; then
    if [ -n "$version" ]; then api="tags/v$version"; else api=latest; fi
    meta=$(curl -fsSL "https://api.github.com/repos/actions/runner/releases/$api" | python3 -c '
import json, sys
r = json.load(sys.stdin); v = r["tag_name"].lstrip("v"); name = f"actions-runner-linux-x64-{v}.tar.gz"
d = next(a.get("digest") or "" for a in r["assets"] if a["name"] == name)
print(v, d.removeprefix("sha256:"))')
    read -r version sha <<<"$meta"
  fi
  [ -n "$version" ] || die 'set RUNNER_VERSION together with RUNNER_SHA256'
  [[ $sha =~ ^[0-9a-f]{64}$ ]] || die 'no checksum found: set RUNNER_VERSION and RUNNER_SHA256 from the "New self-hosted runner" page'
  TARBALL=$BASE/actions-runner-$version.tar.gz
  say "Downloading runner $version"
  [ -f "$TARBALL" ] || curl -fsSL -o "$TARBALL" "https://github.com/actions/runner/releases/download/v$version/actions-runner-linux-x64-$version.tar.gz"
  echo "$sha  $TARBALL" | sha256sum -c --quiet - || { rm -f "$TARBALL"; die 'checksum does not match'; }
  # A copy only root can write. Jobs can change their runner's own files, so root never runs those.
  rm -rf "$BASE/dist"; install -d -m 0755 "$BASE/dist"
  tar -xzf "$TARBALL" -C "$BASE/dist" --no-same-owner
  "$BASE/dist/bin/installdependencies.sh" >/dev/null
}

unit_files() {
  local mem_gb max high i first last cores
  cores=$(nproc)
  mem_gb=$(awk '/^MemTotal/ {print int($2 / 1048576)}' /proc/meminfo)
  max=$((mem_gb - RESERVE_MEM_GB)); [ "$max" -ge 4 ] || die "only $max GB would be left for CI"
  high=$((max - 2))
  # All runners together: the test site wins whenever both want the CPU, and CI can never use the reserved memory.
  cat > "$UNIT_DIR/waimaoci.slice" <<EOF
[Unit]
Description=Limits for all CI runners together

[Slice]
CPUWeight=20
IOWeight=20
MemoryHigh=${high}G
MemoryMax=${max}G
MemorySwapMax=0
TasksMax=16384
EOF
  cat > "$UNIT_DIR/waimao-ci@.service" <<EOF
[Unit]
Description=GitHub Actions CI runner %i
After=network-online.target
Wants=network-online.target

[Service]
User=$CI_USER
Group=$CI_USER
Slice=waimaoci.slice
WorkingDirectory=$BASE/r%i/runner
ExecStart=$BASE/r%i/runner/run.sh
Restart=always
RestartSec=10
KillMode=mixed
TimeoutStopSec=300
OOMScoreAdjust=500
UMask=0022
LimitNOFILE=65536
RuntimeDirectory=waimao-ci-%i
RuntimeDirectoryMode=0700
RuntimeDirectoryPreserve=yes
Environment=RUNNER_MANUALLY_TRAP_SIG=1
Environment=HOME=$BASE/r%i/home
Environment=XDG_RUNTIME_DIR=/run/waimao-ci-%i
Environment=PATH=$BASE/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
Environment=ACTIONS_RUNNER_HOOK_JOB_STARTED=$BASE/bin/job-started.sh
Environment=CI_ALLOWED_REPO=$REPO
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=$BASE/r%i
InaccessiblePaths=-/root -/home -/srv/waimao -/etc/waimao -/etc/nginx -/run/docker.sock -/run/podman

[Install]
WantedBy=multi-user.target
EOF
  # Each runner sees only its own cores, so the test tools start a matching number of workers.
  for i in $(ids); do
    first=$((((i - 1) * CORES_PER_RUNNER) % cores)); last=$((first + CORES_PER_RUNNER - 1))
    [ "$last" -lt "$cores" ] || last=$((cores - 1))
    install -d "$UNIT_DIR/waimao-ci@$i.service.d"
    printf '[Service]\nCPUAffinity=%s-%s\n' "$first" "$last" > "$UNIT_DIR/waimao-ci@$i.service.d/cpu.conf"
  done
}

# Jobs of all runners share one user, so none may run while the token is in use.
stop_all() {
  systemctl stop 'waimao-ci@*'
  ! pgrep -u "$CI_USER" >/dev/null || die "processes of $CI_USER are still running"
}

# $BASE/registered is only writable by root: a runner with a mark there may hold job files, and root leaves its folder alone.
configure() {
  local i d
  install -d -o root -g root -m 0755 "$BASE/registered"
  for i in $(ids); do
    d=$BASE/r$i
    if [ -e "$BASE/registered/r$i" ]; then say "Runner $i is already registered"; continue; fi
    say "Registering runner $i"
    rm -rf "$d" "$BASE/new" "$BASE/new-r"; cp -r "$BASE/dist" "$BASE/new"
    install -d "$BASE/new-r" "$BASE/new-r/home/.config/containers"; mv "$BASE/new" "$BASE/new-r/runner"
    printf 'unqualified-search-registries = ["docker.io"]\n' > "$BASE/new-r/home/.config/containers/registries.conf"
    printf '[engine]\ncgroup_manager = "cgroupfs"\nevents_logger = "file"\n' > "$BASE/new-r/home/.config/containers/containers.conf"
    chown -R "$CI_USER:$CI_USER" "$BASE/new-r"; chmod 0750 "$BASE/new-r"; mv "$BASE/new-r" "$d"
    (cd "$d/runner" && HOME=$d/home as_ci ./config.sh --unattended --replace \
      --url "https://github.com/$REPO" --name "$(hostname -s)-ci-$i" --labels waimao-ci --work _work)
    touch "$BASE/registered/r$i"
  done
}

# Runs CI's one container step (the pinned Semgrep image) as each runner, with the same sandbox as the service.
selftest() {
  local i d image
  image=$(grep -oE 'semgrep/semgrep:[^ ]+@sha256:[0-9a-f]{64}' "$HERE/../../.github/workflows/agents-ci.yml" | head -1)
  [ -n "$image" ] || die 'Semgrep image not found in agents-ci.yml'
  for i in $(ids); do
    d=$BASE/r$i
    if systemctl is-active --quiet "waimao-ci@$i"; then say "Runner $i is running, not tested"; continue; fi
    say "Self-test of runner $i"
    systemd-run --quiet --wait --collect --pipe --uid="$CI_USER" --gid="$CI_USER" --slice=waimaoci.slice \
      -p PrivateTmp=true -p ProtectSystem=strict -p "ReadWritePaths=$d" -p "RuntimeDirectory=waimao-ci-$i" -p RuntimeDirectoryMode=0700 -p RuntimeDirectoryPreserve=yes -p "WorkingDirectory=$d/home" \
      -p 'InaccessiblePaths=-/root -/home -/srv/waimao -/etc/waimao -/etc/nginx -/run/docker.sock -/run/podman' \
      -E "HOME=$d/home" -E "XDG_RUNTIME_DIR=/run/waimao-ci-$i" -E "PATH=$BASE/bin:/usr/local/bin:/usr/bin:/bin" -E "IMAGE=$image" \
      bash -c 'docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD:/src:ro" -w /src "$IMAGE" semgrep --version' \
      || die "runner $i cannot run the container step; runners stay stopped"
  done
}

case ${1:-} in
  install)
    check; ask_token; packages; create_user; stop_all; download; unit_files; configure
    unset ACTIONS_RUNNER_INPUT_TOKEN
    systemctl daemon-reload
    selftest
    for i in $(ids); do systemctl enable --now "waimao-ci@$i"; done
    say "Started $RUNNERS runners. Check them with: sudo ./install.sh status" ;;
  selftest) check; selftest ;;
  status)
    systemctl --no-pager list-units 'waimao-ci@*'; systemctl --no-pager show waimaoci.slice -p MemoryCurrent -p MemoryMax -p CPUWeight ;;
  remove)
    check
    for u in "$UNIT_DIR"/waimao-ci@*.service.d; do
      [ -d "$u" ] || continue
      i=${u##*@}; i=${i%%.*}; systemctl disable --now "waimao-ci@$i" || true; rm -rf "$u" "$BASE/r$i" "$BASE/registered/r$i"
    done
    rm -f "$UNIT_DIR/waimao-ci@.service" "$UNIT_DIR/waimaoci.slice"; systemctl daemon-reload
    say 'Runners stopped and deleted here. Now delete the offline runners on GitHub: Settings, Actions, Runners.' ;;
  *) sed -n '2,9p' "$0"; exit 2 ;;
esac
