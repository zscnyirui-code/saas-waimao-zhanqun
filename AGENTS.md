# 多智能体协同入口（AGENTS.md）

本项目由 **Claude**、**GPT (Codex)** 与 **Gemini (Antigravity)** 多模型协同开发。任何 Agent 启动会话时请严格遵循以下唯一入口，无需等待所有者额外口头提示：

1. **先恢复现场**：运行 `node tools/eng/cli.mjs status`（新接管会话运行 `node tools/eng/cli.mjs recover --dry-run`），并读取 [HANDOVER.md](HANDOVER.md) 顶部第一个 `##` 二级标题区段、[FP-AUDIT-2026-11-28.md](docs/engineering/FP-AUDIT-2026-11-28.md)（596 功能点逐条源码真实进度台账）及 [BLOCKERS.md](BLOCKERS.md)。
2. **遵守项目长期铁律**：详见 [CLAUDE.md](CLAUDE.md) 与 [共用规范](docs/spec/00-共用规范.md)。
3. **遵守多模型分层与防冲突规程**：详见 [MULTI-MODEL-COLLAB.md](docs/engineering/MULTI-MODEL-COLLAB.md)：
   - 认领任务与追加备注一律显式带 `--actor <claude|codex|gemini>`；
   - **只读红线**：禁止擅自修改 `claude/`、`gpt/`、`gemini/`、`Claude outputs/` 历史目录；禁止修改已应用的数据库迁移与已冻结的 `@platform/core`、`@platform/sitespec` 既有对外接口签名；未获授权不触碰他人持锁目录（如 Claude 负责的前端 `apps/admin` 与 `FRZ-09` Figma）；
   - **测试先行（TDD / J2-03）**：先根据 `docs/spec/modules/*.md` 编写独立验收测试并锁定 SHA-256（`node tools/eng/collab.mjs lock-tests <测试文件...> --out .eng/test-locks/<名称>-tests.json`，清单随检查点入库；写进被忽略的 `.eng/runtime/` 会被拒绝），再编写实现直到全绿；
   - **前端指南**：凡涉及 HTML/CSS/浏览器端 JS，开写前必须经 `node tools/dev/mwg.mjs search|retrieve` 查阅本地 `modern-web-guidance`（纯后端不查）；
   - **双池额度切换与跨账号自动接力**（详见 [dual-pool-relay](.agents/skills/dual-pool-relay/SKILL.md)）：本仓已挂载 `.agents/hooks.json` 生命周期钩子（`SessionStart` / `PreInvocation` / `Stop`）。Google Gemini 池与 Claude 池均可承担后端开发；当任一模型池额度逼近上限或子智能体报 429/配额不足时，立即执行 `pnpm relay:switch -- --reason quota_low`（或由 `Stop` 钩子兜底）自动切换到另一模型池接力，无需人工介入；若双池均耗尽，**停在那里等额度重置，不换账号、不硬重试**（所有者 2026-11-29 裁定，与 CLAUDE.md 一致）；重置后输入 `继续` 或运行 `pnpm relay:continue` 续跑，云端调度器（[CONDUCTOR-SPEC](docs/engineering/CONDUCTOR-SPEC.md)）也会在最早的重置时间自动续派；
   - **交接区段**：HANDOVER.md 顶部区段控制在 15 行以内，只写关键路径、下一步和禁忌，细节放链接；进度数字只引用 `node tools/eng/cli.mjs status` 与 [TRACEABILITY.md](docs/TRACEABILITY.md)，不手写。区段里写明的所有者指示（如 2026-11-28 起“暂停新开 `PKG-*` 批次，先打通 `FRZ-03 → FRZ-04` 关键路径”）在更新交接时原样保留，直到所有者撤销；
   - **唯一进度源**：任务、功能点、测试证据、检查点只经 `node tools/eng/cli.mjs` 记录并带 `--actor`（Antigravity 终端和钩子会自动署名 `gemini`）；HANDOVER、TASKS、PROGRESS、TRACEABILITY 由 `eng render` 生成；[DEVELOPMENT.html](DEVELOPMENT.html) 与 `任务进度/` 是给所有者看的日志，不作为接手依据；
   - **接手先看全员进度**：Claude 与 Gemini 两侧的会话注入都自动附上从 `.eng/state.json` 生成的“[工程状态 · 自动生成]”段（进行中、已中断、就绪、最近完成、最新检查点，覆盖全部 Agent）。它和 HANDOVER 手写区段冲突时，以它和 `eng status` 为准；
   - **任务只从任务图来**：只认领 `node tools/eng/cli.mjs next` 列出的任务；确需新任务先 `task add` 登记并写明依赖，不在任务图之外另开批次；
   - **跨分支领取防撞车（ENG-18，[规格 §5.1](docs/engineering/ENG-STATE-SPEC.md)）**：各分支合并前互相看不到对方的 `.eng/`，所以 `task claim` 会先在远端 `eng-claims` 分支原子登记，`next` 会去掉别的分支已领取（6 小时无心跳过期）或已有标题含任务编号的已开 PR 的任务。`claim` 报 `claimed_elsewhere` 就换任务；报 `claims_unreachable` 先重试，确认无人并行才加 `--no-remote-claim`。领到后立刻提交、推送并向 `main` 开标题含 `[<任务ID>]` 的草稿 PR；长任务靠 `checkpoint save` 或 `claims renew` 续期，放弃时 `task release`；
   - **交叉评审任务优先**：就绪列表里的 `XR-<任务>` 是等另一个会话做的 J2-04 交叉评审，只能由**非实现分支**认领（ENG-19 起另一个 Claude 云端会话也可以评审，不要求换一家模型；`agents-policy` 按 `eng-claims` 领取记录和实现 PR 核对评审分支不是实现分支）。评审报告按模板写进 `docs/engineering/reviews/`，经 `collab.mjs verify-review`；实现 PR 不等评审即可合并，交叉评审通过前原任务停在 `passed`；
   - **交付闭环**：代码修改后必须通过 `pnpm accept` 统一门禁，更新 [HANDOVER.md](HANDOVER.md) 顶部区段，在 [DEVELOPMENT.html](DEVELOPMENT.html) 变更记录顶部写一条（Claude、Gemini、Codex 都写同一份），把 `任务进度/进行中/` 里对应的卡片移到 `已完成/`，并在工作分支上提交检查点。开发已全部转到云端会话（所有者 2026-12-02 指示）：把工作分支推到 GitHub 私有仓库 `zscnyirui-code/saas-waimao-zhanqun` 并向 `main` 开 PR，`agents-policy` 与 `agents-ci` 全绿后由开 PR 的工位自己合并（改受保护路径时自己贴 `agents:manual`）；终端没有推送凭据时不要索要令牌，改用工位的 GitHub 连接提交文件和开 PR，见 [connector-workstation.md](docs/engineering/agents/connector-workstation.md)；不直接推 `main`、不 force push、不改远端与凭据设置。原本机 LaunchAgent 自动推送不再使用。怀疑有改动没进主线时，运行 `node tools/dev/check-snapshots.mjs`。
