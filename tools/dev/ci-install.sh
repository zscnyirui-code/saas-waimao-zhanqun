#!/usr/bin/env bash
# 自托管 CI 机器上装依赖（agents-ci.yml 用）。机器到 npm 的线路慢，几个 runner 同时各下一份会互相拖垮：
# 共用一个包目录，一次只有一个作业下载，断了接着下；其余作业等它装完，直接从本机目录取。
# pnpm 仍按锁文件核对每个包，--frozen-lockfile 不变。
set -euo pipefail
cache="$HOME/.cache/waimao-ci"
mkdir -p "$cache"
for attempt in 1 2 3 4 5; do
  if flock "$cache/install.lock" pnpm install --frozen-lockfile --store-dir "$cache/pnpm-store" --cache-dir "$cache/pnpm-cache" \
    --network-concurrency 16 --fetch-timeout 600000 --fetch-retries 5; then
    exit 0
  fi
  echo "第 $attempt 次安装没有完成，已下载的包会保留"
done
exit 1
