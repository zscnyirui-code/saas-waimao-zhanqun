# 无人值守多模型自动开发执行方案（Autopilot）

- 版本：v1 · 2026-11-29 · 起草：Claude（云端会话）
- 状态：**草案，待所有者批准第 12 节的决策项**。批准前不改变现有任何流程。
- 依据：`node tools/eng/cli.mjs status`、[FP-AUDIT-2026-11-28](FP-AUDIT-2026-11-28.md)、[MULTI-MODEL-COLLAB](MULTI-MODEL-COLLAB.md)、[ENVIRONMENT](../ENVIRONMENT.md)、[BLOCKERS](../../BLOCKERS.md)、`.eng/state.json` 任务图
- 与现有规则的关系：本方案只补“谁来按下一步”。规格、测试先行、交叉评审、门禁、检查点这些规则一条都不放宽（CLAUDE.md §3、§4、§7）。

---

## 0. 一页结论

| 问题 | 答案 |
|---|---|
| 所有者要做什么 | 只做两次：① 一次性准备，约 1–2 小时（第 8 节阶段 0）；② 最终验收（第 10 节验收包）。中间不用输入“继续”，也不用点审批 |
| 怎么做到 | 在本机加一个**确定性调度器** `tools/auto/`（程序做决定）。调度器经各家的**命令行非交互模式**派任务，模型只交结果。每个任务在独立的 git worktree 里做，过同一套门禁才合入 `main` |
| 四家怎么分工 | **Claude**：主实现，安全敏感模块，Figma。**GPT（Codex）**：第二条实现车道，交叉评审。**Gemini**：写独立验收测试，交叉评审。**DeepSeek**：机械杂务，低风险兜底。测试作者、实现者、交叉评审永远出自三个不同家族 |
| 怎么保证不停 | 只有 4 种情况会停（第 4.3 节）。额度用完不停：这一家进入冷却，任务改派给别家，重置后自动恢复 |
| 花多少钱 | 推荐档每月约 300 美元封顶，大头是包月订阅，已经买了的不重复花。按量计费的 API 设日上限和月上限（第 7 节）。如果三家订阅已经在用，**新增只有约 50–80 美元/月** |
| 多久 | 关键路径是 FRZ-04，之后还有 16 个依赖波次。推荐档粗估 5–8 周，第一周跑完按实测吞吐重算 |
| 要你拍板什么 | 第 12 节 8 件事，每件都带推荐默认值。回一句“按推荐执行”就能开工 |

---

## 1. 现状，以及为什么总是“做一下就停”

### 1.1 进度（2026-11-29）

- 任务：已完成 53，等依赖 66，就绪 5，中断 2（FRZ-04、ENG-05）。
- 功能点：本轮 596 个。逐条复核后的真实完成度约 30%。有状态的功能点里只有 7% 接了真库，其余仍存在内存 Map 里（见 FP-AUDIT）。
- 关键路径：FRZ-04（数据模型合拢）的验收测试已锁定 21 个文件，实现还没开始。它挡住了 FRZ-06 和 57 个模块。
- 阻塞：12 项等所有者处理。其中 B-005 到 B-011 要外部账号或凭据，AI 自己解决不了。

### 1.2 停下来的 8 个根因

| # | 根因 | 现在的表现 | 本方案的对策 |
|---|---|---|---|
| 1 | 每家 AI 都是交互式会话（Claude Desktop、Antigravity） | 回合一结束就停，要人说“继续” | 调度器循环调用各家 CLI 的非交互模式，每次调用只做一个任务单元 |
| 2 | 额度 | 一个池耗尽，整体就停。`agy-relay` 的钩子拉不起新会话（技能文档第 0 节记的已知限制） | 额度由调度器统一管：识别限流，把这一家标为冷却，改派任务，到点自动恢复 |
| 3 | 审批弹窗 | 沙盒外的命令（真库、worktree）要人点批准 | 调度器作为 launchd 服务跑在桌面沙盒之外。各 CLI 用白名单权限，不弹窗（第 6 节） |
| 4 | 所有 AI 共用一个工作区和 `main` | 同时改会互相覆盖，实际上只能串行 | 每个任务一个 worktree，合并走串行队列 |
| 5 | 交叉评审没人派 | XR-ENG-12、XR-FRZ-08 一直挂着 | 调度器自动把 XR 任务派给非实现方的 CLI |
| 6 | 规则冲突 | AGENTS.md 写“双池耗尽换新账号”，CLAUDE.md 写“不换账户” | 建议以“不换账号”为准（第 12 节第 2 项） |
| 7 | 外部凭据 | 等所有者开账号 | 先用沙盒适配器继续开发，标为“沙箱验证”。凭据到位后按清单自动接入 |
| 8 | 规格歧义 | 等人裁定 | 按 J2-05 写 ADR，取保守默认（失败关闭）后继续，事后由所有者改判（做法同 B-012） |

另外两点：DeepSeek 还不在现有角色表里（AGENTS.md 只列了三家）。B-001 那次全局设置把子代理模型映射成 `deepseek-flash`，结果子代理全部不可用。所以引入 DeepSeek 必须做进程级隔离（第 6.3 节）。

---

## 2. 总体架构

```mermaid
flowchart LR
  subgraph 事实来源
    ENG[".eng 任务图 / 证据 / 锁"]
    GIT["Git main + cp/* 检查点"]
  end
  SUP["调度器 supervisor<br/>确定性程序，单写账本"] -->|读 next、锁、额度、预算| ENG
  SUP -->|建 worktree，派任务| C["Claude 车道<br/>claude -p"]
  SUP --> G["GPT 车道<br/>codex exec"]
  SUP --> M["Gemini 车道<br/>Antigravity / Gemini CLI"]
  SUP --> D["DeepSeek 车道<br/>Claude Code CLI 指向 DeepSeek 端点"]
  C & G & M & D -->|"分支 auto/任务 + result.json + 用量"| GATE["门禁<br/>测试锁校验 · pnpm accept · 越界检查"]
  GATE -->|通过| MQ["合并队列<br/>串行：rebase → 复验 → 快进"]
  GATE -->|不通过| SUP
  MQ --> GIT
  GIT -->|"autopush 每 10 分钟"| GH[("GitHub 私有仓库")]
  STOP[["停机开关<br/>本地文件 / GitHub Issue"]] -.-> SUP
```

| 组件 | 位置 | 职责 |
|---|---|---|
| 调度器 | `tools/auto/supervisor.mjs`，由 LaunchAgent `local.trade-platform.autopilot` 托管（KeepAlive，崩溃自动拉起） | 单实例锁。每一轮：读状态 → 选任务 → 派车道 → 收结果 → 过门禁 → 记账 |
| 路由表 | `tools/auto/routing.json` | 规定任务类型对应的角色、家族、模型、强度、上限，还有预算与冷却参数。这些都是数据，不写在提示词里 |
| 车道执行器 | `tools/auto/runners/{claude,codex,gemini,deepseek}.mjs` | 每家一个适配器（架构原则 6）。输入统一为任务卡、上下文包和输出 schema，输出统一为 `result.json` 和用量 |
| 工作区管理 | `tools/auto/worktree.mjs` | 在 `../外贸站群-wt/<任务>` 建分支 `auto/<任务>`，合并后清理 |
| 门禁 | `tools/auto/gate.mjs` | 复用 `collab.mjs verify-tests`、`pnpm accept`、`collab.mjs verify-review`。另加越界检查：改了任务卡里“不许碰”的路径就判失败 |
| 合并队列 | `tools/auto/merge-queue.mjs` | 一次只合一个。rebase 冲突时，把任务派回原车道，在新的 `main` 上重做 |
| 账本单写者 | 调度器 | 只有调度器写 `.eng/`（claim、note、test run、status、checkpoint、render），以及 HANDOVER、DEVELOPMENT.html、`任务进度/`。车道里的 Agent 一律不写（第 5 节） |
| 额度与预算 | `.eng/runtime/auto/ledger.jsonl`、`quota.json` | 记每次调用的 token 和费用（取自各 CLI 的 JSON 输出），以及各家的冷却到期时间 |
| 日报 | `tools/auto/digest.mjs` | 每天写一条到 `任务进度/` 和 DEVELOPMENT.html 顶部 |

直接复用的现有资产：`module-pipeline.js` 的阶段划分、提示和 schema（抽到 `tools/auto/prompts/`；原文件把根目录写死成 `/Users/shao/外贸站群`，改成参数）。另外还有 `collab.mjs context-pack`、测试锁清单、任务锁 TTL、检查点、`check-snapshots.mjs`、`autopush.sh`。

---

## 3. 四家模型的分工与选型

### 3.1 车道表

| 家族 | 接入方式 | 计费 | 默认模型与强度 | 主要职责 | 不让它做 |
|---|---|---|---|---|---|
| **Claude** | `claude -p --output-format json`，按 `.claude/agents/` 的类型运行（模型和强度取自定义，不另传） | 包月订阅（Max） | Sonnet 5.5 · medium：实现与修复<br/>Opus 5.5 · medium：写测试、审查、裁定<br/>Opus 5.5 · high：安全审查<br/>Fable 5.2 · high：只用于架构裁决<br/>Haiku 5.5 · low：杂务 | 主实现车道。FRZ-04。安全敏感模块。Figma（FRZ-09、ENG-10，只有它连着 Figma MCP） | 不做 Claude 自己实现的任务的交叉评审 |
| **GPT（Codex）** | `codex exec --json --sandbox workspace-write` | 包月（ChatGPT Plus 或 Pro） | Codex 当期的默认编码模型（项目里记作 GPT 6.2）· medium，难题用 high | 第二条实现车道（后端模块、`tools/eng`、`tools/accept`）。Claude 实现的任务由它做交叉评审 | 不碰 Figma |
| **Gemini** | 首选 Antigravity 的非交互入口（走现有 Google 订阅）。不通的话用 Gemini CLI 加 API 密钥（按量计费，设上限） | 包月或按量 | Pro 档：写验收测试、交叉评审、审计规格和数据库<br/>Flash 档：读日志、归因失败 | 独立测试作者（给 Claude 和 Codex 实现的模块写测试）。交叉评审首选，因为它适合长上下文的全局对齐 | 不调 Figma。Antigravity 里的 Claude 池仍算 Claude 家族，不能评审 Claude 的产出 |
| **DeepSeek** | Claude Code CLI 指向 DeepSeek 的 Anthropic 兼容端点。环境变量只设在子进程里，配置目录独立 | API 按量，四家里最便宜 | Flash 档为主，Pro 档只做低风险兜底实现 | 机械车道：同步文档与视图、修 lint 和格式、起草中英文文案、归因测试失败、起草 DEVELOPMENT.html 条目、初筛预审。三家订阅都在冷却时，接低风险模块 | 不碰与 RLS、租户隔离、权限、钱包、收款、密钥、个人数据相关的代码。不读 `.env`、`.data/` |

### 3.2 三角轮转：测试作者 ≠ 实现者 ≠ 交叉评审

| 任务类别 | 验收测试 | 实现 | 同家族预审 | 交叉评审 |
|---|---|---|---|---|
| 普通模块（默认车道） | Gemini Pro | Claude Sonnet | Claude `reviewer` | Codex |
| 普通模块（并行车道） | Claude `test-author` | Codex | Codex 自审 | Gemini Pro |
| **安全敏感**：FRZ-04、A1、A2、A4、A5、E2–E4、F3、H6、I2、I3 | Gemini Pro | Claude Opus | Claude `security-reviewer`（high） | Codex **和** Gemini 双评审 |
| 工具链与门禁：ENG-*、M-J3、M-J4、M-J5 | Claude `test-author` | Codex | — | Gemini Pro |
| 前端与 Figma：FRZ-09、ENG-10、各模块的后台界面 | Gemini（含浏览器验收脚本） | Claude Sonnet（Figma 出稿用 Opus） | Claude `reviewer` 加前端指南 | Codex |
| 机械与文档 | — | DeepSeek Flash | 门禁脚本 | Claude Haiku 抽检 |
| DeepSeek 兜底实现的低风险模块 | Gemini 或 Claude | DeepSeek Pro | Claude `reviewer` | Codex |

同家族预审仍然只算预审（J2-04、J2-07）。交叉评审通过前，原任务停在 `passed`。

### 3.3 升级阶梯：失败了才花大钱

1. 第 1 次：用路由表里的默认模型。
2. 门禁没过：同一个模型带上失败日志，重试 1 次。
3. 还是没过：升档。Sonnet 升 Opus，Codex medium 升 high，DeepSeek 升 Claude Sonnet。
4. 仍然没过：标为 `auto_blocked`，写失败摘要，调度器转去做别的任务。每天集中一次，把 `auto_blocked` 交给 `architect`（Fable 5.2 · high；Fable 额度用尽时由 Opus 5.5 · high 代替）出方案，裁决后重新入队。
5. 同一个任务累计调用 6 次仍不过：写进验收包的“未完成项”，不再消耗额度。

不做无条件重试。同一个失败签名不重复派给同一个模型。

---

## 4. 调度规则：怎么保证不停

### 4.1 一个任务单元的生命周期

1. **选任务**：从 `eng next` 的就绪任务和待处理的 XR 里选。排序依次是：XR 优先，然后按关键路径长度，再按 P0 > P1 > P2，最后 R1 > R2。
2. **冲突检查**：任务卡里“要改的目录”不能和正在跑的任务重叠。迁移编号由调度器预分配号段。重型操作（Next.js 构建、端到端测试、真库）全局互斥。
3. **认领**：`task claim --agent auto-<家族>-<任务> --actor <家族>`，带 TTL 续租。
4. **执行**：建 worktree，用 `collab.mjs context-pack` 生成上下文包，加上任务卡和输出 schema，交给车道。每次调用有硬上限：最大回合数、墙钟 90 分钟、单次费用上限。
5. **门禁**：测试锁没被改 → `pnpm accept` 全绿 → 越界检查 → `eng test run` 留证据。
6. **合并**：rebase 到最新 `main`，复跑受影响包的测试，快进合入，然后 `task set --status passed`、打检查点、`eng render`。
7. **交叉评审**：登记 `XR-<任务>`，派给非实现方。有高、中级发现时重开原任务，把发现作为输入派回实现车道，最多 2 轮。评审通过后标 `completed`。

依赖在 `passed` 时就会解锁（`reducer.mjs` 里 `DONE = passed | completed`），所以交叉评审和下游开发可以同时进行，不拖慢关键路径。

### 4.2 额度与冷却

- **识别**：看各 CLI 的退出码和错误文本里有没有限流、配额、429。能读到重置时间就用它，读不到就用路由表里的默认窗口（各家目前都是“5 小时窗口加每周上限”这一类）。
- **处理**：把这一家标为冷却，它的任务按轮转表改派给允许接手的其他家。只能由它做的任务（例如 Figma）排队，到期自动恢复。
- **预留**：每家每个窗口留 10% 额度给 XR 和修复，免得实现把额度吃光后评审排长队。
- **全部冷却**：调度器睡到最早的重置时间，进程不退出。
- **不换账号，也不硬重试**（推荐的裁定，见第 12 节）。

### 4.3 只有这 4 种情况会停

1. **任务图全部 completed**：生成验收包，发完成通知。
2. **剩下的任务全被所有者事项挡住**（凭据、法律审核、种子资料）：进入“待验收”，生成验收包和“开通即接”清单。
3. **停机开关**被触发（第 6.4 节）。
4. **主干保护熔断**：`main` 上的 `pnpm accept` 变红时，立刻停止合并，回退到最近的绿色检查点（`cp/*`）并派修复，修好后恢复合并。这只暂停合并，其他车道照常干活。

其他情况都不是停的理由：单个任务失败、额度用完、规格歧义、外部阻塞。

### 4.4 歧义与分歧：不等人

- **规格没写清**：按 J2-05 写 ADR，取“失败关闭、宁严勿松、最小权限”的保守默认，继续开发。ADR 标为“待所有者复核”，汇进验收包。
- **实现者与测试冲突**：只有测试作者能改测试（J2-03），裁定一轮。还冲突就交 `architect` 裁决。
- **两份评审意见相反**：以测试结果和规格原文为准，由 `architect` 裁决并写 ADR。
- **同一文件被不同车道反复改了 3 次**：触发裁决，防止来回拉锯。

### 4.5 绕过外部阻塞

- 一律按方案 §8.2 的 builtin 与 sandbox 适配器开发和测试。功能点证据标为 `sandbox`，不写成真实集成（CLAUDE.md §4）。
- 验收包附“开通即接”清单：每项凭据到位后要跑哪些命令、要过哪些测试。所有者交出凭据后，AI 自动接入。

---

## 5. 多个 AI 同仓不打架

| 冲突点 | 规则 |
|---|---|
| 工作区 | 每个任务一个 worktree 加分支 `auto/<任务>`，车道之间不共享工作目录 |
| `.eng/` 账本 | 只有调度器写。车道进程带 `AUTOPILOT_WORKER=1`，项目钩子在 worker 模式下跳过：Claude 的 Stop、SessionEnd、PreCompact 不打检查点，Antigravity 的 relay 不切池。这样能防止各个 worktree 各自打检查点、追加事件 |
| HANDOVER、DEVELOPMENT.html、`任务进度/` | 只在合并后由调度器生成，条目由 DeepSeek 起草。车道不改 |
| 数据库迁移编号 | 认领时按模块预分配号段，迁移审计测试兜底 |
| `packages/core` 对外接口 | 只增不改（AGENTS.md 的冻结规则）。需要改签名的转给 `architect`，并写 ADR |
| 中英文文案 | 每个模块用自己的命名空间文件，不共写一个大文件 |
| 人工或交互式会话 | 所有者或交互式 Agent 想动手时，先 `pnpm auto:pause`。调度器认锁，不碰别人认领的任务 |
| 真库与服务栈 | FRZ-04 合拢前不启动 `stack`（交接里的禁忌），只用 PGlite。合拢后由调度器独占启动，重型测试串行跑 |

---

## 6. 安全边界：自动驾驶授权书

这是把架构原则 3（全自动必须建立在书面授权和闸门之上，且随时可一键停）用到开发过程本身。批准后写成 `docs/engineering/AUTOPILOT-CHARTER.md`。

### 6.1 授权 AI 自行做的事

- 在任务图内认领、实现、测试、评审，在 worktree 里改代码。过门禁后合入本机 `main`，由 autopush 照常推送。
- 从 `registry.npmjs.org` 装依赖：用项目内的 store，只装发布满 14 天的版本，要过许可和密钥门禁。
- FRZ-04 合拢后，在本机启动 `stack`，对本机真库跑测试和迁移（先备份）。
- 写 ADR，按保守默认继续。新登记的任务必须写明依赖，并且不违反“暂停新 PKG 批次”。
- 在设定的日上限和月上限内花 API 费用（DeepSeek，以及可选的 Gemini API）。

### 6.2 仍然禁止（沿用 CLAUDE.md §7，不因为自动化而放宽）

真实资金支出（上述 API 上限内的除外）。生产部署。用真实的社媒、邮箱、支付账户。真实商户资料和 PII。系统级安装与管理员权限。改全局设置和安全配置。第三方 OAuth（阶段 0 由所有者亲自做的除外）。换账号。force push。改历史目录 `claude/`、`gpt/`、`gemini/`、`Claude outputs/`。改已应用的迁移和冻结的接口。删除或放宽业务校验、安全控制、租户隔离。改锁定的测试。

### 6.3 在工具层落实，不靠提示词

- **Claude 和 DeepSeek 车道**：`--permission-mode` 配合项目设置里的 allow 与 deny 白名单。deny 掉 `git push`、`git config`，以及读取 `~/.ssh`、`.env`、`.data/secrets.json`。
- **Codex**：`--sandbox workspace-write`，只能写自己的 worktree。
- **Gemini**：用对应的沙盒或审批模式，只给 worktree 路径。
- **网络**：车道只放行模型接口和 npm registry。
- **DeepSeek 隔离**：它的环境变量只存在于自己的子进程里。调度器每次启动前检查 `~/.claude/settings.json` 和项目设置里没有被写入模型映射，防止 B-001 重演。
- **密钥**：API 密钥放在 macOS 钥匙串或 `.env` 里，不入库。调度器读出来只传给对应的子进程。每次合并前都跑 `gate:secrets`。

### 6.4 一键停

- **本机**：`pnpm auto:stop` 会写 `.eng/runtime/STOP`，当前任务打完检查点后停。`pnpm auto:kill` 立即终止所有车道，已做的工作保留在 worktree 和 `refs/eng/wip/*` 里。
- **手机或远程**：在 GitHub 仓库开一个带 `autopilot:stop` 标签的 Issue，调度器每轮都会检查（只读）。关掉这个 Issue 就恢复运行。
- **彻底停用**：`launchctl bootout gui/$(id -u)/local.trade-platform.autopilot`。

---

## 7. 费用

### 7.1 原则

1. **重活交给包月订阅**（实现、测试、评审）。订阅的边际成本是零，瓶颈在窗口额度，所以要多家并行，把额度摊开。
2. **按量 API 只接高频、低风险的活**（DeepSeek），设日上限和月上限，错峰跑。
3. **贵模型只放在出错代价大的环节**：安全审查、架构裁决、FRZ-04。
4. **先让程序判**：测试、门禁、锁校验这些确定性检查先跑，过了才请模型评审，不花钱让模型读半成品。

### 7.2 三个档位

价格是 2026-11 的公开价（美元），以各家官网当月为准。已经有的订阅不重复计费。

| 项目 | 经济档 | **推荐档** | 加速档 |
|---|---|---|---|
| Claude | Max 5x ≈ 100 | Max 20x ≈ 200 | Max 20x ≈ 200 |
| ChatGPT（Codex） | Plus ≈ 20 | Plus ≈ 20 | Pro ≈ 200 |
| Gemini | 现有 Google 订阅（Antigravity） | Google AI Pro ≈ 20，或 Gemini API 上限 30 | AI Ultra，或 Gemini API 上限 100 |
| DeepSeek API | 上限 20 | 上限 50 | 上限 100 |
| 运行机器 | 本机 Mac | 本机 Mac | 再加一台 32 GB 云主机 ≈ 40–80 |
| **月合计（封顶）** | ≈ 140–160 | **≈ 290–300** | ≈ 640–700 |
| 并行实现车道 | 2 | 3 | 4–5 |
| 粗估工期（做完 R1 和 R2 全部任务） | 10–14 周 | 5–8 周 | 3–5 周 |

- 工期是粗估：57 个模块乘以每个模块 3–6 个 Agent 小时，再按额度利用率折算。第一周跑完，调度器按实测吞吐重算 ETA，写进日报。
- DeepSeek 参考价：V4 Flash 约 0.14 美元每百万输入 token（未命中缓存），约 0.28 美元每百万输出 token。缓存命中便宜一个数量级以上。2026-10 有报道说改成了峰谷两档价，需要以[官方价格页](https://api-docs.deepseek.com/quick_start/pricing)为准。机械车道每月约 1,500 次调用，大部分输入命中缓存，估计 10–30 美元，所以上限 50 美元够用。
- Gemini：有报道说 2026-06-18 起，个人订阅登录 Gemini CLI 的通道有变化（见 [Gemini CLI 配额页](https://geminicli.com/docs/resources/quota-and-pricing)）。所以要由阶段 1 的探针实测哪条通道能用。
- Codex：Plus 和 Pro 都是“5 小时窗口加每周上限”，Pro 的额度是 Plus 的数倍（见 [Codex 定价页](https://developers.openai.com/codex/pricing)）。
- Claude 订阅的额度和你平时在 Desktop 里的交互使用是共用的。

### 7.3 省钱措施

| 措施 | 怎么做 | 作用 |
|---|---|---|
| 一个任务开一个新会话 | 每次调用都从上下文包起步，不续长对话 | 避免上下文越滚越大。长会话的每一轮都要为全部历史再付一次 |
| 最小上下文包 | `collab.mjs context-pack`，自动排除历史研究目录 | 输入 token 少一个数量级 |
| 固定的提示前缀 | CLAUDE.md、共用规范、模块卡放在提示开头，保持不变 | 能命中提示缓存，Claude 和 DeepSeek 对缓存命中都大幅打折，也少占额度 |
| 先跑程序再请模型 | 门禁不过就不进评审。评审只给 diff、模块卡和测试结果 | 评审的 token 减半以上 |
| 升级阶梯 | 第 3.3 节 | 贵模型只在失败后出场 |
| 硬上限 | 每次调用限最大回合数、墙钟、费用；修复最多 2 轮 | 防止死循环烧钱 |
| 错峰 | DeepSeek 的批量活放在它的低价时段；各家窗口错开安排 | 同样的活花得更少，额度利用率更高 |
| 不用最高强度 | 实现用 medium，high 只给安全审查和架构。不设全局 `CLAUDE_CODE_EFFORT_LEVEL` | 不浪费推理 token |

### 7.4 预算控制

- 每次调用的用量都记进 `ledger.jsonl`。来源分别是：Claude `-p --output-format json` 的 usage 和 cost 字段，Codex `--json` 的用量事件，Gemini 的 JSON 统计，DeepSeek 的账单用量接口。
- API 车道用到日上限的 80% 时，只接最高优先级的任务。到 100% 时这条车道停到次日，整个系统不停。另外在 DeepSeek 后台设月消费上限，作为最后一道防线。
- 订阅车道的剩余额度低于预留线时，只接 XR 和修复。
- 周报给出“每完成一个功能点的成本”，用来调整档位。

---

## 8. 实施步骤

### 阶段 0 · 所有者一次性准备（约 1–2 小时，之后不再需要你）

1. 回复第 12 节的决策，或者直接回“按推荐执行”。
2. 在本机给三个 CLI 各登录一次（设备码或浏览器登录）：Claude Code CLI 用现有 Claude 订阅；Codex CLI 用 ChatGPT 账号；Antigravity 或 Gemini 的非交互入口用 Google 账号，不行就提供一个 Gemini API 密钥。CLI 由 AI 装进项目的 `.tools/`，不做系统级安装。
3. 开一个 DeepSeek 开发专用账号和 API 密钥，和产品用的（B-005）分开。在 DeepSeek 后台设月消费上限，充值不超过上限。密钥放钥匙串或 `.env`。
4. 给 CLI 版 Claude Code 连官方 Figma MCP（一次 OAuth，FRZ-09 要用）。
5. Mac 接上电源，设成合盖不睡眠（或者接外接显示器），关掉“自动更新后重启”。防止闲置睡眠的 `caffeinate` 由调度器自己带。
6. 可选：手机装 GitHub App，用来开远程停机 Issue、收完成通知。
7. 最后一次手动开工：开一个 Claude Desktop 会话，说“按 AUTOPILOT-PLAN 阶段 1 执行”。这是最后一次需要你开口。

### 阶段 1 · AI 搭建调度器（约 1–2 天，按项目的固定流程走）

- 登记任务 `ENG-13 无人值守调度器` 和对应的 `XR-ENG-13`。
- 先写测试（由 `test-author` 写，实现者不改）：调度状态机、路由与三角轮转约束、额度冷却、预算阈值、停机开关、越界检查、合并队列、worker 模式下钩子跳过、DeepSeek 环境隔离。
- 实现交给 `spec-implementer`，预审由 `reviewer` 做。
- 探针：`pnpm auto:probe` 实测四家 CLI 的非交互调用、JSON 输出、限流识别和用量读数，结果写进 `docs/ENVIRONMENT.md`（做法同当年的 `model-probe`）。
- 配套修改：AGENTS.md 和 MULTI-MODEL-COLLAB.md 加入 DeepSeek 和 autopilot 的规则；钩子加 worker 模式。
- 调度器上线后的第一件事：派 Codex 交叉评审它自己（XR-ENG-13），同时清掉积压的 XR-ENG-12、XR-FRZ-08。

### 阶段 2 · 影子运行（24–48 小时）

- 只放行低风险任务：XR-ENG-12、XR-FRZ-08、XR-ENG-13、M-J3、ENG-10、ENG-05 收尾。
- 退出条件（由调度器自己判断，全部满足才进入阶段 3）：调用成功率不低于 90%，`main` 没有变红过，没有越界改动，预算偏差小于 20%，至少成功从额度冷却中自动恢复过一次。
- 不满足时，系统停在影子模式，自己修问题（这仍然是 AI 的任务），不用你介入。

### 阶段 3 · 打通关键路径（约 1 周）

- **FRZ-04**：Claude Opus 串行实现，从 `refs/eng/wip/CP-000192` 接着做，顺序按交接里写的 0945、0946、0950 → 0955 → 0100 到 0940 → 0960、0965、0970 → `db/src`。`security-reviewer` 预审，Codex 和 Gemini 双交叉评审。
- FRZ-04 合拢后，调度器首次启动真库 `stack`，做三引擎收口：pglite、bridge、真实 PostgreSQL 18。
- 并行：Claude 做 FRZ-09 的 Figma 出稿和 `apps/admin` 骨架；Codex 做 ENG-05 和 M-J4。随后 Codex 实现 FRZ-06，Gemini 做交叉评审。
- FRZ-07 被 B-004 挡住，按 ADR-0003 走退路，不影响其他任务。

### 阶段 4 · 模块按波次推进（主体工期）

依赖波次（2026-11-29 由任务图算出；括号里是这一波的任务数）：

| 波次 | 任务 | 说明 |
|---|---|---|
| W3（5） | M-A1、M-I6、M-I7、M-J5、FRZ-07 | |
| W4（1） | M-A2 | 窄口，用最强配置尽快通过 |
| W5（11） | M-A4、A5、A6、A7、B2、B5、E2、F1、H1、H2、I3 | 最宽的两波之一，车道开满 |
| W6（13） | M-B1、B3、B4、B6、B7、F2、F4、H3、H4、H5、H6、I1、I4 | 同上 |
| W7（4） | M-C1、F3、I2、I5 | |
| W8（7） | M-C2、C3、C5、C6、C10、G3、CH-6 | |
| W9–W16（23） | M-A3、C4、C7 → C8、C9、D1、G1、CH-4 → CH-1、CH-2、D2 → D3、D4、D5、G2、H7 → CH-3、E1、G4 → E3 → E4 → CH-5、CH-7 | 越到后面越窄，主链路穿插其中 |

**模块完成的定义**（调度器在门禁里机械检查，不满足就不能标 passed）：

1. 每个功能点都有测试。
2. 有跨租户测试。
3. 经 `db-repositories` 在真库上读写，不能只停留在内存 Store。
4. 后台界面的中英文文案齐全。
5. 交叉评审通过。

FP-AUDIT 里标了“半实现”的代码先做差距核对，在已有代码上补齐，不推倒重写。

### 阶段 5 · 主链路与上线检查

- CH-1 到 CH-7：用无头浏览器（Playwright）对着本机 `stack` 走通，留截图和页面文本。端到端脚本由 Gemini 写，Claude 修，Codex 审。
- `pnpm launch:check` 跑九项上线检查，`drill-stack --crash` 跑崩溃演练，再跑一次全部的恢复验收（R01 到 R12）。

### 阶段 6 · 交付验收

这是你唯一需要再出现的时候，见第 10 节。

---

## 9. 监控：你可以不看，但随时能看

- **日报**：每天自动在 `任务进度/` 和 DEVELOPMENT.html 顶部写一条：昨天完成了什么、证据编号、花了多少钱、ETA、阻塞清单。
- **推送**：只在三种情况推送：熔断、预算到 80%、全部完成或进入待验收。都不需要你回复。
- **随时查看**：`pnpm auto:status` 能看车道、额度、预算和队列，也可以直接看 GitHub 上的提交历史。

---

## 10. 最终验收包（交给你的东西）

文件放在 `docs/acceptance/FINAL-<日期>.md`，附截图目录：

1. **总表**：任务图的全部状态，以及 596 个功能点里 verified、sandbox、未完成各多少（取自 TRACEABILITY）。
2. **七条主链路**：每条的截图、页面文本和对应的测试证据编号。
3. **其他报告**：上线检查九项、恢复演练、安全审查与交叉评审报告的索引。
4. **“开通即接”清单**：B-005 到 B-011 每项凭据到位后，AI 要执行的步骤和要过的验收测试。
5. **AI 在歧义处做的裁定**：ADR 列表，标为“待所有者复核”，你可以逐条改判。
6. **成本报告**：各家的用量、总费用、每个功能点的成本。
7. **一键演示**：`pnpm demo` 会启动本机 `stack` 并灌入合成的种子数据。打开浏览器就能看商户后台、官网、运营台和买家站点。

验收方式：你按清单点验。不满意的地方开 Issue，或者在验收文件里批注，AI 会自动转成任务继续开发（回到阶段 4 的循环）。

---

## 11. 风险与对策

| 风险 | 对策 |
|---|---|
| 订阅额度或每周上限不够 | 多家摊开用；第一周实测后调整档位；不换账号 |
| 模型在 RLS、钱包这类地方写出有漏洞的代码 | 测试先行并锁定，`security-reviewer` 预审，双交叉评审，跨租户测试必须通过；不许放宽业务校验 |
| 主干被弄坏 | 合并队列，熔断，回退到绿色检查点 |
| 自动化把钱烧光 | 单次硬上限、日上限、月上限，加升级阶梯；API 账户本身也设上限作为最后一道 |
| 某家 CLI 改版或下线（例如有报道说 Gemini CLI 的个人订阅通道 2026-06 起有变化） | 每家都经适配器接入，探针每天自检；某家不可用时，把它的角色按轮转表转给别家 |
| Mac 睡眠、断电或重启 | launchd KeepAlive、检查点、恢复技能；或者迁到云主机 |
| 资料外流到新服务商（DeepSeek） | 只发任务需要的文件；不发 `.env`、`.data/` 和种子资料；安全敏感代码不交给 DeepSeek |
| 多个 AI 结论冲突、来回改 | 测试是唯一裁判；由 `architect` 裁决并写 ADR；同一个文件被反复改 3 次就触发裁决 |
| 假实现冒充真实集成 | 证据类型分 `sandbox` 和 `real`；没接真库或界面的功能点不标 verified |
| 过了门禁但不好用 | 主链路端到端测试，浏览器截图与 Figma 对照；最后由你在验收包里判断 |
| GitHub 上合并 PR，导致本机 `main` 分叉 | 云端分支的改动都在本机合入 `main`，不在 GitHub 上点合并（autopush 只做快进，远端一分叉就停止推送） |

---

## 12. 需要你拍板的事项（附推荐）

可以逐条回复，也可以一句“按推荐执行”。

| # | 事项 | 推荐 |
|---|---|---|
| 1 | 批准“自动驾驶授权书”（第 6.1、6.2 节），包括“门禁和交叉评审通过后，由 AI 自行合入本机 `main`” | **批准** |
| 2 | 换账号的冲突：AGENTS.md 写“双池耗尽换新账号”，CLAUDE.md 写“不换账户” | **以 CLAUDE.md 为准：不换账号**。额度用完就等重置，任务改派给别家。用多账号轮换来规避额度，和各家的服务条款有冲突风险。批准后由 AI 同步修改 AGENTS.md 和 `dual-pool-relay` 技能 |
| 3 | 引入 DeepSeek 处理项目代码（这是一家新的第三方服务商） | **批准，但只限第 3.1 节的低风险范围**。开开发专用密钥，月上限 50 美元 |
| 4 | 预算档位 | **推荐档**。如果 Claude Max、ChatGPT、Google 三家订阅已经在用，新增只有 DeepSeek，也许再加 Gemini API，约 50–80 美元/月 |
| 5 | 运行在哪里 | **先用本机 Mac**：零新增费用，环境现成。如果想完全不依赖笔记本，并顺便解决 B-004，可以在阶段 3 之后迁到 32 GB 云主机（需要你批准开云主机账号，这属于 B-006） |
| 6 | Gemini 的自动化通道 | **先试现有 Google 订阅下的 Antigravity 非交互入口**；探针不通再用 Gemini API 密钥，上限 30 美元/月 |
| 7 | R1 完成时要不要中途看一眼 | **只通知，不等你**。R1（P0、P1 模块和 CH-1 到 CH-5）完成时推送一次演示入口，你想看就看，R2 继续自动跑 |
| 8 | 远程停机方式 | **GitHub Issue 加 `autopilot:stop` 标签**。调度器用本机 `gh` 只读检查，不改仓库设置 |

B-012 的几条规格裁定继续按现在的默认执行，你随时可以改判。

---

## 附录 A · 四家 CLI 调用示意

以下只是示意，确切参数以阶段 1 的探针实测为准，结果会写进 `docs/ENVIRONMENT.md`。

```bash
# Claude（订阅）：按 .claude/agents 的类型运行，模型和强度取自定义
claude -p "$(cat task-prompt.md)" --output-format json --max-turns 60
```

```bash
# GPT（Codex，订阅）：只能写自己的 worktree
codex exec --json --sandbox workspace-write -c model_reasoning_effort=medium "$(cat task-prompt.md)"
```

```bash
# Gemini（API 密钥通道示例；Antigravity 通道以探针结果为准）
gemini -p "$(cat task-prompt.md)" --output-format json
```

```bash
# DeepSeek：环境变量只设在这个子进程里，配置目录独立，绝不写进 ~/.claude/settings.json
ANTHROPIC_BASE_URL=https://api.deepseek.com/anthropic CLAUDE_CONFIG_DIR=.eng/runtime/auto/deepseek-home claude -p "$(cat task-prompt.md)" --output-format json --max-turns 40
```

（DeepSeek 的密钥由调度器从钥匙串读出后注入子进程，不出现在命令行和日志里。）

## 附录 B · `tools/auto/routing.json` 草案

```json
{
  "lanes": {
    "claude":   { "maxParallel": 2, "reservePct": 10, "cooldownDefaultMin": 300 },
    "codex":    { "maxParallel": 1, "reservePct": 10, "cooldownDefaultMin": 300 },
    "gemini":   { "maxParallel": 1, "reservePct": 10, "dailyUsdCap": 1.0 },
    "deepseek": { "maxParallel": 2, "dailyUsdCap": 2.0, "monthlyUsdCap": 50, "preferOffPeak": true }
  },
  "roles": {
    "default":   { "tests": "gemini:pro", "impl": "claude:spec-implementer", "prereview": "claude:reviewer", "xr": ["codex"] },
    "parallel":  { "tests": "claude:test-author", "impl": "codex:medium", "xr": ["gemini"] },
    "security":  { "tests": "gemini:pro", "impl": "claude:opus", "prereview": "claude:security-reviewer", "xr": ["codex", "gemini"] },
    "tooling":   { "tests": "claude:test-author", "impl": "codex:medium", "xr": ["gemini"] },
    "frontend":  { "tests": "gemini:pro", "impl": "claude:spec-implementer", "prereview": "claude:reviewer", "xr": ["codex"] },
    "clerical":  { "impl": "deepseek:flash", "audit": "claude:eng-clerk" }
  },
  "securityModules": ["FRZ-04", "M-A1", "M-A2", "M-A4", "M-A5", "M-E2", "M-E3", "M-E4", "M-F3", "M-H6", "M-I2", "M-I3"],
  "escalation": { "retrySame": 1, "then": "upgrade", "maxCallsPerTask": 6 },
  "limits": { "wallClockMin": 90, "maxFixRounds": 2 }
}
```
