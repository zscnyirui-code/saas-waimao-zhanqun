# 所有者在 GitHub 上要做的设置（多模型流水线，ENG-15）

都在网页上点，不需要命令行。没做完之前流水线是关着的（仓库变量 `AGENTS_ENABLED` 不为 `1`）；
只有 PR 策略检查 `agents-policy` 和 CI `agents-ci` 不受这个开关控制，始终把关。为什么这样设：见 [AGENTS-ON-GITHUB.md](../AGENTS-ON-GITHUB.md) 第 4 节。

## 一、两个机器人身份（不要合成一个）

| 身份 | 给谁用 | 权限 | 放进规则集放行名单？ |
|---|---|---|---|
| 开 PR 的机器人账号，令牌叫 `AGENTS_BOT_TOKEN` | Codex 工位开 PR；成员的 Claude 定时任务在 claude.ai 上连的也是这个账号 | 一个专用的 GitHub 账号，加为本仓库协作者（Write）。令牌优先用细粒度令牌（本仓库 Contents、Pull requests、Issues 读写）；个人仓库的协作者如果在细粒度令牌里选不到本仓库，就用经典令牌，只勾 `repo`。**不给 Workflows** | **不放** |
| 写回身份：一个 GitHub App（App ID 放环境变量 `AGENTS_WRITEBACK_APP_ID`，私钥放环境密钥 `AGENTS_WRITEBACK_APP_KEY`） | 只给“合并后写回 .eng 推 main”这一步；workflow 每次现换一小时有效的令牌 | 只给 Repository permissions → Contents 读写；**不给 Workflows**；只装在本仓库 | **放**（GitHub 文档明确支持把 App 放进放行名单；个人仓库能不能放单个机器人用户没写清，所以写回用 App） |

建写回 App：头像菜单 → Settings → Developer settings → GitHub Apps → New GitHub App；Homepage URL 填本仓库地址，Webhook 取消 Active，
Repository permissions 只把 Contents 设为 Read and write，Where can this GitHub App be installed 选 Only on this account；建好后记下 App ID，
Generate a private key 下载 .pem，再 Install App → Only select repositories → 本仓库。.pem 放进环境密钥后从电脑上删掉。

开 PR 的机器人是大家共用的，它的令牌也可能被成员的定时任务（模型）用到，所以不能只靠“它不会合并”：
规则集要求每个 PR 至少 1 个批准，PR 的作者不能批准自己的 PR；但机器人能批准**别人**开的 PR。所以试点期 CODEOWNERS 第一行是
`* @zscnyirui-code`：每个 PR 都要你批准（最近一次推送之后的批准）才能合并，这就是你的“最终验收”。跑顺之后再考虑去掉。

## 二、按顺序做

| 顺序 | 在哪 | 做什么 |
|---|---|---|
| 1 | Pull requests | 审过本线程的 PR，先给它贴 `agents:manual` 标签（`claude/` 分支或改了 `.eng/` 的人工 PR 都要你本人贴，否则策略检查不让过），再合并进 main。按 Issue 事件和定时触发的 workflow，GitHub 只认默认分支上的文件 |
| 2 | Settings → Actions → General | Workflow permissions 选 “Read repository contents and packages permissions”（默认只读）；**不要**勾 “Allow GitHub Actions to create and approve pull requests” |
| 3 | Settings → Environments → New environment | 建 `agents`；Deployment branches 选 “Selected branches”，只加 `main`。下面的密钥都加在这个环境里，不加在仓库级 Secrets 里 |
| 4 | 环境 `agents` → Secrets 与 Variables | Secrets 加 `AGENTS_BOT_TOKEN`、`AGENTS_WRITEBACK_APP_KEY`（App 私钥 .pem 的全文）和 `OPENAI_API_KEY`（Codex 按量计费，先在 OpenAI 平台设每日花费上限）；Variables 加 `AGENTS_WRITEBACK_APP_ID` |
| 5 | Settings → Rules → Rulesets | 按第三节建 |
| 6 | Issues → Labels | 建 `agents:manual`、`agents:hold`、`agents:stop`（其余标签流水线自己会贴） |
| 7 | Settings → Secrets and variables → Actions → Variables | 试点时加 `AGENTS_ENABLED=1`；要停时加 `AGENTS_STOP=1`，同时开一个带 `agents:stop` 标签的 Issue（成员的定时任务看到它就不干活） |
| 8 | `.github/agents/workers.json` | 每来一个成员加一行；成员照 [claude-routine.md](claude-routine.md) 建定时任务。`owners` 里是能认领人工 PR（贴 `agents:manual` 算数）的登录名 |
| 9 | 可选：Settings → Actions → Runners | 把云主机注册成自托管运行器，再把 workflow 的 `runs-on` 改成它，省 Actions 分钟 |

## 三、规则集

**分支规则集，目标 `main`**
- Enforcement：Active。Bypass list：写回 App（Always）；Repository admin 角色（For pull requests only，给你合并自己的 PR 用：你不能批准自己的 PR）。
- Restrict deletions、Block force pushes：打开。
- Require a pull request before merging：打开。
  - Required approvals：1。
  - Require review from Code Owners：打开（改 `.github/`、`tools/`、`.eng/`、依赖清单、测试与构建配置的 PR 要你批）。
  - Dismiss stale pull request approvals when new commits are pushed、Require approval of the most recent reviewable push：打开。
- Require status checks to pass：打开，加 `agents-policy` 和 `agents-ci`，来源都选 GitHub Actions。
- 谁能合并：试点期每个 PR 都要你批准（CODEOWNERS 第一行），批准后你点合并；跑顺之后可以给流水线的 PR 开自动合并（仍要你批准）。

**标签规则集（可选，建议）**：目标 `cp/*`，只允许你和写回身份创建、移动、删除，免得检查点标签被伪造。

**推送规则集（如果你的套餐有）**：限制改 `.github/workflows/**` 的推送只允许你本人，挡住“在分支里加一个同名 workflow 冒充检查”。

## 四、还要你决定或核实的

- **本地会话的流程**：规则集打开后，本地 Claude Code 会话不能再直推 main，要走 PR；它们照 CLAUDE.md 第 4 节在自己的分支里记 `.eng`，你用管理员身份合并。
  这和流水线的写回会同时追加 `.eng/events.jsonl`，可能冲突，冲突时写回会失败并报红，需要人工看。试点期间先观察，必要时改成本地会话也只走流水线。
- 你 Mac 上每 10 分钟自动推 main 的 LaunchAgent（`tools/dev/autopush.sh`）会被规则集拒绝。建议改成只推 `cp/*` 与 `refs/eng/wip/*`，main 只拉不推。
- 成员在 claude.ai 上连接 GitHub 用的授权有没有 Workflows 权限没有核实；如果有，成员的定时任务能改 workflow 文件，请按上面的推送规则集挡住。
- Gemini：官方的 `run-gemini-cli` 把密钥放在模型能读到的环境变量里，它的沙盒和免确认设置还没核实，所以默认名单里没有 gemini。核实后再在名单里加 `{ "name": "gemini", "kind": "action", "families": ["gemini"] }` 和环境密钥 `GEMINI_API_KEY`，同样设每日上限。
- 试点要核实：`openai/codex-action` 的 `permission-profile` 输入名；托管运行器上 verify 作业能不能去掉 sudo；`pull_request_target` 的检查是不是挂在 PR 的 head 提交上（挂错了写回会一直不通过，不会放行）。跑通后把 Action 版本钉到提交哈希。
