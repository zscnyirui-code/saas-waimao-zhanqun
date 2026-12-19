# Wave 4 全项目需求对账与上线冲刺任务计划（2026-12-18）

- **对账基线**：`main @ bb865b032e`（截至 PR `#1437`，数据库迁移至 `1014_ops_staff_auth_factor.sql`）
- **需求基线**：V4.4（18 条业务线、60 个本轮模块、596 个功能点、7 条端到端主链路、Figma 19 页 4,428 帧 / 197 个前端 WP）
- **关联总控指令**：[launch-directive.json](agents/launch-directive.json)（`2026-12-18-wave4-p0-closeout`）与 [new-ai-onboarding-and-swarm-matrix.md](agents/new-ai-onboarding-and-swarm-matrix.md)

---

## 一、全仓台账与主线源码真实进度校准

经逐项扫描 `git log`、`docs/engineering/reviews/`、`.eng/test-locks/` 与四大应用（`apps/admin`、`apps/storefront-worker` + `apps/renderer`、`apps/www`、`apps/ops`）源码：

1. **台账状态滞后诊断**：
   - `.eng/state.json` 共登记 `1,446` 项任务，账面显示 `ready: 1,157`；
   - 因 ENG-22 分片台账禁止业务 PR 在分片内直接执行 `task_set passed/completed`，其中 **`1,033` 项 `ready` 任务的代码或交叉评审报告实际已合入 `main`**（包含前序 `2026-12-15` 作战令中的 5 项 `LAUNCH-P0-*`、5 项 `XR-LAUNCH-*` 及绝大多数第一波 UI/API 任务）；
   - **真正尚未合入 `main` 的 `ready` 任务仅剩 `124` 项**：真 P0 缺口 `4` 项（另有 2 项已被前序提交/复核覆盖）、P1 `42` 项、P2 `75` 项、P3 `1` 项，外加结构性模块任务（如 `M-A1` 商户真实会话 PG 化与买家报价查看链路 PG 化）。

2. **前序 5 份 `XR-LAUNCH-*` 交叉评审闭环核查**：
   - `XR-LAUNCH-P0-ADMIN-CORE-WIRING`（PR `#1213`）：`APPROVED`；
   - `XR-LAUNCH-P0-PUBLISH-ATOMIC-EDGE`（PR `#1215`）：`APPROVED`；
   - `XR-LAUNCH-REAL-PG-E2E`（PR `#1222`）：`APPROVED`（进程内双主链已通，测试服真机回执待 `B-024` 生效后由 `LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT` 收口）；
   - `XR-LAUNCH-P0-TESTSERVER-STOREFRONT`（PR `#1218`）：原 `CHANGES_REQUESTED` 指出的 B-017 签名密钥透传与 ADR-0003 沙盒守卫缺口（M1）已由 `FIX-LAUNCH-P0-TESTSERVER-STOREFRONT-B017-KEY`（`48cafd23`）修复合入；
   - `XR-LAUNCH-P0-INQUIRY-WORKER-PG`（PR `#1212`）：**`CHANGES_REQUESTED` 指出的 F-01 / F-02 / F-03 高危与中危缺陷在 `apps/storefront-worker/src/api.ts` 中仍未修补**，列为 Wave 4 头号必杀任务 `FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT`！

---

## 二、Wave 4 第一梯队：上线阻断级 P0（共 5 项，最高优先级）

| 排序 | 任务 ID | 推荐工位 | 独占路径边界 | 核心验收目标 |
|---:|---|---|---|---|
| **P0-1** | `FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT` | `swarm` | `apps/storefront-worker/src/api.ts`、`apps/storefront-worker/tests/**` | 闭合 `LAUNCH-P0-INQUIRY-WORKER-PG` 评审退回的 F-01..F-05：`POST /_api/inquiry` JSON 真库分支强制调用服务端 `turnstile.verifyToken`，禁采信客户端自报 `turnstileVerified` 与未鉴权 `syntheticProbe`，严拒缺失或 `false` 的隐私同意（绝不伪造 `{ explicit: true }`），并在 `resolvePublishedSiteByHost` 拦截 `FROZEN_ABUSE` / `OFFLINE` 站点写入。 |
| **P0-2** | `AUTH-MERCHANT-SESSION-FACTOR-PG`（`M-A1`） | `agy1` | `packages/db-repositories/src/merchant-auth-*`、`apps/admin/src/server/auth.ts` | 将商户登录会话、`0105` `auth_factor`（TOTP / 恢复码）、`login_event` 接入真实 PostgreSQL 仓储，解除 `apps/admin` 仅在 `APP_PROFILE=local` 可登录的内存限制，同时保持本机开发种子兼容。 |
| **P0-3** | `BUYER-QUOTE-CHECKOUT-PG` | `swarm` + `agy1` | `apps/storefront-worker/src/api.ts`、`packages/db-repositories/src/public-quote-*`、`apps/admin/src/server/merchant-site-compile.ts` | 将 `storefront-worker` 的 `/_api/quote/:token` 从内存 `tradePayments` 切换至 PG 只读核验仓储；后台发送报价返回买家查看链接，站点发布编译同步产出买家报价/结账访问入口。 |
| **P0-4** | `FIX-DB-ENTRY`（及独立受保护 PR `FIX-ENG-DEPLOY-RECEIPT`） | `agy4` / 总控 | `packages/db/src/connect.ts`；`infra/deploy/**` | ① `connectFromEnv` 在生产/预发进程未显式传 `entry` 时失败关闭，禁止退化为全角色 `all`；② 部署脚本绑定目标提交 `packages/db/migrations` 实际最大文件名与总文件数（需贴 `agents:manual`）。 |
| **P0-5** | `LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT` | `swarm` / 总控 | `apps/admin/tests/launch-testserver-dual-e2e.test.ts`、`docs/engineering/LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT.md` | 待所有者拍板解除 `B-024` 并运行 Actions `deploy-init`（`INIT_VERSION=5`）后，针对测试服同 SHA 实测双服务健康检查、发版落盘与买家询盘到商户收件箱端到端回执。 |

---

## 三、Wave 4 第二梯队：核心功能闭合 P1（六赛道并行清单）

### 1. Track 1（商户后台缺失真库 API 补齐 · `agy1`）
- **5 组当前 `apps/admin/src/app/api/` 仍缺失的前端阻塞路由**：
  - `ADM-HOME-SUMMARY-API`（`GET /api/merchant/home/summary`）
  - `ADM-AUTOMATION-PAUSE-API`（`GET/PUT /api/automation/pause`）
  - `ADM-NOTIFY-PREFS-PUT-API`（`PUT /api/notifications/preferences/[eventType]`）
  - `ADM-SEO-META-REDIRECT-API`（逐页 SEO meta 与 301 重定向读写，解锁 `seo-workbench.tsx`）
  - `ADM-WALLET-REFUND-INVOICE-API`（钱包概览、转账凭证、退款争议与开票路由，解锁 `ops-wallet-workbench.tsx`）
- **同赛道一致性修复**：`A7-OWN-TICKET-LIST-READ-PG`、`A7-PLATFORM-DOMAIN-DIAGNOSTIC-FIX`、`ADM-INQ-QUARANTINE-SOURCE-GUARD`、`ADM-AI-CONSENT-MEMBER-PROGRESS-AUTHORITY`、`D3-BILINGUAL-PREVIEW-RPC`、`H1-POLICY-ROUTE-KEY`、`H2-APPROVAL-STEP-LINK`。

### 2. Track 2 & Track 3（设计令牌包、未挂载入口收口与买家文案净化 · `agy2` / `agy3`）
- `DS-DESIGN-TOKENS-PKG`（所有者已批准，新建 `packages/design-tokens` 统一 `admin`/`www`/`ops` 37 个 Tokens v2 变量，贴 `agents:manual`）；
- `BUYER-ZH-DEMO-WORDING`（所有者已批准，清除 `apps/renderer/src/demo-site.ts` 面向买家的“演示/示例内容/demo”字样并建立新锁单，贴 `agents:manual`）；
- `ADM-EDITOR-TOKENS-V2`（替换 Puck 覆盖层 82 处硬编码色值）、`ADM-BUTTON-SM-TOUCH-TARGET`（消除 `<44px` 按钮触控目标）；
- 补齐 `/content` 导航入口（核对 nav 锁测）、`mobile-action-sheets.tsx` 挂载及 `onboarding-wizard.tsx` 真库接口贯通。

### 3. Track 4（平台运营台二期迁移与仓储 · `agy4` / `swarm`）
- 按 [DISPATCH-2026-12-15.md](frontend-ui-launch-2026-12-14/DISPATCH-2026-12-15.md) §2 已审定方案推进（迁移号从 `1015` 起递增）：
  - `OPS-MIG-KYB-CASE-VERSION`（`kyb_case.version` 乐观锁列与触发器）；
  - `OPS-DISPUTE-EVIDENCE-PG`（复用 `0630` `dispute.evidence_checklist` 实现 O32 拒付证据清单仓储）；
  - `OPS-MIG-PROCESSING-ACTIVITY`（新建只追加表 `processing_activity` 支撑 O30 数据地图）；
  - `J4-ADMIN-STAGED-ARTIFACT-BUILD`。

### 4. Track 5（买家站渲染精修、客服浮窗留资与发布质检定位 · `swarm` / `agy5`）
- `D5-CHAT-WIDGET-LEAD-BRIDGE`、`D5-CHAT-INCREMENTAL`、`D1-PUBLIC-INQUIRY-TARGET-READ-PG`、`I2-FOOTER-REPORT-INTAKE-PG`；
- `C6-PRODUCT-MAIN-PHOTO`、`C6-FACT-QA-LOCATION-PG`；
- `C7-CATEGORY-MATCH`、`C7-DOWNLOAD-FILE`、`C7-PRODUCT-GRID`、`C7-PRODUCT-SPEC`、`C7-VIDEO-ENTRY`、`C5-BUYER-LOCALE-RETURN`、`C10-REPORT-ENTRY`。

### 5. Track 6（台账千单核销与跨模块联合回放 QA · `agy6` / 总控）
- `ENG-GITV2-AUDIT-RECONCILE`（批量核销 `1,033` 项已合入任务的 `.eng/state.json` 状态，并补登 `.eng/inbox-rejected/` 两份已合入代码的分片记录）、`ENG-CONNECTOR-INBOX-DOCS`；
- 跨模块联合回放锁测：`D1-QUOTE-ATTRIBUTION-REPLAY-QA`、`D1-QUOTE-SCOPE-MERGE-QA`、`A6-DIGEST-ROUTING-ISOLATION-QA`、`ADM-PROD-RELATION-SWITCH-QA`、`B3-NUMERIC-SYNC-ROUNDTRIP-QA-DOT4`、`D4-BASELINE-CURSOR-HANDOFF-QA`、`D4-HISTORY-SPAM-REFILL-QA`。
