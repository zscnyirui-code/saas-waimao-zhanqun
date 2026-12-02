#!/usr/bin/env bash
# 新成员 / 新机器 / 云端会话的一键初始化。建议放到仓库的 tools/dev/setup.sh。
# 只写项目目录（node_modules、.tools/、.env、.eng/runtime/），不做系统级安装，不需要任何密钥。
#
#   bash tools/dev/setup.sh              装依赖 + 准备 .env 与运行时目录（云端会话、只跑 PGlite 测试时够用）
#   bash tools/dev/setup.sh --with-pg    另外把 PostgreSQL 18 + pgvector 装进 .tools/pg（要跑 stack / 真库时用）
#   bash tools/dev/setup.sh --verify     装完后跑一遍快速自检（工程状态系统测试 + 数据库包测试，约 3 分钟）
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
[ -f "$ROOT/pnpm-workspace.yaml" ] || ROOT="$(pwd)"
[ -f "$ROOT/pnpm-workspace.yaml" ] || { echo "错误：请在仓库根目录运行" >&2; exit 1; }
cd "$ROOT"

WITH_PG=0; VERIFY=0
for a in "$@"; do
  case "$a" in
    --with-pg) WITH_PG=1 ;;
    --verify) VERIFY=1 ;;
    *) echo "未知参数：$a" >&2; exit 2 ;;
  esac
done
say() { printf '\n== %s\n' "$*"; }

say "检查 Node 与 pnpm"
command -v node >/dev/null || { echo "错误：需要 Node.js 22.12 及以上" >&2; exit 1; }
node -e 'const [a,b]=process.versions.node.split(".").map(Number); if (a<22||(a===22&&b<12)) { console.error("错误：Node "+process.versions.node+" 太旧，需要 >=22.12"); process.exit(1) }'
if ! command -v pnpm >/dev/null; then
  command -v corepack >/dev/null || { echo "错误：没有 pnpm 也没有 corepack，请先安装 pnpm 11" >&2; exit 1; }
  corepack enable && corepack prepare --activate   # 版本取 package.json 的 packageManager 字段
fi
echo "node $(node -v) · pnpm $(pnpm -v)"

say "安装依赖（按锁文件，store 在项目内的 .tools/）"
pnpm install --frozen-lockfile

say "准备 .env 与运行时目录"
[ -f .env ] || { cp .env.example .env; echo "已从 .env.example 生成 .env（本机开发不需要填任何密钥）"; }
mkdir -p .eng/runtime    # 不入库；缺了它 test:eng 里 m-j2-collab 的两个用例会报 ENOENT

if [ "$WITH_PG" = 1 ]; then
  say "安装 PostgreSQL 18 + pgvector 到 .tools/pg"
  if [ -x .tools/pg/bin/postgres ]; then
    echo "已存在：$(.tools/pg/bin/postgres --version)"
  else
    case "$(uname -s)-$(uname -m)" in
      Darwin-arm64) MM=osx-arm64 ;;
      Darwin-x86_64) MM=osx-64 ;;
      Linux-x86_64) MM=linux-64 ;;
      Linux-aarch64|Linux-arm64) MM=linux-aarch64 ;;
      *) echo "错误：不支持的平台 $(uname -s)-$(uname -m)" >&2; exit 1 ;;
    esac
    mkdir -p .tools/bin .tools/dl
    BASE=https://github.com/mamba-org/micromamba-releases/releases/latest/download
    curl -fsSL -o ".tools/dl/micromamba-$MM" "$BASE/micromamba-$MM"
    curl -fsSL -o ".tools/dl/micromamba-$MM.sha256" "$BASE/micromamba-$MM.sha256"
    WANT="$(cut -c1-64 ".tools/dl/micromamba-$MM.sha256")"
    if command -v sha256sum >/dev/null; then GOT="$(sha256sum ".tools/dl/micromamba-$MM" | cut -c1-64)"; else GOT="$(shasum -a 256 ".tools/dl/micromamba-$MM" | cut -c1-64)"; fi
    [ "$WANT" = "$GOT" ] || { echo "错误：micromamba 校验和不一致，已停止" >&2; exit 1; }
    cp ".tools/dl/micromamba-$MM" .tools/bin/micromamba && chmod +x .tools/bin/micromamba
    (
      export MAMBA_ROOT_PREFIX="$ROOT/.tools/mamba" XDG_CACHE_HOME="$ROOT/.tools/cache" XDG_CONFIG_HOME="$ROOT/.tools/config" \
             XDG_DATA_HOME="$ROOT/.tools/share" CONDA_PKGS_DIRS="$ROOT/.tools/mamba/pkgs" HOME="$ROOT/.tools/home"
      mkdir -p "$HOME"
      .tools/bin/micromamba create -y -q -p "$ROOT/.tools/pg" -c conda-forge --override-channels 'postgresql=18' 'pgvector=0.8.6'
    )
    .tools/pg/bin/postgres --version
  fi
  [ "$(id -u)" = 0 ] && echo "注意：PostgreSQL 拒绝以 root 运行。当前是 root（云端容器常见），stack 起不了真库，请继续用 PGlite 测试。"
fi

if [ "$VERIFY" = 1 ]; then
  say "自检：工程状态系统测试"
  pnpm test:eng
  say "自检：数据库包测试（进程内 PGlite，不需要端口）"
  pnpm --filter @platform/db run test
fi

say "完成。下一步"
cat <<'TXT'
  node tools/eng/cli.mjs recover     看当前工程状态与下一步
  node tools/eng/cli.mjs next        可认领的任务
  pnpm test                          全部包的测试（PGlite）
  pnpm accept                        全量验收门禁（很久，按需）
  pnpm stack                         本机服务栈：PG18 + 商户后台 :3100（需先 --with-pg，且不能是 root / 沙盒）
TXT
