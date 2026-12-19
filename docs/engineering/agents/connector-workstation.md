# 连接器工位：不给终端推送凭据也能提交、开 PR、合并

所有者 2026-12-12 决定：成员的云端工位（如 Dot）终端里没有 GitHub 推送凭据时，**不发令牌**，改用工位已经授权的 GitHub 连接（connector / MCP）提交代码。终端只做本地开发和测试，任何写 GitHub 的动作都经连接完成。

## 流程

1. **同步与核查急停**：`git fetch`/`git pull` 读取公开分支照常用（只读不需要凭据；读不到时用连接读取文件内容），并确认仓库无开放的 `agents:stop` 急停 Issue。
2. **建立并核实 Git-v2 单文件租约**：运行 `node tools/eng/cli.mjs --actor <家族:工位> task claim <ID> --agent <名字>`，在 `refs/heads/eng-claim-v2/<sha256(ID)>` 写入仅含唯一普通文件 `lease.json`（`100644 blob`）的单任务租约（严禁从携带整仓目录树的分支直接 `create_branch` 分叉）。没有 git 推送凭据时按 [ENG-CLAIMS-GIT-V2.md](../ENG-CLAIMS-GIT-V2.md) 的“GitHub 连接器工位”一节经宿主连接写入（`ENG_CLAIMS_GITHUB_BRIDGE` 或 `ENG_CLAIMS_CONNECTOR_MAILBOX`），写完回读引用或运行 `node tools/eng/cli.mjs claims list <ID> --json` 核实当前分支持有有效租约。本地 `task add` / `task claim` 对 `.eng/events.jsonl`、`.eng/state.json` 产生的改动在提交前用 `git checkout -- .eng/events.jsonl .eng/state.json` 还原。
3. **本地开发、只新增分片与测试**：完成业务或文档改动并跑通门禁（`pnpm accept` 或目标包门禁、`collab.mjs verify-tests`、`pnpm gate:secrets`），在工作分支**仅新增**一个 `<= 64 KB` 的 `.eng/inbox/<任务ID>.json` 分片（`schema: 1`，含 `actor` 与 `operations`），本地 `git commit`；**严禁修改或上传 `.eng/events.jsonl`、`.eng/state.json`、`TASKS.md`、`PROGRESS.md`、`HANDOVER.md`、`DEVELOPMENT.html` 这六份全局文件**（以及主线串行渲染的 `BLOCKERS.md`、`docs/TRACEABILITY.md`）。
4. **提交到 GitHub（代替 `git push`）**：
   - 用连接的“建分支”操作，从 `main` 最新提交建 `agent/<工位>-<任务小写>`（或 `agent/<任务小写>`）分支（已存在就跳过）。
   - 列出改动：`git diff --name-status origin/main...HEAD`，确认仅含本任务代码/测试/文档与新增的 `.eng/inbox/<任务ID>.json` 分片，绝不包含上述六份全局文件。
   - 用连接的“提交多个文件”操作（常见名字 `push_files`，没有时逐个用 `create_or_update_file`，删除用 `delete_file`）把这些文件的**当前内容**写进该分支，提交说明照抄本地提交信息。
   - 再用连接读回分支上的这些文件，和本地逐个比对；对不上就重写，不要开 PR。
5. **直开正式 PR 即转下一项**：用连接向 `main` 直接开**正式 PR（Ready for review）**，标题含 `[<任务ID>]`，开完后无需轮询等待 CI，即可直接切回 `main` 认领下一项。**草稿 PR（或贴 `agents:hold`）仅限任务受阻熔断（配 `.eng/inbox/<ID>-blocked.json`）或确需暂缓合并时使用**。
6. **受保护改动末次提交后贴标签与双绿自动合并**：改了受保护路径或确无任务编号时，必须在**末次提交完成后**用连接给当前 `head` 提交贴 `agents:manual`（对仓库有写权限的账号贴的都算，[AGENTS-ON-GITHUB.md](../AGENTS-ON-GITHUB.md) 3.17/3.19；之后若再追加提交标签即失效，须摘掉重贴；锁定测试与已有锁定清单贴标亦不放行）。同一 `head.sha` 上 `agents-policy` 与 `agents-ci` 双绿且无开放 `agents:stop` Issue 时，由 `.github/workflows/agents-automerge.yml` 自动按精确 `sha` 合并并立即串行执行 `inbox-rollup` 回放分片台账，无需工位手动合并。

## 禁止

- 不在终端、环境变量、仓库或日志里放 GitHub 令牌；不运行 `gh auth login`、`gh auth setup-git`。
- 不 force push，不直接写 `main`，不改仓库设置。
- 不经连接改锁定的测试和已有的锁定清单（策略检查也会拦）。

## 给所有者

不需要配置任何东西，只要工位账号是本仓库协作者（写权限），并且它的 GitHub 连接授权了本仓库。

## 单项登记的服务端入口（#321）

仅在 #321 已合入 `main`、Actions 上出现 `agents-intake-register` 后使用。连接器
不用把既有台账整份传出去，也不需要在本机或 Dot 工位申请推送凭据。

1. 核实最新 `main` SHA、目标任务未登记，并按同仓开放 PR 排重。以仓库所有者
   的已授权 GitHub 连接，在已合并的 #321 下发一条**单行**评论；示例里的编号和
   SHA 是占位值，不要直接发送：

   ```text
   /eng-register {"id":"<TASK-ID>","title":"<任务标题>","kind":"fix","base":"<main 的 SHA>"}
   ```

   `kind` 限 `fix`、`feature`、`infra`、`ops`；`priority` 可省略（默认
   `P2`），`deps` 可省略。一次只登记一项；只接受仓库所有者的新评论、
   当前 main SHA 和非 XR 编号，不接受旧评论重跑、整份台账、额外字段或脚本。
2. 查看这次 `agents-intake-register` 的结果。成功回执包含任务、工作分支、
   提交和基线。工作流仅从可信 `main` 调用 `task add` 和 `verify`，核对恰好追加
   一个事件、历史与旧任务不变，只能创建 `agent/dot5-register-<任务小写>`，
   无法直写 `main`、从待审分支运行代码、覆盖已有分支或代领任务。没有
   成功回执时不要开 PR；若基线在写入前后移动，核对远端并从新基线处理，
   不强推，不重复导入历史。
3. 核对回读仍是同一提交、同一基线和两份 CLI 生成的台账后，由已授权
   GitHub 连接开普通 PR 到 `main`（这个工作流不代开 PR）。标题以
   `[任务编号]` 开头，按规程自贴 `agents:manual`。只在同一提交的
   `agents-policy`、`agents-ci` 都通过且没有停机令时合并，并回读主线。
   登记不是领取，测试服是否实际部署以仓库既有部署作业回执为准；
   此入口不手动触发部署、初始化或重跑。

入口不可读、校验失败、基线不符、分支已存在或停机时不回退到旧路径。
若评论触发后失去回执，先查准确分支和提交，不盲目重发。

## 分片台账 `.eng/inbox/` 与事件驱动自动合并要点（ENG-22）

连接器工位与所有并发云端工位均**禁止在 PR 中上传或修改 `.eng/events.jsonl`、`.eng/state.json`、`TASKS.md`、`PROGRESS.md`、`HANDOVER.md`、`DEVELOPMENT.html` 这六份全局文件**，也**不必轮询等待 CI 后手动合并**：

1. **只新增 `<= 64 KB` 分片 JSON**：在工作分支的 PR 中仅新增 `.eng/inbox/<任务编号>.json`（`schema: 1`，含 `actor` 与 `operations`，普通交付使用 `task_add`、`task_note`、`blocker_add`、`changelog`，参见 [AGENTS-ON-GITHUB.md](../AGENTS-ON-GITHUB.md) §3.20–3.21），与业务代码和新增锁定测试一起提交即可。
2. **正式 PR 即转下一项，草稿限阻塞或暂缓**：先核实本分支的 Git-v2 单文件 `lease.json` 租约有效，再直开标题含 `[<任务ID>]` 的正式 PR（若改受保护路径，必须在**末次提交完成后**按 3.17/3.19 自贴 `agents:manual`），随后立即切回 `main` 认领下一项；仅当任务受阻熔断或需人工暂缓合并时才保留草稿或贴 `agents:hold`。
3. **同一 SHA 双绿自动合并与串行归并**：同一 `head.sha` 上来自 `main` 工作流的 `agents-policy` 与 `agents-ci` 均通过且无急停时，`.github/workflows/agents-automerge.yml` 自动按精确 `sha` 合并 PR 并立即运行 `inbox-rollup`，把 `.eng/inbox/*.json` 串行回放进主线台账、重渲染全局状态视图并执行 `eng verify`。
