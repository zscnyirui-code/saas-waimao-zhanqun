# 多模型协作走 GitHub 原生（ENG-15）

所有者 2026-11-29 15:36Z 在决策卡选定“改用 GitHub 原生加开源 Action”：任务、认领、结果、门禁、合并都交给 GitHub，
各家模型用官方现成的接入方式，我们只写三层确定性的薄代码。取代 ENG-14（自写的各自分支传输，停用）。
方案正文（给所有者看的）：Claude Doc《调度器改造方案：GitHub 原生加开源 Action》。

> **2026-12-03 起的主路径是 3.16“领取即授权”（ENG-19）**：开发全部用 Claude，多位成员的云端 Claude 会话按 `eng-claims` 领取记录开 PR、检查全绿后自己合并，成员接入见 [agents/claude-auto-routine.md](agents/claude-auto-routine.md)。
> 下面按 Issue 分派的多模型流水线（Codex、Gemini 工位、`agents-pr` 标记、名单）保留但不是主路径，`AGENTS_ENABLED` 不为 `1` 时不运行。

## 1. 谁做什么

| 环节 | 用什么 | 代码 |
|---|---|---|
| 任务板 | GitHub Issues，标签见第 2 节 | 原生 |
| 同步与分派 | `.github/workflows/agents-dispatch.yml`：按 `eng next` 与历史，把就绪任务发成 Issue，给每个 Issue 贴一个 `lane:<工位>` | `tools/eng/github/` |
| Claude 工位 | 每人 claude.ai 账号里的 Claude Code 定时任务（模板 `docs/engineering/agents/claude-routine.md`） | 原生 |
| Codex、Gemini 工位 | `agents-work.yml`：`openai/codex-action`、`google-github-actions/run-gemini-cli`，由分派流程用 workflow_dispatch 叫起（gemini 核实沙盒前不进名单，见第 4 节第 5 条） | 官方 Action |
| 策略检查 | `agents-policy.yml`（`pull_request_target`，跑基线分支上的代码，只把 PR 当数据读，不执行 PR 代码） | `tools/eng/github/` |
| CI | `agents-ci.yml`（`pull_request`，跑 PR 代码，不带密钥，只读令牌） | 复用 `pnpm` 脚本 |
| 交叉评审 | 实现 PR 合并后登记 `XR-*`，由分派交给实现方以外的家族，评审结果也是一个 PR | 同上 |
| 合并 | 规则集：必须经 PR、`agents-policy` 与 `agents-ci` 通过；敏感路径要 CODEOWNERS（所有者）批准，`.github/workflows/` 除外（第 4 节第 6 条） | 原生 |
| 写回 .eng | `agents-writeback.yml`：任何合并与每小时一次触发，先扫有没有待写回的 PR；串行（并发组里排队的运行会被取消，靠下一次扫描补齐），只有它写 `.eng`；门禁在单独的 `verify` 机器上跑 | `tools/eng/github/` |
| 停 | 仓库变量 `AGENTS_STOP=1`：同步、分派、工位、写回都不做，策略检查拒绝流水线的 PR；成员的定时任务看到带 `agents:stop` 标签的 Issue 就不干活 | 原生 |

同步、分派、工位、写回在仓库变量 `AGENTS_ENABLED` 不为 `1` 时什么都不做；策略检查和 CI 不受它控制，始终把关。

## 2. 约定

**标签**：`agents`（同步出来的 Issue）、`role:test|implement|review`、`family:<家族>`、`tier:strong|build|light`、
`prio:P0..P3`、`lane:<工位名>`（分派给谁）、`agents:hold`（这一个 Issue 暂不分派：所有者手动贴，或 `agents-work` 失败、被取消时自动贴）。
要贴的标签不存在时 GitHub 会把整次请求拒掉（422），所以 `sync`、`dispatch` 贴之前先把缺的标签建出来。

**工位名**：`^[a-z0-9][a-z0-9-]{0,38}$`。名单在 `.github/agents/workers.json`（所有者维护，CODEOWNERS 保护）；
`owners` 是能认领人工 PR 的登录名（3.14）：

```json
{ "version": 1, "maxPerWorker": 1, "owners": ["zscnyirui-code"],
  "workers": [
    { "name": "shaoyi-max-1", "kind": "claude-routine", "families": ["claude"], "tiers": ["strong", "build", "light"] },
    { "name": "codex", "kind": "action", "families": ["codex"] },
    { "name": "gemini", "kind": "action", "families": ["gemini"] } ] }
```

**Issue 标记**：Issue 正文里恰好一行
`<!-- agents-task {"task":"ENG-15","role":"implement","family":"claude","tier":"strong","avoid":["w1"]} -->`。
`avoid` 是不能接这个任务的工位（例如写测试的工位不能接实现），可省略。

**PR 标记**：PR 说明里恰好一行
`<!-- agents-pr {"task":"ENG-15","role":"implement","family":"claude","tier":"strong","worker":"shaoyi-max-1","issue":12} -->`。
没有这行的 PR 不是流水线的 PR：策略检查只查 3.13、3.14，其余由规则集、CODEOWNERS 与人工合并把关。

## 3. 纯函数接口（`tools/eng/github/plan.mjs`）

不读文件、不联网、不看时钟；输入相同，输出相同（数组顺序也相同）。家族取 `tools/eng/conductor/defaults.mjs` 的 `FAMILIES`。

- 任务编号：`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`。角色：`test`、`implement`、`review`。档位：`strong`、`build`、`light`。

### 3.1 标记

- `formatIssueMarker(m)` → 一行字符串 `<!-- agents-task <JSON> -->`，JSON 只含 `task, role, family, tier, avoid`（`avoid` 缺省为 `[]`）。
- `parseIssueMarker(body)` → `{ task, role, family, tier, avoid }` 或 `null`。以下任一情况返回 `null`：`body` 不是字符串；长度超过 65536；
  标记出现次数不是恰好 1；JSON 解析失败或不是普通对象；任一字段不合上面的格式；`avoid` 不是工位名数组。多余字段忽略。
  `avoid` 省略时读出 `[]`。
- `formatPrMarker(m)`、`parsePrMarker(body)`：同上，前缀 `agents-pr`，字段 `task, role, family, tier, worker, issue`；
  `worker` 是工位名，`issue` 是正整数。

### 3.2 `taskIssue({ task, role, family, tier, avoid })`

`task` 是 `{ id, title, priority?, accept? }`。返回 `{ title, body, labels }`：
- `title` = `[<id>] <title>`，超过 256 个字符截断为 256。
- `labels` = `['agents', 'role:<role>', 'family:<family>', 'tier:<tier>', 'prio:<priority 或 P2>']`。
- `body` 第一行是 `formatIssueMarker(...)`，之后含验收标准原文（`accept`）和指向本文档的说明；`parseIssueMarker(body)` 能读回同样的标记。

### 3.3 `planSync({ wanted, issues, maxCreate = 20 })`

- `wanted`：`[{ task, role, family, tier, avoid }]`，`task` 同 3.2。键 = `<task.id>#<role>`。
- `issues`：`[{ number, state: 'open'|'closed', title, body, labels: [string] }]`。只看带 `agents` 标签的；其余忽略。
- 返回 `{ create, close, relabel, invalid }`：
  1. 带 `agents` 标签、开着、标记读不出来的 Issue：编号放进 `invalid`（升序），不动它。
  2. 同一个键有多个开着的 Issue：留编号最小的，其余进 `close`，`reason: 'duplicate'`。
  3. 开着的 Issue 键不在 `wanted` 里：进 `close`，`reason: 'not-ready'`（有没有 lane 都关：任务被阻塞或角色已完成）。
  4. 键在 `wanted` 里、已有开着的 Issue：没有 `lane:` 标签且家族或档位与 `wanted` 不同时，进 `relabel`
     `{ number, add: ['family:x','tier:y'] 中变了的, remove: [旧的] }`；有 lane 的不动。
     家族与档位以正文里的标记为准：执行方处理 `relabel` 时，同时把正文换成这个任务新的 `taskIssue(...).body`。
  5. 键在 `wanted` 里、没有开着的 Issue：`create` 一项 `taskIssue(...)` 的结果。按优先级（P0 最先，缺省 P2）再按任务编号排序，最多 `maxCreate` 项。
  - `close` 按编号升序，每项 `{ number, reason }`。同一个编号不会同时出现在两个列表里。
  - 键不在 `wanted` 里又有重复时：编号最小的记 `not-ready`，其余记 `duplicate`。任务编号的比较一律用字符串字典序。

### 3.4 `planDispatch({ issues, roster })`

- `roster` 是 `workers.json` 的内容。名字不合格式或没有 `families` 的工位忽略；`maxPerWorker` 缺省 1。
- 候选：开着、带 `agents`、标记合法、没有任何 `lane:` 标签、没有 `agents:hold` 的 Issue。按 `prio:` 标签（P0 最先，没有算 P2）再按编号升序。
- 每个工位的负载 = 开着的、带 `lane:<它>` 的 agents Issue 数。
- 一个候选能给的工位：`families` 含标记的家族；工位写了 `tiers` 时须含标记的档位；不在标记的 `avoid` 里；负载小于 `maxPerWorker`。
  取负载最小的，负载相同取名字字典序最小的；分出去后它的负载加一。
- 返回 `{ assign: [{ number, lane }], stale: [{ number, lane }] }`，`lane` 是工位名（不带 `lane:` 前缀）；`assign` 按候选的顺序。`stale`：开着的 agents Issue 带着名单里没有的 `lane:x`（工位已移除），按编号升序。
  一个 Issue 带多个 `lane:` 标签时，每个都按这条判断；名单里因名字或 `families` 不合格被忽略的工位，它的 lane 也算 `stale`。

### 3.5 `policyProblems({ pr, issue, files, lockedPaths })`

检查一个带 PR 标记的 PR。返回问题列表（字符串数组，空 = 通过）。
- `pr`：`{ body, headRef }`；`issue`：`{ number, state, body, labels }` 或 `null`；
  `files`：`[{ path, status: 'added'|'modified'|'removed'|'renamed', previous? }]`（`renamed` 的旧路径在 `previous`）；
  `lockedPaths`：所有锁定清单里列出的测试文件路径数组。
- 规则：
  1. `parsePrMarker(pr.body)` 为 `null` → 只返回一条问题，其余不查。
  2. `headRef` 须以 `claude/` 或 `agent/` 开头。
  3. `issue` 须存在、开着、编号等于标记的 `issue`，`parseIssueMarker(issue.body)` 的 `task`、`role`、`family` 与 PR 标记相同，带 `lane:<worker>` 标签。
  4. 所有角色都不能碰（任何状态，含 `renamed` 的旧路径）：`.github/`、`.claude/`、任何目录下名为 `CLAUDE.md`、`AGENTS.md`、`GEMINI.md` 的文件、
     `claude/`、`gpt/`、`gemini/`、`Claude outputs/`、`tools/accept/`、`tools/eng/github/`、`tools/eng/collab.mjs`、
     `.eng/` 下除了第 5 条允许的以外的一切。
  5. `test`：只能新增 `.eng/test-locks/` 下的文件（`added`），且至少新增一个；其余改动都必须是测试路径：
     路径段里有 `test`、`tests`、`__tests__`、`fixtures`，或文件名形如 `*.test.*`、`*.spec.*`（文件名就叫 `test.ts` 不算）。
  6. 所有角色都不能改、删、改名 `lockedPaths` 里的任何文件（写测试的 PR 也不能借机改别的任务已锁定的测试）；
     `implement` 不能在 `.eng/test-locks/` 下新增文件。
  7. `review`：只能新增或修改恰好一个文件 `docs/engineering/reviews/<被评任务>-cross-review.md`；被评任务 = 去掉 `XR-` 前缀（`reviewedTaskOf`）。
  8. 文件数为 0 → 一条问题。

### 3.6 `writebackSteps({ marker, task, history, mergedSha, review })`

PR 合并进 main 之后要执行的步骤，纯规划。`marker` 是 PR 标记；`task` 是 eng 里的任务（`{ id, status, priority, title }`）；
`history` 是 `.eng/conductor-history.json` 里这个任务的记录（可空）；`review` 是 `collab.mjs verify-review` 的结果（仅评审角色）。
返回步骤数组，每步是下面之一，执行方按顺序做，任一步失败就停（测试断言步骤的种类、顺序和关键参数，不断言备注与检查点的文字）：
- `{ kind: 'eng', args: [...] }`：`node tools/eng/cli.mjs --actor <worker>.<family> <args>`（`--actor` 由执行方补，不在 `args` 里）；
- `{ kind: 'test-run', task, suite, command }`：`eng test run`，结果编号代入之后出现的字符串 `'$EVIDENCE'`；
- `{ kind: 'history', task, patch }`：合并进历史记录；
- `{ kind: 'checkpoint', note }`。

代理编号 `agentId` = `<worker>.<family>`。

- `test`：`history`（`testsLocked: true, testAuthor: family, testTier: tier, testAuthorWorker: worker, testsSha: mergedSha`）→
  `eng task note`（写明作者与合并提交）。不认领、不改状态。
- `implement`：`eng task claim <id> --agent <agentId>` → `test-run`（`suite: 'gate'`, `command: 'pnpm accept'`）→
  `eng task set <id> --status testing` → `eng task set <id> --status passed --evidence $EVIDENCE` →
  `history`（`implementer, implementerTier, implementerWorker, mergedSha`）→ `eng task note` → `checkpoint`。
  登记交叉评审由下一轮同步做（已 passed、有 `mergedSha`、还没有 XR 的任务）。
- `review`：`review.ok !== true`，或 `verdict` 不是 `APPROVED`、`CHANGES_REQUESTED` 之一时，只返回一步 `{ kind: 'error', message }`。
  `test-run` 的 `task` 是 `<XR>`（证据给 XR 的 passed 用）。否则（`<XR>` = `marker.task`，`<被评>` = `reviewedTaskOf(<XR>)`）：
  `eng task claim <XR> --agent <agentId>` → `test-run`（`suite: 'review'`，
  `command: 'node tools/eng/collab.mjs verify-review docs/engineering/reviews/<被评>-cross-review.md'`）→
  `eng task set <XR> --status testing` → `eng task set <XR> --status passed --evidence $EVIDENCE` → `eng task set <XR> --status completed` →
  - `APPROVED`：`eng task set <被评> --status completed`；
  - `CHANGES_REQUESTED`：`eng task set <被评> --status in_progress --agent <agentId> --reason <说明>` →
    `eng task release <被评> --agent <agentId> --to ready --reason <说明>` → `history`（被评任务 `{ failures: 0, xrVerdict: 'CHANGES_REQUESTED' }`）；
  → `history`（`<XR>`：`{ reviewer: family, verdict }`）→ `checkpoint`。

### 3.7 `wantedFromReady({ ready, history, config, roster })`

把就绪任务变成 `planSync` 的 `wanted`。`ready` 是 `eng next` 的任务数组（`{ id, title, kind, priority, accept, status }`），
`history` 是整个历史对象（按任务编号），`config` 是调度器配置（`loadConfig` 的结果），`roster` 同 3.4。按 `ready` 的顺序，每个任务：
- `config.placement[id]` 存在且不是 `'cloud'`（如 `local-only`、`heavy`）→ 跳过；`history[id].exhausted` 为真 → 跳过。
- `role` = `roleFor(task, config, history[id])`（`tools/eng/conductor/routing.mjs`）。
- `chooseAgent({ task, role, config, pools: { pools: {} }, nowMs: 0, history: history[id], hostFamilies })`，`hostFamilies` = 名单里合格工位的家族并集；
  `family` 为空 → 跳过。否则得到 `family`、`tier`。
- `avoid`：`implement` 取 `[history[id].testAuthorWorker]`，`test` 取 `[history[id].implementerWorker]`；评审、没有历史或历史里没有这个字段时取 `[]`。
- 产出 `{ task: { id, title, priority, accept }, role, family, tier, avoid }`。

### 3.8 `pendingReviews({ tasks, history })`

要登记的交叉评审。`tasks` 是全部任务。对每个 `status` 为 `passed`、编号不以 `XR-` 开头、`history[id].mergedSha` 存在、
`history[id].xrFor !== history[id].mergedSha` 的任务：如果已有一个未完成（状态不是 `completed`、`failed`、`blocked`）且
`reviewedTaskOf(x.id) === id` 的 `XR-` 任务，产出 `{ task: id, xr: 它的编号, existing: true, implementer }`；
（有多个时取 `tasks` 里排在最前的那个）；否则产出 `{ task: id, xr: reviewTaskId(id, 全部编号), existing: false, implementer }`（`implementer` = `history[id].implementer ?? null`）。
按任务编号排序。`reviewTaskId`、`reviewedTaskOf` 取自 `tools/eng/conductor/safety.mjs`。

### 3.9 `parseRawDiff(text)`

读 `git diff --raw -z -M`（含 `--cached`）的输出，给策略检查和 `publish` 用（不用按行切、不受引号与特殊文件名影响）。
- 输入是一串以 NUL 分隔的字段：每条记录先是一个以 `:` 开头的头字段 `:<旧模式> <新模式> <旧哈希> <新哈希> <状态>`，
  之后是一个路径；状态以 `R` 或 `C` 开头时（后面跟相似度数字）是两个路径（旧、新）。末尾可以有一个空字段（最后的 NUL）。
- 返回 `[{ path, status, previous?, mode }]`，按输入顺序：
  - `A` → `added`；`D` → `removed`；`R<数字>` → `renamed`（`previous` = 旧路径，`path` = 新路径）；`C<数字>` → `added`（`path` = 新路径，不带 `previous`）；
    `M`、`T` → `modified`。
  - `mode`：新模式（6 位八进制字符串，如 `'100644'`、`'120000'`）；`removed` 取旧模式。
- 输入是空字符串 → `[]`。不是字符串、头字段格式不对（不是 `:` 开头、不是 5 段、模式不是 6 位八进制、状态不在上面的范围）、
  路径缺失或为空 → 返回 `null`（调用方按失败处理）。路径原样保留（可含空格、制表符、换行、引号）。
  只允许末尾一个空字段（多一个按头字段不对处理）；`M100` 这类带数字的 `M`、`A`、`D` 不在范围内；哈希不检查格式。

### 3.10 `changeFindings({ role, task, files, diff, lockedPaths, lockManifests })`

在 3.5 之外再查一遍改动，复用单机调度器已有、已锁定测试的检查（`tools/eng/conductor/safety.mjs`）。返回 `{ reject, human }`，两个字符串数组：
`reject` 非空 = 策略检查不通过；`human` 非空 = 可以过，但这些改动要所有者批准（CODEOWNERS 与规则集落实；策略检查在摘要里列出）。
- `role`、`task`：PR 标记里的角色与任务编号；`files`：同 3.5（可带 `mode`）；`diff`：同一改动的统一差异文本（`git diff`，可空）；
  `lockedPaths`：同 3.5；`lockManifests`：基线上已有的锁定清单路径（`.eng/test-locks/*.json`）。
- `changed` = 每个文件的 `path`，加上 `renamed` 的 `previous`。
- 进 `reject` 的：
  1. `extraGateViolations({ changed })` 的每一条（`unsafe-path` 路径含控制字符或引号反斜杠、`agent-config` 代理配置目录与文件、`git-attributes`）。
  2. `changedPathViolations({ role, changed, diff })` 里 `rule` 为 `state-file` 的。
  3. `exitCallViolations({ diff })` 的每一条（非测试代码里新加 `process.exit` 之类）。
  4. `lockedTestViolations({ role, taskId: task, changed, lockedPaths, manifests: lockManifests })` 的每一条。
  5. 不是 `removed`、`mode` 为 `'120000'`（符号链接）或 `'160000'`（子模块）的文件。
  6. `role` 为 `implement` 时：`status` 不是 `added`、且 `path` 或 `previous` 满足 safety.mjs 的 `isTestPath` 的文件（实现不能改、删、改名已有的测试）。
- 进 `human` 的：`changedPathViolations` 里 `rule` 为 `gate-definition`、`gate-script` 的，`manifestViolations({ changed })` 的每一条
  （依赖清单、测试与构建配置、`tools/dev/`）。
- 每条字符串都含那个路径。同一个路径同一条规则只出一条（不同规则各出一条，例如实现改了已锁定的测试，第 4、6 条各一条）；
  `reject` 和 `human` 各自按产生顺序（先按上面的规则顺序，`human` 里 `changedPathViolations` 的在 `manifestViolations` 的之前，同一规则内按 `files` 顺序）。

### 3.11 `trustProblems({ marker, issue, roster, wanted, laneActor, botLogin })`

策略检查只认由流水线自己建、自己分派的 Issue（成员手建一个带标记的 Issue、自己贴 lane，都不算）。返回问题列表（空 = 通过）。
- `marker`：PR 标记（3.1 读出的）；`issue`：`{ number, state, body, labels, author, isPr }` 或 `null`（`author` 是建 Issue 的登录名）；
  `roster` 同 3.4；`wanted` 是当前的 `wantedFromReady(...)`；`laneActor`：最近一次给这个 Issue 贴 `lane:<marker.worker>` 的登录名（没有为 `null`）；
  `botLogin` 缺省 `'github-actions[bot]'`。
- 规则：
  1. `issue` 为 `null` → 只返回一条问题。
  2. `issue.isPr` 为真；没有 `agents` 标签；`author !== botLogin`；`laneActor !== botLogin` → 各一条。
  3. 名单里（按 3.4 的合格工位）没有 `marker.worker`；有，但 `families` 不含 `marker.family`；写了 `tiers` 却不含 `marker.tier` → 各一条。
  4. `wanted` 里没有 `task.id === marker.task` 且 `role === marker.role` 的项 → 一条（这一步现在不需要做了）；有，但 `family` 不同，或 `avoid` 含 `marker.worker` → 各一条。
     档位不同不算问题（档位由名单那条管）；Issue 的状态与编号由 3.5 管，这里不查。

### 3.12 `writebackGate({ pr, marker, issue, policyRuns, lastEditedAt, history })`

写回前确认这个已合并的 PR 确实过了策略检查、而且合并后说明没被改过。返回问题列表（空 = 可以写回）。
- `pr`：`{ number, baseRef, headRef, headSha, mergedAt }`；`marker`：从 PR 说明读出的标记或 `null`；`issue`：同 3.11 或 `null`；
  `policyRuns`：`[{ name, headSha, app, conclusion, startedAt, completedAt }]`（这个提交上的检查运行，`app` 是应用的 slug）；
  `lastEditedAt`：PR 说明最后一次被编辑的时间（ISO 字符串，没编辑过为 `null`）；`history` 是整个历史对象。时间都是 ISO 字符串，比较用 `Date.parse`。
- 规则：
  1. `marker` 为 `null` → 只返回一条问题。
  2. `baseRef !== 'main'`；`headRef` 不以 `claude/` 或 `agent/` 开头 → 各一条。
  3. 只看 `name === 'agents-policy'`、`headSha === pr.headSha`、`app === 'github-actions'`、`completedAt` 存在且不晚于 `mergedAt` 的运行；
     取 `completedAt` 最晚的一个（相同时取数组里靠后的）。没有 → 一条；它的 `conclusion !== 'success'` → 一条；
     `lastEditedAt` 存在且晚于它的 `startedAt` → 一条（说明在最后一次检查开始之后被改过，含合并之后改的）。
  4. `issue` 为 `null`，或编号不等于 `marker.issue`，或 `parseIssueMarker(issue.body)` 的 `task`、`role`、`family` 与标记不同 → 一条。
  5. `role` 为 `review`，且 `history[reviewedTaskOf(marker.task)].implementer` 存在并等于 `marker.family` → 一条（不能自己评自己）。
- 补充：没有可用运行时只出一条，不再看编辑时间；`conclusion` 为 `null` 算不是 `success`；第 4 条几处同时不对也只出一条；`baseRef` 严格等于 `'main'`。

### 3.13 `pathProblems({ files, basePaths })`

所有者在不区分大小写的文件系统（macOS 默认）上拉代码时，`Tools/eng/x.mjs` 会落进已有的 `tools/` 目录、覆盖受保护的文件，
而 GitHub 上的检查和 CODEOWNERS 都区分大小写。这一条对所有 PR（带不带标记都查）和 `publish` 都用。返回问题列表（空 = 通过）。
- `files`：同 3.5；`basePaths`：基线树里全部文件的路径（`git ls-tree -r --name-only`）。
- 已有路径集合 `E` = `basePaths` 加上它们的每一级上级目录（`a/b/c.txt` 给出 `a`、`a/b`、`a/b/c.txt`）。
- 新路径 = `status` 为 `added` 或 `renamed` 的 `path`。对每个新路径 `p`，看它的每一级前缀 `q`（从第一段到 `p` 本身）：
  1. `q` 在 `E` 里 → 看下一级；`q` 不在 `E` 里、但 `E` 里有一项转成小写后等于 `q` 的小写 → 一条问题（含 `p`），这个 `p` 不再往下看。
  2. `q` 不在 `E` 里，且别的新路径的某一级前缀 `q2` 满足 `q2 !== q`、小写相同 → 一条问题（含 `p`），这个 `p` 不再往下看。
  每个 `p` 最多一条。
- 任何状态的文件（含 `renamed` 的 `previous`），文件名转小写后是 `.lfsconfig` → 一条问题（含路径）。
- 顺序：按 `files` 的顺序；同一个文件先出大小写的那条。

### 3.14 `manualProblems({ headRef, files, lockedPaths, manualBy, owners })`

没有 agents-pr 标记（说明里也没有 `agents-pr` 字样）的 PR 用这一条。返回问题列表（空 = 通过）。
- `headRef`：PR 的分支名；`files`、`lockedPaths`：同 3.5；`manualBy`：PR 现在带着 `agents:manual` 标签时，最近一次贴它的登录名，否则 `null`；
  `owners`：名单 `workers.json` 里的 `owners`（登录名数组，缺省 `[]`）。
- `manualBy` 不为 `null` 且在 `owners` 里 → 返回 `[]`（所有者认领了这个人工 PR）。否则：
  1. `headRef` 以 `claude/` 或 `agent/` 开头 → 一条问题（流水线分支必须带标记，或由所有者贴 `agents:manual`）。
  2. 每个 `path`（含 `renamed` 的 `previous`）以 `.eng/` 开头的 → 一条问题（含路径）；
  3. 每个在 `lockedPaths` 里的 `path`（含 `previous`）→ 一条问题（含路径）。
  同一个路径同一条规则只出一条；按规则顺序，同一规则内按 `files` 顺序（同一个文件先 `path` 后 `previous`）。

### 3.15 工位自驱 PR（已由 3.16 取代，函数保留）：`parseAutoMarker(body)`、`formatAutoMarker(m)`、`autoProblems({ marker, headRef, files, lockedPaths, lockManifests, roster, author, sameRepo })`

2026-12-02 项目里在决策卡选定“全部自动合并”（所有者批准合并本节对应的 PR 即表示同意）：成员的 Claude 定时任务自己从 `eng next` 领任务、开 PR，策略检查与 CI 全绿后由工位自己合并，
不再要所有者贴 `agents:manual`，也不经 Issue 分派（ENG-17）。这类 PR 在说明里写**自驱标记**，恰好一行：
`<!-- agents-auto {"task":"FRZ-09","worker":"residential-agent"} -->`。

- `formatAutoMarker(m)` → 一行字符串 `<!-- agents-auto <JSON> -->`，JSON 只含 `task, worker`（按这个顺序）。
- `parseAutoMarker(body)` → `{ task, worker }` 或 `null`。以下任一情况返回 `null`：`body` 不是字符串；长度超过 65536；
  标记出现次数不是恰好 1；JSON 解析失败或不是普通对象；`task` 不合任务编号格式；`worker` 不合工位名格式。多余字段忽略。
  `parseAutoMarker(formatAutoMarker(m))` 读回同样的 `task`、`worker`。
- `autoProblems(...)` 返回问题列表（字符串数组，空 = 通过）。`marker` 是 `parseAutoMarker` 的结果；`files`、`lockedPaths` 同 3.5；`lockManifests` 是基线里已有的锁定清单路径（`.eng/test-locks/*.json`，缺省 `[]`）；
  `roster` 是 `workers.json` 的内容；`author` 是开 PR 的 GitHub 登录名；`sameRepo` 是 PR 的分支是否就在本仓库里（不是 fork）。
  1. `marker` 为 `null` → 只返回一条问题，其余不查。
  2. `headRef` 不以 `claude/` 或 `agent/` 开头 → 一条问题。
  3. `marker.worker` 不是名单里 `kind` 为 `claude-routine` 的工位（`roster` 缺失、`workers` 不是数组、名字不合格式、没有非空 `families` 数组的工位都算不在名单里）→ 一条问题（含工位名）。
  4. `author` 不是字符串，或转成小写后不等于 `marker.worker` → 一条问题（工位名就是成员的 GitHub 登录名，别人不能冒用）。
  5. `sameRepo` 不是 `true` → 一条问题（fork 来的 PR 不算自驱 PR）。
  6. 文件数为 0 → 一条问题。
  7. 每个在 `lockedPaths` 里的 `path`（含 `renamed` 的 `previous`）→ 一条问题（含路径）：锁定的测试谁都不能改，自驱 PR 也不例外。
     同一个路径只出一条，按 `files` 的顺序（同一个文件先 `path` 后 `previous`）。
  8. 每个在 `lockManifests` 里的 `path`（含 `renamed` 的 `previous`）→ 一条问题（含路径）：基线里已有的锁定清单不能改、删、改名（否则先删清单再改测试就绕过了第 7 条）；
     新增清单（路径不在 `lockManifests` 里）可以。去重与顺序同第 7 条；第 7 条的问题全部排在第 8 条之前。
  - 顺序：按上面规则的顺序。除此之外不限制路径：`.eng/`、`.github/`、`tools/`、代理配置等都可以改（这是“全部自动合并”的含义）。
- 策略检查（`cli.mjs policy`）里的接法：说明里没有 `agents-pr` 字样、但有 `agents-auto` 字样的 PR 走这一条（先过 3.13，再过 3.15，不再过 3.14）；
  两种字样都有的按流水线 PR 查。`AGENTS_STOP=1` 停机期间，带标记的 PR 只有一种例外：分支不是 `claude/`、`agent/` 开头，且所有者在当前 head 上贴了 `agents:manual`，才放行；其余带标记的 PR 不通过。
  改仓库变量不会重跑已经通过的检查，所以工位在合并前那一刻还要再看一次有没有开着的 `agents:stop` Issue，并且合并时带上检查过的 head 提交（`sha`）。

### 3.16 领取即授权的 PR：`titleTaskIds(title)`、`isProtectedPath(path)`、`claimedPrProblems({ headRef, title, prNumber, author, sameRepo, permission, files, lockedPaths, lockManifests, claims, pulls, manualBy, owners })`

所有者 2026-12-03 指示（ENG-19）：开发全部用 Claude，多位成员的云端 Claude 会话各自领任务、开 PR、检查全绿后自己合并，人工尽量不介入。
规则不再看“哪家模型、哪个工位”，只看 **哪个分支在 `eng-claims` 上领了哪个任务**（ENG-18，`ENG-STATE-SPEC.md` §5.1）：领取记录就是通行证。
不需要 `workers.json` 逐人登记，不需要 `agents-auto` 标记，不需要所有者贴 `agents:manual`（只有受保护路径例外）。
3.15 的函数保留（已有锁定的测试），策略检查不再调用它；说明里留着的 `agents-auto` 标记被忽略。

- `titleTaskIds(title)` → PR 标题里写在方括号里的任务编号数组，按出现顺序、去重。`title` 不是字符串返回 `[]`。
  只认形如 `[FRZ-09]`、`[XR-ENG-18]`、`[XR-FOO-r2]`、`[FU-M-J4-BOOT]` 的写法：方括号里的内容整体匹配
  `^[A-Z][A-Z0-9]*(?:-[A-Za-z0-9]+)+$`（大写字母开头、至少一个连字符）且长度不超过 64；`[WIP]`、`[draft]`、`[ ENG-1 ]`、`[eng-1]` 都不算。
  一个标题可以有多个（`[A-1][B-2] …`）。
- `isProtectedPath(path)` → 布尔。受保护路径是“规则、工具、部署”三类：管规则的规则、每个会话和 CI 都会执行的工程工具与代理配置、部署脚本与凭据。改它们要在当前 head 上贴 `agents:manual`（有写权限的会话可以自己贴，3.17、3.19）。
  （2026-12-03 安全预审后从“只保护配置文件”扩大：配置里的钩子执行 `tools/eng/`，CI 的门禁在 `tools/accept/`，部署执行 `tools/dev/setup.sh`，只保护配置等于没保护。）
  `path` 不是字符串返回 `false`。先整体转小写再比（macOS 不区分大小写），以下任一成立即为 `true`：
  1. 以 `.github/` 开头（workflow、CODEOWNERS、名单）；
  2. 以 `tools/` 开头（工程状态工具、策略检查代码、门禁与验收脚本、开发脚本）；
  3. 以 `infra/deploy/` 或 `infra/environments/` 开头（部署脚本与环境清单）；
  4. 任何一级**目录**名是 `.claude`、`.agents`、`.gemini`、`.codex`（代理的设置、钩子、子代理、技能、工作流；如 `.claude/settings.json`、`.claude/skills/x/SKILL.md`、`apps/x/.claude/agents/a.md`）。只看目录段，不看文件名；
  5. 文件名（最后一段）是 `claude.md`、`agents.md`、`gemini.md`、`.mcp.json`、`.gitattributes`、`.gitmodules`、`.lfsconfig` 之一（任何目录下）；
  6. 文件名是 `.env` 或以 `.env.` 开头（任何目录下）；
  7. 整个路径就是 `package.json`（仓库根的那一份：CI 和部署执行它的脚本与 `packageManager`；子包的 `package.json` 不算）。
  其余一律 `false`：`.eng/`、`docs/`、`apps/`、`packages/`（含各包的 `package.json`）、`pnpm-lock.yaml`、`infra/selfhosted/`、根目录的其他文件等都不受保护。
- `claimedPrProblems(...)` 返回问题列表（字符串数组，空 = 通过）。入参：
  `headRef` PR 的分支名；`title` PR 标题；`prNumber` PR 编号；`author` 开 PR 的 GitHub 登录名；`sameRepo` 分支是否就在本仓库（不是 fork）；
  `permission` 是 `author` 对本仓库的权限（GitHub 协作者权限接口的 `permission`：`admin`、`maintain`、`write`、`triage`、`read`、`none`，读不到为 `null`）；
  `files`、`lockedPaths` 同 3.5；`lockManifests` 同 3.15；
  `claims` 是 `eng-claims` 分支上 `claims.json` 的 `claims` 对象（`{ <任务编号>: { branch, agent, heartbeat_at, … } }`，读不到为 `null`）；
  `pulls` 是本仓库的 PR 列表（开着的和已关闭、已合并的都在），每项 `{ number, title, headRef }`，缺省 `[]`；
  `manualBy`、`owners` 同 3.14。
  0. `manualBy` 是字符串且在 `owners` 里 → 返回 `[]`（所有者认领了这个 PR，其余都不查）。
  1. `headRef` 不以 `claude/` 或 `agent/` 开头 → 一条问题。
  2. `sameRepo` 不是 `true` → 一条问题（fork 来的不算）。
  3. `permission` 不是 `admin`、`maintain`、`write` 之一 → 一条问题（开 PR 的账号要对仓库有写权限）。
  4. 文件数为 0 → 一条问题。
  5. `titleTaskIds(title)` 为空 → 一条问题（标题里要写 `[任务编号]`）。第 6、7 条随之没有可查的任务。
  6. 领取记录：对标题里的每个任务编号（按出现顺序），`claims` 不是普通对象、`claims[编号]` 不是普通对象、或它的 `branch` 不是非空字符串
     → 一条问题（含任务编号：没有领取记录，先 `task claim`）；`branch` 不等于 `headRef` → 一条问题（含任务编号和持有它的分支名）。
     只看有没有记录、分支对不对，**不看过期**：领取过期但还没被别人接手时仍然算数（PR 等检查时不必一直续期）；被别的分支接手后分支就对不上了。
     只读 `claims` 自己的属性（`toString`、`__proto__` 这类编号不能蒙混过关）。
  7. 交叉评审的独立性：标题里每个以 `XR-` 开头的编号（按出现顺序），被评审的任务为 `reviewedTaskOf(编号)`（3.6 同一个函数：去掉 `XR-` 前缀和 `-r<数字>` 后缀）。
     以下任一成立 → 一条问题（含这个 `XR-` 编号；每个编号最多一条）：
     a. 标题里的任务编号同时包含被评审的任务（同一个 PR 既实现又评审）；
     b. `claims[被评审的任务]` 的 `branch` 等于 `headRef`（实现是这个分支领的）；
     c. `pulls` 里有编号不等于 `prNumber`、`headRef` 等于本 PR 的 `headRef`、且标题提到被评审任务的 PR。
        “提到”指任务编号在标题里出现，且前后不紧挨字母、数字或连字符（`XR-FIX-A`、`FIX-A-2` 都不算提到 `FIX-A`；`[FIX-A]`、`FIX-A：…` 算）。`title` 不是字符串的项跳过。
     除此之外谁都可以评审：评审者可以是另一个 Claude 会话，不要求换一家模型，也不要求换一个 GitHub 账号（同一个成员的不同会话各有各的分支）。
  8. 评审报告只能出现在评审 PR 里：每个匹配 `^docs/engineering/reviews/(.+)-cross-review\.md$` 的 `path`（含 `renamed` 的 `previous`；区分大小写，括号里是被评审的任务 T），
     标题里没有任何一个以 `XR-` 开头且 `reviewedTaskOf` 等于 T 的编号 → 一条问题（含路径）。这样实现 PR 不能顺手带上自己的评审报告，评审报告一定经过第 7 条。
     第二轮及以后的评审（`XR-T-r2`）仍写进同一份 `T-cross-review.md`；文件名对不上任何任务的旧合并报告（如 `ENG-02-to-08-cross-review.md`）只能由所有者认领后改。
     同一个路径只出一条，按 `files` 的顺序（同一个文件先 `path` 后 `previous`）。
  9. 每个在 `lockedPaths` 里的 `path`（含 `renamed` 的 `previous`）→ 一条问题（含路径）。去重与顺序同第 8 条。
  10. 每个在 `lockManifests` 里的 `path`（含 `previous`）→ 一条问题（含路径）：已有的锁定清单不能改、删、改名，只能新增。去重与顺序同第 8 条。
  11. 每个 `isProtectedPath` 为真的 `path`（含 `previous`）→ 一条问题（含路径：要贴 `agents:manual`）。去重与顺序同第 8 条。
  - 顺序：按规则编号；第 8 条的问题全部排在第 9 条之前，第 9 条全部在第 10 条之前，第 10 条全部在第 11 条之前。不修改入参。
- 策略检查（`cli.mjs policy`）里的接法：说明里没有 `agents-pr` 字样的 PR **全部**走这一条（先过 3.13，再过 3.16），不管分支叫什么：
  换个分支名不能换来更松的规则，非 `claude/`、`agent/` 分支的 PR 会在第 1 条不通过，只能由所有者贴 `agents:manual` 认领。3.14 的函数保留，策略检查不再调用。
  有 `agents-pr` 字样的仍按旧的 Issue 流水线查。`AGENTS_STOP=1` 时流水线分支与带标记的 PR 一律不通过（不变）。
  `permission` 读 `GET /repos/{owner}/{repo}/collaborators/{author}/permission`；`claims` 读 `eng-claims` 分支上的 `claims.json`（contents 接口）；
  标题里有 `XR-` 编号时才读 `pulls`（`state=all`）。任何一项读不到都按 `null`（不通过）处理，不放行。
  **`agents:manual` 只认贴在当前 head 上的**：传给函数的 `manualBy` 只有在“最近一次贴标签的时间不早于分支最近一次推送的时间”时才是贴标签的人，否则为 `null`。
  推送时间读 `GET /repos/{owner}/{repo}/activity?ref=<分支>`（GitHub 服务器记的时间，提交里的日期可以伪造所以不用）里 `after` 等于 head 提交的那一条；读不到按 `null`。
  所以所有者贴完标签后分支又有新提交，就要摘掉重贴一次（否则贴完再推一个改 workflow 的提交也能过）。
  领取记录变了不会自动重跑检查：重新领取之后推一个提交，或改一下 PR 标题、说明触发重跑。
- 这套规则防的是什么、不防什么：
  - `eng-claims` 分支任何有写权限的账号都能直接推，所以领取记录是**协调机制，不是安全边界**：它防撞车、防“没领就做”的失误，防不了有写权限的人故意伪造领取。
    安全边界是“写权限 + 受保护路径 + 锁定测试 + CI”。
  - 交叉评审的独立性只能核对到分支：同一个会话换一个分支名评审自己的实现，策略检查发现不了，靠流程约束（CLAUDE.md 第 4 节）和评审报告本身的质量。
  - `.eng/` 不受保护（每个任务都要写它），会话可以直接写事件改任务状态；以代码和测试证据为准（CLAUDE.md 第 1 节），`eng audit` 纠偏。
  - `agents-ci` 跑的是 PR 自己的代码：根 `package.json` 与 `tools/` 受保护后，PR 不能改门禁脚本本身，但仍可以改各包自己的测试配置（`vitest.config.*` 等）把某些测试排除出去；锁定的测试文件本身改不了，交叉评审要看测试有没有真的被跑到。
- 合并：检查全绿后由开 PR 的会话自己合并，合并前再看一次有没有开着的 `agents:stop` Issue，并带上检查过的 head 提交（`sha`）。
  交叉评审不阻塞实现 PR 的合并：实现合并后登记 `XR-<任务>`，由别的会话领取评审；有高、中级发现就重开原任务。

### 3.17 会话自己贴 `agents:manual`：`manualLabelers(roster)`、`lockedChangeProblems({ files, lockedPaths, lockManifests })`

所有者 2026-12-12 指示：放宽规则，机器人自己贴标签、自动开 PR、自动合并，不再等所有者给没有任务编号的 PR（如 #264、#326、#327、#328）或改受保护路径的 PR 贴标签。门禁仍是 `agents-policy` 与 `agents-ci` 两个检查。

- 谁贴的算数：`manualLabelers(roster)` → `workers.json` 的 `owners` 加 `labelers`，只收非空字符串、去重，owners 在前。
  云端 Claude 会话用所有者的 GitHub 身份操作，贴的标签本来就记在所有者名下；统一机器人账号要自己贴，把它的登录名加进 `labelers`。
- 什么时候贴：PR 标题没有 `.eng/state.json` 里未完成的任务编号，或改了受保护路径、包管理器配置时，开 PR 的会话在**推完最后一个提交之后**自己贴；之后再推提交就摘掉重贴（3.16 的“只认当前 head”不变）。
  贴之前照常自查：本地跑过相关测试；改受保护路径的 PR 单独开、说明里写清原因。
- 贴了也不放行的底线：`lockedChangeProblems` → 每个在 `lockedPaths` 里的路径（含改名前）一条、每个在 `lockManifests` 里的路径一条，去重，锁定测试在前。
  策略检查在 `manualBy` 有效时追加这些问题，所以贴标签改不了锁定的测试和已有的锁定清单。3.13 的路径检查、`AGENTS_STOP=1` 急停、合并冲突检查照旧。
- 合并：同 3.16，两项检查全绿、没有开着的 `agents:stop` Issue，带 head `sha` 合并。
- 唯一例外（所有者 2026-12-26 批准）：PR 1920 可以替换一个锁定测试 `a1-home-fact-reentry-dot5.test.ts` 及其清单里的哈希；原断言锁住的是首页数字显示“待接入”的缺陷。`approved-lock-replacements.mjs` 写死替换前后的 Git blob，两个文件必须全部一致才放行；内容、PR 编号有任何不同，或还改了别的锁定文件，照旧拒绝。1920 合并后基线内容改变，例外自动失效。PR 2101 的例外已用完并删除。
- 防不了什么（3.17）：标签不再是“所有者看过”的信号，受保护路径（规则、工具、部署）的改动只靠 CI 和事后评审兜底。要恢复人工把关，把 `labelers` 清空并把本节撤回，或在 GitHub 规则集里给 main 打开“Require review from Code Owners”。

### 3.18 同一个 PR 里登记新任务：`effectiveStateTasks(baseTasks, mergedTasks)`

所有者 2026-12-12 追问“登记任务呢？”：之前 M2(b) 只认 `main` 台账里已有的编号，新任务要先单独开一个登记 PR，而那个 PR 自己没有合法编号，只能等所有者贴标签。现在：

- 会话 `task add` → `task claim`（推送到 `eng-claim-v2/<摘要>` 引用）→ 实现，全部在同一个分支，PR 标题写新编号，检查全绿后自己合并。
- `effectiveStateTasks` → 基线台账加上 PR 合并树 `.eng/state.json` 里**基线没有**的任务（标 `addedInPr: true`）；基线已有的编号以基线为准，所以 PR 改不了已完成任务的状态。基线读不到返回 `null`（与原来一样不做这项检查）。
- 领取仍是硬条件：新编号也要本分支在 Git 单任务领取里有有效租约，否则第 3.16 条照样不通过。
- 领取命令自动配置（`claims-git-v2.mjs` 的 `autoConfigure`）：没设 `ENG_CLAIMS_MODE` 且没有 `ENG_CLAIMS=off` 时，远端有 `eng-claim-v2-active` 就切到 git-v2；没有 `ENG_CLAIMS_GIT_TOKEN` 就按分支生成随机身份存在 `.eng/runtime/claims-git-token-<分支摘要>`（0600，不入库）。容器回收后身份丢失，租约到期（6 小时）自然释放。
- 打开的 PR 超过 100 个时，`gh api` 一页输出超过 1 MB，原来的 `spawnSync` 缓冲区溢出导致 `task claim` 报 `claims_unreachable`；缓冲区已调到 64 MB。

### 3.19 有写权限的账号贴的 `agents:manual` 都算

所有者 2026-12-12：其他成员的工位（如 `yaoyi73` 账号的会话）也要能自己贴标签。策略检查读贴标签账号的仓库权限（`GET /collaborators/{login}/permission`），`admin`、`maintain`、`write` 都算数，不必逐个写进 `labelers`；读不到按不算。锁定测试与锁定清单的底线（3.17）不变。

### 3.20 分片台账 `.eng/inbox/`、main 串行归并与事件驱动自动合并（ENG-22）

为了彻底消除连接器工位整份上传 2.3MB `.eng/events.jsonl` / 1.4MB `.eng/state.json` 触发安全拦截、多工位并行改台账必冲突、以及非企业版仓库缺少 Merge Queue 导致工位反复轮询等 CI 的问题：

- **分片台账（`.eng/inbox/<名称>.json`，`tools/eng/github/inbox.mjs`）**：
  - 工位在 PR 中无需修改 `.eng/events.jsonl`、`.eng/state.json` 或 `DEVELOPMENT.html`，只需新增一个 ≤ 64 KB 的 `.eng/inbox/<任务编号>.json`（`schema: 1`，含 `actor` 与 1..50 条 `operations`：`task_add` / `task_note` / `task_set` / `blocker_add` / `changelog`）。
  - `agents-policy` 强制校验：PR 只允许**新增**合法 `.eng/inbox/*.json`，禁止修改或删除已有分片；非法 JSON、越权操作（如对非 `XR-*` 任务直接 `task_set completed`）、重复登记或读取失败一律失败关闭；合法 `task_add` 会自动合入 `effectiveStateTasks` 供 3.16/3.18 核验。
- **main 串行自动归并（`.github/workflows/eng-ledger-rollup.yml`、`cli.mjs inbox-rollup`）**：
  - 合并到 `main` 后，串行并发组 `eng-main-write` 自动回放所有 `.eng/inbox/*.json`（以无密钥环境调用 `eng` CLI，HTML 变更记录自动转义后写入 `DEVELOPMENT.html`），删除已处理分片、执行 `eng render` 与 `eng verify` 后提交回 `main`。
  - 损坏或冲突的分片会隔离移入 `.eng/inbox-rejected/` 并写 `.reason.txt`，不卡住队列里其他合法分片。
- **事件驱动自动合并（`.github/workflows/agents-automerge.yml`、`tools/eng/github/automerge.mjs`）**：
  - 不依赖 GitHub Enterprise 或 Merge Queue；由 `workflow_run`（`agents-policy` / `agents-ci` 完成）+ 15 分钟兜底定时任务触发，只在 `main` 上运行，绝不检出或执行 PR 代码。
  - 严格失败关闭：仅当无 `AGENTS_STOP=1` 且开放 `agents:stop` Issue 为 0、PR 为 `open` 且非草稿、目标为 `main`、同仓、无 `agents:hold` / `do-not-merge` 标签、无冲突、作者有仓库写权限、且同一 `head.sha` 上来自 `main` 工作流的 `agents-policy` 与 `agents-ci` 均最新成功时，按精确 `sha` 自动合并，并紧接着同步 `main` 立即执行 `inbox-rollup`。
  - 工位开完正式 PR（改受保护路径的按 3.17/3.19 自贴 `agents:manual`）后**无需等待或轮询 CI**，可直接切回 `main` 领取下一个任务继续推进；若需人工把关暂缓合并，保持草稿或贴 `agents:hold` 即可。

### 3.21 PR 防停工自愈层（ENG-23：`tools/eng/github/healer.mjs`、`.github/workflows/agents-pr-healer.yml`）

防止连接器工位或并发云端工位因机械阻碍停工或无限轮询：

- **自动同步落后分支**：非草稿、无冲突、无 `agents:hold` 且落后 `main` 的同仓 PR，由工作流自动调用 `PUT /pulls/{n}/update-branch` 同步最新 `main`。
- **失败去重诊断**：`agents-policy` / `agents-ci` 失败或出现合并冲突时，自动发送带 `<!-- agents-diag {...} -->` 标记的修复指南评论（同一 `head.sha` 与同类原因绝不重复刷屏）。
- **24 小时停滞草稿接管标记**：草稿 PR 超过 24 小时无更新且无 `agents:hold` 时，自动贴 `agents:stale-takeover` 方便工作线或总控接管；恢复活跃或转正式后自动摘除。

## 4. 安全要点

1. **两个机器人身份**。`AGENTS_BOT_TOKEN`：开 PR、成员定时任务连的 GitHub 账号，**不在**规则集放行名单里，没有 Workflows 权限。
   写回身份：一个只有 Contents 读写的 GitHub App（`AGENTS_WRITEBACK_APP_ID` 与私钥 `AGENTS_WRITEBACK_APP_KEY`，workflow 用 `actions/create-github-app-token` 现换一小时令牌），是规则集里除所有者以外唯一的放行身份，同样没有 Workflows 权限。GitHub 文档列出的放行对象是角色、团队、App（REST 里还有部署密钥和用户，但个人仓库能不能加单个用户没写清），所以用文档明确支持的 App。
   两个令牌和模型密钥都放在只允许 `main` 部署的 Environment `agents` 里；用到它们的作业声明 `environment: agents`，从别的分支手动触发的 workflow 拿不到。
   个人账号的私有仓库要 GitHub Pro 才有 Environment、环境密钥、部署分支限制和规则集；免费套餐下这些都不生效，不能打开流水线。
   规则集要求每个 PR 至少 1 个批准，试点期 CODEOWNERS 的 `*` 让每个 PR 都要所有者批准（机器人能批准别人开的 PR，不能只靠批准数；owner-setup.md 第一节）。
2. **策略检查**（`agents-policy`，`pull_request_target`，必需检查）：运行基线分支的代码。先用 API 读 PR 现在的说明、标签与提交（事件里的可能是旧的），
   提交与事件对不上就不通过、等下一次。把 PR 的提交 `git fetch` 进来只当数据读（`git diff --raw -z`、`git diff --no-ext-diff --no-textconv`、`git ls-tree`），
   绝不检出、执行 PR 代码，不把 PR 文本拼进 shell。所有 PR 都过 3.13；没有标记的再过 3.16；带标记的过 3.5、3.11、3.10。
   - 仓库变量 `AGENTS_STOP=1` 时，带标记或流水线分支的 PR 一律不通过。
   - `agents:manual` 只在贴它的人是名单 `owners`、`labelers` 里的人或对仓库有写权限时算数（3.19）（3.17：会话可以自己贴，锁定测试与锁定清单贴了也不放行）；没标记的 PR 改代理配置或 git 属性文件（按小写比较）也要所有者认领。
   - 要靠“最后一次贴标签的人”下结论时（3.11、3.14），事件记录读不完（超过 3000 条）就按不通过处理。
   - 输出里的路径与模型文字先去掉控制字符；`::error::` 按 GitHub 的规则转义；写进评论的放在代码块里。
3. **CI**（`agents-ci`，`pull_request`）：跑 PR 代码，`contents: read`，不引用任何密钥。
4. **写回**分四个作业：
   - `scan`：只用 API 看有没有已合并、带标记、还没写回的 PR，没有就后面全跳过。
   - `verify`：检出合并后的 main，先去掉 sudo，再装依赖、跑 `pnpm accept`。合并进来的代码只在这台机器上跑；它没有仓库令牌，也不写 `.eng`。
     去掉 sudo 只是降低它拿到 Actions 运行令牌的机会，不能杜绝（它还能改后置步骤的脚本、读后置步骤进程的环境）；拿到也只能上传工件、写缓存：
     补丁工件名带随机后缀、`push` 只认 `record` 输出的哈希，CI 与这里都不用依赖缓存。
   - `record`：另一台机器、同一个提交，**不装依赖、不跑合并进来的业务代码**，只跑 `tools/eng`（CODEOWNERS 保护）。逐个 PR：合并提交不在这次验收的提交里的，
     留给下一次（不记进已写回）；先过 3.12（检查运行只认路径为 `.github/workflows/agents-policy.yml`、经 `pull_request_target` 跑出来、
     运行记录里列的 PR 是这一个且目标是 main 的；别的 workflow 里同名的作业不算。评审家族没有历史记录时按 XR 标题里的“实现 <家族>”补上，
     还是不知道就不写回），再按 3.6 写 `.eng`。PR 说明写的是 `Refs #N`，Issue 由写回之后的同步按“这一步已不需要”关闭，免得合并到写回之间重复派活。`pnpm accept` 这一步的证据是对 `verify` 作业结果的核对
     （`cli.mjs attest`：结果为 success 且提交一致才退出 0，输出里写明运行链接与提交），不在这台机器上重跑。改动打成补丁当数据上传，补丁的 sha256 作为作业输出。
   - `push`：全新检出，不执行仓库脚本，关掉 LFS 下载。核对补丁哈希与 `record` 的输出一致（防止别人抢先上传同名工件）；`git apply --index` 之后按**应用后的实际结果**
     （`git diff --cached --raw -z --no-renames`）检查：只许新增或修改模式为 `100644` 的普通文件，路径只能是 `.eng/` 下的 `events.jsonl`、`state.json`、
     `conductor-history.json`、`github-writeback.json`、`checkpoints/*`、`evidence/*` 与状态视图（任何一段以 `.git` 开头都不行）；
     `.eng/events.jsonl` 只许修改，且旧内容必须是新内容的前缀。通过后用写回 App 的令牌推 main。`record` 里有 PR 写回失败时，照样推其余的，最后报红。
   - `next`：同步与分派，和 `agents-dispatch` 共用一个并发组。同步与分派只认 `github-actions[bot]` 建的 Issue。
5. **Action 工位**（`agents-work`）：`prepare` 只读；`agent` 只有模型密钥与只读令牌，不用依赖缓存，结果文件树（不含 `.git`、`node_modules`、`.tools`）当数据上传；
   `publish` 在新机器上用基线提交里的 `tools/eng` 运行：结果树超过 200 MB 或含普通文件和目录以外的东西就拒绝，拷入时不带设备与特殊文件，关掉 LFS 过滤器，
   用 3.9、3.13、3.5、3.10 预检，再对改动的文本文件和模型说明做密钥扫描（safety.mjs 的 `redact` 能遮住任何东西就拒绝；超过 2 MB 或含 NUL 的文件不扫），
   通过后才用 `AGENTS_BOT_TOKEN` 推分支、开 PR。
   `agents-work` 只由分派用 `GITHUB_TOKEN` 叫起，触发者是 `github-actions[bot]`，所以 `codex-action` 要 `allow-bots: true`（它默认拒绝机器人触发）。
   任何一个作业失败或被取消，`release` 作业给 Issue 贴 `agents:hold`、摘掉 `lane:<工位>` 并留言附运行链接：不摘工位会一直算忙，只摘不贴又会被下一轮重派、反复花钱。Gemini 的官方 Action 把密钥放在模型能读到的环境变量里，核实它的沙盒与设置之前不放进名单。模型平台上设花费上限和提醒（OpenAI 的项目预算按月算）。
6. **CODEOWNERS**：`.github/`、`.claude/` 等代理配置目录、`tools/`、`.eng/`、所有者的研究目录、代理说明文件、git 与 LFS 属性文件、依赖清单与测试、构建配置。
   **例外（所有者 2026-12-24）**：`.github/workflows/` 的改动不再要所有者本人批准，CODEOWNERS 里这个目录故意不写所有者。仍然要：当前 head 上的 `agents:manual`（会话自己贴）、
   `agents-policy` 与 `agents-ci` 全绿、锁定的测试与清单一个不改。`.github/` 里的 CODEOWNERS 与 `agents/workers.json`（谁算所有者）不在例外里。
   3.10 的 `human` 项都在这些路径里，规则集打开“Require review from Code Owners”后要所有者批准才能合并。CODEOWNERS 区分大小写，大小写变体由 3.13 拒绝。
7. **仍然存在的风险**（试点时看）：
   - 测试可以被“读环境变量、在测试里走另一条路”的业务代码绕过，这只能靠交叉评审。
   - `verify` 作业里合并进来的代码能联网。去掉 sudo 的做法、`codex-action` 的输入名，要在试点里核实。`pull_request_target` 检查挂在 PR 的 head 提交上，已在 PR #3、#4 实测；写回整圈还没真跑过。
   - Actions 的版本标签没有钉到提交哈希（试点跑通后钉）。`cp/*` 检查点标签要靠标签规则集保护。
   - 本地会话和写回同时追加事件日志时可能冲突（owner-setup.md 第四节）。
