# 工程状态系统（eng）规格 v1

> 本文件是 `tools/eng` 的唯一契约：实现、验收测试、Skills、Hooks 都以它为准。
> 要改行为，先改这里，再改实现与测试。

## 0. 目的

项目的真实状态必须独立于任何一个 Claude 会话存在。`eng` 是一个零依赖的本地命令行工具，负责：

- 机器可读的任务、需求、Agent、测试证据、检查点、阻塞项、Figma、备份记录；
- 断点续传：识别中断任务、保全未提交代码、恢复可执行任务队列；
- 状态文件损坏后的自愈；
- 从状态生成给人看的 `TASKS.md`、`PROGRESS.md`、`HANDOVER.md`、`BLOCKERS.md`、`docs/TRACEABILITY.md`。

原则：**事件日志是事实来源，快照是派生物；状态记录不等于事实，凡“已完成”都要能用代码和测试证据核对。**

## 1. 运行约定

- Node.js ≥ 22，ESM，**只用 `node:` 内置模块**，不引入任何 npm 依赖。入口 `tools/eng/cli.mjs`，库在 `tools/eng/lib/*.mjs`。
- 调用：`node tools/eng/cli.mjs <command> [subcommand] [args] [options]`。
- 根目录解析顺序：`--root <dir>` ＞ 环境变量 `ENG_ROOT` ＞ Git 主工作区根（`git rev-parse --path-format=absolute --git-common-dir` 的上一级，保证任何 worktree 里都写同一份状态）＞ 当前目录。状态目录是 `<root>/.eng`。
- 时钟：环境变量 `ENG_NOW`（ISO 8601）覆盖当前时间，供测试用。
- 操作者 actor：`--actor` ＞ `ENG_ACTOR` ＞ `session:<CLAUDE_CODE_SESSION_ID 前 8 位>` ＞ `cli`。
- 会话 session：`ENG_SESSION` ＞ `CLAUDE_CODE_SESSION_ID` ＞ `nosession`。
- 开机标识 boot：`ENG_BOOT`（测试用，任意字符串）＞ `String(Math.round((Date.now()/1000 - os.uptime())/60))`。两个数字型 boot 相差不超过 2 视为同一次开机；非数字按字符串相等比较。
- 输出：默认是给人看的中文文本；带 `--json` 时 **stdout 只输出一个 JSON 文档**：成功 `{"ok":true,"data":{…}}`，失败 `{"ok":false,"error":{"code":"…","message":"…"}}`。诊断信息一律走 stderr。
- 退出码：`0` 成功；`1` 一般错误；`2` 用法错误；`3` 状态损坏且未修复；`4` 冲突（锁被占、状态流转不合法、已存在）；`5` 校验未通过（verify / audit / checkpoint verify / backup verify）。
- 所有 ID 的字符集：`[A-Za-z0-9._-]`。时间一律 ISO 8601 UTC（`2026-11-25T10:00:00.000Z`）。

## 2. `.eng/` 里的文件

| 路径 | 入库 | 内容 |
|---|---|---|
| `project.json` | 是 | `{schema:1, project_id, name, created_at, baseline:{version,file}, architecture:{version,doc}, phase, backup:{dest?,db_dump_cmd?,keep?}}`。用 `init` 创建，用 `project set` 修改 |
| `events.jsonl` | 是 | 只增不改的事件日志，带哈希链，**唯一事实来源** |
| `state.json` | 是 | 由事件重放得到的快照，可随时重建 |
| `checkpoints/CP-000001.json` | 是 | 检查点清单 |
| `evidence/TR-000001.log` | 是 | 测试输出的尾部（最多 200 行且不超过 64 KB） |
| `runtime/` | 否 | 瞬时：`services.json`（开发服务心跳）、`recovery-report.md`、`session.json` |
| `locks/` | 否 | `state.lock`（全局写锁）、`task-<ID>.lock`（任务锁） |
| `quarantine/` | 否 | `repair` 移走的损坏文件，文件名加时间戳后缀 |

### 2.1 事件

每行一个 JSON：

```json
{"seq":1,"ts":"…","type":"task.added","actor":"…","session":"…","data":{…},"prev":"<上一条的 hash；第一条是 64 个 0>","hash":"<sha256>"}
```

- `seq` 从 1 开始连续递增。
- `hash = sha256( prev + "\n" + canonical({seq,ts,type,actor,session,data}) )`，十六进制小写。
- `canonical(x)`：对象的键递归按字典序排序后 `JSON.stringify`，不加空白。
- 事件类型（`type`）由实现定义，但必须覆盖本规格里所有会改变状态的动作；`state.json` 必须只由事件经**纯函数**重放得到。

### 2.2 快照 `state.json`

```json
{"schema":1,"seq":<已应用到的最后一个 seq>,"head":"<最后一条事件的 hash>",
 "tasks":{},"agents":{},"requirements":{},"blockers":{},"tests":{},"checkpoints":{},
 "figma":{"files":{},"pages":{},"components":{},"token_sets":{}},
 "db":{},"env":{},"backups":{},"counters":{"TR":0,"CP":0,"BK":0,"B":0}}
```

写盘格式：键排序、2 空格缩进（便于 Git 比较）。同一事件序列重放出的文件内容必须逐字节相同。

## 3. 并发与原子性

- **全局写锁**：所有会写状态的命令先拿 `locks/state.lock`。用 `open(path,'wx')` 独占创建，内容 `{pid,session,actor,at}`。拿不到就抖动退避（20–100 ms）重试，最多等 10 秒，超时退出码 4（`state_locked`）。锁文件的 `at` 超过 30 秒视为失效，删掉重拿。`at` 用的是和事件时间戳同一个时钟（`ENG_NOW` 能覆盖），失效与否只看 `at`，不看持有者进程是否还活着。锁文件内容不完整（持有者在创建文件和写入内容之间被杀）时没有 `at` 可看：文件存在超过 2 秒仍读不出 `at`，同样视为失效。命令结束（含异常）必须释放。**长时间操作（跑测试、打备份、调 git）不许持锁**，只在读改写状态的那一小段持锁。
- **追加事件**：持锁后先核对日志最后一行与快照的衔接，再用 `O_APPEND` 的一次 `write` 追加整行并 `fsync`。
- **原子写快照**：写同目录临时文件 → `fsync` → `rename` → `fsync` 目录。
- **崩溃后的状态**：
  - 事件已追加、快照没写：快照落后。任何命令读状态时发现 `state.seq < 最后事件 seq`，自动补放缺的事件（不算错误）。
  - 日志最后一行是半行（写到一半断电）：写命令先把原文件复制到 `quarantine/`，截掉半行再继续，并在 stderr 给出警告；`verify` 只报告 `torn_tail`，不修改。
  - `state.json` 缺失、解析失败、`seq` 比日志还大、或 `head` 对不上：读状态时自动从事件重建，坏文件移到 `quarantine/`。
  - 日志中段哈希链断裂或 seq 不连续：所有命令拒绝执行，退出码 3，提示运行 `repair`。

## 4. 任务

```
Task = {id,title,kind,priority,status,deps[],module?,line?,fps[],accept?,parent?,
        created_at,updated_at,status_reason?,claimed_by?,attempts,notes[],evidence[],
        checkpoint?,branch?,worktree?,in_progress_since?}
```

- `kind`：`infra | freeze | module | chain | feature | fix | review | ops`。`priority`：`P0 | P1 | P2 | P3`（默认 P2）。
- `notes` 只保留最近 20 条 `{ts,actor,text}`。`attempts` 是进入 `in_progress` 的次数。

### 4.1 十种状态与允许的流转

| 从 | 可以到 |
|---|---|
| `pending` | `ready`、`blocked` |
| `ready` | `in_progress`、`blocked`、`pending` |
| `in_progress` | `under_review`、`testing`、`interrupted`、`failed`、`blocked`、`ready` |
| `interrupted` | `in_progress`、`ready`、`blocked`、`failed` |
| `under_review` | `testing`、`in_progress`、`failed`、`interrupted` |
| `testing` | `passed`、`failed`、`in_progress`、`interrupted` |
| `failed` | `in_progress`、`ready`、`blocked` |
| `blocked` | `ready`、`pending` |
| `passed` | `completed`、`in_progress`（需 `--reason`） |
| `completed` | `in_progress`（需 `--reason`） |

规则：

1. **自动就绪**：每次写操作之后，依赖全部处于 `passed` 或 `completed` 的 `pending` 任务自动变 `ready`；有依赖不满足的 `ready` 任务退回 `pending`。没有依赖的新任务加入后立即是 `ready`。
2. **`passed` 要有证据**：必须有至少一条 `result=pass` 的测试记录关联到该任务，且记录时间不早于任务最近一次进入 `in_progress` 的时间（`in_progress_since`）。否则退出码 4，错误码 `evidence_required`。
3. **`completed` 要有检查点**：当前必须是 `passed`，并用 `--checkpoint CP-…` 指定一个存在的检查点；不指定时自动关联“保存时间晚于任务变为 `passed`”的最新检查点，找不到则退出码 4，错误码 `checkpoint_required`。
4. 不合法的流转退出码 4，错误码 `invalid_transition`。`--force --reason <文字>` 可以强行流转，事件里记 `forced:true`。
5. 会话或 Agent 异常退出时，**不许**把它的任务标成完成；只能经 `recover` 或 `task release` 变成 `interrupted` / `ready`。

### 4.2 命令

```
task add --id <ID> --title <t> [--kind k] [--priority P] [--deps A,B] [--module M] [--line n]
         [--fps A1-01,A1-02] [--accept <文字>] [--parent ID]        # ID 已存在：退出码 4（exists）
task list [--status s1,s2] [--kind k] [--module M]
task show <ID>
task set <ID> --status <s> [--reason t] [--evidence TR-…] [--checkpoint CP-…] [--force]
task claim <ID> --agent <agentId> [--ttl <秒，默认 1800>] [--steal]
task release <ID> --agent <agentId> [--to ready|interrupted（默认 interrupted）] [--reason t]
task block <ID> --reason <t>          # 任意未完成状态 → blocked
task unblock <ID>                     # blocked → ready 或 pending（看依赖）
task note <ID> --text <t>
task dep add <ID> <DEP>               # 依赖不存在：退出码 1（dep_unknown）；成环：退出码 4（dep_cycle）
task dep rm <ID> <DEP>
next [--limit N（默认 10）]            # 就绪任务：按 priority、再按 id 排序；不含被活锁占用的
```

`--json` 的数据形状：`task show` → `{task:Task, lock:Lock|null}`；`task list` → `{tasks:[Task]}`；`next` → `{ready:[Task], resumable:[Task]}`，其中 `resumable` 是 `interrupted` 与 `failed` 的任务。

## 5. Agent 与任务锁

```
Agent = {id,role,task,session,boot,branch?,worktree?,files[],expects?,accept?,
         status: active|done|failed|interrupted, registered_at,heartbeat_at,finished_at?,summary?}
Lock  = {task,agent,session,boot,acquired_at,heartbeat_at,ttl_sec}
```

```
agent register --id <agentId> --role <r> --task <ID> [--branch b] [--worktree p]
               [--files <glob,glob>] [--expects <预期输出>] [--accept <验收条件>]
agent heartbeat --id <agentId> [--note t]     # 刷新该 Agent 以及它名下所有任务锁的 heartbeat_at
agent finish --id <agentId> --result done|failed|interrupted [--summary t]
agent list [--active]
```

- `task claim`：任务须为 `ready`、`interrupted` 或 `failed`（`pending` 且依赖已满足时先自动就绪）。成功后状态变 `in_progress`，`attempts+1`，写 `in_progress_since`，独占创建 `locks/task-<ID>.lock`。
- **活锁**：`now - heartbeat_at ≤ ttl_sec` 且 boot 与当前相同。活锁属于别的 Agent 时，`claim` 退出码 4，错误码 `locked`，`--steal` 也不行。
- **死锁**（超时或 boot 不同）：不带 `--steal` 时退出码 4，错误码 `stale_lock`；带 `--steal` 时，先把任务记为 `interrupted`（事件里写明原持有者），再由新 Agent 认领。
- 同一个 Agent 重复 `claim` 等于续期，幂等。
- `task set` 把任务移出 `in_progress`/`under_review`/`testing` 这三个“进行中”状态时，删除任务锁。
- `agent finish`：`done` 不改任务状态（任务状态由 `task set` 管）；`failed`、`interrupted` 会把它名下仍在“进行中”的任务变为 `interrupted` 并删锁。
- 两个进程同时 `claim` 同一个任务，**恰好一个成功**。

## 6. 测试证据

```
test run --task <ID> --suite <name> [--timeout <秒，默认 1800>] [--cwd <dir>] -- <命令> [参数…]
test record --task <ID> --suite <name> --result pass|fail [--cmd c] [--summary s]
            [--log <文件>] [--passed n] [--failed n] [--skipped n]
test list [--task ID] [--last N]
```

```
TestRun = {id:"TR-000001",task,suite,cmd,cwd,started_at,duration_ms,exit_code,
           result: pass|fail|timeout|error, git_head, dirty, log:"evidence/TR-000001.log",
           counts?:{passed,failed,skipped}, summary?}
```

- `test run` 不持全局锁执行命令；输出实时透传，同时把尾部写入 `evidence/`。退出码：命令成功为 0，否则为 1。`--json` 时命令输出走 stderr，stdout 只留 JSON：`{run:TestRun}`。
- 记录自动挂到任务的 `evidence[]`。

## 7. 需求追踪

```
Req = {id,title,module,module_name,domain,line?,release,this_round,
       status: planned|in_progress|implemented|verified|accepted|blocked|deferred|dropped,
       task?,code[],tests[],evidence[],note?,updated_at}
```

```
req import --manifest <manifest.json>   # 读 .modules[].function_points[]；幂等；已有条目只更新标题等元数据，不动 status
req set <FP> [--status s] [--task ID] [--code p1,p2] [--test p1,p2] [--evidence TR-…] [--note t]
req list [--module M] [--status s]
req stats                               # 各状态计数、各模块计数、覆盖率
```

- 导入时 `this_round=true` 的初始状态为 `planned`，否则为 `deferred`。
- `--code`、`--test` 是追加并去重。设为 `verified` 时必须已有至少一条 `pass` 证据和至少一个存在的测试文件路径，否则退出码 4（`evidence_required`）。
- `req stats --json` → `{total, this_round, by_status:{…}, by_module:{M:{total,verified,accepted}}, coverage: (verified+accepted)/this_round}`。

## 8. 阻塞项

```
blocker add --title <t> --kind owner_approval|external_credential|external_review|environment|other
            [--detail d] [--needs <需要谁做什么>] [--affects T1,T2] [--id B-…]
blocker resolve <ID> [--resolution t]
blocker list [--open]
```

ID 默认自动编号 `B-001`。

## 9. 检查点

```
checkpoint save --note <t> [--task ID] [--trigger <原因>] [--todo <未完成事项>]…
                [--commit] [--wip] [--no-git]
checkpoint list [--last N]
checkpoint show <CP>
checkpoint verify [<CP> | --latest]
checkpoint restore <CP> --to <新目录>
```

清单 `checkpoints/CP-000001.json`：

```json
{"schema":1,"id":"CP-000001","saved_at":"…","trigger":"manual","note":"…","actor":"…","session":"…","task":null,
 "baseline_version":"…","architecture_version":"…","phase":"…",
 "git":{"available":true,"base_head":"<保存前的 HEAD 或 null>","branch":"main","dirty":true,
        "changed_files":[{"status":"M","path":"…"}],"worktrees":[{"path":"…","branch":"…","head":"…"}],
        "in_progress_op":null,"commit_requested":true,"tag":"cp/CP-000001",
        "wip_requested":false,"wip_ref":null,"write_error":null},
 "tasks":{"counts":{},"in_progress":[],"interrupted":[],"blocked":[],"next":[]},
 "done_since_last":[],"pending_ops":[],
 "tests":{"last":[],"failing":[]},"blockers_open":[],
 "env":{},"db":{},"services":{},
 "resume":{"preconditions":[],"recommended_next":[],"instructions":"node tools/eng/cli.mjs recover"},
 "sha256":"<去掉本字段后的 canonical 内容的 sha256>"}
```

- `changed_files` 最多 500 条。`in_progress_op` 由 `.git` 里的 `MERGE_HEAD`、`rebase-merge`/`rebase-apply`、`CHERRY_PICK_HEAD`、`REVERT_HEAD`、`BISECT_LOG` 判断，取值 `merge|rebase|cherry-pick|revert|bisect|null`。
- 顺序：先写清单文件和事件，再做 Git 操作。
- `--commit`：`git add -A` → `git commit -m "checkpoint(CP-000001): <note>"` → `git tag cp/CP-000001`。提交哈希不回写清单，读的时候用标签解析。没有改动可提交时仍然打标签（指向当前 HEAD）。
- `--wip`：**不动索引、不动工作区、不动分支**。用临时索引（`GIT_INDEX_FILE`）`git add -A` → `write-tree` → `commit-tree`（父提交是 HEAD，没有 HEAD 就无父）→ `git update-ref refs/eng/wip/CP-000001 <commit>`。
- Git 写入失败（例如沙盒禁止写 `.git`）**不算命令失败**：清单保留，`git.write_error` 写明原因，退出码 0，`--json` 里 `git_written:false`。之后可用 `checkpoint commit <CP>` 重试 Git 那几步。
- 没有 Git 仓库或带 `--no-git`：`git.available=false`，其余照常。
- `--json` → `{checkpoint:<清单>, git_written:bool, commit:<解析出的提交或 null>, wip_commit:<或 null>}`。
- `verify`：重算 `sha256`；清单要求过提交或 WIP 且没有 `write_error` 时，对应的标签 / ref 必须能解析到存在的对象。给出漂移：`{commits_since, dirty_files}`。任何一项不过，退出码 5。`--json` → `{id, ok, problems:[{code,detail}], drift}`。错误码：`checkpoint_file_missing`、`checkpoint_hash_mismatch`、`checkpoint_tag_missing`、`checkpoint_wip_missing`。
- `restore`：只读操作。把检查点的内容（优先 WIP ref，其次标签）用 `git archive | tar -x` 释放到 `--to`（必须不存在或为空目录，且不在 `<root>` 里的已跟踪路径上）。绝不改动当前工作区。

## 10. 校验、修复、核对

```
verify      # 状态文件自身是否完好
repair      # 修复状态文件
audit       # 状态记录与真实情况是否一致
```

**verify** `--json` → `{ok, problems:[{code,detail}], warnings:[{code,detail}], events:<条数>, head}`。
错误码：`project_missing`、`events_missing`、`torn_tail`、`chain_broken`、`seq_gap`、`state_missing`、`state_unparseable`、`state_mismatch`（重放结果与快照不一致）、`checkpoint_hash_mismatch`、`checkpoint_file_missing`。
`state_behind` 只是警告。有 problems 时退出码 5。`verify` 不修改任何文件。

**repair** 依次做：截掉半行；重建快照；日志中段损坏时，把坏文件复制到 `quarantine/`，在这些副本里找完好的日志——`--from <文件>` 指定的那份、`git show HEAD:.eng/events.jsonl`、最近几个 `cp/*` 标签里的那份、损坏文件自身完好的前缀（非空时）——取其中哈希链完整且最长的一份恢复（一样长时按上面的顺序），并追加一条 `repair.restored` 事件，写明恢复到的 seq 和丢失的范围。`--json` → `{actions:[…], restored_from, lost_after_seq}`。一份完好的副本都找不到（或只能恢复出零条事件）时不做任何恢复，退出码 3，由人用 `--from` 指定。

**audit** `--json` → `{ok, problems:[{code,subject,detail}]}`，有问题退出码 5。检查：

| 错误码 | 含义 |
|---|---|
| `passed_without_evidence` | `passed`/`completed` 的任务没有有效的 `pass` 证据 |
| `evidence_log_missing` | 测试记录指向的日志文件不存在 |
| `completed_without_checkpoint` | `completed` 的任务没有关联检查点，或检查点文件不存在 |
| `in_progress_without_lock` | “进行中”的任务没有任务锁 |
| `lock_without_task` | 有锁，但任务不存在或不在“进行中” |
| `agent_active_task_mismatch` | Agent 是 active，但它的任务不在“进行中” |
| `req_code_missing` / `req_test_missing` | 需求引用的代码 / 测试路径不存在 |
| `req_verified_without_evidence` | `verified`/`accepted` 的需求没有 `pass` 证据 |
| `dep_unknown` / `dep_cycle` | 依赖指向不存在的任务 / 依赖成环 |

## 11. 恢复

```
recover [--dry-run] [--no-wip] [--assume-dead <session 或 all>]
```

新会话的第一条命令。步骤：

1. 校验状态文件；能自愈的自愈（半行、快照），需要 `repair` 的调用同样的逻辑；记下做了什么。
2. 读 Git：HEAD、分支、未提交文件、所有 worktree、进行到一半的合并 / 变基等。
3. 工作区有未提交改动且没带 `--no-wip`：做一次 `checkpoint save --wip --trigger recover`，把未提交内容保全到隐藏 ref。失败不致命，写进报告。**不提交、不清理、不重置。**
4. 找出中断的任务：处于“进行中”三种状态，且（没有任务锁，或锁已死，或 `--assume-dead` 命中它的 session）。把它们改为 `interrupted`，对应的 Agent 记为 `interrupted`。别的会话持有的活锁一律不碰，单独列出。
5. 跑 `audit`。
6. 校验最新检查点。
7. 环境：与上次 `env snapshot` 比较，列出差异和缺失项。
8. 服务：读 `runtime/services.json`，`updated_at` 在 15 秒内算新鲜。
9. Figma：列出记录的文件与各状态计数，并标明 `reverify_required:true`（必须回到真实 Figma 核对，不能只信记录）。
10. 重算就绪队列，给出按顺序的下一步。

`--dry-run` 时第 3、4 步只报告不执行。每次运行都把给人看的报告写到 `runtime/recovery-report.md`。

`--json` 的数据：

```json
{"integrity":{"ok":true,"repaired":[],"problems":[]},
 "git":{"available":true,"head":"…","branch":"…","dirty":false,"changed_count":0,"changed_files":[],
        "worktrees":[],"in_progress_op":null,"wip_snapshot":{"created":false,"ref":null,"error":null}},
 "interrupted":[{"task":"…","title":"…","prev_agent":"…","reason":"no_lock|stale_lock|assume_dead"}],
 "active_foreign":[{"task":"…","agent":"…","session":"…","heartbeat_age_sec":0}],
 "audit":{"ok":true,"problems":[]},
 "checkpoint":{"latest":null,"ok":true,"problems":[],"drift":null},
 "env":{"diffs":[],"missing":[]},
 "services":{"fresh":false,"services":[]},
 "db":{},
 "figma":{"files":[],"counts":{},"reverify_required":true},
 "blockers":{"open":[]},
 "queue":{"ready":[],"resumable":[]},
 "next_actions":["…"]}
```

`recover` 本身不因为发现问题而失败：只要报告生成了就退出码 0；状态损坏且修不好才是 3。

## 12. 其余命令

```
init --project-id <id> --name <n> [--baseline-version v] [--baseline-file f] [--arch-version v] [--phase p]
        # 已初始化：不改动，退出码 0，data.created=false
project show | project set [--phase p] [--baseline-version v] [--baseline-file f] [--arch-version v]
                           [--arch-doc f] [--backup-dest d] [--db-dump-cmd c] [--backup-keep n]
status      # 概览：项目、阶段、各状态任务数、进行中与中断的任务、未解决阻塞、最近检查点、Git 概况
render      # 重新生成给人看的文档（见 12.1）
env snapshot | env check
db set [--migration-version v] [--migrated-at ts] [--backup-at ts] [--note t] | db show
figma upsert --kind file|page|component|token_set --id <id> --json '<对象>' | figma remove --kind k --id i | figma show
        # 这里的 --json 后面跟的是载荷（以 { 开头）；想同时要 JSON 输出，再单独加一个 --json
session start      # 给会话启动 Hook 用：打印一段简短的中文状态和“先走恢复流程”的提示。永远退出码 0，1 秒内返回，只读
session end        # 给会话结束 Hook 用：做一次不提交的检查点（trigger=session_end）。永远退出码 0
backup create [--dest d] [--label t] | backup list | backup verify <目录> | backup restore <目录> --to <新目录> | backup prune [--keep n]
```

`status --json` → `{project, counts:{<status>:n}, in_progress:[…], interrupted:[…], blocked:[…], blockers_open:[…], checkpoint_latest:{id,saved_at,note}|null, git:{available,head,branch,dirty,changed_count}, requirements:{this_round,verified,accepted,coverage}}`。

`env snapshot` 记录这些工具的版本（取不到记 `null`）：`node`、`npm`、`pnpm`、`git`、`python3`、`sqlite3`，以及 `<root>/.tools/` 下存在的 `postgres`、`micromamba`；再加 `platform`、`arch`、`cpus`、`mem_gb`。内容没变不写事件。`env check --json` → `{diffs:[{tool,was,now}], missing:[…]}`，`missing` 检查 `node_modules`（存在 `package.json` 时）与 `.tools`（快照里有 `.tools` 下的工具时）。

### 12.1 render

确定性输出：状态不变时重复运行不产生任何差异（不写当前时间，只用状态里的时间）。

| 文件 | 方式 |
|---|---|
| `TASKS.md` | 整个文件由工具生成。按状态分节，每节是表格：ID、标题、类型、优先级、依赖、模块、认领者、证据、检查点 |
| `PROGRESS.md`、`HANDOVER.md`、`BLOCKERS.md` | 只替换 `<!-- eng:auto:start -->` 与 `<!-- eng:auto:end -->` 之间的内容，标记之外的人工内容原样保留；文件不存在则用模板创建；标记缺失则在文件末尾追加自动区 |
| `docs/TRACEABILITY.md` | 整个文件由工具生成。先给总计与覆盖率，再按模块列表：功能点、标题、期、状态、任务、代码、测试、证据 |

`PROGRESS.md` 自动区：各状态任务数、需求覆盖率、最近 10 个检查点、最近 10 条测试记录。`HANDOVER.md` 自动区：当前阶段、进行中 / 中断的任务及其 Agent / 分支 / worktree、未解决阻塞、最近检查点、推荐的下一批任务、恢复指令。`BLOCKERS.md` 自动区：未解决与已解决的阻塞项表格。

### 12.2 backup

- 目的地：`--dest` ＞ `ENG_BACKUP_DIR` ＞ `project.json` 的 `backup.dest` ＞ `<root>/.backups`。
- `create` 在 `<dest>/<project_id>/BK-<YYYYMMDD-HHMMSS>/` 下生成：
  - `repo.bundle`：`git bundle create … --all`（含分支、标签、`refs/eng/*`）；
  - `worktree.tar.gz`：主工作区里“已修改或未跟踪且未被忽略”的文件（未提交的工作）；其余 worktree 各自一份 `worktrees/<序号>.tar.gz`；
  - `eng-state.tar.gz`：`.eng/`（不含 `runtime`、`locks`、`quarantine`）；
  - `db/`：`project.json` 配了 `backup.db_dump_cmd` 时执行它（环境变量 `ENG_DB_DUMP_OUT` 指向输出文件）；没配或失败时写 `db/SKIPPED.txt` 说明原因；
  - `MANIFEST.json`：`{schema:1,id,created_at,project_id,label,git_head,files:[{path,size,sha256}],excluded_secrets:[…],sha256}`。
- **密钥不进备份**：打包时排除 `.env`、`.env.*`（`.env.example` 除外）、`*.pem`、`*.key`、`*.p12`、`id_rsa*`、`id_ed25519*`，排除掉的路径列在 `excluded_secrets`。
- `verify`：逐个文件重算哈希，核对清单自身的哈希，并运行 `git bundle verify`。不过则退出码 5。`--json` → `{ok, problems:[…]}`。
- `restore`：`--to` 必须不存在或为空，且不能是 `<root>` 或其上级。`git clone repo.bundle <to>`，再把 bundle 里的 `refs/eng/*` 与标签取回，解开 `worktree.tar.gz` 与 `eng-state.tar.gz`，最后在新目录里跑 `verify`。`--json` → `{restored_to, git_head, verify_ok, problems}`。**绝不写原项目目录。**
- `prune`：每个项目只留最近 `keep` 份（默认 10）。
- 备份记录写入状态（事件 `backup.created`）。

## 13. 目录与测试

```
tools/eng/cli.mjs            入口：解析参数、分发、统一的错误与退出码
tools/eng/lib/*.mjs          store（锁、事件、原子写）、reducer、tasks、agents、tests、reqs、checkpoint、git、recover、render、backup…
tools/eng/tests/*.test.mjs   验收测试（node:test），黑盒：只通过命令行和 .eng/ 里的文件观察
tools/eng/tests/helpers.mjs  测试辅助：建临时项目、跑命令
```

- 测试命令：`node --test "tools/eng/tests/*.test.mjs"`（或 `pnpm test:eng`）。Node 22.23 不再把目录参数展开成其中的测试文件，所以要写成带通配符的形式。
- 每个测试用例在 `$TMPDIR` 下建独立的临时目录（需要 Git 时在里面 `git init`），用 `--root` 或 `ENG_ROOT` 指过去，结束后清理。**测试不得读写真实项目的 `.eng/` 与 `.git/`。**
- 测试里用 `ENG_NOW`、`ENG_SESSION`、`ENG_BOOT`、`ENG_ACTOR` 控制时间与身份。
