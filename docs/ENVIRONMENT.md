# 本机开发环境（实测）

检测时间：2026-11-25。下面每一条都来自实际命令的输出，不是假设。环境变化后用 `node tools/eng/cli.mjs env snapshot` 重新记录。

## 1. 硬件与系统

| 项目 | 实测值 |
|---|---|
| 机型 / CPU | MacBook Air，Apple M3，8 个逻辑核心（arm64） |
| 内存 | 16 GB |
| 磁盘 | 926 GB，已用 131 GB，可用 771 GB |
| 系统 | macOS 27.2.1（Darwin 27.2.0） |
| 外接卷 | 无（`/Volumes` 下只有系统盘）——没有独立的物理备份盘 |

## 2. 已有的工具

| 工具 | 版本 | 说明 |
|---|---|---|
| Git | 2.54.0（Apple Git） | 没有全局身份；已设仓库级身份 `shao <shao@users.noreply.local>`，可随时改 |
| Node.js | 22.23.2（PATH 上的默认）；nvm 里另有 24.16.0 | 项目用 PATH 上的 22 |
| pnpm | 11.21.0 | 已用 `packageManager` 字段锁定 |
| npm / bun | 10.9.8 / 1.4.0 | 不用作项目包管理器 |
| Python | 系统 3.9.6；`~/.local/bin/python3.11` | 解析服务（Docling / PaddleOCR）需要时再经 micromamba 装独立环境 |
| SQLite / jq / ripgrep | 3.54.0 / 1.7.1 / 15.0.0 | |
| Xcode 命令行工具 | 已装 | |
| 浏览器 | Google Chrome、Safari；Claude Desktop 内置 Browser | |
| **没有** | Homebrew、Docker、OrbStack、Colima、Podman、psql、Redis、uv、gh、Go、Rust、Java 运行时 | 见第 6 节 |

## 3. Claude Desktop Code

| 项目 | 实测值 |
|---|---|
| Claude Desktop | 7.37095.0（`CLAUDE_CODE_ENTRYPOINT=claude-desktop`） |
| 内嵌的 Claude Code 运行时 / Agent SDK | 2.1.331 / 0.3.331 |
| 独立 CLI | 2.1.220 存在于 nvm 目录，**本项目不依赖它** |
| 当前模型 | 2026-11-25：Fable 5.2（`claude-fable-5-2`）；2026-11-28：Opus 5.5（`claude-opus-5-5`）。推理强度原为 `max`（全局设置 `CLAUDE_CODE_EFFORT_LEVEL=max`），2026-11-28 已去掉：新会话的主会话用模型默认强度（Opus 5.5 为 `medium`），子代理按 `.claude/agents/` 的定义分档；自动压缩窗口 786,432 tokens（11-25 实测） |
| 模型映射（B-001） | 2026-11-25：`~/.claude/settings.json` 的 `env` 把 `ANTHROPIC_MODEL`、`ANTHROPIC_DEFAULT_OPUS/SONNET/HAIKU_MODEL`、`CLAUDE_CODE_SUBAGENT_MODEL` 都设成了 `deepseek-flash`，子代理只有 `fable` 档可用。**2026-11-28 核实已解除**：全局、项目、本地设置和进程环境里都没有这五个键，用 `opus` 档位起的子代理实测可用 |
| 权限模式 | 工具侧无法直接读到；本次会话里申请脱离沙盒的命令都通过了审批闸门。唯一被拒的是一条带命令替换的 `rm -rf "$(…)"`——内置安全检查不允许，改成字面路径后通过 |

能力实测：

| 能力 | 状态 | 证据 |
|---|---|---|
| Dynamic Workflows（Workflow 工具） | 可用 | 已运行 `model-probe`、`eng-foundation` |
| Subagents | 可用，但必须显式 `model: 'fable'` | `model-probe` 的结果 |
| Skills | 可用（项目级 `.claude/skills/`） | 见 `.claude/skills/` |
| Hooks | 可用（会话启动 Hook 已观察到插件注入的内容） | 项目级配置见 `.claude/settings.json` |
| 内置 Browser 与 Preview | 可用 | `stack` 服务经 `.claude/launch.json` 启动，状态页已在面板里打开并读回 |
| MCP | Figma 官方服务已连接；另有日历、云盘、Shopify 等与本项目无关的连接器 | 工具清单 |
| Git Worktree | 可用（临时目录实测）；Workflow 的 `isolation: 'worktree'` 未实测 | |
| Claude in Chrome、Computer Use、定时任务 | 工具存在，未实测，暂不依赖 | |
| CLI 专有的 Agent Teams、非交互模式 | 不使用 | |

## 4. Bash 沙盒的边界（实测）

| 行为 | 结果 |
|---|---|
| 写项目目录、`$TMPDIR`（`/tmp/claude-501`） | 允许 |
| 写项目的 `.git/` | 会话开始时仓库还不存在，整个 `.git/` 都被拒绝（`git init` 与头两次提交是逐条申请脱离沙盒做的）；仓库建好、沙盒配置刷新之后，提交、打标签、更新引用都可以在沙盒内做。`.git/config`、`.git/hooks`、`.git/worktrees` 始终受保护，项目目录里嵌套的仓库也一样（所以恢复演练的目标目录放 `$TMPDIR`，不要放项目里） |
| 写 `.claude/skills`、`.claude/hooks`、`.claude/settings*.json`、`.claude/launch.json` | Bash 拒绝；用文件写入工具可以 |
| 写用户主目录（`~/.npm`、`~/.cache`、`~/Library` 等） | 拒绝——所以依赖缓存都改到了项目内的 `.tools/` |
| 监听 TCP 端口、Unix 套接字 | **拒绝**（EPERM） |
| 连接 `127.0.0.1` 上的端口、连接 Unix 套接字 | **拒绝** |
| SysV 共享内存（`shmget`） | **拒绝**——PostgreSQL 连 `initdb` 都跑不了 |
| 查看、发信号给别的命令启动的进程 | 拒绝 |
| `nohup … &` 之类的后台常驻 | 起不来 |
| 访问外网 | 经过滤代理，按命令声明的域名放行；已实测 `registry.npmjs.org`、`conda.anaconda.org`、`github.com` 可达 |
| Preview 通道启动的服务（`.claude/launch.json`） | 在沙盒之外：能监听端口、能跑 PostgreSQL；它的 `TMPDIR` 是系统默认值，不是 `/tmp/claude-501` |

由此得出的做法：

1. **服务一律经 Preview 通道启动**：`stack` 托管 PostgreSQL 18 和各应用，每 5 秒把状态写到 `.eng/runtime/services.json`，沙盒里靠这个文件看状态。
2. **沙盒内的测试不依赖端口**：数据库用进程内的 PGlite，接口测试直接调处理函数。
3. **浏览器端到端**：用内置 Browser 面板对着 Preview 起的服务做。
4. **连真实数据库的命令**（真实库上的测试、迁移状态、数据库导出）：逐条申请脱离沙盒，过审批闸门。普通的 Git 提交在沙盒内做；改 Git 配置、建 worktree 要脱离沙盒。
5. `os.uptime()` 在沙盒里被拒绝（EPERM）：工程状态系统判断“是否重启过”时退而用单调时钟，实测两种算法结果一致。

想减少审批次数：所有者可以在自己的 Claude Code 设置里加 `sandbox.network.allowLocalBinding: true`（立即生效，不用重启），沙盒内就能监听和连接本机端口。这属于安全设置，我不会自己改。它解决不了 `shmget`，所以真实 PostgreSQL 仍然要经 Preview 通道运行。

## 5. 我装了什么（全部在项目目录内，删掉 `.tools/` 即恢复原状）

| 内容 | 来源 | 大小 | 校验 |
|---|---|---|---|
| micromamba 2.10.0（`.tools/bin/micromamba`） | `github.com/mamba-org/micromamba-releases` 官方发布页 | 15.6 MB | SHA-256 与发布页公布的一致：`c547639f…670c4c01` |
| PostgreSQL 18.7 + pgvector 0.8.6（`.tools/pg`） | conda-forge（`conda.anaconda.org`），arm64 原生 | 约 220 MB（含依赖） | 由 micromamba 按包哈希校验 |
| Node 依赖（`node_modules`、`.tools/pnpm-store`） | `registry.npmjs.org` | 见 `pnpm-lock.yaml` | 锁文件带完整性哈希；只装发布满 14 天的版本 |
| GitHub CLI 2.104.0（`.tools/bin/gh`，2026-11-28） | `github.com/cli/cli` 官方发布页，arm64 | 约 50 MB | SHA-256 与发布页的 `gh_2.104.0_checksums.txt` 一致；选发布满 14 天的版本 |

没有做任何系统级安装，没有用过管理员权限，没有改过全局 Git 配置。

### 云端仓库与自动推送（2026-11-28 所有者批准）

| 项目 | 现状 |
|---|---|
| 远端 | `origin` = `git@github.com:zscnyirui-code/saas-waimao-zhanqun.git`（SSH），**私有** |
| 推送凭据 | 仓库专用的可写**部署密钥** `~/.ssh/saas-waimao-zhanqun_deploy`（ed25519，GitHub 上标题 `autopush@shaos-MacBook-Air`），只能访问这一个仓库；和桌面 Claude app、CLI、Gemini 各自登录的是哪个账号无关，也不依赖 `gh` 登录。GitHub 主机公钥固定在 `~/.ssh/known_hosts_github_saas-waimao-zhanqun`（ED25519 指纹 `SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU`，与 `api.github.com/meta` 一致）。只在本仓库 `.git/config` 设了 `core.sshCommand`，全局 Git 与 SSH 配置未改 |
| 重建与撤销 | 重建或换机：`sh tools/dev/setup-deploy-key.sh`（可重复执行）；撤销：仓库 Settings → Deploy keys 删除 `autopush@…`，再删除本机的密钥文件 |
| 管理仓库 | `gh auth login --web`（设备码），账号 `zscnyirui-code`，令牌在 macOS 钥匙串，权限 `repo`、`read:org`、`gist`，只用于建仓、登记部署密钥等管理操作，推送不用它，可以随时 `gh auth logout`。沙盒内读不到钥匙串，`gh` 只能在沙盒外用 |
| 自动推送 | LaunchAgent `local.trade-platform.autopush`（`~/Library/LaunchAgents/local.trade-platform.autopush.plist`），登录后先跑一次，之后每 10 分钟运行 `tools/dev/autopush.sh`：经部署密钥快进推送 `main`、`cp/*` 标签与 `refs/eng/wip/*`，远端分叉时只记日志、不强推 |
| 日志 | `.eng/runtime/autopush.log`（只记推送了什么和失败原因），`.eng/runtime/autopush.stderr.log` |
| 停用 | `launchctl bootout gui/$(id -u)/local.trade-platform.autopush`，再删除上面的 plist |
| 不在云端的 | 未提交的改动、`.tools/`、`.data/`（数据库）、`.backups/`、`.eng/runtime/`；所以 B-003（独立于本机磁盘的备份）只解决了“已提交历史”这一部分 |

## 6. 资源规划

16 GB 内存、8 核、没有容器运行时，据此：

- **不在本机拉起九个自托管开源系统**（Logto、LiteLLM、Lago、Novu、Chatwoot、Trigger.dev、Umami、Langfuse、Hyperswitch）。它们合计需要的内存超过这台机器，而且都要容器。做法见 `docs/ADR/0003`。
- 常驻：PostgreSQL（约 150 MB）+ 服务栈监管进程（约 60 MB）。按需：一次只开一到两个 Next.js 开发服务（每个约 0.8–1.5 GB）。
- Agent 并发：2–3 个工作 Agent；重型任务（构建、端到端）不与多个 Agent 同时跑。
- 磁盘充裕（771 GB），本地备份保留最近 10 份没有压力；但备份与项目在同一块盘上，见 `BLOCKERS.md`。
- `.data/secrets.json`（本机数据库口令、字段加密密钥）不在任何备份里，要由所有者离线另存；丢了的后果与补救见 `docs/SECURITY.md` 第 3 节。

## 7. 云服务器（2026-11-29 实测）

所有者让 GPT 在 Mac 上照 `/mnt/project-files/host/cloud-host-runbook.txt` 执行，下面是它回传的报告。Claude 的云端会话连不上这台机器的 SSH（只能走 HTTPS 代理），所以这里的数字都来自报告，Claude 没有亲自登录核对。

| 项目 | 实测值 |
|---|---|
| 地址 / 系统 | 公网地址不写入仓库文档（部署用仓库变量 `DEPLOY_HOST`），Ubuntu 24.04.5 LTS，x86_64 |
| 资源 | 16 核，31 GB 内存，根分区可用 267 GB |
| 账号 | 项目跑在不带 sudo 的 `agents` 用户下；仓库在 `/home/agents/saas-waimao-zhanqun` |
| 防火墙 | ufw 开启，入站只放行 22/tcp |
| 克隆方式 | `agents` 用户专用的只读部署密钥（Host 别名 `github-saas`）；GitHub ED25519 主机指纹已核对 |
| 工具 | Node v22.23.5，pnpm 11.21.0（corepack），项目内 `.tools/pg` 为 PostgreSQL 18.7 + pgvector 0.8.6（micromamba，校验和通过） |
| 服务栈 | `tools/dev/stack.mjs` 后台运行；PostgreSQL 与管理端在跑，迁移全部应用 |

验证结果（克隆时 HEAD 为 `87baca5`）：

- 真库测试：`@platform/db` 309 通过、1 跳过；`@platform/db-repositories` 24 通过。
- 服务栈演练：`drill-stack.mjs` 与 `--crash` 都退出 0，数据库被强杀后自动拉起，已提交数据还在。
- 全量验收第一次 77/78：`test:launch-readiness` 有 9 个用例超过 5000 ms 超时；单独复跑这一步通过，源码和超时都没改。原因还没查，猜测是首次运行冷启动、又和服务栈同时跑；查清前，这台机器上的全量验收不算稳定通过。
- 第一次 `pnpm install` 因网络超时失败，重试通过。
- **2026-12-02 补齐第 7 步（Docker 与九大自托管系统真实容器拉起验证，`FRZ-07`）**：
  - 已在云主机安装官方 `Docker version 29.10.1` 与 `Docker Compose version v5.8.1`（`agents` 非特权用户未加入 `docker` 组，保持最小权限隔离；所有验证容器仅绑定 `127.0.0.1` 回环接口，`ufw` 入站仍仅放行 `22/tcp`）。
  - 按 `infra/selfhosted/selfhosted-stack.json` 锁定的全部 **9 个官方 `@sha256` 镜像摘要**（`logto`、`litellm`、`lago`、`novu`、`chatwoot`、`trigger_dev`、`umami`、`langfuse`、`hyperswitch`）在云主机全部拉起健康就绪，并通过真实 HTTP API 逐一跑通“创建租户 A 与对照租户 B → 执行租户内业务动作并核验 → 按租户删除 A 并核验返回 `404`/`401` 且对照租户 B 仍返回 `200`”（实测报告见 `infra/selfhosted/verification-report.json`，复跑脚本见 `infra/selfhosted/verify-stack.sh` 与 `tools/accept/drill-selfhosted.mjs`）。验证完成后已停止临时验证容器释放内存（可用内存恢复至 30 GiB，镜像缓存保留）。
- 还没做：手册第 8 步（GitHub Actions 自托管运行器，待需要时配置）。

安全状态（2026-11-29 报告）：root 可用密码登录，22 端口对公网开放，且该 root 密码曾出现在聊天记录里。**应视为已泄露**：请所有者尽快更换 root 与 `agents` 的口令，按手册第 0、2 步改成只允许密钥登录（`PermitRootLogin no`、`PasswordAuthentication no`），并轮换服务器上的数据库口令与其他密钥。服务器地址、账号口令一律不写入仓库（2026-12-02 已从本节删除公网地址；历史提交和 `.eng/events.jsonl` 哈希链里仍有地址，无法改写）。
