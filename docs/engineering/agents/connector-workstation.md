# 连接器工位：不给终端推送凭据也能提交、开 PR、合并

所有者 2026-12-12 决定：成员的云端工位（如 Dot）终端里没有 GitHub 推送凭据时，**不发令牌**，改用工位已经授权的 GitHub 连接（connector / MCP）提交代码。终端只做本地开发和测试，任何写 GitHub 的动作都经连接完成。

## 流程

1. **同步**：`git fetch`/`git pull` 读取公开分支照常用（只读不需要凭据；读不到时用连接读取文件内容）。
2. **登记与领取**：`node tools/eng/cli.mjs task add …`、`task claim <ID> --agent <名字>`。领取写 `eng-claim-v2/` 引用，没有 git 推送凭据时按 [ENG-CLAIMS-GIT-V2.md](../ENG-CLAIMS-GIT-V2.md) 的“GitHub 连接器工位”一节，让宿主经连接写入（`ENG_CLAIMS_GITHUB_BRIDGE` 或 `ENG_CLAIMS_CONNECTOR_MAILBOX`）。
3. **本地开发与测试**：照常提交到本地分支（`git commit`），跑 `pnpm accept` 或任务相关的门禁。
4. **提交到 GitHub（代替 `git push`）**：
   - 用连接的“建分支”操作，从 `main` 最新提交建 `agent/<任务小写>` 分支（已存在就跳过）。
   - 列出改动：`git diff --name-status origin/main...HEAD`。
   - 用连接的“提交多个文件”操作（常见名字 `push_files`，没有时逐个用 `create_or_update_file`，删除用 `delete_file`）把这些文件的**当前内容**写进该分支，提交说明照抄本地提交信息。`.eng/events.jsonl`、`.eng/state.json` 也要一起提交（登记的任务要进台账）。
   - 再用连接读回分支上的这些文件，和本地逐个比对；对不上就重写，不要开 PR。
5. **开 PR**：用连接开 PR 到 `main`，标题写 `[<任务ID>]`，草稿即可。
6. **标签与合并**：改了受保护路径或没有任务编号时，用连接给 PR 贴 `agents:manual`（对仓库有写权限的账号贴的都算，[AGENTS-ON-GITHUB.md](../AGENTS-ON-GITHUB.md) 3.19）。`agents-policy` 与 `agents-ci` 全绿、没有开着的 `agents:stop` Issue 时，用连接按检查过的 head 提交合并。之后再提交文件就要摘掉标签重贴。

## 禁止

- 不在终端、环境变量、仓库或日志里放 GitHub 令牌；不运行 `gh auth login`、`gh auth setup-git`。
- 不 force push，不直接写 `main`，不改仓库设置。
- 不经连接改锁定的测试和已有的锁定清单（策略检查也会拦）。

## 给所有者

不需要配置任何东西，只要工位账号是本仓库协作者（写权限），并且它的 GitHub 连接授权了本仓库。
