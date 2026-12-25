#!/usr/bin/env bash
# Runs on the server before every CI job, whatever the workflow file says. A rejected job is killed: a failing
# hook alone is not enough, because steps with `if: always()` would still run.
# The repository is public, so anyone can open a pull request from a fork: that code must never run on this server.
set -euo pipefail
if ! python3 - <<'PY'
import json, os, sys
allowed = os.environ["CI_ALLOWED_REPO"]
if os.environ.get("GITHUB_REPOSITORY") != allowed: sys.exit("wrong repository")
if os.environ.get("GITHUB_EVENT_NAME") not in ("pull_request", "push", "workflow_dispatch"): sys.exit("event not allowed on this runner")
event = json.load(open(os.environ["GITHUB_EVENT_PATH"]))
if os.environ["GITHUB_EVENT_NAME"] == "pull_request":
    head = ((event.get("pull_request") or {}).get("head") or {}).get("repo") or {}
    if head.get("full_name") != allowed: sys.exit("pull request from a fork")
PY
then
  echo '::error::This job is not allowed on the self-hosted runner. Pull requests from forks must use GitHub-hosted runners.'
  pid=$$
  while pid=$(awk '/^PPid/ {print $2}' "/proc/$pid/status") && [ "${pid:-0}" -gt 1 ]; do
    if [ "$(cat "/proc/$pid/comm")" = Runner.Worker ]; then kill -KILL "$pid"; break; fi
  done
  exit 1
fi
# Left over from earlier jobs; one job runs at a time and none lasts five hours.
find /tmp -mindepth 1 -maxdepth 1 -user "$(id -un)" -mmin +300 -exec rm -rf {} + 2>/dev/null || true
