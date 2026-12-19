# 全编队与新进 AI 工位（`carbon` 蜂群 · Wave 4）零撞车接入矩阵（2026-12-18 更新）

> **Wave 4 总控源码校准通告（基线 `main @ bb865b03`，PR `#1437`）**：
> 1. **唯一优先级铁律**：严格执行 **`P0 > P1 > P2 优先上线跑通`**，拒绝假绿与占位按钮。详细全景需求对账见 [WAVE4-LAUNCH-PLAN-2026-12-18.md](../WAVE4-LAUNCH-PLAN-2026-12-18.md)。
> 2. **防重复领单硬核提醒**：因 ENG-22 分片台账限制业务 PR 修改状态，`.eng/state.json` 中账面 `1,157` 个 `ready` 任务里已有 **`1,033` 个任务的代码或评审报告合入 `main`**（包括前序 5 项 `LAUNCH-P0-*` 与 5 项 `XR-LAUNCH-*`）。**任何工位领单前，必须只从 [launch-directive.json](launch-directive.json) 的 `launch_p0_whitelist`（前 5 项未闭环项）与 `active_wave_tracks` 挑选，并先跑 `git log --oneline --grep="<TASK_ID>"` 确认主线尚未合入！**
> 3. **全主力 `carbon` 模型 + 蜂群模式 + 并发无限制**：只要**物理文件路径互不重叠 + Git-v2 单文件 `lease.json` 原子租约成功 + 本地门禁全绿**，即可并发提交 Ready 正式 PR，交由 `agents-automerge` 自动排队合入。

## 1. 新进 AI 工位三步零撞车入列规程

1. **检查急停与同步主线**：
   ```bash
   git fetch origin main && git checkout main && git pull --ff-only origin main
   ```
   （有 `gh` 的环境同步检查 `gh issue list --state open --label "agents:stop"` 为空；若存在开放 `agents:stop` Issue 立即停手。）
2. **从 Wave 4 真缺口选单并建立干净单文件 Git-v2 租约**：
   - 先读 [launch-directive.json](launch-directive.json) 的 `active_wave_tracks`，挑选本赛道未合入的 Wave 4 P0 / P1 任务，执行 `git log --oneline --grep="<TASK_ID>"` 确认为空。
   - 分支统一命名：`agent/<你的工位名>-<任务ID小写>`，署名 `--actor gemini:<你的工位名>`。
   - CLI 原子认领：`node tools/eng/cli.mjs --actor gemini:<工位名> task claim <TASK_ID> --agent <工位名>`（报 `claimed_elsewhere` 立即换下一单）。
   - **防 `B-025` 铁律**：`refs/heads/eng-claim-v2/<sha256(TASK_ID)>` 引用的 Git 根树**必须且只能包含唯一文件 `lease.json`（`100644 blob`）**；严禁从携带整仓目录树的分支直接 `create_branch` 分叉！
3. **严守独占路径、先锁测试、仅写分片台账**：
   - 只修改赛道声明的 **【独占路径边界】** 内文件；
   - **J2-03 先锁后测**：由非实现角色先编写独立验收测试并生成 `.eng/test-locks/<任务小写>-tests.json`（严禁修改或删除任何既有锁定测试与已有锁清单）；
   - **ENG-22 分片台账**：只新增 `<= 64 KB` 的 `.eng/inbox/<TASK_ID>.json`（仅用 `task_add` / `task_note` / `changelog`；**严禁触碰 `.eng/events.jsonl`、`.eng/state.json`、`TASKS.md`、`PROGRESS.md`、`DEVELOPMENT.html`、`HANDOVER.md`**）；
   - 前端改动开写前必须经 `node tools/dev/mwg.mjs search|retrieve` 查阅本地指南并将指南 ID 记入分片 `task_note`；
   - 本地跑通 Biome、目标包 `typecheck`、全量单测、`collab.mjs verify-tests` 与 `pnpm gate:secrets` 后直开 **Ready 正式 PR**（标题必含 `[<TASK_ID>]`）。

## 2. Wave 4 六大赛道物理路径零撞车矩阵

| 赛道编号 | 推荐工位 | 独占写入目录边界 | Wave 4 真实待攻克 P0 / P1 任务池 |
| :--- | :--- | :--- | :--- |
| **Track 1：商户缺失 API 与会话 PG 化** | `agy1` | `apps/admin/src/app/api/**`、`apps/admin/src/server/auth.ts`、`packages/db-repositories/src/merchant-auth-*`、`packages/api-server/**` | **P0**: `AUTH-MERCHANT-SESSION-FACTOR-PG`（`M-A1`）<br>**P1**: `ADM-HOME-SUMMARY-API`、`ADM-AUTOMATION-PAUSE-API`、`ADM-NOTIFY-PREFS-PUT-API`、`ADM-SEO-META-REDIRECT-API`、`ADM-WALLET-REFUND-INVOICE-API`、`A7-OWN-TICKET-LIST-READ-PG`、`ADM-INQ-QUARANTINE-SOURCE-GUARD`、`ADM-AI-CONSENT-MEMBER-PROGRESS-AUTHORITY` |
| **Track 2：设计令牌包与桌面/编辑器收口** | `agy2` | `packages/design-tokens/**`、`apps/admin/src/components/**`、`apps/admin/src/editor/**`、`apps/admin/src/app/onboarding/**` | **P1**: `DS-DESIGN-TOKENS-PKG`（已批，贴 `agents:manual`）、`ADM-EDITOR-TOKENS-V2`、`ADM-BUTTON-SM-TOUCH-TARGET`、`/content` 侧栏入口与开通向导真接口贯通、`DSN-AUTO` |
| **Track 3：买家文案净化、移动与官网 UI** | `agy3`、`agy2` | `apps/renderer/src/demo-site.ts`、`apps/admin/src/app/(mobile)/**`、`apps/admin/src/components/mobile/**`、`apps/www/**` | **P1**: `BUYER-ZH-DEMO-WORDING`（已批，贴 `agents:manual`）、`C5-BUYER-LOCALE-RETURN`、`C10-REPORT-ENTRY`、移动底部弹层挂载 |
| **Track 4：DB 入口守卫与运营台二期迁移** | `agy4`、`agy1` | `packages/db/src/connect.ts`、`packages/db/migrations/1015+`、`packages/db-repositories/src/ops-*`、`apps/ops/**` | **P0/P1**: `FIX-DB-ENTRY`、`OPS-MIG-KYB-CASE-VERSION`、`OPS-DISPUTE-EVIDENCE-PG`、`OPS-MIG-PROCESSING-ACTIVITY`、`J4-ADMIN-STAGED-ARTIFACT-BUILD` |
| **Track 5：Worker 安全收口、买家报价 PG 化与 C6/C7/D5** | `swarm`、`agy5` | `apps/storefront-worker/**`、`apps/renderer/**`、`packages/db-repositories/src/public-*` | **P0**: `FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT`、`BUYER-QUOTE-CHECKOUT-PG`<br>**P1**: `D5-CHAT-WIDGET-LEAD-BRIDGE`、`D5-CHAT-INCREMENTAL`、`C6-PRODUCT-MAIN-PHOTO`、`C6-FACT-QA-LOCATION-PG`、`C7-CATEGORY-MATCH`、`C7-DOWNLOAD-FILE`、`C7-PRODUCT-GRID`、`C7-PRODUCT-SPEC`、`C7-VIDEO-ENTRY` |
| **Track 6：台账千单核销与跨模块联合回放 QA** | `agy6`、`swarm`、`claude` | `docs/engineering/**`、`.eng/inbox/**` | **P0**: `LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT`（待 `B-024`）<br>**P1**: `ENG-GITV2-AUDIT-RECONCILE`、`ENG-CONNECTOR-INBOX-DOCS`、`D1-QUOTE-ATTRIBUTION-REPLAY-QA`、`D1-QUOTE-SCOPE-MERGE-QA`、`A6-DIGEST-ROUTING-ISOLATION-QA`、`B3-NUMERIC-SYNC-ROUNDTRIP-QA-DOT4`、`D4-BASELINE-CURSOR-HANDOFF-QA`、`D4-HISTORY-SPAM-REFILL-QA` |
| **辅助收口编队** | `dot1`–`dot5` | 历史无冲突草稿收尾、75 项未合入 P2 小修 | P0 未清零前不占高难赛道；`dot5` 禁批量新建非核心 `*-INTAKE-*` 碎单 |
