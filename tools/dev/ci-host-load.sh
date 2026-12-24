#!/usr/bin/env bash
# 自托管 CI 机器的负载记录（agents-ci.yml 用），只读不改机器：
#   ci-host-load.sh start  打印核数与内存，后台每 15 秒记一行；  ci-host-load.sh show  打印记录。
# st 列（被宿主机抢走的 CPU）和 wa 列（等磁盘）用来判断测试超时是机器慢还是排得太满。
set -u
log="${RUNNER_TEMP:-/tmp}/host-load.txt"
if [ "${1:-}" = start ]; then
  grep -m1 'model name' /proc/cpuinfo
  echo "核数 $(nproc)，负载 $(cut -d' ' -f1-3 /proc/loadavg)"
  free -m
  s=$(date +%s%N)
  node -e 'let x = 0; for (let i = 0; i < 5e8; i++) x = (x + i) | 0'
  echo "单线程计算用时 $((($(date +%s%N) - s) / 1000000)) ms"
  nohup vmstat -n 15 >"$log" 2>&1 &
else
  cat "$log" 2>/dev/null || true
fi
exit 0
