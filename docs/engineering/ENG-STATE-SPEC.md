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
- 操作者 actor：`--actor` ＞ `ENG_ACTOR` ＞ Antigravity 环境（`ANTIGRAVITY_LS_ADDRESS` 或 `ANTIGRAVITY_PROJECT_ID` 非空时为 `gemini`）＞ `session:<CLAUDE_CODE_SESSION_ID 前 8 位>` ＞ `cli`。
- 会话 session：`ENG_SESSION` ＞ `CLAUDE_CODE_SESSION_ID` ＞ `nosession`。
- 开机标识 boot：`ENG_BOOT`（测试用，任意字符串）＞ `String(Math.round((Date.now()/1000 - os.uptime())/60))`。两个数字型 boot 相差不超过 2 视为同一次开机；非数字按字符串相等比较。
- 输出：默认是给人看的中文文本；带 `--json` 时 **stdout 只输出一个 JSON 文档**：成功 `{"ok":true,"data":{…}}`，失败 `{"ok":false,"error":{"code":"…","message":"…"}}`。诊断信息一律走 stderr。
- 校验类命令（`verify` / `audit` / `checkpoint verify` / `backup verify`）没通过时同样算失败：退出码 5，信封是 `{"ok":false,"error":{"code","message"},"data":{…}}`，`error.code` 依次为 `verify_failed`、`audit_failed`、`checkpoint_verify_failed`、`backup_verify_failed`；校验结果（含 `problems`）照常放在 `data` 里，形状与通过时相同。
- 退出码：`0` 成功；`1` 一般错误；`2` 用法错误；`3` 状态损坏且未修复；`4` 冲突（锁被占、状态流转不合法、已存在）；`5` 校验未通过（verify / audit / checkpoint verify / backup verify）。
- 所有 ID 的字符集：`[A-Za-z0-9._-]`。`__proto__` 是保留名，不能当 ID（`invalid_id`，退出码 2）；`constructor`、`toString` 这类与 JavaScript 内置属性同名的 ID 按普通 ID 处理——实现里按 ID 取状态一律只看对象自己的属性，指向不存在的对象时照常报“不存在”。时间一律 ISO 8601 UTC（`2026-11-25T10:00:00.000Z`）。

## 2. `.eng/` 里的文件

| 路径 | 入库 | 内容 |
|---|---|---|
| `project.json` | 是 | `{schema:1, project_id, name, created_at, baseline:{version,file}, architecture:{version,doc}, phase, backup:{dest?,db_dump_cmd?,keep?}}`。用 `init` 创建，用 `project set` 修改 |
| `events.jsonl` | 是 | 只增不改的事件日志，带哈希链，**唯一事实来源** |
| `state.json` | 是 | 由事件重放得到的快照，可随时重建 |
| `checkpoints/CP-000001.json` | 是 | 检查点清单 |
| `evidence/TR-000001.log` | 是 | 测试输出的尾部（最多 200 行且不超过 64 KB），写盘前已脱敏，独占创建、不覆盖（见 §6） |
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

- **全局写锁**：所有会写状态的命令先拿 `locks/state.lock`。用 `open(path,'wx')` 独占创建，内容 `{pid,session,actor,at,token}`，`token` 是每次拿锁时新生成的随机令牌，用来认出这把锁是谁的。拿不到就抖动退避（20–100 ms）重试，最多等 10 秒，超时退出码 4（`state_locked`）。锁文件的 `at` 超过 30 秒视为失效。`at` 用的是和事件时间戳同一个时钟（`ENG_NOW` 能覆盖），失效与否只看 `at`，不看持有者进程是否还活着。锁文件内容不完整（持有者在创建文件和写入内容之间被杀）时没有 `at` 可看：文件存在超过 2 秒（按文件的修改时间，真实时钟）仍读不出 `at`，同样视为失效。命令结束（含异常）必须释放。**长时间操作（跑测试、打备份、调 git）不许持锁**，只在读改写状态的那一小段持锁。
  - **接管失效锁必须串行、核对令牌**：先用 `'wx'` 独占创建“破锁锁” `locks/state.lock.break`；持有它时重读 `state.lock`，还是刚才判定失效的那一份（内容含令牌、inode 都没变）并且仍然失效，才删除它；然后放掉破锁锁，照常用 `'wx'` 抢锁。这样即使多个等待者同时判定同一把锁失效，也只有一个能删掉它，谁都不会删掉别人刚抢到的新锁。破锁锁只在这一小段持有；它存在超过 10 秒（按文件的修改时间，真实时钟）视为遗留（持有者在接管途中被杀），可以删除（先改名到唯一的名字、核对挪走的正是那一份再删）。
  - **释放只删自己的锁**：释放时令牌与自己的相同才删；锁已被别人接管（本进程持锁超过 30 秒被判失效）就不动它。
  - **写之前核对锁仍属于自己**：截掉半行、追加事件、写快照、`repair` 改写日志之前，都再读一次 `state.lock`，令牌不是自己的就报错退出（退出码 4，错误码 `state_lock_lost`），什么都不写。读路径上顺手重建快照时发现锁已被接管，只是不写回。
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
2. **`passed` 要有证据**：必须有至少一条 `result=pass` 的测试记录关联到该任务——记录的 `task` 等于该任务（别的任务的记录不算，即使挂在了它的 `evidence[]` 上）——且记录时间不早于任务最近一次进入 `in_progress` 的时间（`in_progress_since`）。否则退出码 4，错误码 `evidence_required`。
   - `task set --evidence TR-…` 指定的记录必须属于本任务：记录不存在退出码 1（`not_found`）；属于别的任务退出码 4（`evidence_mismatch`），不论设成什么状态、带不带 `--force`，状态不变、记录也不挂上去。
   - 设为 `passed` 时显式给了 `--evidence`，这一条本身就必须是上面说的有效证据（`pass`、属于本任务、不早于 `in_progress_since`），否则 `evidence_required`；没给时任务名下有一条有效的就行。
3. **`completed` 要有检查点**：当前必须是 `passed`，并用 `--checkpoint CP-…` 指定一个存在的检查点；不指定时自动关联“保存时间晚于任务变为 `passed`”的最新检查点，找不到则退出码 4，错误码 `checkpoint_required`。
4. 不合法的流转退出码 4，错误码 `invalid_transition`。`--force --reason <文字>` 可以强行流转，事件里记 `forced:true`。
5. 会话或 Agent 异常退出时，**不许**把它的任务标成完成；只能经 `recover` 或 `task release` 变成 `interrupted` / `ready`。

### 4.2 命令

```
task add --id <ID> --title <t> [--kind k] [--priority P] [--deps A,B] [--module M] [--line n]
         [--fps A1-01,A1-02] [--accept <文字>] [--parent ID]        # ID 已存在：退出码 4（exists）
task list [--status s1,s2] [--kind k] [--module M]
task show <ID>
task set <ID> --status <s> [--reason t] [--evidence TR-…（只能是本任务的记录）] [--checkpoint CP-…] [--force]
task claim <ID> --agent <agentId> [--ttl <秒，默认 1800>] [--steal] [--claim-ttl <秒，默认 21600>] [--no-remote-claim]
task release <ID> --agent <agentId> [--to ready|interrupted（默认 interrupted）] [--reason t]   # 只有持有者能释放，否则退出码 4（locked）
task block <ID> --reason <t>          # 任意未完成状态 → blocked
task unblock <ID>                     # blocked → ready 或 pending（看依赖）
task note <ID> --text <t>
task dep add <ID> <DEP>               # 依赖不存在：退出码 1（dep_unknown）；成环：退出码 4（dep_cycle）
task dep rm <ID> <DEP>
next [--limit N（默认 10）] [--local]  # 就绪任务：按 priority、再按 id 排序；不含被活锁占用的；启用 §5.1 时还去掉别处占着的（--local 不查远端）
```

`--json` 的数据形状：`task show` → `{task:Task, lock:Lock|null}`；`task list` → `{tasks:[Task]}`；`next` → `{ready:[Task], resumable:[Task]}`，其中 `resumable` 是 `interrupted` 与 `failed` 的任务；启用 §5.1 时另带 `taken:[{id,via:claim|pr,…}]` 与 `remote:{branch,claims_checked,prs_checked,warnings}`。

## 5. Agent 与任务锁

```
Agent = {id,role,task,session,boot,branch?,worktree?,files[],expects?,accept?,
         status: active|done|failed|interrupted, registered_at,heartbeat_at,finished_at?,summary?}
Lock  = {task,agent,session,boot,acquired_at,heartbeat_at,ttl_sec}
```

```
agent register --id <agentId> --role <r> --task <ID> [--branch b] [--worktree p]
               [--files <glob,glob>] [--expects <预期输出>] [--accept <验收条件>]
agent heartbeat --id <agentId> [--note t]     # 刷新该 Agent 以及它名下所有任务锁的 heartbeat_at（锁的 session 不变）
agent finish --id <agentId> --result done|failed|interrupted [--summary t]
agent list [--active]
```

- `task claim`：任务须为 `ready`、`interrupted` 或 `failed`（`pending` 且依赖已满足时先自动就绪），且依赖全部通过。成功后状态变 `in_progress`，`attempts+1`，写 `in_progress_since`，创建 `locks/task-<ID>.lock`。
- **任务锁文件的创建、续期、删除都在全局写锁之内做**，与对应的事件（`task.claimed`、`task.status`、`task.interrupted`、`agent.heartbeat`、`agent.finished`）在同一个临界区里：全局写锁一释放，进行中的任务就一定已有锁、离开进行中的任务就一定已没有锁。互斥仍由全局写锁保证，任务锁文件是“持有者还活着”的凭据。
- **删锁只删持有者本人的那一把**：`task set` 离开进行中、`task block` 删的是流转之前 `claimed_by` 的锁，`task release` 删的是释放者自己的锁，`agent finish` 删的是该 Agent 的锁，`recover` 删的是它判定为死的那把；锁文件已归别的 Agent 时一律不动（状态里没有记录持有者时，有锁就删）。
- **活锁**：`now - heartbeat_at ≤ ttl_sec` 且 boot 与当前相同。活锁属于别的 Agent 时，`claim` 退出码 4，错误码 `locked`，`--steal` 也不行。
- **死锁**（超时或 boot 不同）：不带 `--steal` 时退出码 4，错误码 `stale_lock`；带 `--steal` 时，先把任务记为 `interrupted`（事件里写明原持有者），再由新 Agent 认领。
- 同一个 Agent 重复 `claim` 等于续期，幂等（不改状态、`attempts` 与 `in_progress_since` 不变）。锁文件丢了而任务仍记在它名下（`claimed_by` 是它）时也一样：直接重建它的锁，不报 `stale_lock`、不需要 `--steal`。
- **锁里的 `session` 是“持有者在哪个会话里跑”，只在认领时定**：`task claim`（新认领、`--steal` 接手、同一个 Agent 重复认领续期）与 `task set` 从非进行中进入进行中，执行命令的就是持有者本人，`session` 记当前会话（后者是新的认领：残留的旧锁文件不作数，`acquired_at`、`ttl_sec` 也重新计）。别人也可能执行的写锁操作——`task set` 在三个“进行中”状态之间互转、`agent heartbeat`、下一条的按会话自动续期——只续心跳（`heartbeat_at`、`boot`），持有者没变就不改 `session`、`acquired_at`、`ttl_sec`。所以别的会话、终端里（`nosession`）的手工命令不会把锁的会话改成自己的：否则真正干活的会话不再续它，过了 `ttl_sec` 被自己的 `recover` 标成 `interrupted`，改写者的会话反倒一直替一个可能已死的持有者续锁。
  - 进行中状态互转时锁文件丢了要重建：`session` 记该 Agent 登记时的会话（`agent register` 记下的 `Agent.session`），没登记过才记当前会话。
  - 持有者换了会话（例如会话重启后会话 ID 变了）而锁还活着时，用同一个 Agent 重复 `claim`，把锁接到当前会话。
- **按会话自动续期**：任何 eng 命令执行时（包括会话 Hook 调用的 `session start` 与 `checkpoint save --if-changed`，以及只读命令和失败的命令），都把锁文件里 `session` 等于当前会话、且 boot 与当前相同的任务锁的 `heartbeat_at` 续到现在——即使已经超过 `ttl_sec`：本会话还在执行命令，说明它还活着。只改锁文件（`heartbeat_at`、`boot`；`task`、`agent`、`session`、`acquired_at`、`ttl_sec` 不变），不写事件、不改任务状态。续期在全局写锁之内做；短时间内（`session start` 300 毫秒，其余 2 秒）拿不到全局写锁就跳过，下一条命令再续；心跳已经等于当前时间的不重写。会话是 `nosession`（既没有 `ENG_SESSION` 也没有 `CLAUDE_CODE_SESSION_ID`）时不续：没有可靠的会话身份。别的会话的锁、boot 不同（重启之前留下）的锁都不续。
  - 代价：同一会话里的子代理与 Workflow Agent 共用会话 ID，其中一个死了，它的锁也会随会话里别的命令一直续着。处理办法：`agent finish --id <它> --result interrupted`、`task release`，或 `recover --assume-dead <本会话 ID>`。
- `task set` 把任务移出 `in_progress`/`under_review`/`testing` 这三个“进行中”状态时，删除任务锁。
- `agent finish`：`done` 不改任务状态（任务状态由 `task set` 管）；`failed`、`interrupted` 会把它名下仍在“进行中”的任务变为 `interrupted` 并删锁。
- 两个进程同时 `claim` 同一个任务，**恰好一个成功**。全局写锁上留着一把失效的锁（持有者被杀）时也一样（见 §3 的接管规则）。

### 5.1 跨分支领取锁（eng-claims）

本地任务锁只在同一个工作区里互斥。各个云端会话在自己的分支上认领，别的分支合进 `main` 之前互相看不到（2026-12-03 PR #31 与 #35 撞车）。所以领取还要在所有 Agent 都能看到的地方登记：远端仓库的 `eng-claims` 分支。

- **启用条件**：工作区有远端 `origin`（`ENG_CLAIMS_REMOTE` 可换）且没有设 `ENG_CLAIMS=off`。没有远端时（例如测试用的临时目录）行为与以前完全一样。
- **分支内容**：只有 `README.md` 和 `claims.json`：`{version:1, claims:{<任务ID>: Claim}}`，`Claim = {task, agent, branch, session, actor, claimed_at, heartbeat_at, ttl_sec, prev?}`。`branch` 是领取者当时的工作分支。这个分支只由 eng 命令写，不合并进 `main`，不 force push。
- **原子性**：每次写入都是“拉取 `eng-claims` → 在它上面做一个新提交 → 普通推送”。推送必须快进，两个 Agent 同时写，恰好一个成功；被拒的一方重新拉取再判断，最多 6 次。整个过程用 `hash-object`、`mktree`、`commit-tree` 完成，不动工作区、索引和当前分支。本地缓存在私有引用 `refs/eng/claims`。
- **自己的领取**：只按工作分支判定，分支相同才算自己的（不同会话常复用 `claude`、`gemini` 这类 Agent 名，按 Agent 判定会让别的分支改写、撤掉原持有者的领取）。游离 HEAD 时才退而按 Agent 判定，且只认同样没有分支的记录。
- **过期**：`now - heartbeat_at > ttl_sec`（默认 21600 秒，即 6 小时；`--claim-ttl` 可改）就算放弃，别人可以接手，新记录的 `prev` 写明原领取者。
- **`task claim`**：先抢远端锁，再做本地认领（§5 原有规则不变）。
  - 别的分支持有未过期的领取：退出码 4，错误码 `claimed_elsewhere`，`--steal` 也不行；换一个任务。
  - 自己的领取：续期（心跳记为现在，`claimed_at` 不变）。
  - 拉取或推送失败（网络、权限、远端钩子或规则集拒绝）：退出码 1，错误码 `claims_unreachable`；连续 6 次因争用被拒：退出码 1，错误码 `claims_contended`，稍后重试。联网的 git 命令用英文输出、不弹凭据提示，30 秒（`ENG_CLAIMS_TIMEOUT_MS`）不完成按失败处理，不做本地认领（宁可不领，也不在看不见别人的情况下开工）。确认没有别的 Agent 并行时，可以加 `--no-remote-claim` 只做本地认领。
  - 本地认领失败（任务不是就绪、依赖未通过等）时撤掉刚抢到的远端领取。
- **`task release`**：成功后撤掉本分支在 `eng-claims` 上的领取；联网失败只提示，过期后自动失效。任务完成（`passed`、`completed`）时**不**撤：分支的 PR 合并前 `main` 上它仍是就绪，领取要一直留到过期，之后靠下一条的 PR 过滤兜底。
- **`next`**：在本地就绪与可接续列表里，去掉 ① `eng-claims` 上别的分支持有的未过期领取，② 标题里带任务编号、且不是本分支的已开 PR（编号前后不能紧挨字母、数字或连字符，所以 `XR-FIX-A` 不算 `FIX-A`）。已开 PR 依次从 `ENG_OPEN_PRS_FILE`（JSON 数组，离线与测试用）、`gh api`、带 `GH_TOKEN`/`GITHUB_TOKEN` 的 REST 读取，仓库由远端 URL 推出（`ENG_GITHUB_REPO=owner/repo` 可覆盖）。读不到时只在输出里警告，不拦；`--local` 跳过这两项检查。
- **续期**：`claims renew` 把本分支名下未过期的领取心跳记为现在；`checkpoint save`（包括 Stop 钩子自动保存）结束后，本地缓存显示本分支有领取且心跳超过 30 分钟时自动续期一次，失败不影响检查点。
- **其余命令**：`claims list [--all]` 列出（`--all` 含已过期）；`claims release <ID>` 撤销自己的领取（别人的、未过期的拒绝，错误码 `claimed_elsewhere`）。
- **不走远端领取的调用方**：`tools/eng/github`（合并后在 `main` 上补记账与分派）与本机调度器 `conductor.mjs`（在 `main` 上用自己的 git 租约互斥，环境里没有推送凭据）调用 eng 时设 `ENG_CLAIMS=off`。
- **领取后的固定动作**：领到后立刻提交、推送工作分支，并向 `main` 开一个标题含 `[<任务ID>]` 的草稿 PR；一个 PR 做多个任务时标题写全所有编号。这样即使 `eng-claims` 出问题，`next` 的 PR 过滤和人工查看 PR 列表也能看出谁在做。

## 6. 测试证据

```
test run --task <ID> --suite <name> [--timeout <秒，默认 1800>] [--cwd <dir>] -- <命令> [参数…]
test record --task <ID> --suite <name> --result pass|fail [--cmd c] [--summary s]
            [--log <文件>] [--passed n] [--failed n] [--skipped n]
test list [--task ID] [--last N]
```

```
TestRun = {id:"TR-000001",task,suite,cmd,cwd,worktree,started_at,duration_ms,exit_code,
           result: pass|fail|timeout|error, git_head, dirty, log:"evidence/TR-000001.log",
           counts?:{passed,failed,skipped}, summary?}
```

- `test run` 不持全局锁执行命令；输出实时透传，同时把尾部写入 `evidence/`。退出码：命令成功为 0，否则为 1。`--json` 时命令输出走 stderr，stdout 只留 JSON：`{run:TestRun}`。
- 记录自动挂到任务的 `evidence[]`。
- **工作树**：`<root>` 总是主工作区（§1），状态也总写主工作区的 `.eng`；但证据按调用者所在的工作树记，依次取：`--cwd` 所在的工作树（给了 `--cwd` 时）、当前目录所在的工作树、`<root>` 所在的工作树，前两者都必须与 `<root>` 属于同一个仓库（共用同一个 `git-common-dir`），否则跳过。`git_head`、`dirty` 在命令开始前从这个工作树读；`worktree` 记它相对主工作区根的路径，主工作区记 `"."`，`<root>` 不是 Git 仓库时记 `null`。`test run` 不带 `--cwd` 时，命令在调用者所在工作树里与 `<root>` 对应的目录执行（通常就是该工作树的根；调用者不在本仓库里时是 `<root>`）。`cwd` 记命令工作目录相对 `<root>` 的路径。`test record` 同样按当前目录所在的工作树记 `cwd`、`worktree`、`git_head`、`dirty`。
- **进程与超时**：命令在独立的进程组里执行（POSIX 上以 detached 方式启动）。结果以直接子进程的 `exit` 为准：退出码 0 记 `pass`，否则记 `fail`（被信号结束时 `exit_code` 为 `null`，`summary` 注明信号）；无法启动（命令不存在、工作目录不存在或不是目录等）记 `error`，`summary` 写明原因。命令退出后最多再等 2 秒收尾输出（管道都关了就不等），然后关闭管道：仍占着输出管道的后台进程不再等，也不终止，`summary` 里注明。超过 `--timeout`：先对整个进程组发 `SIGTERM`，宽限 3 秒后仍有进程没退出就对整个进程组发 `SIGKILL`（组里的进程提前全部退出时立刻补发一次，用来清掉忽略 `SIGTERM` 又不占管道的进程）；记 `result=timeout`、`exit_code=null`，`summary` 注明超时与已发的 `SIGTERM`，宽限期满才发 `SIGKILL` 的也注明。运行期间 eng 自己收到 `SIGINT`、`SIGTERM` 或 `SIGHUP` 时，同样按上面的办法终止整个进程组，记 `result=error`。上面这些说明总留在 `summary` 里：带了 `--summary` 时附在用户文字后面的括号里。记录写完 eng 就退出，不等任何遗留进程。
- **输出**：命令的 stdout、stderr 各自按 UTF-8 流式解码，多字节字符被拆在两个数据块里也不会坏。实时透传按行写出：不完整的行先攒着，等到换行、200 毫秒没有新数据或攒满 64 KB 再写。证据日志是整段输出的尾部：最多 200 行，且不超过 64 KB，按字节截时落在字符边界上。
- **脱敏**：实时透传的输出、证据日志，以及记录里的 `cmd`、`summary`，写出之前都要脱敏，下面三类一律换成 `[REDACTED]`：
  - `.data/secrets.json` 里的每个字符串值（读 `<root>` 和测试所在工作树里的这个文件，文件存在时）；
  - eng 进程环境里名字含 `PASSWORD`、`SECRET`、`TOKEN`、`KEY` 的变量的值（不区分大小写；`GIT_CONFIG_KEY_<n>` 存的是 Git 配置项的名字，不算）；
  - 连接串里的口令：`scheme://user:口令@host` 只换口令，`password=口令` 只换值。

  按值替换时也查值经 `encodeURIComponent` 之后的形式；短于 8 个字符的值不按值替换，免得误伤正常输出。实时透传按命令开始时的 `.data/secrets.json` 脱敏；证据日志、`cmd`、`summary` 在命令结束后按那时的内容重新读一遍再脱敏（命令运行期间才生成的密钥也不漏）。`test record --log` 给的日志同样先脱敏、再截尾，然后存进证据。
- **编号与证据日志**：在全局写锁之内分配编号，新编号取 `max(counters.TR, .eng/evidence 里已有日志 TR-<n>.log 的最大 n) + 1`。这样即使事件日志被回滚（`repair` 恢复到较短的链、`git checkout -- .eng/` 等），或者旧的证据日志从备份里拷回来，编号也不会复用。证据日志用独占方式创建（`wx`），已存在就报错（退出码 4，`exists`），绝不覆盖。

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
- `--code`、`--test` 是追加并去重；`Req.code[]`、`Req.tests[]` 只增不减（没有移除登记路径的命令）。
- **合格的测试路径**：`<root>` 之内此刻真实存在的普通文件。相对路径按 `<root>` 解析，不按当前目录；不能是 `<root>` 本身或目录，也不能经 `..`、绝对路径或符号链接落到 `<root>` 之外。
- `--test` 登记前先排除永远不可能合格的路径：`<root>` 本身、落在 `<root>` 之外的、已经存在却不是普通文件的（目录等）。只要有一个这样的路径，整条命令就被拒绝、什么都不写（同一条命令里的 `--status`、`--task`、`--evidence` 等也不生效）：退出码 2（`invalid_test_path`），`error.extra.bad_tests` 列出这些路径。暂时不存在的文件可以登记（例如测试还在别的工作树里、没合并进主工作区），但在它出现之前不算合格。
- 设为 `verified`（或 `accepted`）的门槛，下面三条都要满足，否则退出码 4（`evidence_required`），状态不变、什么都不写：
  1. `Req.evidence[]`（包括同一条命令里 `--evidence` 给的）里至少有一条 `result=pass` 的测试记录，而且记录的任务是本需求关联的任务之一。关联的任务指 `Req.task`（包括同一条命令里 `--task` 给的新值），以及 `Task.fps[]` 里列了本功能点的任务。需求没有关联任何任务时，别的任务的 pass 记录一概不算。
  2. 同一条命令里 `--test` 给的每个路径此刻都是合格的测试路径。
  3. `Req.tests[]`（包括同一条命令里 `--test` 给的）里至少有一个此刻是合格的测试路径。

  以前登记、现在不合格的路径（文件改名或删除了，或者登记时就还不存在）不挡门槛，只要还有一个合格的：测试文件改了名，用 `--test` 登记新路径即可。被拒时 `error.extra` 带 `linked_tasks`（本需求关联的任务）、`bad_tests`（第 2 条不合格的路径）、`stale_tests`（以前登记、现在不合格的路径）；门槛通过但有 `stale_tests` 时在 stderr 警告。不存在的登记路径由 `audit` 报出（`req_test_missing`）。门槛只在设为 `verified`/`accepted` 时检查。
- `req stats --json` → `{total, this_round, by_status:{…}, by_module:{M:{total,verified,accepted}}, coverage: (verified+accepted)/this_round}`。

## 8. 阻塞项

```
blocker add --title <t> --kind owner_approval|external_credential|external_review|environment|other
            [--detail d] [--needs <需要谁做什么>] [--affects T1,T2] [--id B-…]
blocker resolve <ID> [--resolution t]
blocker list [--open]
```

ID 默认自动编号 `B-001`：取事件里已有的阻塞项最大编号加 1，显式用 `--id B-…` 给过的编号也算在内，所以自动编号不会和已有的相撞。删掉快照、从事件重放之后也一样。

## 9. 检查点

```
checkpoint save --note <t> [--task ID] [--trigger <原因>] [--todo <未完成事项>]…
                [--commit] [--wip] [--no-git] [--if-changed]
checkpoint list [--last N]
checkpoint show <CP>
checkpoint verify [<CP> | --latest]
checkpoint restore <CP> --to <新目录>
checkpoint commit <CP>                # 重试之前失败的 Git 写入
```

清单 `checkpoints/CP-000001.json`：

```json
{"schema":1,"id":"CP-000001","saved_at":"…","trigger":"manual","note":"…","actor":"…","session":"…","task":null,
 "baseline_version":"…","architecture_version":"…","phase":"…",
 "git":{"available":true,"base_head":"<保存前的 HEAD 或 null>","branch":"main","dirty":true,
        "changed_files":[{"status":"M","path":"…"}],"worktrees":[{"path":"…","branch":"…","head":"…"}],
        "in_progress_op":null,"worktree":"<上面这些信息描述的工作树的绝对路径，或 null>",
        "commit_requested":true,"tag":"cp/CP-000001",
        "wip_requested":false,"wip_ref":null,"excluded_secrets":[],"write_error":null},
 "tasks":{"counts":{},"in_progress":[],"interrupted":[],"blocked":[],"next":[]},
 "done_since_last":[],"pending_ops":[],
 "tests":{"last":[],"failing":[]},"blockers_open":[],
 "env":{},"db":{},"services":{},
 "resume":{"preconditions":[],"recommended_next":[],"instructions":"node tools/eng/cli.mjs recover"},
 "sha256":"<去掉本字段后的 canonical 内容的 sha256>"}
```

- `changed_files` 最多 500 条。`in_progress_op` 由 `.git` 里的 `MERGE_HEAD`、`rebase-merge`/`rebase-apply`、`CHERRY_PICK_HEAD`、`REVERT_HEAD`、`BISECT_LOG` 判断，取值 `merge|rebase|cherry-pick|revert|bisect|null`。
- **编号**：在全局写锁之内分配，新编号取 `max(counters.CP, .eng/checkpoints 里已有清单 CP-<n>.json 的最大 n, cp/ 标签与 refs/eng/wip/ 引用里的最大 n) + 1`。这样事件日志被回滚之后（`repair` 恢复到较短的链，或 `git checkout`/`stash`/`reset` 把入库的 `.eng` 退回），新检查点也不复用编号，旧清单、旧标签、旧引用（包括 `recover` 保全未提交改动的快照）不会被顶替。清单文件独占创建，已存在就报错（退出码 4，`checkpoint_exists`），绝不覆盖。
- 顺序：先写清单文件和事件，再做 Git 操作。
- **工作树**：状态目录始终是主工作区的 `<root>/.eng`（§1）。`--commit` 只在 `<root>` 所在的主工作区做。命令行的 `checkpoint save --wip` 快照调用者（当前目录）所在的工作树——它要与 `<root>` 属于同一个仓库，否则快照 `<root>` 所在的工作树。程序内的 WIP 快照（`recover` 第 3 步的自动保全，§11）不看当前目录，快照 `<root>` 所在的工作树（主工作区）：`recover` 判断“有没有未提交改动”看的就是它，在 linked worktree 里运行 `recover` 也一样；linked worktree 里的未提交改动不在这次自动保全之内，要保全就在那个 worktree 里运行 `checkpoint save --wip`。（实现上，`checkpointSave` 的 `worktree` 选项明确指定快照哪个工作树；不指定时，只有命令行带了 `--wip`，或调用方显式传 `callerWorktree:true`，才取调用者所在的工作树。）`git.base_head`、`branch`、`dirty`、`changed_files`、`in_progress_op` 描述的就是 Git 写入落在的那个工作树，`git.worktree` 记下它的绝对路径（不带 `--wip` 时是 `<root>` 所在的工作树；不是 Git 仓库或带 `--no-git` 时为 `null`）。
- **正式检查点（`--commit`）的前置条件**。不满足时拒绝：不写清单、不记事件、不动 Git，退出码 4。
  - 调用者在 linked worktree 里（根目录或任何子目录），或 `<root>` 本身是 linked worktree：错误码 `linked_worktree`。在 worktree 里请用 git 自己提交，合并回主分支之后再到主工作区做正式检查点；只想保全 worktree 里的未提交改动，用 `--wip`。
  - Git 有做到一半的操作（`in_progress_op` 非空：合并、变基、拣选、还原、bisect），或索引里有未解决的冲突：错误码 `git_op_in_progress`。否则 `git add -A` 会把冲突文件当成已解决，`git commit` 会替人把合并、变基等做完；应先由人决定继续还是中止。`--wip` 不动 HEAD 与索引，照常可做。
- **密钥类文件不进 Git**：`--commit`、`--wip`（包括 `recover` 自动做的 WIP 快照）都不把密钥类路径写进索引或对象。哪些路径算密钥类，全项目只看 `tools/eng/lib/secret-paths.mjs` 的 `isSecretPath`（`.env`、`.env.*`（`.env.example` 除外）、`*.pem`、`*.key`、`*.p12`、`id_rsa*`、`id_ed25519*`）。做法：`git add -A` 时用 pathspec 排除带新内容的密钥类路径（未跟踪且没被忽略的文件，以及工作区或暂存区里的新增、修改、类型变化），它们的内容根本不进对象库；之后再查一遍暂存区，残留的密钥新增或修改（例如用户自己 `git add` 过的）撤回 HEAD 的样子——已跟踪的保持 HEAD 的版本，未跟踪的移出索引。**删除不算**：已入库的密钥类文件被 `git rm`、`git rm --cached` 或直接删掉时，删除照常写进提交与快照（删除不往 Git 里写任何密钥内容），不撤回，也不记进 `excluded_secrets`。要排除的路径按这次 `add` 所用的索引算（`--commit` 是真实索引，`--wip` 是内容为 HEAD 的临时索引），只点名 `add -A` 真会收进去的路径（已在那个索引里，或未跟踪且没被忽略）；被忽略又不在那个索引里的路径 `add -A` 本来就不收，不点名——点名了 `git add` 会报 “paths are ignored” 而失败。被排除的路径记在 `git.excluded_secrets`（不写 Git 的检查点为 `[]`），并在 stderr 提示；Git 写入时发现的比清单里记的多，补进清单并记一条 `checkpoint.updated`。项目根的 `.gitignore` 同样要含 `SECRET_GITIGNORE_LINES` 的全部条目（有测试核对）。
- `--commit`：`git add -A`（排除密钥类路径）→ `git commit -m "checkpoint(CP-000001): <note>"` → `git tag cp/CP-000001`（不带 `-f`：标签已存在就算 Git 写入失败，绝不移动旧标签）。提交哈希不回写清单，读的时候用标签解析。没有改动可提交时仍然打标签（指向当前 HEAD）。提交信息固定带 `Eng-Actor: <actor>` 尾注；AI 合著尾注优先取环境变量 `ENG_COMMIT_TRAILER`（设为空串或纯空白表示不加），未设时仅当 `actor` 为 `claude` 或 `session:…` 时附加 `project.json` 的 `commit_trailer`。
- `--wip`：**不动索引、不动工作区、不动分支**。用临时索引（`GIT_INDEX_FILE`）`read-tree HEAD` → `git add -A`（排除密钥类路径）→ `write-tree` → `commit-tree`（父提交是该工作树的 HEAD，没有 HEAD 就无父）→ `git update-ref` 新建 `refs/eng/wip/CP-000001`（只许新建：引用已存在就算 Git 写入失败，绝不改指）。
- Git 写入失败（例如沙盒禁止写 `.git`）**不算命令失败**：清单保留，`git.write_error` 写明原因，退出码 0，`--json` 里 `git_written:false`。之后可用 `checkpoint commit <CP>` 重试 Git 那几步：先按现在的工作区重算 `excluded_secrets`、清掉 `write_error`，再写 Git；上次已经写成的部分（标签或 WIP 引用已存在）不重做、不移动。重试提交同样受上面的前置条件约束，WIP 快照的是清单里 `git.worktree` 记的工作树（旧清单没有这一项时是 `<root>`）。
- 没有 Git 仓库或带 `--no-git`：`git.available=false`，其余照常。
- **`--if-changed`**（三个会话 Hook 用它）：上次检查点之后没有新事件（`state.seq` 等于最新检查点的 `checkpoint.saved` 事件的 seq），而且工作区也没有变化（`git.base_head`，以及去掉 `.eng/` 之下路径后的 `changed_files`，都与最新清单里记的相同；不是 Git 仓库时只看事件）时什么都不做：不写清单、不记事件、不动 Git，退出码 0，`--json` 里 `skipped:true`、`checkpoint` 是最新那份清单，给人看的输出写明没有变化。否则照常保存（`skipped:false`）；还没有任何检查点时也照常保存。
- `--json` → `{checkpoint:<清单>, git_written:bool, commit:<解析出的提交或 null>, wip_commit:<或 null>, skipped:bool}`。
- `verify`：核对清单——重算 `sha256` 与它记录的一致；清单里的 `id` 与文件名一致；`sha256` 与事件（`checkpoint.saved`，以及之后的 `checkpoint.updated`）里记录的一致，事件里根本没有这个检查点也算不过（例如事件回滚之后留下的旧清单）。清单要求过提交或 WIP 且没有 `write_error` 时，对应的标签 / ref 必须能解析到存在的对象。给出漂移：`{commits_since, dirty_files}`，按 `git.worktree` 记的工作树算（它已不在时按 `<root>`）。任何一项不过，退出码 5。`--json` → `{id, ok, problems:[{code,detail}], drift}`。错误码：`checkpoint_file_missing`、`checkpoint_hash_mismatch`（清单内容、`id` 或 `sha256` 与上面任何一项对不上）、`checkpoint_tag_missing`、`checkpoint_wip_missing`。顶层 `verify`（§10）对状态里的每个检查点做同样的清单核对（实现上共用 `checkpoint.mjs` 导出的 `manifestProblems`）。
- `restore`：只读操作。把检查点的内容（优先 WIP ref，其次标签）用 `git archive | tar -x` 释放到 `--to`（必须不存在或为空目录，且不在 `<root>` 里的已跟踪路径上）。绝不改动当前工作区。

## 10. 校验、修复、核对

```
verify      # 状态文件自身是否完好
repair      # 修复状态文件
audit       # 状态记录与真实情况是否一致
```

**verify** `--json` → `{ok, problems:[{code,detail}], warnings:[{code,detail}], events:<条数>, head}`。
错误码：`project_missing`、`project_unparseable`（`project.json` 不是合法的 JSON 对象，例如被截成半个）、`project_mismatch`（`project.json` 的 `project_id` 不等于事件日志第一条 `project.init` 事件记的——它是项目的身份；多半是丢失后被重新 `init` 过或手工改错了，原来的阶段、基线与备份配置可能已静默丢失；日志里没有 `project.init` 事件时不核对）、`events_missing`、`torn_tail`、`chain_broken`、`seq_gap`、`state_missing`、`state_unparseable`、`state_mismatch`（重放结果与快照不一致）、`checkpoint_hash_mismatch`、`checkpoint_file_missing`。
`state_behind` 只是警告。有 problems 时退出码 5（信封见 §1）。`verify` 不修改任何文件。

**repair** 依次做：截掉半行；重建快照；日志中段损坏时，把坏文件复制到 `quarantine/`，在这些副本里找完好的日志——`--from <文件>` 指定的那份、`git show HEAD:.eng/events.jsonl`、最近几个 `cp/*` 标签里的那份、损坏文件自身完好的前缀（非空时）——取其中哈希链完整且最长的一份恢复（一样长时按上面的顺序），并追加一条 `repair.restored` 事件，写明恢复到的 seq 和丢失的范围。`--json` → `{actions:[…], restored_from, lost_after_seq, remaining_problems}`。一份完好的副本都找不到（或只能恢复出零条事件）时不做任何恢复，退出码 3（`repair_failed`），由人用 `--from` 指定。

- **project.json** 缺失、无法解析或身份对不上（`project_mismatch`）时，从 Git 里入库的历史取回：先 `HEAD`，再最近几个 `cp/*` 标签、`refs/eng/wip/*` 里的那份（必须是合法的 JSON 对象；事件日志里有 `project.init` 事件时，还必须 `project_id` 与第一条相同——重新 `init` 过的版本不算），原样写回；被替换的文件（损坏的、身份不对的）先复制到 `quarantine/`。取不回（不是 Git 仓库，或这些地方都没有）时退出码 3，错误码 `project_unrecoverable`，错误信息写明手工步骤：有备份时从 `backup restore` 出来的目录里拷回；没有时按 §2 的格式手写或改回（`project_id`、`name` 见第一条 `project.init` 事件），再用 `project set` 补回阶段、基线与备份配置。**不建议也不需要重新 `init`**：它会新建一份，丢掉原来的阶段、基线与备份配置。
- **`project.json` 不见了而 `.eng/` 里原来的状态还在**（事件日志非空，或快照的 `seq` 大于 0）是状态损坏，不是没初始化：`init` 拒绝执行（见 §12）；其它要读状态或 `project.json` 的命令（含 `project show|set`、`backup create|prune`）退出码 3（`project_missing`），提示运行 `recover` 或 `repair`、不要 `init`；`session start` 打印同样的提示。`project.json` 不存在、事件日志不存在或为空、且快照没有记录任何事件（不存在、读不出或 `seq` 为 0）时，才算没初始化（退出码 1，提示 `init`）。
- 要到 Git 里找副本（日志或 `project.json`）时，先在全局写锁**之外**把候选副本收集好（调 git 属于长时间操作，§3），再拿锁核对、写入；持锁期间不调 git。

**audit** `--json` → `{ok, problems:[{code,subject,detail}]}`，有问题退出码 5（信封见 §1）。检查：

| 错误码 | 含义 |
|---|---|
| `passed_without_evidence` | `passed`/`completed` 的任务没有有效的 `pass` 证据（只算本任务自己的记录，见 §4.1 规则 2） |
| `evidence_mismatch` | 任务的 `evidence[]` 里挂着别的任务的测试记录（旧版本放行过、或手工改过的状态） |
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

1. 校验状态文件；能自愈的自愈（半行、快照），需要 `repair` 的调用同样的逻辑（含 `project.json` 缺失、损坏或身份对不上时从 Git 取回）；记下做了什么。`project.json` 取不回不算致命：事件与快照完好就照常往下走，把问题列进 `integrity.problems`、把手工步骤写进 `next_actions`，退出码仍是 0；`recover` 绝不自己新建 `project.json`。
2. 读 Git：HEAD、分支、未提交文件、所有 worktree、进行到一半的合并 / 变基等。“有没有未提交改动”“要不要做 WIP 快照”以及下一步里写的数量，一律按**完整的**改动列表算（`.eng/` 之下的不算）；只有给人看的列表截断：`--json` 的 `changed_files` 最多 50 条，报告最多列 20 条，并写出总数 `changed_count` 与 `.eng/` 之外的数量 `outside_count`。
3. 工作区有未提交改动且没带 `--no-wip`：做一次 `checkpoint save --wip --trigger recover`，把未提交内容保全到隐藏 ref。失败不致命，写进报告。**不提交、不清理、不重置。**
4. 找出中断的任务：处于“进行中”三种状态，且（没有任务锁，或锁已死，或 `--assume-dead` 命中它的 session）。把它们改为 `interrupted`，对应的 Agent 记为 `interrupted`，删掉判定时看到的那把锁（持有者没变才删）；改之前在全局写锁之内重新判定一次，判定之后锁被续上或换了人就不动。别的会话持有的活锁一律不碰，列在 `active_foreign`。
   - **本会话持有的锁不判失效**：锁的 `session` 等于当前会话、boot 与当前相同时，不管心跳多旧都不算死——本会话还在执行命令，说明持有者还在（§5 的自动续期已把它续上）。锁的 `session` 只在认领时定（§5），别的会话改了任务状态或替 Agent 发了心跳，这把锁仍算原持有者的会话。这样的任务不标 `interrupted`，列在 `active_own`，报告里写作“本会话持有”。只有显式 `--assume-dead <本会话 ID>` 时才按失效处理；`--assume-dead all` 指除本会话以外的所有会话。
5. 跑 `audit`。
6. 校验最新检查点。
7. 环境：与上次 `env snapshot` 比较，列出差异和缺失项。
8. 服务：读 `runtime/services.json`，`updated_at` 在 15 秒内算新鲜。
9. Figma：列出记录的文件与各状态计数，并标明 `reverify_required:true`（必须回到真实 Figma 核对，不能只信记录）。
10. 重算就绪队列，给出按顺序的下一步。

`--dry-run` 时第 1 步的修复、第 3、4 步只报告不执行（第 1 步发现日志损坏时报告到此为止）。每次运行（含 `--dry-run`，以及中途失败退出码 3 的情形）都把给人看的报告写到 `runtime/recovery-report.md`；`--dry-run` 的报告开头注明是演练、没有做任何改动，中途失败的报告写明失败原因。还没有 `.eng/` 目录时不写报告（不凭空建目录）。

`--json` 的数据：

```json
{"dry_run":false,
 "integrity":{"ok":true,"repaired":[],"problems":[]},
 "git":{"available":true,"head":"…","branch":"…","dirty":false,"changed_count":0,"changed_files":[],"outside_count":0,
        "worktrees":[],"in_progress_op":null,"wip_snapshot":{"created":false,"ref":null,"error":null}},
 "interrupted":[{"task":"…","title":"…","prev_agent":"…","reason":"no_lock|stale_lock|assume_dead"}],
 "active_foreign":[{"task":"…","agent":"…","session":"…","heartbeat_age_sec":0}],
 "active_own":[{"task":"…","agent":"…","session":"…","heartbeat_age_sec":0}],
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
        # project.json 不见了而 .eng/ 里原来的状态还在（§10）：拒绝执行，退出码 3，错误码 project_missing，
        # 提示运行 recover 或 repair——新建一份会静默丢掉原来的阶段、基线与备份配置，还会多出第二条 project.init
project show | project set [--phase p] [--baseline-version v] [--baseline-file f] [--arch-version v]
                           [--arch-doc f] [--backup-dest d] [--db-dump-cmd c] [--backup-keep n]
status      # 概览：项目、阶段、各状态任务数、进行中与中断的任务、未解决阻塞、最近检查点、Git 概况
render      # 重新生成给人看的文档（见 12.1）
env snapshot | env check
db set [--migration-version v] [--migrated-at ts] [--backup-at ts] [--note t] | db show
figma upsert --kind file|page|component|token_set --id <id> --json '<对象>' | figma remove --kind k --id i | figma show
        # 这里的 --json 后面跟的是载荷（以 { 开头）；想同时要 JSON 输出，再单独加一个 --json
session start      # 给会话启动 Hook 用：打印一段简短的中文状态和“先走恢复流程”的提示。永远退出码 0，1 秒内返回；不写事件，除按 §5 续期本会话的任务锁外不改任何文件
                   # project.json 不见了（或无法解析）而原来的状态还在时，先提示“运行 recover 或 repair 取回，不要 init”，data 带 project_missing（或 project_unparseable）:true；
                   # 只有真没初始化（§10 的判定）才说“还没有初始化”，data.initialized=false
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
| `PROGRESS.md`、`HANDOVER.md`、`BLOCKERS.md` | 只替换 `<!-- eng:auto:start -->` 与 `<!-- eng:auto:end -->` 之间的内容，标记之外的人工内容原样保留；文件不存在则用模板创建；两个标记都没有则在文件末尾追加自动区。标记必须恰好一对且开始在前（见下文） |
| `docs/TRACEABILITY.md` | 整个文件由工具生成。先给总计与覆盖率，再按模块列表：功能点、标题、期、状态、任务、代码、测试、证据 |

- **标记不成对**（只剩开始或只剩结束、任何一种多于一个、结束在开始之前）：这个文件一个字都不改（标记之外的人工内容绝不删），其余文件照常生成；最后以错误 `render_markers_invalid`（退出码 1）结束，`--json` 的 `error.extra` 是 `{files, changed, problems:[{code:"render_markers_invalid", file, detail}]}`，`problems` 列出每个有问题的文件，`changed` 是照常更新了的文件。人把标记修成恰好一对（或两个都删掉，让 render 在末尾追加自动区）之后再运行。
- **转义**：写进生成文档的所有文本——表格单元格、自动区里的每一行，以及 `TASKS.md`、`docs/TRACEABILITY.md` 的全文——都把 `<!--` 写成 `&lt;!--`（Markdown 里显示的仍是 `<!--`）。任务标题、阻塞项、检查点说明、测试命令里即使带着标记字面量，自动区里也不会多出标记，状态不变时重复运行仍然没有差异。

`PROGRESS.md` 自动区：各状态任务数、需求覆盖率、最近 10 个检查点、最近 10 条测试记录。`HANDOVER.md` 自动区：当前阶段、进行中 / 中断的任务及其 Agent / 分支 / worktree、未解决阻塞、最近检查点、推荐的下一批任务、恢复指令。其中“中断或失败、等待接续的任务”表的列是：ID、标题、状态、原因、上一个 Agent、分支、worktree；分支与 worktree 取任务记录里的（`agent register --branch/--worktree` 时记下），没有时取上一个 Agent 的登记，都没有写 `—`（任务锁不记这两项）。`BLOCKERS.md` 自动区：未解决与已解决的阻塞项表格。

### 12.2 backup

- 目的地：`--dest` ＞ `ENG_BACKUP_DIR` ＞ `project.json` 的 `backup.dest` ＞ `<root>/.backups`。
- `create` 先在临时子目录 `<dest>/<project_id>/.tmp-<id>-<进程号>/` 里生成全部内容、写好 `MANIFEST.json`，最后**原子改名**为正式目录 `<dest>/<project_id>/BK-<YYYYMMDD-HHMMSS>[-n]/`。任何一步失败（`git bundle`、打包、写清单；数据库导出失败除外，见下面的 `db/`）都删掉临时目录、非零退出、不写事件；进程被强杀时只会留下 `.tmp-*` 半成品，它不算备份。备份目的地落在项目里时，它自己不进打包。内容：
  - `repo.bundle`：仓库有提交（或有任何引用）时 `git bundle create … --all`（含分支、标签、`refs/eng/*`）。**失败即备份失败**（错误码 `bundle_failed`）：Git 的提交是备份里最要紧的部分，缺了它不算备份。还没有任何提交、也没有引用的仓库与非 Git 目录不生成，`notes` 里写明。
  - `worktree.tar.gz`：主工作区里**与 HEAD 相比**未提交的工作——已暂存与未暂存的修改、已暂存的新文件、未跟踪且未被忽略的文件，内容取工作区当前的内容（暂存状态本身不保存）。基准 HEAD 就是 `repo.bundle` 里带着的 HEAD（也写进 `git_head`）。还没有提交时取索引里的全部文件加未跟踪的文件；非 Git 目录取全部文件（跳过 `.git`、`node_modules`、`.tools`、`.data`、`.backups`）。被 `.gitignore` 忽略的文件不进包。与 HEAD 相比已删除（已暂存或未暂存）、磁盘上也确实不在的文件列进 `MANIFEST.deleted`；“确实不在”与 Git 的判断一致：同名位置上现在是目录（文件换成了目录），或某一级上级目录换成了符号链接或普通文件（即便链接指向的目录里恰好有同名文件）都算不在，判断时绝不穿过符号链接，上级经过符号链接的路径也不打包。其余 worktree 各自一份 `worktrees/<序号>.tar.gz`（以它自己的 HEAD 为基准），`worktrees/<序号>.json` 记 `{path, branch, head, deleted}`；某个链接 worktree 的未提交工作收集失败时不拦住整份备份，在 `notes` 里写明。
  - `eng-state.tar.gz`：`.eng/`（不含 `runtime`、`locks`、`quarantine` 与原子写的临时文件）；
  - `db/`：`project.json` 配了 `backup.db_dump_cmd` 时执行它（环境变量 `ENG_DB_DUMP_OUT` 指向输出文件）；没配或失败时写 `db/SKIPPED.txt` 说明原因（导出失败不算备份失败，`notes` 里写明）；
  - `MANIFEST.json`：`{schema:1,id,created_at,project_id,label,git_head,files:[{path,size,sha256}],excluded_secrets:[…],secrets_in_git:[{path,refs:[…]}],deleted:[…],notes:[…],sha256}`。`sha256` 是去掉本字段后的 canonical 内容的哈希。
- **密钥不进备份**：打包时排除 `.env`、`.env.*`（`.env.example` 除外）、`*.pem`、`*.key`、`*.p12`、`id_rsa*`、`id_ed25519*`（清单在 `tools/eng/lib/secret-paths.mjs`），排除掉的路径列在 `excluded_secrets`。已经进了 Git 对象的密钥类文件没法从 `repo.bundle` 里排除：生成 bundle 后，对包里带着的每个引用（`git bundle list-heads`）做 `git ls-tree -r`，再扫这些引用的全部提交历史；发现的路径如实写进 `secrets_in_git`（`refs` 列出最新树里还有它的引用，为空表示只在历史提交里）和 `notes`（命令输出的“注意”一行），绝不声称已排除。扫描没做完也写进 `notes`。
- `verify`：逐个文件重算哈希，核对清单自身的哈希，查出清单之外多出的文件，并运行 `git bundle verify`。`git_head` 非空时 `repo.bundle` 必须存在、通过 `git bundle verify`、且包里的引用含 `git_head`；`deleted` 里只能是安全的相对路径（不绝对、不含 `.` 或 `..` 段、不指进 `.git`）。不过则退出码 5。`--json` → `{ok, problems:[{code,detail}], id, files}`。错误码：`manifest_missing`、`manifest_hash_mismatch`、`file_path_invalid`、`file_missing`、`file_hash_mismatch`、`file_unlisted`、`bundle_missing`、`bundle_invalid`、`bundle_head_missing`、`deleted_path_invalid`。
- `restore`：`--to` 必须不存在或为空，不能是 `<root>` 或其上级，也**不能落在 `<root>` 之内**（任意子目录都不行；经符号链接、`..` 写成的路径按解析后的真实位置判断），不能落在备份目录之内（错误码 `unsafe_target`，退出码 4）。先跑 `verify`，不过则退出码 5（`backup_invalid`），不创建目标目录。然后 `git clone repo.bundle <to>`，把 bundle 里的 `refs/eng/*`、标签与各分支取回，确认检出的是 `git_head`；照 `deleted` 删除文件（只删目标目录里的普通文件与链接，不穿过符号链接）；再解开 `worktree.tar.gz` 与 `eng-state.tar.gz`，最后在新目录里跑 `verify`。中途失败时删掉这次写进目标目录的内容。恢复的是文件内容，暂存状态不还原。`--json` → `{restored_to, git_head, verify_ok, problems, has_db_dump, deleted_applied}`。**绝不写原项目目录。**
- `prune`：每个项目只留最近 `keep` 份（默认 10），**只计有有效 `MANIFEST.json` 的正式备份**（读得出、自身哈希对得上、`id` 与目录名一致；不重算各文件的哈希）。没有或坏了清单的 `BK-*` 目录不占名额、也不删，列在 `invalid`；`.tmp-*` 半成品列在 `incomplete`，名字里的时间（与 `created_at` 同一时钟）超过 24 小时、且创建它的进程已不在的删掉，列在 `incomplete_removed`（`create` 开始时也顺手清理这种半成品）。绝不因为半成品或坏目录占名额而删掉完好的备份。`--json` → `{kept, removed, invalid:[{id,reason}], incomplete:[{name,started_at,pid}], incomplete_removed}`。
- `list --json` → `{dest, backups:[状态里的记录…, exists], on_disk:[BK-*…], invalid:[{id,reason}], incomplete:[{name,started_at,pid,stale}]}`。
- 备份记录写入状态（事件 `backup.created`，改名成正式目录之后才写；`prune` 删掉的写 `backup.pruned`）。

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
