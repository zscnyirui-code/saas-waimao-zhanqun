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

## 推荐路径：分片台账 `.eng/inbox/` 与事件驱动自动合并（ENG-22）

合入 `ENG-22` 后，连接器工位与所有并发云端工位均**不必再通过连接器整份上传 `.eng/events.jsonl`（2.3MB）、`.eng/state.json`（1.4MB）或 `DEVELOPMENT.html`**，也**不必轮询等待 13 分钟 CI 后再手动合并**：

1. **只新增 1–2 KB 分片 JSON**：在工作分支的 PR 中新增 `.eng/inbox/<任务编号>.json`（`schema: 1`，含 `actor` 与 `operations`，支持 `task_add`、`task_note`、`task_set`、`blocker_add`、`changelog`），与业务代码和锁定测试一起提交即可。
2. **开正式 PR 即脱手**：标题写 `[<任务ID>]`（若改受保护路径，最后推完提交后按 3.17/3.19 自贴 `agents:manual`），确认非草稿后即可**直接切回 `main` 领取下一个任务**。
3. **自动合并与自动归并**：同一 `head.sha` 上 `agents-policy` 与 `agents-ci` 双绿后，`.github/workflows/agents-automerge.yml` 会自动按精确 `sha` 合并 PR 并立即运行 `inbox-rollup`，把 `.eng/inbox/*.json` 串行回放进主线台账、渲染状态视图并核验通过；若需人工把关暂缓合并，保持草稿或贴 `agents:hold` 即可。

