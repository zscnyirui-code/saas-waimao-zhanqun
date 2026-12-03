# 多模型协作规程（M-J2 · 落实 J2-01 至 J2-09）

- 对应模块：[J2 多模型协作规程](../spec/modules/J2-多模型协作规程.md)
- 工程状态契约：[工程状态系统规格 v1](ENG-STATE-SPEC.md)
- 目标：**三个模型各自写、互相审，但规格只有一份，最后以测试说话。**

---

## 1. 三模型角色与协作分工

本项目当前由三个 AI 协同推进，所有写工程状态的命令均须带 `--actor <claude|codex|gemini>`（或由各环境自动标识）：

| 模型 / 角色 | actor 标识 | 核心职责 | 专属优势与边界 |
|---|---|---|---|
| **Claude F5.2** | `claude` / `lead-*` | 主力实施、Figma 出稿、多 Agent 模块流水线 | 连接官方 Figma MCP 与 Preview 通道；负责 `FRZ-09` 设计出稿及 `.claude/workflows/module-pipeline.js` 批量实施 |
| **GPT 6.2 A (Codex)** | `codex` | 工程底座守护、门禁/夹具校准、本地调度与进度卡 | 维护 `tools/eng`、`tools/accept`、服务栈与 `DEVELOPMENT.html` / `任务进度/` 进度视图及跨会话唤醒调度 |
| **Gemini 4 Hydrogen** | `gemini` | 独立验收测试先行、跨模型交叉评审、数据库/规格审计、后端核心包与浏览器验收 | 长上下文全局对齐审计、独立子代理核验、内置浏览器端到端检查；不直接调用 Figma MCP |

> **防碰撞铁律**：同一时刻同一个任务或同一批核心文件只能有一个活跃认领者（通过 `node tools/eng/cli.mjs task claim <ID> --agent <agent-id>` 获取任务锁）。未获交接授权前，不擅自修改他人 `in_progress` 任务锁定的代码。各工作分支的 `.eng/` 合并前互不可见，跨分支的互斥靠远端 `eng-claims` 分支上的领取锁和“领到即开含 `[<任务ID>]` 的草稿 PR”（ENG-18，见 [ENG-STATE-SPEC §5.1](ENG-STATE-SPEC.md)）。

---

## 2. 逐条落地 J2-01 至 J2-09

### J2-01 · 唯一规格来源
- 实现与验收的唯一规格是 `docs/spec/`（`00-共用规范.md`、`modules/*.md`、`rulings.md`、`manifest.json`）以及需求基线 `claude/方案/外贸AI建站平台-开发方案-V4.4.md`（不一致时以方案为准）。
- 任何模型不得另立并行需求文档；遇到规格歧义按 J2-05 提交裁定或 ADR，不得自行猜测改写业务语义。

### J2-02 · 任务卡契约
- 每个开发任务在开写前必须明确五要素：
  1. **模块与功能点编号**（对齐 `docs/spec/manifest.json`）；
  2. **要改的目录**（精确路径范围）；
  3. **输入输出**（依赖接口、数据结构、输出产物）；
  4. **验收测试**（测试文件路径与校验标准）；
  5. **不许碰的范围**（禁止越界修改的包、规格、他人锁定的文件）。
- 标准模板见 [任务卡模板](templates/task-card.md)；工程状态记录同步通过 `eng task show <ID>` 与 `任务进度/` 跟踪。

### J2-03 · 先写验收测试（测试作者 ≠ 实现者）
- 业务模块或关键基线任务严格实行**测试与实现分离**：
  - 由不负责实现的模型（或工作流中的独立测试 Agent）依据 `docs/spec/modules/*.md` 与 `rulings.md` 先行编写验收测试；
  - 写完立即用 `node tools/eng/collab.mjs lock-tests <test-files...> --out .eng/test-locks/<名称>-tests.json` 记录测试文件 SHA-256 指纹并登记到任务备注；
  - 负责实现的模型**禁止修改验收测试文件**；合并前通过 `node tools/eng/collab.mjs verify-tests <manifest.json>` 核验 SHA-256 未被篡改；
  - 若实现者认为测试与规格矛盾，走争议裁定（记录在 `test_disputes` 或任务备注），仅可由测试作者或总控修改测试，同时同步更新 SHA-256 清单与 `docs/spec/rulings.md`。

### J2-04 · 交叉评审
- 实现完成后，由**非实现作者的另一个会话**（ENG-19 起可以是另一个 Claude 云端会话，评审分支不能是实现分支；也可以是另一个模型）执行独立交叉评审（模板见 [交叉评审清单模板](templates/cross-review.md)），必查六个维度：
  1. **租户隔离**：`tenant_id`、RLS 策略、组合外键、`app_public` 零多余权限、跨租户读写测试；
  2. **权限矩阵**：对齐 `packages/core/src/authz.ts`、`TRUST_REQUIREMENTS` 与角色授权规则；
  3. **幂等性**：对外副作用工作流、回调入库、防重放测试；
  4. **错误处理**：失败关闭（fail-closed）、确定性错误码、事务状态校验；
  5. **敏感数据**：PII/密钥脱敏、`RESTRICTED` 拦截、严禁打印密钥与原文到日志；
  6. **规格逐条对照**：模块卡功能点与“验收”栏逐条对应，无遗漏或偷减校验。
- 评审报告可通过 `node tools/eng/collab.mjs verify-review <report.md>` 做结构检查。

### J2-05 · 分歧处理
- 模型之间（或实现者与评审者之间）出现设计、语义或取舍分歧时，**禁止静默覆盖或各写各的**：
  - 须复制 [ADR 模板](../ADR/0000-模板.md) 新建 `docs/ADR/NNNN-短标题.md`；
  - 必须如实保留**每一方主张与理由**、选项对比、影响面与核实情况；
  - 需要所有者拍板的事项同步用 `node tools/eng/cli.mjs blocker add --type owner_approval ...` 写入 `BLOCKERS.md`。

### J2-06 · 最小上下文包
- 派发子代理或切换模型接手任务时，不得将整个仓库或无关历史聊天塞入上下文。
- 使用 `node tools/eng/collab.mjs context-pack <MODULE_ID>` 生成该模块的标准上下文包清单，固定只包含：
  1. 模块卡（`docs/spec/modules/<ID>-*.md`）；
  2. 共用规范与规格裁定（`docs/spec/00-共用规范.md`、`docs/spec/rulings.md`）；
  3. 相关数据模型与工程规范（`docs/DATABASE.md`、`docs/ARCHITECTURE.md`、`CLAUDE.md`）；
  4. 模块关联的直接上游包接口路径；
  5. 若涉及前端界面，附加 `.mwgrc` 与 `modern-web-guidance` 查询要求。
- 自动排除 `claude/`、`gpt/`、`gemini/`、`Claude outputs/` 等历史讨论目录。

### J2-07 · 合并门禁
- 任何模型的代码改动**不得未检直接并入主干**：
  1. **持续集成本地统一验收全绿**：`pnpm accept`（全部必过步骤通过，包含 `typecheck`、`lint`、各包测试、`gate:license`、`gate:secrets`、`check:engineering`、`check:links`、`check:workflows`、`eng:verify`）；
  2. **交叉评审通过**：具备非实现作者的评审记录且无未解决的高/中级发现；实现者完成后登记 `XR-<任务>` 评审任务由另一个会话（另一个 Claude 分支或另一个模型）认领（2026-11-29 起）。单工作区说明：所有模型共用一个工作区和 `main` 分支，已过测试与预审的改动可以按路径提交备份（不扫入别人的半成品），但交叉评审通过前原任务停在 `passed`，不算合入完成；
  3. **证据与本地检查点闭环**：`eng test run --task <ID>` 留存真实输出证据 → `task set --status passed` → `checkpoint save --commit`（本地 Git，不强推远端）→ `task set --status completed` → `eng render`。

### J2-08 · 不给真实数据
- 研发期任何模型、脚本与测试数据集**严禁接触未经书面同意的真实商户资料与真实买家 PII**（见 [BLOCKERS.md](../../BLOCKERS.md) `B-009`）。
- 测试与评估集必须使用仓库内合成构造数据或脱敏样本；任何意外写入的凭据、口令、密钥由 `pnpm gate:secrets`（[secret-scan.mjs](../../tools/accept/secret-scan.mjs)）和检查点密钥排除机制拦截。

### J2-09 · 方案汇总与历史输入定位
- `claude/`、`gpt/`、`gemini/`、`Claude outputs/` 属于所有者的**历史研究与方向性讨论输入，全程只读，严禁移动、删除或修改**。
- 进入实现阶段后，一切行为以仓库内的 `docs/spec/`、`docs/ADR/` 与 `.eng/` 账本为准。

---

## 3. 跨会话无缝交接标准

为保证任一 AI 暂停或冷却恢复后**无需所有者重复口头提示即可自动续接**：
1. 更新 [HANDOVER.md](../../HANDOVER.md) **第一个 `##` 二级标题区段**（控制核心信息在 2400 字符内，供 `tools/eng/handoff-context.mjs` 自动注入 Claude 会话）；
2. 用 `node tools/eng/cli.mjs --actor <name> task note <ID> "..."` 把改动、证据编号（`TR-...`）和下一步挂到关联任务上；
3. 更新 [DEVELOPMENT.html](../../DEVELOPMENT.html) 与 `任务进度/`；
4. 运行 `node tools/eng/cli.mjs render`、`verify`、`audit` 并做本地 Git 提交与正式检查点。
