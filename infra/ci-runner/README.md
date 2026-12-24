# Self-hosted CI runners on the test server

These files install GitHub Actions runners on the **test** server (not production). Workflows select them with `runs-on: [self-hosted, linux, x64, waimao-ci]`.

## Before you install

**Is a set already installed?** Look under Settings → Actions → Runners. On 2026-12-24 four runners named `waimao-ci-1` to `waimao-ci-4` were online that this script did not set up. Remove those first, the way they were installed; two sets on one server would share the same cores.

The repository is public, so anyone can open a pull request from a fork, and CI runs the code in the pull request. Two settings keep fork code off this server:

1. **In the workflow:** pull requests from forks must use `ubuntu-latest`. For example:

   ```yaml
   runs-on: ${{ github.event.pull_request.head.repo.full_name == github.repository && fromJSON('["self-hosted","linux","x64","waimao-ci"]') || 'ubuntu-latest' }}
   ```

2. **On GitHub:** Settings → Actions → General → "Approval for running fork pull request workflows from contributors" → **Require approval for all external contributors**.

`job-started.sh` is the backstop on the server. Before a job's first step it checks where the job comes from. It kills jobs from a fork, from another repository, or from an event other than `pull_request`, `push` and `workflow_dispatch`.

People with write access can still run code on this server through a pull request. The limits below contain that code; they do not make it harmless.

## Install

You need Ubuntu or Debian on x86_64, root, and a registration token. GitHub shows one under Settings → Actions → Runners → New self-hosted runner. The token lasts one hour, and one token covers all runners.

From a checkout of the repository on the server:

```bash
sudo infra/ci-runner/install.sh install
```

The script asks for the token and does not show or store it. Never paste the token into a chat, a file or a command line. You can run the script again, for example to add runners. Registered runners stay registered, but **all runners stop during the install, so run it when no CI job is running here**.

| Setting | Default | Meaning |
|---|---|---|
| `RUNNERS` | 4 | Jobs that can run at the same time |
| `CORES_PER_RUNNER` | 4 | CPU cores each runner sees, the same as a GitHub-hosted runner |
| `RESERVE_MEM_GB` | 8 | Memory CI can never use, kept for the test site |
| `RUNNER_VERSION`, `RUNNER_SHA256` | latest release | Set both to pin a version |

Example with two runners: `sudo RUNNERS=2 infra/ci-runner/install.sh install`.

## What it sets up

- User `waimao-ci`: no login, no sudo, not in the `docker` group (that group is equal to root).
- One systemd service per runner, `waimao-ci@1` to `waimao-ci@4`. They start at boot and restart after a failure.
- `waimaoci.slice` limits all runners together. When CPU or disk is short, the test site goes first. On a 31 GB server CI gets at most 22 to 23 GB of memory; beyond that, CI processes are stopped, not the site.
- Each runner can write only to its own folder in `/srv/waimao-ci`. It cannot read `/srv/waimao` (the site, its database files and secrets), `/home`, `/root` or the Docker socket.
- CI's `docker run` step uses rootless Podman, so the workflow file needs no change for it.

Runners can still reach services that listen on the server itself, such as PostgreSQL and the site's ports. Those need their own passwords, as they do now.

## Check the first run

`install` ends with a self-test: it runs CI's pinned Semgrep image as every runner, inside the same limits. If that fails, the runners stay stopped.

```bash
sudo infra/ci-runner/install.sh status
```

Then re-run one CI job that uses the new labels, and read where it ran:

```bash
gh api repos/zscnyirui-code/saas-waimao-zhanqun/actions/runs/RUN_ID/jobs --jq '.jobs[] | [.name, .runner_name, .labels, .conclusion, .created_at, .started_at] | @tsv'
```

A `runner_name` that ends in `-ci-1` to `-ci-4` with the conclusion `success` is the proof. The gap between `created_at` and `started_at` is the queue time.

## Capacity: one server does not replace GitHub's runners

Measured on 2026-12-24, 13:04 to 16:05 UTC, over 51 `agents-ci` runs:

| Job | Runner minutes | Average jobs at once | Median wait | Longest wait |
|---|---|---|---|---|
| `accept-core` | 1,486 | 8.2 | 3.4 min | 32 min |
| `locked-tests` (3 shards) | 1,146 | 6.3 | 7.4 min | 41 min |
| Together | 2,633 | 14.6, peak 20 | | |

Each of those jobs has 4 cores on GitHub. This server has room for 4 such jobs, and the test site needs some of that. Moving both jobs here at that load would need about 58 cores, so the queue would grow. Moving one `locked-tests` shard (about 2 jobs at once) fits, and frees that many places on GitHub for the rest.

## Remove

Point the workflow back to `ubuntu-latest` first; otherwise its jobs wait for a runner that no longer exists. Then:

```bash
sudo infra/ci-runner/install.sh remove
```

This deletes the runners and their files on the server. Afterwards, delete the offline runners on GitHub under Settings → Actions → Runners.

## Not limited

CI has no disk quota. Each runner keeps its last checkout and one container image, a few GB each. If the disk ever gets tight, put `/srv/waimao-ci` on its own volume.
