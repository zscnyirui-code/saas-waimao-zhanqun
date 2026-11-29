# 多 AI 调度器（conductor）规格 v1 · ENG-13

> **2026-11-29 起**：多人多账号的协作（第 14–16 节）改走 GitHub 原生，见 [AGENTS-ON-GITHUB.md](AGENTS-ON-GITHUB.md)（ENG-15，ADR-0008）；第 16 节停用。单机调度（第 1–13 节）保留为备用。

- 目的：不依赖任何聊天会话，按任务图把任务持续派给 Claude、Codex（GPT）、Gemini、DeepSeek 的无头命令行，人只做最终验收。
- 部署：云端为主（Claude Code 云端容器 → 次日起云主机），所有者的 Mac 在线时作为额外工位，也可以顶替总控（第 16 节）。所有者批准记录：2026-11-29（改代码、DeepSeek 读取仓库代码、额度用完一律等重置不换账号）。
- 执行方案：[多AI全自动开发执行方案](https://claude.ai/artifact/L4aGbzGwuw95N2YaoU22Ne)。本文件是实现与验收的唯一规格。

## 0. 总则

1. 调度器是确定性程序，不调用模型做决定（方案原则 2）。模型只在被派出的工位里干活。
2. 状态来源：`.eng/`（经 `node tools/eng/cli.mjs`）+ Git。调度器自己的运行态写 `.eng/runtime/`（不入库）；需要跨机器、跨容器保留的派工历史写 `.eng/conductor-history.json`（入库）。
3. **额度用完只冷却、等重置，不换账号、不硬重试。** 代码里不存在任何切换账号的路径。
4. 一键停：仓库根目录存在 `.eng/STOP` 文件，或环境变量 `CONDUCTOR_ENABLED=false`，调度器不再派新任务。
5. 所有模块都是 ES 模块，放在 `tools/eng/conductor/`，只用 Node 22 内置模块；CLI 入口 `tools/eng/conductor.mjs`。纯函数不读写文件、不读时钟（时间一律经 `nowMs` 参数传入）。

## 1. 配置 `config`

`loadConfig(root)`（`config.mjs`）读取 `<root>/.eng/conductor.json`，与 `DEFAULT_CONFIG`（`defaults.mjs` 导出）深合并后返回；文件不存在时返回 `DEFAULT_CONFIG` 的深拷贝。数组按整体替换，对象逐键合并。

`DEFAULT_CONFIG` 至少包含：

```js
{
  schema: 1,
  maxConcurrent: 3,
  wallMs: 90 * 60_000,          // 单次运行墙钟上限
  stallMs: 30 * 60_000,         // 无进展上限
  probeEveryMs: 60_000,
  maxRetries: 2,
  defaultCooldownMs: 5 * 3600_000,
  approvals: { deepseek: true },  // 2026-11-29 所有者批准
  pools: {
    claude:   { enabled: true,  maxConcurrent: 2, models: { strong: 'claude-opus-5-5', build: 'claude-sonnet-5-5', light: 'claude-haiku-5-5' }, keys: [...] },
    codex:    { enabled: true,  maxConcurrent: 2, models: { strong, build, light }, keys: [...] },
    gemini:   { enabled: true,  maxConcurrent: 2, models: { strong, build, light }, keys: [...] },
    deepseek: { enabled: true,  maxConcurrent: 1, models: { build, light }, keys: ['DEEPSEEK_API_KEY'], baseUrl: '…', budget: { dailyUsd: 3, monthlyUsd: 60 } },
  },
  categories: { security: [...], frontend: [...], lowrisk: [...] },
  placement: { 'FRZ-09': 'local-only', 'ENG-10': 'local-only', 'ENG-05': 'local-only', 'FRZ-07': 'heavy' },
  roles: { <类别>: { test: ['家族:档位', …], implement: [...], review: [...] } },
}
```

`roles` 的每一项是 `"<家族>:<档位>"` 字符串，按优先顺序排列，例如 `"claude:strong"`。档位取 `pools[家族].models` 的键。

默认 `categories`：
- `security`：`FRZ-04`、`M-A2`、`M-A4`、`M-A5`、`M-E2`、`M-E3`、`M-E4`、`M-H5`、`M-H6`、`M-I2`、`M-I3`、`CH-2`、`CH-5`、`CH-7`。
- `frontend`：`FRZ-09`、`ENG-10`、`M-C3`、`M-I7`。
- `lowrisk`：`M-B7`、`M-C9`、`M-G1`、`M-G3`、`M-G4`。

默认 `roles`（方案第 3 节路由表）：

| 类别 | test | implement | review |
|---|---|---|---|
| security | gemini:strong, codex:strong | claude:strong | codex:strong, gemini:strong |
| frontend | gemini:strong, codex:strong | claude:build, claude:strong | codex:strong, gemini:strong |
| backend | gemini:strong, claude:strong, codex:strong | codex:build, claude:build, deepseek:build | codex:strong, claude:strong, gemini:strong |
| lowrisk | claude:strong, gemini:strong | deepseek:build, codex:build, claude:build | codex:strong, claude:strong |
| infra | gemini:strong, claude:strong | codex:build, claude:build | claude:strong, codex:strong, gemini:strong |
| e2e | gemini:strong, claude:strong | claude:build, codex:build | codex:strong, claude:strong |
| review | — | — | codex:strong, gemini:strong, claude:strong |

## 2. 路由 `routing.mjs`

### `classifyTask(task, config) → string`

按以下顺序取第一个命中的类别：
1. `task.kind === 'review'` 或 `task.id` 以 `XR-` 开头 → `'review'`
2. `config.categories.security` 含 `task.id` → `'security'`
3. `config.categories.frontend` 含 `task.id` → `'frontend'`
4. `task.id` 以 `CH-` 开头 → `'e2e'`
5. `task.kind === 'infra'`，或 `task.id` 以 `ENG-` 或 `M-J` 开头 → `'infra'`
6. `config.categories.lowrisk` 含 `task.id` → `'lowrisk'`
7. 其余 → `'backend'`

### `placementOf(task, config) → string`

返回 `config.placement[task.id]`，没有则 `'cloud'`。取值：`cloud`、`local-only`、`real-db`、`heavy`。

### `implementerOfReview(task) → string | null`

从 XR 任务标题里取实现方：匹配 `实现\s*([a-z]+)`（如“交叉评审 ENG-12（实现 claude → 评审须为 gemini 或 codex）”→ `'claude'`）。取不到返回 `null`。

### `roleFor(task, config, history) → 'test' | 'implement' | 'review'`

类别为 `review` → `'review'`；否则 `history?.testsLocked` 为真 → `'implement'`，否则 `'test'`。

### `chooseAgent({ task, role, config, pools, nowMs, history, hostFamilies }) → 结果`

- `pools`：额度状态（第 3 节的 `state`）。
- `history`：该任务的派工历史 `{ testAuthor?, implementer?, testsLocked? }`，可缺省。
- `hostFamilies`：本机可用的家族数组（CLI 与凭据都在）；缺省表示不限制。

候选 = `config.roles[类别][role]`（类别为 `review` 时 role 视为 `review`）。依次检查每个候选，第一个“合格且可用”的返回 `{ family, tier, model }`，`model = config.pools[family].models[tier]`。

**硬规则（配置改不掉）**：
- H1 评审：`role === 'review'` 时排除实现方家族（`history.implementer`，或 `implementerOfReview(task)`），并且永远排除 `deepseek`。
- H2 实现：`role === 'implement'` 时排除 `history.testAuthor` 的家族。
- H3 写测试：`role === 'test'` 时排除 `history.implementer` 的家族（若已知）。
- H4 安全类：类别为 `security` 时任何角色都排除 `deepseek`。
- H5 不可用：`config.pools[family]` 不存在或 `enabled === false`；`isAvailable(pools, family, nowMs, config)` 为假；`hostFamilies` 给出且不含该家族；`family === 'deepseek'` 且 `config.approvals.deepseek !== true`；该档位在 `models` 里没有型号。

没有候选可用时返回 `{ family: null, reason, wakeAt }`：
- 至少有一个候选只因“冷却中”而不可用（其余条件都满足）→ `reason: 'cooling'`，`wakeAt` = 这些候选里最早的 `cooldownUntil`。
- 否则 → `reason: 'no_eligible'`，`wakeAt: null`。

不会跳出候选表去找别的家族（安全类宁可等待也不降级）。

## 3. 额度池 `pools.mjs`

`state` 形如 `{ pools: { <家族>: { cooldownUntil?, quotaHits?, lastQuotaAt?, spend?: { day: { 'YYYY-MM-DD': usd }, month: { 'YYYY-MM': usd } } } } }`。所有函数返回新对象，不修改入参。

- `isQuotaText(text) → boolean`：命中任一即真（不区分大小写）：`\b429\b`、`rate[ _-]?limit`、`usage limit`、`quota (exceeded|exhausted)`、`exceeded (your )?quota`、`RESOURCE_EXHAUSTED`、`insufficient_quota`、`limit reached`、`额度`、`限流`。空或非字符串为假。
- `parseResetAt(text, nowMs) → number | null`，按顺序尝试：
  1. 关键词 `reset`、`until`、`retry`、`available` 之后 40 个字符内的 ISO 8601 时间（必须带 `Z` 或时区偏移），取其毫秒值；
  2. `Retry-After:\s*(\d+)` 或 `retry after (\d+) seconds?` → `nowMs + n*1000`；
  3. `(try again|resets?|available) in` 后跟时长：支持 `2h 30m`、`45m`、`90 seconds`、`3 hours`、`1 hour 5 minutes`（单位 `h/hr/hour(s)`、`m/min/minute(s)`、`s/sec/second(s)`）→ `nowMs + 时长`；
  4. 都没有 → `null`。
  结果不晚于 `nowMs` 或晚于 `nowMs + 7 天` 时返回 `null`。
- `coolDown(state, family, { nowMs, text, defaultCooldownMs }) → state`：`resetAt = parseResetAt(text, nowMs) ?? nowMs + defaultCooldownMs`；`cooldownUntil = max(原 cooldownUntil || 0, resetAt)`；`quotaHits + 1`；`lastQuotaAt = nowMs`。不改其他家族。
- `recordSpend(state, family, usd, nowMs) → state`：按 UTC 日期累加 `spend.day[日期]` 与 `spend.month[年月]`。
- `overBudget(state, family, config, nowMs) → boolean`：`config.pools[family].budget` 的 `dailyUsd` 或 `monthlyUsd` 任一已达到（`>=`）即真；无 budget 为假。
- `isAvailable(state, family, nowMs, config) → boolean`：不在冷却（`cooldownUntil > nowMs` 为冷却）且未超预算。
- `earliestWake(state, families, nowMs) → number | null`：给定家族里 `cooldownUntil > nowMs` 的最小值，没有则 `null`。

## 4. 结果判定 `outcome.mjs`

### `classifyExit({ code, signal, stdout, stderr, timedOut, stalled, result }) → 'done' | 'quota' | 'timeout' | 'stalled' | 'error'`

按顺序：
1. `code === 0` 且 `result?.status === 'done'` 且未超时、未卡死 → `'done'`
2. `result?.status === 'quota'`，或 `code !== 0` 且 `isQuotaText(stderr + stdout 的最后 4000 个字符)` → `'quota'`（只看失败时的尾部输出，避免把正在开发的“限流功能”误判成额度耗尽）
3. `timedOut` → `'timeout'`
4. `stalled` → `'stalled'`
5. 其余（含 `code === 0` 但没有 `result` 或 `status` 不是 `done`）→ `'error'`

### `decideNext({ outcome, failures, maxRetries }) → { action, ... }`

`failures` = 含本次在内、非额度原因的失败次数。
- `done` → `{ action: 'integrate' }`
- `quota` → `{ action: 'requeue', cooldown: true }`（不计入失败次数）
- `timeout` / `stalled` / `error`：`failures <= maxRetries` → `{ action: 'retry', switchModel: failures >= 2 }`；否则 `{ action: 'fail', blocker: true }`。

## 5. 反偷懒扫描 `scan.mjs`

`scanDiff(diffText, { lockedPaths = [] } = {}) → [{ rule, file, line }]`，输入是 `git diff` 的统一格式。文件名取 `+++ b/<路径>`；删除文件（`+++ /dev/null`）取 `--- a/<路径>`。`line` 是该行去掉首个 `+`/`-` 后的内容。规则：

- `locked-test-modified`：改动（增或删任一行）落在 `lockedPaths` 列出的文件里；每个文件只报一次。
- `rls-removed`：删除的行匹配 `ENABLE ROW LEVEL SECURITY`、`FORCE ROW LEVEL SECURITY` 或 `CREATE POLICY`（不区分大小写），任何文件。
- `check-removed`：`.sql` 文件里删除的行匹配 `\bCHECK\s*\(`。
- `test-skipped`：测试文件（路径含 `/tests/` 或 `/test/`，或文件名匹配 `\.(test|spec)\.[cm]?[jt]sx?$`）里新增的行匹配 `\b(it|test|describe)\.(skip|only|todo)\s*\(`、`\{\s*(skip|only|todo)\s*:\s*true` 中任一。

以 `diff --git`、`index `、`@@`、`---`、`+++` 开头的头部行不算增删行。

## 6. 模型驱动 `runners.mjs`

### `buildCommand({ family, model, prompt, baseEnv, config }) → { cmd, args, env }`

- 不经 shell；`prompt` 作为一个独立参数原样传入。
- 默认命令（可被 `config.pools[family].command`、`args` 覆盖；`args` 里的 `{prompt}`、`{model}` 占位符逐项替换）：
  - `claude`：`claude -p {prompt} --output-format json --model {model} --permission-mode acceptEdits`
  - `codex`：`codex exec -m {model} --sandbox workspace-write {prompt}`
  - `gemini`：`gemini -p {prompt} -m {model} --approval-mode auto_edit`
  - `deepseek`：与 `claude` 相同的命令和参数（Claude Code 作外壳）。
- `env` 只含：`PATH`、`HOME`、`LANG`、`LC_ALL`、`TERM`、`TMPDIR`、`USER`、`SHELL`、`HTTPS_PROXY`、`HTTP_PROXY`、`NO_PROXY`、`https_proxy`、`http_proxy`、`no_proxy`、`SSL_CERT_FILE`、`NODE_EXTRA_CA_CERTS`（`baseEnv` 里有才带），加上 `config.pools[family].keys` 里列出、且 `baseEnv` 里有的变量。**不得带入别的家族 `keys` 里的任何变量。**
- `deepseek` 额外：`ANTHROPIC_BASE_URL = config.pools.deepseek.baseUrl`，`ANTHROPIC_AUTH_TOKEN = baseEnv.DEEPSEEK_API_KEY`，`ANTHROPIC_MODEL = model`；并且不得含 `ANTHROPIC_API_KEY`、`CLAUDE_CODE_OAUTH_TOKEN`。
- 未知家族抛错。

## 7. 任务提示 `prompt.mjs`

`buildTaskPrompt({ task, role, worktree, lockedTests = [], handoff }) → string`，必须包含：
- 任务编号、标题、验收条件（`task.accept`）原文；工作区路径 `worktree`。
- 通用约束：只在该工作区内改文件；小步提交到当前分支（`git commit`），不推送；不运行 `node tools/eng/cli.mjs` 的写命令；全程简体中文；结束前写 `.conductor/result.json`，字段 `status`（`done`、`blocked`、`quota` 之一）、`summary`、`tests: { passed, failed }`、`files`、`questions`。
- `role === 'test'`：只写验收测试、不写实现；写完用 `node tools/eng/collab.mjs lock-tests` 生成 `.eng/test-locks/locks-<任务编号小写>-tests.json`。
- `role === 'implement'`：列出 `lockedTests` 中的每个路径，并写明“不许修改”这些测试文件；有异议写进 `result.json` 的 `questions`。
- `role === 'review'`：按 `docs/engineering/templates/cross-review.md` 写 `docs/engineering/reviews/<被评审任务>-cross-review.md` 并经 `node tools/eng/collab.mjs verify-review`；不改实现代码。被评审任务编号取 `task.id` 去掉 `XR-` 前缀。
- 有 `handoff` 时原样附上（续跑用）。

## 8. 派工计划 `plan.mjs`

### `planTick({ ready, running = [], config, pools, nowMs, history = {}, fanout = {}, hostCaps = ['cloud'], hostFamilies, stopped = false }) → { dispatch, skipped, wakeAt }`

- `ready`：就绪任务数组；`running`：在跑的 `[{ taskId, family }]`；`history`：任务编号 → 派工历史；`fanout`：任务编号 → 后续任务数。
- `stopped` 为真 → `{ dispatch: [], skipped: [], wakeAt: null }`。
- 过滤：在跑的任务不再派；`placementOf` 不在 `hostCaps` 里的任务进 `skipped`，`reason: 'placement'`。
- 排序：`review` 类别在前；再按 `fanout` 降序；再按 `priority`（`P0` < `P1` < `P2`，缺省视为 `P2`）；再按 `id` 字典序。
- 依次为每个任务 `chooseAgent`（角色由 `roleFor` 决定），同时满足：总数不超过 `config.maxConcurrent - running.length`；每个家族的在跑数（`running` 加本轮已派）不超过 `config.pools[家族].maxConcurrent`（缺省 1）。家族已满时把该家族视为本轮不可用，继续看下一个候选。
- 派出的项：`{ taskId, role, family, tier, model }`。选不到的进 `skipped`：`{ taskId, reason, wakeAt }`。
- `wakeAt` = `skipped` 里非空 `wakeAt` 的最小值，没有则 `null`。

## 9. 运行监督 `supervise.mjs`

`runSupervised({ cmd, args, cwd, env, wallMs, stallMs, probe, probeEveryMs = 60000, killGraceMs = 5000 }) → Promise<{ code, signal, stdout, stderr, timedOut, stalled, durationMs }>`

- 不经 shell 启动；收集 stdout、stderr（各保留最后 5 MB）。
- 超过 `wallMs` → 先 SIGTERM，`killGraceMs` 后仍在就 SIGKILL，`timedOut: true`。
- 进展：子进程有任何输出，或 `probe()`（可选，同步或异步，返回字符串）的返回值与上次不同，都算进展；连续 `stallMs` 没有进展 → 同样终止，`stalled: true`。
- 命令不存在（spawn 报错）时以 `code: 127` 结束，`stderr` 含错误信息，不抛异常。

## 10. Git 工具 `git.mjs`

- `ensureWorktree({ root, task, actor, base = 'HEAD', dir }) → { path, branch, reused }`：分支 `agent/<actor>/<任务>`；工作区目录 `<dir>/<任务>`（`dir` 缺省为 `<root>-wt`）。分支已存在则沿用（续跑，`reused: true`），不存在则从 `base` 新建；目录已是该分支的工作区则直接返回。
- `removeWorktree({ root, path })`：移除工作区（保留分支）。
- 租约（跨机器认领，`leases.mode === 'git'` 时使用）：引用 `refs/eng/leases/<任务>` 指向一个空树提交，提交说明是 JSON `{ task, holder, renewedAt, ttlMs }`。
  - `acquireLease({ repoDir, remote, task, holder, nowMs, ttlMs }) → { ok, holder?, sha? }`：引用不存在时用 `--force-with-lease=<ref>:`（要求不存在）推送创建；已存在但 `renewedAt + ttlMs < nowMs`（过期）时以旧值为期望值强推接管；否则 `{ ok: false, holder: 现持有者 }`。两方同时创建只有一方成功。
  - `readLease({ repoDir, remote, task }) → { sha, task, holder, renewedAt, ttlMs } | null`
  - `renewLease({ repoDir, remote, task, holder, nowMs, ttlMs }) → { ok }`：只有当前持有者能续。
  - `releaseLease({ repoDir, remote, task, holder }) → { ok }`：只有当前持有者能删。

## 11. CLI `tools/eng/conductor.mjs`

`node tools/eng/conductor.mjs <命令> [--json] [--root <目录>]`

- `status`：各家族可用性、冷却到期、今日与本月花费、在跑任务、是否 STOP。
- `plan`：只计算不执行，打印本轮会派的任务。
- `tick [--max N] [--dry-run]`：执行一轮：认领（`task claim --actor <家族>`）→ 建工作区 → 生成提示 → 运行监督 → 判定 → 合并或冷却/重试/失败。
- `run [--interval 秒]`：循环 `tick`；全部候选冷却时睡到最早的 `wakeAt`；看到 STOP 后不再派新任务，等在跑的结束再退出。
- `halt`：写 `.eng/STOP`。

合并（`integrate`）：在工位分支上 rebase 到目标分支 → `scanDiff`（目标分支到工位分支的差异）有发现即拒绝 → `collab.mjs verify-tests` 核对相关测试锁 → 跑 `config.integration.gate` 的每条命令 → 全过后目标分支快进合并 → 经 `eng` 记录证据与状态 → 实现类任务自动登记 `XR-<任务>`（标题写明实现方）。`config.integration.push` 为真才推送远端（默认假；推送 `main` 需所有者另行批准）。

## 12. 验收

- 第 2–10 节的每个导出函数都有独立验收测试（测试作者 ≠ 实现者），测试文件 `tools/eng/tests/eng13-conductor-*.test.mjs`，锁定清单 `.eng/test-locks/locks-eng13-tests.json`。
- `pnpm test:eng` 全绿；新克隆（没有 `.eng/runtime/`）也能跑通。

## 13. 实现补充（v1 实现时增加，不改变第 1–10 节的行为）

- **本机配置叠加**：`loadConfig` 在 `.eng/conductor.json` 之后再叠加 `.eng/runtime/conductor.local.json`（不入库），放只有某台机器需要的设置，例如云端容器里 Claude Code 经代理所需的 `pools.claude.keys` 追加 `ANTHROPIC_BASE_URL`、`integration.target`、`host.caps`、`host.families`。
- **可选放宽**：`config.rules.sameFamilyTestImpl === true` 时，H2/H3 只排除同家族同档位（J2-03 允许同家族的独立 Agent 写测试）；默认关闭。H1（评审排除实现方与 DeepSeek）与 H4 永不放宽。
- **重试换模型**：`history.avoidFamilies`（数组）里的家族在 `chooseAgent` 中排除；`decideNext` 给出 `switchModel: true` 时 CLI 把本次家族加进去，合并成功后清空。
- **受保护文件**：工位分支改动 `.eng/events.jsonl`、`.eng/state.json`、`.eng/project.json`、`.eng/conductor-history.json`、`.eng/checkpoints/`、`.eng/evidence/` 时拒绝合并——这些只由调度器经 `eng` 写。
- **事件日志只有一个写入方**：`.eng/events.jsonl` 是哈希链，两条分支各自追加后无法合并。所以同一条主线上只能有一个地方写工程状态：云端调度器做主时，本地 Mac 上的会话只经调度器的租约接活、推自己的分支，不在本地 `main` 上写 `eng`；或者本地写之前先拉取最新、写完立即推送。这条要所有者确认推送规则后才在 CLAUDE.md 里落地。
- **本机可用家族**：环境变量 `CONDUCTOR_FAMILIES`（逗号分隔）或 `host.families` 显式指定；否则按“命令在 PATH 里且有凭据或登录态”自动探测。`CONDUCTOR_HOST_CAPS` 或 `host.caps` 指定本机能力（默认 `cloud`）。
- **新克隆**：`ensureWorktree` 在新工作区里建 `.eng/runtime/`（部分工程测试依赖这个不入库的目录）；工位开工前 `pnpm install --frozen-lockfile --prefer-offline`。

## 14. 多人多账号：总控与工位（v1.1）

所有者 2026-11-29 补充：团队有多人，各自持有 Claude 账号（也可能有 Codex、Gemini）。**每人每账号是一个独立工位**，用自己的账号、记自己的额度、用完等自己的重置；“不换账号”指一个工位内不轮换账号，多个工位并行不冲突。

### 14.1 三种运行模式（`--mode`）

| 模式 | 跑几个 | 写 `.eng` | 合并、推目标分支 | 用途 |
|---|---|---|---|---|
| `solo`（默认） | 1 | 是 | 是 | 只有一台机器时，第 11 节的行为 |
| `integrator` | 全局只能 1 个（云端） | 是 | 是 | 发布看板、收工位结果、合并、记账、登记 XR；自己也可以带工位家族 |
| `worker` | 任意多个 | **否** | **否** | 每人每账号一个；只认领、干活、推自己的分支 |

### 14.2 看板与租约（都在 GitHub 上，经 `origin`）

- **看板** `refs/eng/board`：总控每轮写一个空树提交，说明是 JSON `{ generatedAt, target, targetSha, ready: [Task], history: {}, fanout: {} }`。工位只读看板，不自己算任务图。
- **租约** `refs/eng/leases/<任务>`（第 10 节）：工位认领时写入 `{ task, holder, renewedAt, ttlMs, state: 'running', role, family, tier, model, branch }`；完成后用续约把 `state` 改成 `done`（附 `result`：summary、tests），失败改 `failed`，额度耗尽改 `quota`（工位自己冷却，总控把任务放回就绪）。
- **工位心跳** `refs/eng/workers/<工位>`：`{ worker, families, caps, renewedAt, pools: { <家族>: { cooldownUntil } } }`，只用于 `status` 展示。
- 工位分支：`agent/<工位>/<任务>`，基于看板里的 `targetSha`。

### 14.3 总控每轮

1. 发布看板。
2. 列出全部租约：`running` 且未过期 → 在 `.eng` 里以 `<工位>` 为 Agent 认领该任务（已认领则续心跳）；过期 → 任务记 `interrupted`、删租约；`done` → 取回分支，走第 11 节的合并流程，成功则记账并删租约，失败则按重试规则把任务放回；`failed` → 计一次失败；`quota` → 任务放回就绪，不计失败。
3. 自己带的工位家族按 `solo` 的方式派活（同样经租约，避免与远端工位撞车）。

### 14.4 工位每轮

1. 读看板；用本工位的家族、能力与本地额度状态跑 `planTick`。
2. 对每个派工先 `acquireLease`，拿不到就跳过（别的工位已经在做）。
3. 建工作区、跑模型（第 9 节），定期续约；结束后推分支、把结果写进租约。
4. 额度耗尽：本工位该家族冷却到重置时间，租约写 `quota`；**不换账号**。
5. 工位不运行 `node tools/eng/cli.mjs` 的写命令，不推目标分支。

### 14.5 工位身份

- `CONDUCTOR_WORKER`：工位名，建议 `<人>-<机器或会话>-<账号序号>`，例如 `shaoyi-mac-claude1`。工位模式下必填。
- 每个工位只配置它自己账号的凭据；同一台机器跑两个账号就是两个工位（两个进程、两套 `HOME` 或凭据目录）。

### 14.6 账号档位与动态加入

- 人数不固定（所有者 2026-11-29：约 5–10 人），工位随时启动即加入、停止即退出；退出时没交回的租约过期后由总控收回，任务回到就绪。
- 工位用 `host.plan`（或环境变量 `CONDUCTOR_PLAN`）声明账号档位：`pro`、`max`、`team`。`applyPlanProfile(config, plan)`（`fleet.mjs`）按 `config.planProfiles[plan]` 收紧本工位：总并发、各家族并发、可用档位（不在 `tiers` 里的档位从 `models` 删掉，这样需要该档位的派工自然轮不到它）。
- 默认【猜测，按使用情况再调】：`pro` 并发 1、只用 build/light（不派 Opus 档的任务）；`max` 与 `team` 并发 2、全部档位。所以安全类实现（`claude:strong`）只会派给 Max 或 Team 工位。
- 同家族多账号：测试作者与实现者“不同家族”（H2/H3）在只有 Claude 工位时会卡住；只有 Claude 工位的团队可打开 `rules.sameFamilyTestImpl`（同家族不同档位即可，J2-03 允许）。评审仍必须不同家族（H1）。

### 14.7 函数接口（`fleet.mjs` 与 `git.mjs` 的多工位部分）

- `applyPlanProfile(config, plan) → config`：不改入参。`plan` 为空原样返回副本；`config.planProfiles[plan]` 不存在时返回副本并带 `warning` 字段（字符串，含档位名）。存在时：总并发取 `min(原值, 档位值)`（原值缺省就用档位值）；档位里列出的家族把 `maxConcurrent` 设为档位值；档位给了 `tiers` 的家族，从 `models` 里删掉不在 `tiers` 里的档位；档位没提到的家族不动。
- `boardPayload({ ready, history, fanout, target, targetSha, nowMs }) → object`：`{ generatedAt: nowMs, target, targetSha, ready, history, fanout }`；`ready` 每项只保留 `id、title、kind、priority、accept、status`；`history`、`fanout` 只保留 `ready` 里出现的任务。
- `leaseActions(leases, nowMs) → [{ task, holder, action, lease }]`：`state` 为 `done` → `integrate`，`failed` → `failed`，`quota` → `quota`（这三种不因过期改变）；其他（含缺省）过期（`renewedAt + ttlMs < nowMs`）→ `expire`，否则 `track`。
- `liveWorkers(workers, nowMs, ttlMs)`：保留 `renewedAt + ttlMs >= nowMs` 的；`excludeLeased(ready, leases)`：去掉已有租约的任务。
- `git.mjs`：`listLeases({ repoDir, remote })` 返回远端全部 `refs/eng/leases/*` 的解析结果（含第 14.2 节扩展字段与 `sha`）；`dropLease({ repoDir, remote, task, expectSha })` 只在远端仍是 `expectSha` 时删除，返回 `{ ok }`；`publishJsonRef({ repoDir, remote, ref, payload })` 把 `payload` 写成空树提交说明并强推到 `ref`，返回 `{ ok, sha }`；`readJsonRef({ repoDir, remote, ref })` 读回 `{ sha, ...payload }`，不存在或不是 JSON 返回 `null`；`listJsonRefs({ repoDir, remote, prefix })` 返回前缀下全部可解析的引用。`renewLease` 的 `extra` 与之前的扩展字段合并（后写的覆盖），`holder` 不是自己时 `{ ok: false }`。

## 15. 无人值守的安全边界 `safety.mjs`（v1.2，独立审查 C1–C10、P1–P8 之后增加）

审查结论“暂不能放手无人值守运行”的修复里，能写成纯函数的都放在 `tools/eng/conductor/safety.mjs`，CLI 只负责调用。全部函数不读文件、不读时钟、不起进程。

### 15.1 环境变量

- `safeEnv(baseEnv, extraKeys = []) → object`：给 `pnpm install`、门禁、`collab.mjs`、`eng` 用的环境。只取白名单：第 6 节的基础键（`PATH`、`HOME`、`LANG`、`LC_ALL`、`TERM`、`TMPDIR`、`USER`、`SHELL`、六个代理变量、`SSL_CERT_FILE`、`NODE_EXTRA_CA_CERTS`）加 `CI`、`TEST_DB`、`ENG_SESSION`、`PNPM_HOME`、`XDG_CACHE_HOME`、`XDG_CONFIG_HOME`，再加 `extraKeys`（来自 `config.integration.envKeys`，由所有者配置）。`baseEnv` 里没有的键不出现。总是设置 `GIT_TERMINAL_PROMPT='0'`。任何模型凭据（第 1 节各家族 `keys`）、`CONDUCTOR_GITHUB_TOKEN`、`GIT_CONFIG_*` 都不在白名单里，除非 `extraKeys` 明确列出。
- `agentGitEnv() → object`：附加到工位进程环境，让工位里的 `git push` 推不出去：`GIT_CONFIG_COUNT='1'`、`GIT_CONFIG_KEY_0='remote.origin.pushurl'`、`GIT_CONFIG_VALUE_0='conductor-no-push://disabled'`、`GIT_TERMINAL_PROMPT='0'`、`CONDUCTOR_WORKER_RUN='1'`。
- `robotGitEnv(token, existingEnv = {}, host = 'github.com') → object`：调度器自己（租约、看板、推工位分支）用机器人令牌访问 GitHub。`token` 为空返回 `{}`。否则在 `existingEnv.GIT_CONFIG_COUNT`（缺省或非数字按 0）之后追加一项：键 `http.https://<host>/.extraheader`，值 `AUTHORIZATION: basic <base64("x-access-token:<令牌>")>`，返回 `{ GIT_CONFIG_COUNT: String(n + 1), GIT_CONFIG_KEY_<n>, GIT_CONFIG_VALUE_<n> }`。令牌只进调度器进程，不进 `safeEnv` 与工位环境。

### 15.2 工位命令加固

- `claudeSettings() → string`：传给 Claude Code `--settings` 的 JSON 字符串：`{ disableAllHooks: true, permissions: { allow: [...], deny: [...] } }`。`allow` 含 `Bash`、`Edit`、`Write`、`Read`、`Glob`、`Grep`；`deny` 至少含 `Bash(git push:*)`、`Bash(git remote:*)`、`Bash(curl:*)`、`Bash(wget:*)`、`Bash(ssh:*)`、`Bash(scp:*)`、`Bash(sudo:*)`。关掉钩子是为了工位里的 Claude Code 不按项目钩子往工作区的 `.eng` 写会话与检查点（C1）。
- `hardenAgentCommand({ family, cmd, args, env, config }) → { cmd, args, env }`：不改入参。`env` 合并 `agentGitEnv()`。`family` 是 `claude` 或 `deepseek` 且 `config.pools[family].args` 没有自定义时，在 `args` 末尾追加 `'--settings', claudeSettings()`；自定义了就不动 `args`。

### 15.3 日志遮盖

- `secretValues(env, keys = []) → string[]`：`env` 里名字在 `keys` 中、或名字匹配 `/TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL/i` 的值；只收长度 ≥ 8 的字符串；去重。
- `redact(text, secrets = []) → string`：把每个 secret 的原值替换成 `[已遮盖]`（长的先替换）；另外按模式遮盖：`sk-` 开头 16 位以上、`ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_` 开头 20 位以上、`github_pat_` 开头 20 位以上、`AIza` 开头 30 位以上的串；`authorization: basic|bearer <值>`（不分大小写）只遮盖值、保留前缀。非字符串输入按 `String()` 处理，`null`/`undefined` 返回 `''`。运行记录、门禁日志写盘前都经它。

### 15.4 交叉评审编号与结论

- `reviewTaskId(taskId, existingIds = []) → string`：第一轮 `XR-<taskId>`；已存在则用 `XR-<taskId>-r<n>`，`n` 从 2 起取第一个不存在的（C9）。
- `reviewedTaskOf(id) → string`：去掉开头的 `XR-` 和结尾的 `-r<数字>`；不是 `XR-` 开头的原样返回。`prompt.mjs` 的评审报告文件名用它，所以第二轮评审仍写 `reviews/<原任务>-cross-review.md`。
- `parseVerdict(text) → 'APPROVED' | 'CHANGES_REQUESTED' | null`：只认整行形如 `评审结论：APPROVED`（前面可有 `-` 或 `*` 列表符，冒号全角半角都行，值可带反引号，行尾只能有空白）的行。没有这样的行、或这样的行给出两个不同结论，返回 `null`。模板原样的 ``- 评审结论：`APPROVED` / `CHANGES_REQUESTED` `` 不算结论（P5）。

### 15.5 合并前的路径检查

`changedPathViolations({ role, changed, diff = '' }) → [{ path, rule }]`，`changed` 是目标分支到工位分支改动的路径列表，`diff` 是同一范围的统一差异。规则：

| rule | 条件 | 调度器怎么处理 |
|---|---|---|
| `state-file` | 改了只由调度器写的状态：`.eng/events.jsonl`、`.eng/state.json`、`.eng/project.json`、`.eng/conductor-history.json`、`.eng/STOP`，或 `.eng/checkpoints/`、`.eng/evidence/`、`.eng/runtime/` 下的文件 | 拒绝，计一次失败 |
| `gate-definition` | 改了定义门禁或调度规则的文件：根目录的 `package.json`、`pnpm-workspace.yaml`、`turbo.json`、`biome.json`、`.npmrc`、`.eng/conductor.json`、`CLAUDE.md`、`AGENTS.md`、`GEMINI.md`、`tools/eng/conductor.mjs`、`tools/eng/collab.mjs`、`tools/eng/cli.mjs`，或 `tools/accept/`、`tools/eng/conductor/`、`tools/eng/lib/`、`.github/`、`.claude/`、`.agents/` 下的文件 | 不自动合并：任务转 `blocked`、登记阻塞，分支留给人工审（C4） |
| `gate-script` | 任意 `package.json`（含子包）里**已有**的 `test`、`test:*`、`typecheck`、`lint`、`build`、`accept` 脚本行被删除或改写（差异里有以 `-` 开头、去掉 `-` 后匹配 `"<脚本名>":` 的行）；新文件新增脚本不算 | 同 `gate-definition` |
| `review-scope` | `role === 'review'` 且改了 `docs/engineering/reviews/` 以外的文件 | 拒绝，计一次失败 |
| `test-scope` | `role === 'test'` 且改了非测试文件。测试文件：路径含 `/tests/`、`/test/`、`/__tests__/`、`/fixtures/`，或以 `tests/`、`test/` 开头，或文件名含 `.test.`、`.spec.`，或在 `.eng/test-locks/` 下 | 拒绝，计一次失败 |

同一路径同一规则只报一次；`state-file` 与 `gate-definition` 的路径不再重复报 `review-scope`、`test-scope`。

`violationAction(violations) → 'ok' | 'reject' | 'needs_human'`：空列表 `ok`；含 `gate-definition` 或 `gate-script` 返回 `needs_human`（优先于 `reject`）；其他 `reject`。

### 15.6 失败上限与额度连撞

- `history.exhausted`：一个任务因失败转 `failed` 后，调度器在它的历史里记 `exhausted: true`；`planTick` 的调用方把 `exhausted` 的任务从就绪列表里剔除（C8），直到人工 `conductor reset <任务>` 清掉。
- `history.quotaStreak`：同一任务连续以 `quota` 结束的次数；达到 `config.maxQuotaStreak`（默认 6）后按失败处理（P8）。`decideNext` 的行为不变，由 CLI 在调用前判断。

### 15.7 CLI 的不变式（不单测，端到端试跑验证）

1. 认领之后的任何异常都会释放认领与租约（`try/finally`，C3）；工作区目录按工位分开：`<root>-wt/<工位>/<任务>`。
2. 合并前在工作区 `git reset --hard` 与 `git clean -fdx -e node_modules`，门禁只看已提交的内容（C1、P6）。
3. 门禁经 `eng test run --task <任务> --suite conductor-gate --cwd <工作区> -- sh -c <命令>` 运行，用这条记录作为 `task set passed --evidence` 的证据；每个 `eng` 写命令的结果都检查，失败就停在当前步骤并记日志（C2）。
4. 合并锁带持有者令牌，只删自己的锁（P7）；合并是异步的，不阻塞别的在跑任务（C6）。
5. 主循环每轮包在 `try/catch` 里；配置读坏时沿用上一份好的配置（C7）。
6. 检查点只在主工作区当前分支就是目标分支、且除 `.eng` 与生成的状态视图外没有未提交改动时保存；启动时不满足就拒绝以 `solo`/`integrator` 运行（C10）。
7. 评审任务合入后由调度器自己跑 `collab.mjs verify-review`，并用 `parseVerdict` 取结论；两者都要成立，且报告里的“评审作者”含派工家族名，才算评审完成（P5）。

### 15.8 第二轮安全复审之后增加的检查（v1.3）

第二轮复审（N1–N12、Q1–Q9）里能写成纯函数的，同样放在 `safety.mjs`。

- `manifestViolations({ changed = [] }) → [{ path, rule }]`：依赖与测试配置的改动，调度器一律转人工（不自动合并）。
  - `package-manifest`：任意深度的 `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`.npmrc`、`.pnpmfile.cjs`（新增、修改、删除都算）。理由：装依赖会执行生命周期脚本，依赖本身也是供应链入口。
  - `test-config`：任意深度的 `vitest|vite|jest|playwright` 的 `.config.*` 或 `.workspace.*`（扩展名 `js`、`mjs`、`cjs`、`ts`、`mts`、`cts`），`tsconfig*.json`，`turbo.json`，`biome.json`，`biome.jsonc`，`.mocharc.*`，`.nvmrc`，`.node-version`；以及 `tools/dev/` 下的文件。理由：这些文件能让锁定测试不跑或被替换。
  - 同一路径同一规则只报一次；一个路径可以同时命中两条规则以外的情况不存在（两条规则的文件名不重叠）。
- `leaseShapeProblems(lease, refTask) → string[]`：总控对远端租约的形状校验，返回问题列表（空表示通过）。`lease` 不是对象时返回一条问题。逐项：
  - `lease.task` 必须等于引用名后缀 `refTask`；任务编号与 `holder` 都要匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`，且不含 `..`、不以 `.lock` 结尾；
  - `family` 属于第 1 节的四个家族；`tier` 属于 `strong`、`build`、`light`；`role` 属于 `test`、`implement`、`review`；
  - `state` 缺省视为 `running`，给了就必须属于 `running`、`done`、`failed`、`quota`；
  - `state === 'done'` 时 `branch` 必须等于 `agent/<holder>/<task>`，`headSha` 必须是 40 位小写十六进制；其他状态下给了 `branch` 也必须等于它。
- `scrubModelText(text, { max = 1500, secrets = [] } = {}) → string`：模型写的文本（result 摘要、问题、交接）进日志、租约、eng 备注、看板之前都经它：先 `redact(text, secrets)`；再去掉除换行、制表以外的控制字符（`\r\n` 变 `\n`，单独的 `\r` 去掉）；超过 `max` 个字符时截到 `max` 并在末尾加 `…（已截断）`。`null`/`undefined` 返回 `''`，非字符串按 `String()`。
- `verdictLineProblems(text) → string[]`：评审报告里所有含“评审结论”的行，都必须是 `parseVerdict` 认可的严格结论行，否则每行报一条问题（带行号，从 1 起）；`parseVerdict(text)` 为 `null` 时另报一条。返回空列表才算结论可信（Q6：防止一行不严格的 CHANGES_REQUESTED 被另一行严格的 APPROVED 盖过）。模板原行也算不严格的行。

CLI 侧（不单测，端到端验证）对应的不变式补到 15.7 之后：

8. 路径与依赖检查通过后才装依赖，装依赖一律 `--ignore-scripts`，并经 `runSupervised` 限时（N3、Q5）。
9. 记下检查通过的提交 `vettedSha`；门禁结束后 HEAD 必须仍是它、工作区必须干净；合并的是 `vettedSha` 本身（N1）。
10. 实现角色：有 `testsSha` 时 HEAD 必须包含它（或它已在目标分支里），取不到就失败、不退回目标分支；锁定清单从 `testsSha`（或目标分支）的树里读，不从工位树里读（N5）。
11. 总控只接受自己最近发布过的看板上的任务；用自己的历史重算角色，用路由硬规则核对家族与档位；评审报告的“评审作者”必须等于租约家族、“实现作者”必须等于历史里的实现家族（N2）。
12. 合并后的记账与检查点都在合并锁里做；合并阶段的重排队计数，连续 3 次按失败处理（N9）；已合并但没登记交叉评审的任务每轮补登（Q8）。
13. 工位跑完后，调度器替它提交工作区里未提交的改动（排除 `.conductor/` 与状态文件），这样不能自己提交的命令行也能交活（Q1）。
14. 每次运行前后核对主工作区的调度配置、`.git/hooks`、`.git/config` 的指纹，有变化就写 STOP、登记阻塞、停止合并（N7 的绊线；真正的隔离要靠操作系统层面的沙盒与独立用户）。
15. 远端目标分支默认不自动跟进（`integration.syncFromRemote` 默认 false，N11）；调度器自己调 git 一律关掉钩子与 fsmonitor（N6）。

### 15.9 第三轮安全复查之后增加的检查（v1.4）

第三轮复查（C1–C6、P1–P6）里能写成纯函数的，同样放在 `safety.mjs`，动作都由调用方按 `violationAction` 的约定处理：`needs_human` 不自动合并，`reject` 计一次失败。

- `extraGateViolations({ changed = [] }) → [{ path, rule }]`，三条规则都转人工：
  - `unsafe-path`：路径里有控制字符（码点小于 0x20 或等于 0x7f）、双引号 `"` 或反斜杠 `\`。理由：git 会给这类路径加引号或转义，按名字做的检查会漏。
  - `agent-config`：任意深度的 `CLAUDE.md`、`AGENTS.md`、`GEMINI.md`、`.mcp.json`，以及任意一段目录名是 `.claude`、`.agents`、`.gemini`、`.codex` 的路径。理由：这些文件会被以后的模型会话当成指令加载。
  - `git-attributes`：任意深度的 `.gitattributes`、`.gitmodules`。理由：它们能让差异显示成二进制，扫描看不见改动。
  - 同一路径同一规则只报一次；一个路径可以同时命中多条规则，各报一次。
- `exitCallViolations({ diff = '' }) → [{ path, rule: 'process-exit' }]`：统一差异里，非测试文件（`isTestPath` 为假）新增的行（以 `+` 开头、不是 `+++` 头）含 `process.exit(`、`process.reallyExit(`、`process.abort(`（点号与括号之间允许空白），每个文件报一次，转人工。理由：模块在导入时退出进程，`node --test` 会把锁定测试报成通过。文件名取 `diff --git a/x b/<路径>` 头里 ` b/` 之后的部分，有 `+++ b/<路径>` 时以它为准（与 15.5 的 `gate-script` 同一解析）；删除文件（`+++ /dev/null`）不报。
- `lockedTestViolations({ role, taskId, changed = [], lockedPaths = [], manifests = [] }) → [{ path, rule }]`，三条规则都拒绝：
  - `other-locked-test`：`changed` 里出现在 `lockedPaths`（目标分支上全部锁定清单列出的文件）里的路径。
  - `manifest-modified`：`changed` 里出现在 `manifests`（目标分支上已有的锁定清单路径）里的路径。
  - `foreign-manifest`：`changed` 里 `.eng/test-locks/` 下、不在 `manifests` 里的新路径；写测试角色（`role === 'test'`）新增的、文件名是本任务清单（`locks-<id>-tests.json` 或以 `locks-<id>-` 开头，`id` 是 `taskId` 小写、或再去掉连字符）且以 `.json` 结尾的除外。
  - 同一路径只按上面的顺序报第一条命中的规则。

CLI 侧（端到端验证）对应的不变式：

16. 调度器取改动路径一律用 `git diff --name-only -z`，取差异一律带 `--text --no-ext-diff --no-textconv`；调度器自己的本地 git 命令不读全局与系统配置（`GIT_CONFIG_GLOBAL=/dev/null`、`GIT_CONFIG_NOSYSTEM=1`）、不认替换对象（`GIT_NO_REPLACE_OBJECTS=1`），机器人令牌只给联网的命令（C1、C2、C5、N6）。
17. 每次合并前用目标分支上的全部锁定清单核对改动（C3）；本机工位跑过的工作区，门禁前删掉 `node_modules` 重装（C4）。
18. 主工作区的指纹再加上 `.git/info/` 下的文件，以及标了 skip-worktree 或 assume-unchanged 的已入库文件（C5）；检查点前也核对目标分支没被别人动过。
19. 总控名下、本进程没在跑的租约，一律当残留收回（P1）。
20. 远端工位交回的交叉评审，在租约能验签之前不自动生效：总控不把评审任务发上看板，也不接受远端的评审租约（`integration.trustRemoteReviews` 为 true 时才接受，N2、N12）。
21. 工位推分支之前先跑密钥扫描；替工位提交时，写测试的只提交测试路径、评审的只提交评审报告（P4）。

## 16. 各自分支传输（v2，`leases.mode === 'branch'`）

所有者 2026-11-29 14:50Z 决定。起因：Claude Code 云端会话推 `refs/eng/board` 被会话的 GitHub 代理拒绝（HTTP 403），读取任意引用都可以。推断每个云端会话只能推平台分配给它的那一个分支（形如 `claude/<slug>`）。同日所有者要求本地机器一起接入：本地机器可以当工位，也可以顶替总控。第 14 节的 `refs/eng/*` 传输保留为 `leases.mode === 'git'`，默认仍是它；第 15 节的全部核对在本节照样生效。

### 16.1 谁推什么

| 角色 | 推送 | 读取 |
|---|---|---|
| 总控（同一时间只有一个在做主） | 只推目标分支 T（`integration.target`） | T、各工位分支 |
| 工位 | 只推自己的工位分支 S，且只做快进推送 | T |

- **工位分支 S**：云端会话用平台分配的会话分支（环境变量 `CONDUCTOR_SESSION_BRANCH`）；本地机器缺省用 `worker/<工位名>`，经仓库部署密钥推送，不经云端代理。总控只扫 `leases.branchPrefixes`（缺省 `["claude/", "worker/"]`）下的分支，跳过 T 本身，每轮最多 `leases.maxSessions`（缺省 50）个。
- **看板** 是 T 上的文件 `.eng/board.json`，由总控提交。工位取 T 后读这个文件，不自己算任务图。
- **工位状态** 是 S 的最新提交的提交说明：首行 `conductor: …`，另有恰好一行 `Conductor-State: <单行 JSON>`。

### 16.2 看板 `.eng/board.json`

`boardPayload(...)`（第 14.7 节）的结果再加这些字段。`targetSha` 填 `null`：看板提交本身就在 T 上，工位以取到的 T 为基线；填 T 的提交会让每次看板提交都改变看板内容。

- `version: 2`
- `integrator: { id, host, epoch, since } | null`：当前做主的总控。`id` 是总控的工位名。
- `claims: { <任务>: { worker, branch, role, family, tier, at, task, history } }`：总控已接受的认领。`task` 是任务快照（字段同 `ready` 的每项），`history` 是该任务的派工历史（同 `history` 的每项）：认领后任务就不在 `ready` 里了，工位开工要用这两项。
- `acks: { <工位>: { sha, task, verdict, reason? } }`：总控对该工位某个状态提交的处理结论。`verdict` 取 `accepted`（认领被接受）、`rejected`（认领或结果被拒）、`settled`（结果已落账）、`expired`（认领过期被收回）。`reason` 经 `scrubModelText` 清洗。
- `workers: { <工位>: <分支> }`：工位名和工位分支的绑定，第一次见到时写入，之后不变。所有者在 `integration.sessionWorkers`（`{ <工位>: <分支> }`）里登记过的，以登记为准。

总控只在看板内容（不看 `generatedAt`）变了时才提交。提交只含 `.eng/board.json` 一个文件，用调度器身份、`--no-verify`，在合并锁里做，做完推 T。工位续约不会让看板变，所以不产生 T 上的提交。

### 16.3 工位状态与一次任务的来回

工位状态：`{ worker, plan, families, caps, renewedAt, pools, lease }`。`lease` 为 `null` 表示空闲，否则是 `{ task, state, role, family, tier, model, headSha?, result? }`。`state` 取 `claim`、`running`、`done`、`failed`、`quota` 之一。

1. 工位空闲，从看板的 `ready` 里去掉 `claims` 已有的任务后跑 `planTick`，取第一个派工，推状态 `claim`。一个工位一次只做一个任务；要并行就多开工位。
2. 总控每轮对每个工位分支调用 `sessionAction`。接受时在 `.eng` 里认领，写 `claims[任务]` 和 `acks[工位] = { sha: 该提交, verdict: 'accepted' }`。拒绝时只写 `acks`。核对与第 15.8 节的远端租约相同：任务在范围里、在看板上、角色由总控重算、家族与档位过路由硬规则、远端评审默认不收。
3. 工位看到自己的认领被接受（`workerStep` 返回 `start`），推状态 `running`，开工；每 `renewMs`（缺省 `ttlMs / 3`）推一次新的 `running` 状态续约。过期按总控自己观察到的提交变化计时（与第 15.8 节 Q7 相同），过期后收回任务为 `interrupted`，写 `acks = { verdict: 'expired' }`。
4. 干完后，工位推结果提交：两个父提交 `[S 的当前提交, 工作提交]`，树取 S 当前提交的树，状态 `done`，`headSha` 为工作提交。失败或额度耗尽推状态 `failed` 或 `quota`，只有一个父提交。
5. 总控确认 `headSha` 存在、并且是 S 当前提交的祖先后，把本地分支 `agent/<工位>/<任务>` 指到它，之后与第 14、15 节的合并完全相同。落账后删掉 `claims[任务]`，写 `acks = { verdict: 'settled' }`。写测试的结果不合进 T，历史里的 `testsBranch` 记工位分支 S（测试提交是 S 的祖先，S 只追加不改写），实现者的工位从 S 取测试提交。绊线触发时结果原样留着，认领和结论都不动，等人工。
6. 工位看到结论后回到空闲。

除了第一次（S 在远端还不存在时以 T 的提交为父），工位的每个状态提交都以远端 S 的当前提交为父，所以推送总是快进，不用 `--force`。

### 16.4 总控做主与顶替

- 同一时间只有看板 `integrator` 写的那个总控做主。其他以 `integrator` 模式运行的总控（例如所有者在线的 Mac）待命：照样读看板和各工位分支，但不接受、不合并、不提交。
- **顶替**：看板没有 `integrator`（第一次运行，或做主的用 `yield` 让位），或者有工位的状态提交（`claim`、`done`、`failed`、`quota`）已经超过 `integration.takeoverAfterMs`（缺省 30 分钟）没有结论，就由待命的总控接手。接手时把 `integrator` 改成自己、`epoch` 加 1，提交并推 T。两个同时接手的，推送只能有一个快进成功，失败的一方重新读看板后继续待命。
- 接手前本地 T 必须与远端 T 相同，或者是远端 T 的祖先（这时先快进）。本地 T 有没推上去的提交时不接手，登记阻塞等人工。
- 做主的总控发现远端 T 的看板写的是别的总控时，停止做主，转为待命；本地有没推上去的提交时登记阻塞。
- 不抢占：云端回来时，本地在做主，云端也只待命，直到本地让位或停下。要让云端重新做主，在本地运行 `node tools/eng/conductor.mjs yield`。

### 16.5 函数接口（`tools/eng/conductor/session.mjs`，纯函数）

- `STATE_PREFIX = 'Conductor-State: '`
- `formatSessionState(state) → string`：`state` 不是普通对象（是 `null`、数组或非对象）时抛 `TypeError`。返回 `conductor: <摘要>\n\nConductor-State: <JSON.stringify(state)>\n`。摘要：`lease` 为空时是 `<worker> 空闲`，否则是 `<worker> <lease.state> <lease.task>`；摘要里的控制字符去掉，长度截到 100 个字符。
- `parseSessionState(message) → object | null`：`message` 不是字符串，或长度超过 65536，返回 `null`。按 `\n` 分行，以 `STATE_PREFIX` 开头的行必须恰好一行，否则返回 `null`。该行去掉前缀和行尾空白后按 JSON 解析，解析失败或结果不是普通对象（`null`、数组、数字、字符串）都返回 `null`。`parseSessionState(formatSessionState(s))` 与 `s` 深相等。
- `sessionBranches(lsRemoteOut, { prefixes = ['claude/', 'worker/'], target, max = 50 }) → [{ branch, sha }]`：解析 `git ls-remote` 的输出（每行 `<sha>\t<引用>`），只留 `refs/heads/` 下、分支名以某个前缀开头、`sha` 是 40 位小写十六进制、分支名不等于 `target` 的。分支名同 `sessionStateProblems` 的分支规则，不合规的去掉。按分支名升序，最多 `max` 个。
- `sessionStateProblems(state, { branch, target, prefixes = ['claude/', 'worker/'], bindings = {}, allow = null }) → string[]`：返回问题列表（中文），没有问题返回 `[]`。
  - `state` 不是普通对象 → 只返回 `['状态不是对象']`。
  - `worker` 不合法 → 问题。规则与第 15.8 节的工位名相同：`/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/`，不含 `..`，不以 `.lock` 结尾。
  - 分支：必须以某个前缀开头，不等于 `target`，只含 `A-Za-z0-9._/-`，长度不超过 200，不含 `..` 或 `//`，不以 `/` 或 `.lock` 结尾 → 否则问题。
  - `allow` 是对象时，`allow[worker] !== branch` → 问题（没登记）。`allow` 是对象时不看 `bindings`。
  - `allow` 不是对象时：`bindings[worker]` 存在且不等于 `branch` → 问题（已绑定在别的分支）；另有别的工位 `w` 满足 `bindings[w] === branch` → 问题（分支已归别的工位）。
  - `lease` 为 `undefined` 或 `null` 时，不再检查 `lease`。
  - 否则 `lease` 必须是普通对象；`task` 合法（规则同工位名）；`state` 属于 `claim|running|done|failed|quota`（必填，不给缺省值）；`family` 属于 `FAMILIES`；`tier` 属于 `strong|build|light`；`role` 属于 `test|implement|review`；`state === 'done'` 时 `headSha` 是 40 位小写十六进制。每条不满足的各报一个问题。
- `sessionAction({ board, worker, tipSha, state }) → { action, task?, reason? }`：总控对一个工位分支当前提交的处理。`claims = board?.claims ?? {}`，`acks = board?.acks ?? {}`，`mine` 是 `claims` 里 `worker` 等于本工位的任务（按任务编号升序）。按顺序判断：
  1. `acks[worker]?.sha === tipSha` → `{ action: 'skip' }`（已处理过）。
  2. `lease` 为空：`mine` 非空 → `{ action: 'drop-claim', task: mine[0], reason }`，否则 `{ action: 'idle' }`。
  3. `mine` 里有不等于 `lease.task` 的任务 → `{ action: 'drop-claim', task: 第一个这样的任务, reason }`。调用方放回该任务后，用更新过的看板再算一次。
  4. `lease.state === 'claim'`：`claims[task]` 存在且 `worker` 不是本工位 → `{ action: 'reject', task, reason }`（理由里有对方工位名）；存在且是本工位 → `{ action: 'track', task }`；不存在 → `{ action: 'claim', task }`。
  5. `lease.state === 'running'`：`claims[task]?.worker === worker` → `{ action: 'track', task }`，否则 `{ action: 'reject', task, reason }`。
  6. `done`、`failed`、`quota`：`claims[task]?.worker === worker` → `{ action: 'settle', task }`，否则 `{ action: 'reject', task, reason }`。
- `workerStep({ board, worker, tipSha, state, localRunning = [], nowMs, renewMs }) → { action, task? }`：工位每轮该做什么。`lease = state?.lease ?? null`，`ack = board?.acks?.[worker]`，`acked = !!tipSha && ack?.sha === tipSha`。
  - `lease` 为空 → `{ action: 'plan' }`。
  - `claim`：没 `acked` → `wait`；`acked`、`ack.verdict === 'accepted'` 且 `board.claims?.[task]?.worker === worker` → `start`；其他情况 → `clear`（被拒，可以在同一轮重新挑任务）。
  - `running`：`localRunning` 里没有这个任务 → `abandon`（工位重启过，活已丢）；`acked` 且 `ack.verdict` 是 `expired` 或 `rejected` → `abandon`；`nowMs - (state.renewedAt ?? 0) >= renewMs` → `renew`；否则 `wait`。
  - `done`、`failed`、`quota`：`acked` → `clear`，否则 `wait`。
  - 返回值除 `plan` 外都带 `task`。`abandon` 表示推空闲状态，由总控放回任务。
- `integratorRole({ board, me, unackedForMs = null, takeoverAfterMs = 1800000 }) → 'active' | 'standby' | 'takeover'`：`board?.integrator` 为空 → `takeover`；`board.integrator.id === me` → `active`；`unackedForMs` 是数字且 `>= takeoverAfterMs` → `takeover`；否则 `standby`。`unackedForMs` 由调用方按自己的时钟算：取所有通过 `sessionStateProblems` 的工位里，等结论等得最久的那个（`sessionAction` 不是 `skip`、`idle`，也不是 `running` 状态的 `track`），再与“远端 T 上次变化到现在”取较小值。做主的总控在合并时 T 会动，所以它忙着跑门禁时不会被顶替；没人等结论时为 `null`。
- `boardChanged(prev, next) → boolean`：`prev` 为空时为 `true`；否则把两者去掉顶层 `generatedAt`，再按键名排序（任意深度）序列化后比较，不同为 `true`。数组保持原顺序。

### 16.6 CLI 侧的不变式（端到端验证）

22. 各自分支模式下，总控只推 T，工位只推自己的 S。工位推送一律是快进，没有 `--force`。端到端试跑里，远端用钩子只放行每个推送者自己的分支，并记下全部推送引用来核对。
23. 看板提交只改 `.eng/board.json`；看板内容没变不提交；工位续约不产生 T 上的提交。
24. 同一个状态提交只处理一次（`acks` 加上进程内的在办集合）；结果的 `headSha` 必须存在、并且是工位分支当前提交的祖先。
25. 工位名和分支的绑定写在看板 `workers` 里，第一次见到时写入；所有者登记的 `integration.sessionWorkers` 优先。别的分支冒用已绑定的工位名会被丢弃并记日志。
26. 同一时间只有一个总控做主（第 16.4 节）；待命的总控不写 `.eng`、不提交、不推送。
27. 本地机器上，工位和总控都在 Claude Code 沙盒外运行（Mac 用 LaunchAgent），用仓库专用的部署密钥推送；总控在别处做主时，本地会话不在本地 `main` 上写 `eng`（第 13 节“事件日志只有一个写入方”）。
