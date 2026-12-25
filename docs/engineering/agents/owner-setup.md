# 所有者在 GitHub 上要做的设置（多模型流水线，ENG-15）

都在网页上点，不需要命令行。没做完之前流水线是关着的（仓库变量 `AGENTS_ENABLED` 不为 `1`）；
只有 PR 策略检查 `agents-policy` 和 CI `agents-ci` 不受这个开关控制，始终把关。为什么这样设：见 [AGENTS-ON-GITHUB.md](../AGENTS-ON-GITHUB.md) 第 4 节。
命令版（给帮你在 Mac 上执行的 AI 助手）在项目文件 `host/pipeline-setup-runbook.txt`，以本文为准。

**先决条件：GitHub Pro。** 本仓库是个人账号的私有仓库。私有仓库的环境、环境密钥、环境变量、“只许 main 用”的限制和规则集，
GitHub 免费套餐都没有（[环境](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)、
[规则集](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets)）。
没有它们，开 PR 的机器人就能直推 main、密钥也挡不住别的分支，所以免费套餐下不要打开流水线。仓库也不要改成公开。

## 一、两个机器人身份（不要合成一个）

| 身份 | 给谁用 | 权限 | 放进规则集放行名单？ |
|---|---|---|---|
| 开 PR 的机器人账号，令牌叫 `AGENTS_BOT_TOKEN` | Codex 工位开 PR；成员的 Claude 定时任务在 claude.ai 上连的也是这个账号 | 一个专用的 GitHub 账号，加为本仓库协作者（Write）。用经典令牌（Tokens (classic)），只勾 `repo`，**不勾 `workflow`**（没有它就推不了改 workflow 文件的提交）；有效期 90 天，到期前换。个人账号仓库的协作者用不了细粒度令牌。机器人账号不加到别的仓库 | **不放** |
| 写回身份：一个 GitHub App（App ID 放环境变量 `AGENTS_WRITEBACK_APP_ID`，私钥放环境密钥 `AGENTS_WRITEBACK_APP_KEY`） | 只给“合并后写回 .eng 推 main”这一步；workflow 每次现换一小时有效的令牌 | 只给 Repository permissions → Contents 读写；**不给 Workflows**；只装在本仓库 | **放**（GitHub 文档明确支持把 App 放进放行名单；个人仓库能不能放单个机器人用户没写清，所以写回用 App） |

建写回 App：头像菜单 → Settings → Developer settings → GitHub Apps → New GitHub App；Homepage URL 填本仓库地址，Webhook 取消 Active，
Repository permissions 只把 Contents 设为 Read and write，Where can this GitHub App be installed 选 Only on this account；建好后记下 App ID，
Generate a private key 下载 .pem，再 Install App → Only select repositories → 本仓库。.pem 放进环境密钥后从电脑上删掉。

开 PR 的机器人是大家共用的，它的令牌也可能被成员的定时任务（模型）用到，所以不能只靠“它不会合并”：
规则集要求每个 PR 至少 1 个批准，PR 的作者不能批准自己的 PR；但机器人能批准**别人**开的 PR。试点期 CODEOWNERS 第一行曾是
`* @zscnyirui-code`（每个 PR 都要你批准）。2026-12-03 起（ENG-19）去掉了这一行：CODEOWNERS 只留受保护路径（流水线与策略检查代码、代理规则与安全配置、部署与环境），
其余 PR 由 `agents-policy`（领取记录）加 `agents-ci` 把关后自动合并。如果打开规则集，“至少 1 个批准”要去掉，否则自动合并会被它卡住。

## 二、按顺序做

| 顺序 | 在哪 | 做什么 |
|---|---|---|
| 1 | Pull requests | 审过本线程的 PR，先给它贴 `agents:manual` 标签（`claude/` 分支或改了 `.eng/` 的人工 PR 都要你本人贴，否则策略检查不让过），再合并进 main。按 Issue 事件和定时触发的 workflow，GitHub 只认默认分支上的文件 |
| 2 | Settings → Actions → General | Workflow permissions 选 “Read repository contents and packages permissions”（默认只读）；**不要**勾 “Allow GitHub Actions to create and approve pull requests” |
| 3 | Settings → Environments → New environment | 建 `agents`；Deployment branches 选 “Selected branches”，只加 `main`。下面的密钥都加在这个环境里，不加在仓库级 Secrets 里 |
| 4 | 环境 `agents` → Secrets 与 Variables | Secrets 加 `AGENTS_BOT_TOKEN`、`AGENTS_WRITEBACK_APP_KEY`（App 私钥 .pem 的全文）和 `OPENAI_API_KEY`（Codex 按量计费：在 OpenAI 平台给它单独建一个 Project，设每月预算和提醒）；Variables 加 `AGENTS_WRITEBACK_APP_ID`，可选 `AGENTS_CODEX_MODEL`（不设就用 codex-action 的默认模型） |
| 5 | Settings → Rules → Rulesets | 按第三节建 |
| 6 | Issues → Labels | 建 `agents`、`agents:manual`、`agents:hold`、`agents:stop`、`role:test/implement/review`、`family:claude/codex/gemini/deepseek`、`tier:strong/build/light`、`prio:P0`–`P3`、`lane:codex`。GitHub 建 Issue 时只要有一个标签不存在就整个拒掉；流水线贴之前会自己补建，提前建好更稳 |
| 7 | Settings → Secrets and variables → Actions → Variables | 试点时加 `AGENTS_ENABLED=1`。要停时加 `AGENTS_STOP=1`：它挡住新的分派和写回，但已经在跑的 Codex 任务不会自己停，要在 Actions 页面把正在跑的 agents-work 一起取消；同时开一个带 `agents:stop` 标签的 Issue（成员的定时任务看到它就不干活） |
| 8 | Settings → Collaborators | 每来一个成员，把他的 GitHub 账号加为协作者（写权限）就行，成员照 [claude-auto-routine.md](claude-auto-routine.md) 建定时任务（ENG-19 领取即授权，不用再改名单）。`.github/agents/workers.json` 只剩两个用处：`owners` 和 `labelers` 是贴 `agents:manual` 算数的登录名（会话用所有者身份时已在 `owners` 里；统一机器人账号要自己贴就把它的登录名加进 `labelers`）；`workers` 只给旧的 Issue 分派流水线（Codex 工位）用 |
| 9 | 可选：Settings → Actions → Runners | 把云主机注册成自托管运行器，再把 workflow 的 `runs-on` 改成它，省 Actions 分钟 |

## 三、规则集

**分支规则集，目标 `main`**
- Enforcement：Active。Bypass list：写回 App（Always）；Repository admin 角色（For pull requests only，给你合并自己的 PR 用：你不能批准自己的 PR）。
- Restrict deletions、Block force pushes：打开。
- Require a pull request before merging：打开。
  - Required approvals：1。
  - Require review from Code Owners：打开（改 `tools/`、`.github/` 里工作流以外的文件、`.eng/`、依赖清单、测试与构建配置的 PR 要你批）。
  - Dismiss stale pull request approvals when new commits are pushed、Require approval of the most recent reviewable push：打开。
- Require status checks to pass：打开，加 `agents-policy` 和 `agents-ci`，来源都选 GitHub Actions。
- 谁能合并：试点期每个 PR 都要你批准（CODEOWNERS 第一行），批准后你点合并；跑顺之后可以给流水线的 PR 开自动合并（仍要你批准）。

**标签规则集（可选，建议）**：目标 `cp/*`，Restrict creations、updates、deletions；放行名单只放 Repository admin 和 Deploy keys（都选 Always：Mac 上的自动推送用部署密钥推检查点标签），免得检查点标签被伪造。

**推送规则集**：个人账号用不了（GitHub 只给 Team 及以上的组织）。“在分支里改 workflow 冒充检查”靠三处挡：开 PR 的机器人令牌没有 `workflow` 权限；
`agents-policy` 用 `pull_request_target` 跑 main 上的版本（分支里改不了它），流水线的 PR 只要动了 `.github/` 就不通过；CODEOWNERS 让改 `.github/` 的 PR 必须你批，`.github/workflows/` 除外（所有者 2026-12-24 起不再要本人批准，必需检查照旧）。

## 四、还要你决定或核实的

- **本地会话的流程**：规则集打开后，本地 Claude Code 会话不能再直推 main，要走 PR；它们照 CLAUDE.md 第 4 节在自己的分支里记 `.eng`，你用管理员身份合并。
  这和流水线的写回会同时追加 `.eng/events.jsonl`，可能冲突，冲突时写回会失败并报红，需要人工看。试点期间先观察，必要时改成本地会话也只走流水线。
- 你 Mac 上每 10 分钟自动推 main 的 LaunchAgent（`tools/dev/autopush.sh`）会被规则集拒绝。建议改成只推 `cp/*` 与 `refs/eng/wip/*`，main 只拉不推。
- 成员在 claude.ai 上连接 GitHub 用的授权有没有 Workflows 权限没有核实；如果有，成员的定时任务能推改 workflow 的提交。个人账号没有推送规则集，这时靠 `agents-policy`（动了 `.github/` 就不通过）和 CODEOWNERS（要你批）挡在合并前。
- Gemini：官方的 `run-gemini-cli` 把密钥放在模型能读到的环境变量里，它的沙盒和免确认设置还没核实，所以默认名单里没有 gemini。核实后再在名单里加 `{ "name": "gemini", "kind": "action", "families": ["gemini"] }` 和环境密钥 `GEMINI_API_KEY`，同样在模型平台上设预算上限和提醒。
- 试点要核实：`openai/codex-action` 的 `permission-profile` 输入名；托管运行器上 verify 作业能不能去掉 sudo。跑通后把 Action 版本钉到提交哈希。
  `pull_request_target` 的检查挂在 PR 的 head 提交上：已在 PR #3、#4 上实测确认。写回这一整圈（批准合并 → agents-writeback 用 App 令牌推 main → Issue 关闭）还没真跑过，第一个机器人 PR 合并时照命令版的 B9 核对。

## 五、出问题时

- **工位没做完**（agents-work 任何一个作业失败或被取消）：流水线自动给那个 Issue 贴 `agents:hold`、摘掉 `lane:<工位>` 并留言附上运行链接，不会反复派、反复花钱。看过原因后摘掉 `agents:hold`，下一轮分派会重新派。
- **写回失败**：agents-writeback 报红，失败的 PR 记在 `.eng/github-writeback.json`，其余的照常写回；要人工看。
- **急停**：见第二节第 7 步。恢复时删掉 `AGENTS_STOP`、关掉急停 Issue，把想重做的 Issue 上的 `agents:hold` 摘掉。
