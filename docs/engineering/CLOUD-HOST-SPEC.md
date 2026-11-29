# 云主机规格需求（调度器 conductor 与云端工位）

- 用途：常驻运行 [多 AI 调度器](CONDUCTOR-SPEC.md)、3–4 个并行的模型工位、真 PostgreSQL 18；可选承担 B-004 的九个自托管开源系统集成验证，以及 B-003 的异盘备份。
- 状态：所有者 2026-11-29 决定先用 Claude Code 云端容器过渡，次日换云主机。本文列需求，选型与购买由所有者决定（真实花钱，CLAUDE.md 第 7 节）。
- 标【猜测】的是按常见报价和经验估计，下单前请按服务商当前页面核对。

## 1. 硬件

| 项 | 最低 | 推荐 | 依据 |
|---|---|---|---|
| CPU | 4 vCPU | 8 vCPU（独享型优先） | 每个工位跑一次 `pnpm accept`（78 步，含 TypeScript 与 PGlite）会吃满 1–2 核；3 个工位并行 + 调度器 + 数据库 |
| 内存 | 16 GB | 32 GB | 本线程云端容器 15 GB 能跑 1–2 个工位；九个开源系统合计超过 16 GB（B-004） |
| 磁盘 | 100 GB SSD | 200 GB NVMe SSD | 每个工作区约 1–2 GB（含 node_modules 硬链接）、PostgreSQL 数据、Docker 镜像（九个系统约 30–50 GB【猜测】）、日志与证据 |
| 网络 | 公网 IPv4，出站不限 | 带宽 ≥ 1 Gbps，月流量 ≥ 2 TB | 拉依赖、推送分支、模型接口调用 |
| 架构 | x86_64 | x86_64 | 预编译依赖（esbuild、PGlite、Playwright 浏览器）在 x86_64 上最齐 |

## 2. 地区

- **不要选中国大陆和香港的机房**：Claude、OpenAI、Gemini 的接口在这些地区不提供服务【猜测：以各家当前支持地区列表为准】。
- 推荐美国西部（与决策 68 的美国公司一致），或新加坡、东京（离吉隆坡运营时区近、延迟低）。
- DeepSeek 接口在海外机房可直接访问【猜测】。

## 3. 系统与软件

| 项 | 要求 |
|---|---|
| 操作系统 | Ubuntu 24.04 LTS（或 Debian 12），开启自动安全更新 |
| Node.js | ≥ 22.12（`package.json` 的 engines），经 corepack 使用 pnpm 11.21.0（`packageManager`） |
| Git | ≥ 2.40（需要 worktree 与 `--force-with-lease`） |
| 数据库 | PostgreSQL 18 + pgvector，仅监听 127.0.0.1 |
| 容器 | Docker Engine + Compose 插件（FRZ-07 九个开源系统；不跑这一项可以先不装） |
| 浏览器 | Chromium + Playwright 依赖库（浏览器端验收） |
| 模型命令行 | Claude Code（`claude`）、Codex CLI（`codex`）、Gemini CLI（`gemini`）；DeepSeek 复用 Claude Code |
| 进程守护 | systemd：`conductor.service`（崩溃自动重启），可选 `caffeinate` 类工具不需要 |

## 4. 账号与安全

- 建一个专用的非 root 用户 `conductor`，调度器和工位都以它运行；不给 sudo。
  - 第二轮安全复审（2026-11-29）指出：调度器与工位里的模型同一个系统用户时，模型理论上读得到机器人令牌（进程环境、令牌文件），也改得到总控的主工作区，调度器的绊线只能事后发现。上线多工位之前，所有者要在两种做法里选一种：给工位进程单独的系统用户或沙盒（调度器以 `conductor` 运行，工位以 `conductor-agent` 运行，令牌文件只对 `conductor` 可读）；或者云主机上只跑总控、不跑工位，工位都放在各人自己的 Claude Code 云端会话里。
  - 令牌优先用文件给：`CONDUCTOR_GITHUB_TOKEN_FILE=/etc/conductor/github-token`（权限 0600），这样它不出现在进程的初始环境里。
- 只允许 SSH 密钥登录，关闭密码登录与 root 登录；入站只开 22 端口（或改用 Tailscale 一类内网，入站全关）。不对公网开放任何 Web 端口。
- 凭据放 `/etc/conductor/<家族>.env`，属主 `conductor`、权限 0600；不进仓库、不进日志。每个工位进程只注入它自己那一家的凭据（规格第 6 节）。
- GitHub：给调度器一个只限 `zscnyirui-code/saas-waimao-zhanqun` 的写权限（GitHub App 或细粒度令牌，权限 contents + pull requests）。现有部署密钥留给本地 Mac。
- 开服务商的每日快照或备份（保留 7 天），兼作 B-003 的异盘备份位置。

## 5. 出站访问清单

`github.com`、`api.github.com`、`registry.npmjs.org`、`api.anthropic.com`、`claude.ai`（Claude 订阅登录）、`api.openai.com`、`chatgpt.com`（Codex 订阅登录）、`generativelanguage.googleapis.com`、`oauth2.googleapis.com`（Gemini）、`api.deepseek.com`，以及 Ubuntu 软件源。

## 6. 费用【猜测】

8 vCPU / 32 GB / 200 GB 的通用型云主机，常见报价每月约 40–90 美元（独享型、按需计费偏上限，包年或欧洲服务商偏下限）。快照另计，通常每月几美元。

## 7. 开好之后怎么交接

本线程所在的云端容器出站只走代理，能否直接 SSH 到云主机未验证【猜测：多半不行】。所以按下面的方式交接，两种任选：

1. **推荐：在云主机上装 Claude Code 并开 Remote Control**。你用 `conductor` 用户登录一次 `claude`，开启 Remote Control 连到本项目；之后由我在那台机器上装软件、部署调度器与 systemd、跑一次全量验收，并把结果写进 `docs/ENVIRONMENT.md`。
2. 或者你在云主机上克隆仓库，运行我准备的一键安装脚本（阶段 0 之后提供），再把输出贴给我。

凭据都由你自己放进 `/etc/conductor/` 下对应的文件，不要贴进聊天。
