# 多智能体协同入口（AGENTS.md）

本项目由 **Claude**、**GPT (Codex)** 与 **Gemini (Antigravity)** 多模型协同开发。任何 Agent 启动会话时请严格遵循以下唯一入口，无需等待所有者额外口头提示：

1. **先恢复现场**：运行 `node tools/eng/cli.mjs status`（新接管会话运行 `node tools/eng/cli.mjs recover --dry-run`），并读取 [HANDOVER.md](HANDOVER.md) 顶部第一个 `##` 二级标题区段、[FP-AUDIT-2026-11-28.md](docs/engineering/FP-AUDIT-2026-11-28.md)（596 功能点逐条源码真实进度台账）及 [BLOCKERS.md](BLOCKERS.md)。
2. **遵守项目长期铁律**：详见 [CLAUDE.md](CLAUDE.md) 与 [共用规范](docs/spec/00-共用规范.md)。
3. **遵守多模型分层与防冲突规程**：详见 [MULTI-MODEL-COLLAB.md](docs/engineering/MULTI-MODEL-COLLAB.md)：
   - 认领任务与追加备注一律显式带 `--actor <claude|codex|gemini>`；
   - **只读红线**：禁止擅自修改 `claude/`、`gpt/`、`gemini/`、`Claude outputs/` 历史目录；禁止修改已应用的数据库迁移与已冻结的 `@platform/core`、`@platform/sitespec` 既有对外接口签名；未获授权不触碰他人持锁目录（如 Claude 负责的前端 `apps/admin` 与 `FRZ-09` Figma）；
   - **测试先行（TDD / J2-03）**：先根据 `docs/spec/modules/*.md` 编写独立验收测试并锁定 SHA-256（`node tools/eng/collab.mjs lock-tests`），再编写实现直到全绿；
   - **前端指南**：凡涉及 HTML/CSS/浏览器端 JS，开写前必须经 `node tools/dev/mwg.mjs search|retrieve` 查阅本地 `modern-web-guidance`（纯后端不查）；
   - **双池额度切换与跨账号自动接力**（详见 [dual-pool-relay](.agents/skills/dual-pool-relay/SKILL.md)）：本仓已挂载 `.agents/hooks.json` 生命周期钩子（`SessionStart` / `PreInvocation` / `Stop`）。Google Gemini 池与 Claude 池均可承担后端开发；当任一模型池额度逼近上限或子智能体报 429/配额不足时，立即执行 `pnpm relay:switch -- --reason quota_low`（或由 `Stop` 钩子兜底）自动切换到另一模型池接力，无需人工介入；若双池均耗尽，切换新账号后输入 `继续` 或运行 `pnpm relay:continue` 即可自动解除旧账号冷却并无缝续跑；
   - **交接区段**：HANDOVER.md 顶部区段控制在 15 行以内，只写关键路径、下一步和禁忌，细节放链接；进度数字只引用 `node tools/eng/cli.mjs status` 与 [TRACEABILITY.md](docs/TRACEABILITY.md)，不手写。区段里写明的所有者指示（如 2026-11-28 起“暂停新开 `PKG-*` 批次，先打通 `FRZ-03 → FRZ-04` 关键路径”）在更新交接时原样保留，直到所有者撤销；
   - **交付闭环**：代码修改后必须通过 `pnpm accept` 统一门禁，更新 [HANDOVER.md](HANDOVER.md) 顶部区段与 [DEVELOPMENT.html](DEVELOPMENT.html)，并在本地 Git 提交检查点（当前只使用本地 Git，不推送远端）。
