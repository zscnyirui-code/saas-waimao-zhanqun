# 交叉评审报告：XR-FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT · 买家站公开询盘统一服务端 Turnstile 核验与明确隐私同意门禁

- 评审任务：`XR-FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT`
- 任务编号：`FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT`（PR #1443，合并提交 `d3a04847583ab865b0526cacd3e4eadd2cf22d5a`，实现分支 `agent/swarm-fix-d1-public-inquiry-verification-consent`）
- 实现作者（actor）：`gemini-swarm`
- 评审作者（actor）：`gemini-agy6`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `swarm` 异体工位（`gemini:agy6`，工作分支 `agent/xr-fix-d1-public-inquiry-verification-consent`）执行，逐行复核 PR #1443 合并提交 `d3a04847` 的全部 4 个变更文件（`+804 / -72`），并对照前序评审报告 `docs/engineering/reviews/LAUNCH-P0-INQUIRY-WORKER-PG-cross-review.md`（F-01、F-03、F-04、F-05）及权威任务验收标准逐项穿透核查：

1. **PR #1443 变更文件**：
   - `apps/storefront-worker/src/api.ts`（`+167 / -72`）：抽取 `verifyServerTurnstileToken`、`parseExplicitJsonInquiryConsent` 与 `prevalidatePublicInquiryFields`，收紧 `POST /_api/inquiry` 的 `application/json`、`application/x-www-form-urlencoded`、`multipart/form-data` 三种传输格式在 `pgEdge` 真库路径及内存回退路径下的服务端人机核验、明确同意门禁、字段预校验顺序、`isTest: false` 强制绑定与 `buildLandingUrl` 协议相对路径防护；
   - `apps/storefront-worker/tests/fix-d1-public-inquiry-verification-consent.test.ts`（`+599` 行，4 组 PGlite 真库隔离验收测试）；
   - `.eng/test-locks/fix-d1-public-inquiry-verification-consent-tests.json`：独立测试锁清单（SHA-256 `5974ef7bee9db110f213660ba4e59f29a1c318c6173c42ffea0b9f833f4b208d`），未改动任何既有锁定测试或旧锁清单；
   - `.eng/inbox/FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT.json`：ENG-22 分片台账（已归并主线）。
2. **穿透核查的关联实现与数据库约束**：
   - `packages/db-repositories/src/public-inquiry-intake.ts`（`acceptPublicInquiryInDb`、`db.roles === ['app_public']` 最小权限入口与列宽校验）；
   - `packages/db/migrations/0500_d1_inquiry_intake.sql`（`app_public` 列级只写 `INSERT` 授权与 `public_submit` 强制 RLS 策略）；
   - `apps/renderer/src/buyer-inquiry-flow.ts` 与 `apps/renderer/src/buyer-chat-widget.ts`（客户端 JSON 提交载荷契约：`consent: true`、`name`/`buyerName`、`email`/`buyerEmail`、`cf-turnstile-response`/`turnstileToken`）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`POST /_api/inquiry` 在 `pgEdge` 真库模式下仅从 `resolvePublishedSiteByHost`（`apps/storefront-worker/src/api.ts:241-299, 573-574`）解析出的可信 `tenantId` / `siteId` 绑定写入目标，完全忽略请求体伪造的 `tenantId` / `siteId`；`verifyServerTurnstileToken`（第 382–386 行）显式以服务端解析的 `tenantId` 调用 `verifier.verifyToken({ tenantId, token, remoteAction: 'inquiry_form' })`；底层 `acceptPublicInquiryInDb` 在 `edgeDb.asPublic({ tenantId })` 事务内强制 `SET LOCAL ROLE app_public` + `row_security = on` + `public_submit` RLS `WITH CHECK (tenant_id = app_tenant_id())`。
- [x] **权限矩阵**：完整闭合前序评审高危缺陷 **F-01**。① `acceptPublicInquiryInDb`（`public-inquiry-intake.ts:124-126`）维持严格的 `db.roles.length === 1 && db.roles[0] === 'app_public'` 最小权限守卫；② `POST /_api/inquiry` 的 `application/json` 真库分支（`api.ts:659-663`）现与表单分支（`api.ts:511-515`）共用 `verifyServerTurnstileToken`，强制通过服务端 `runtime.adapters.turnstile.verifyToken` 核验令牌，彻底移除对公网客户端自报 `body.turnstileVerified === true` 的信任；③ 真库写入载荷显式硬编码 `isTest: false`（`api.ts:684`），彻底阻断匿名请求通过 `body.syntheticProbe: true` 注入 `is_test = true` 从而在商户收件箱（`NOT i.is_test`）隐身的越权路径（锁测 3a、3b、3e 实测验证）。
- [x] **幂等性**：真库写入继续依托 `UNIQUE (tenant_id, idempotency_key)` 与无 `RETURNING` 的 `INSERT ... ON CONFLICT DO NOTHING`（兼容 `app_public` 零 `SELECT` 权限）；同一 `idempotencyKey` 携带新核验令牌正常重试时保持一致的非识别 `202 { accepted: true }` 回执且真库仅落盘 1 行（锁测用例 1 第 212–222 行实测验证）。同时闭合前序低危缺陷 **F-04**：JSON 与表单两条路径均在调用 `verifyServerTurnstileToken` 消耗一次性 Turnstile 令牌**之前**，先行执行明确同意校验与 `prevalidatePublicInquiryFields`（`api.ts:465-508, 649-657`），避免因同意未勾选、`idempotencyKey` 格式不符或字段超长而误耗一次性核验令牌（锁测用例 4 `expect(verifySpy).toHaveBeenCalledTimes(0)` 实测验证）。
- [x] **错误处理**：严格失败关闭（fail-closed）且错误码确定。① 缺少 Turnstile 令牌或 `verifyResult?.verified !== true` 一律返回 `403 forbidden` 且零写入；② `runtime.adapters.turnstile` 缺失、`verifyToken` 非函数或调用抛错时，JSON 与表单路径一致返回 `503 service_unavailable` 且零写入（锁测 3c、3d 实测验证）；③ 同时传入 `cf-turnstile-response` 与 `turnstileToken` 语义别名重复字段、或令牌超过 `MAX_FORM_TOKEN_CHARS`（`4096`）时在 JSON（`api.ts:594-600`）与表单（`api.ts:74, 457-459`）一致返回 `400 invalid_input`；④ 明确同意缺失或无效统一返回 `422 validation_failed` 且零写入。
- [x] **敏感数据**：完整闭合前序评审高危缺陷 **F-03** 与低危缺陷 **F-05（`buildLandingUrl` 部分）**。① `parseExplicitJsonInquiryConsent`（`api.ts:309-326`）严格要求 `consent === true`、命中 `EXPLICIT_CONSENT_VALUES`（`'on' | 'true' | '1'`）的字符串、或 `explicit === true` 的纯对象，缺失、`false`、`null`、`""`、`{}`、`{ explicit: false }` 一律抛 `validation_failed`（`422`）拒收，彻底消除服务端伪造 `{ explicit: true }` 隐私同意记录的缺陷；② 保持仅提取 `cf-ipcountry` 两位国家码（过滤 `XX`/`T1`）、不落盘客户端 IP、响应零 `Set-Cookie`、强制 `Cache-Control: no-store` + `X-Robots-Tag: noindex, nofollow` 及非识别 `{ accepted: true }` 回执；③ `buildLandingUrl`（`api.ts:301-307`）新增 `!landingPath.startsWith('//')` 过滤协议相对路径；④ 测试全部采用 `.example.invalid` / `.test` 合成域名与 RFC 5737 `198.51.100.*` 网段，全局 `fetch` 桩硬拦截零外联（符合 J2-08）。
- [x] **规格逐条对照**：逐条对照 `docs/spec/modules/D1-询盘入口.md`（D1-01、D1-04、D1-07、D1-09、D1-12）与 `.eng/state.json` 中 `FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT` 验收契约：JSON、`application/x-www-form-urlencoded`、`multipart/form-data` 三种格式均统一依据可信服务端核验与明确同意，兼容 `buyer-inquiry-flow.ts` / `buyer-chat-widget.ts` 客户端字段别名（`name`/`buyerName`、`email`/`buyerEmail`、`phone`/`buyerPhone`、`company`/`companyName`、`consent: true`），严格遵守“不修改 `D1-PUBLIC-INQUIRY-TARGET-READ-PG` 负责的站点可用性和归属解析、不改表单组件、数据库权限、已锁定测试和回执字段”的任务边界；独立锁清单 `.eng/test-locks/fix-d1-public-inquiry-verification-consent-tests.json` SHA-256 指纹校验通过。

## 三、发现清单

未发现任何高危（High）或中危（Medium）安全、隔离、权限或假绿缺陷；记录 3 项低危 / 既有任务边界观察如下：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `apps/storefront-worker/src/api.ts:319-324`、`packages/db-repositories/src/public-inquiry-intake.ts:144` | 当客户端以对象形式提交 `consent: { explicit: true, ... }` 时，整体请求体积虽已受 `maxJsonBodyBytes`（默认 64 KB）硬限制拦截，但 `parseExplicitJsonInquiryConsent` 与 `assertJsonObject(input.consent, 'consent')` 未像 `intakeSignals` / `firstTouch`（4000 字节上限）那样单独收紧 `consent` 单字段序列化字节上限。 | 读代码推断 | 非阻塞（总请求体已受 `maxJsonBodyBytes` 限制） |
| 低（观察 O-02） | `apps/storefront-worker/src/api.ts:648-663`、`packages/db-repositories/src/public-inquiry-intake.ts:140, 159-160` | `prevalidatePublicInquiryFields` 已将 `idempotencyKey`、`buyerEmail`、`buyerName`、`buyerPhone`、`companyName`、`subject` 校验前移至 `verifyServerTurnstileToken` 之前；JSON 可选字段 `productIds`（UUID 格式与 `<= 50` 数量）、`sourceSocialPostId`（UUID 格式）与 `message`（`<= 20000`）仍在 `acceptPublicInquiryInDb` 内拦截（非法值仍确定性返回 `400` 且零落库，仅在极端非法可选参数下会先核销令牌）。 | 读代码推断 | 非阻塞（失败关闭且零落库） |
| 低（范围边界 O-03） | `apps/storefront-worker/src/api.ts:241-299` | 前序 `LAUNCH-P0-INQUIRY-WORKER-PG` 评审中的 F-02（站点 `FROZEN_ABUSE` / `OFFLINE` 可服务状态与数据库 `edge_route` 只读归属校验）按 `FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT` 权威验收标准（“不修改 `D1-PUBLIC-INQUIRY-TARGET-READ-PG` 负责的站点可用性和归属解析”）明确划归独立 P1 任务 `D1-PUBLIC-INQUIRY-TARGET-READ-PG` 专职收口，本单未越界触碰，符合职责隔离要求。 | 台账边界核对 + 读代码核验 | 按任务图由 `D1-PUBLIC-INQUIRY-TARGET-READ-PG` 承接 |

## 四、核验命令记录

- 测试文件指纹核验：
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/fix-d1-public-inquiry-verification-consent-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-launch-p0-inquiry-worker-pg.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 类型检查：
  - `pnpm --filter @platform/storefront-worker run typecheck` → `tsc -p tsconfig.json` 零错误通过（exit code `0`）
- 锁定验收测试与回归套件实测（隔离内存 PGlite）：
  - `pnpm --filter @platform/storefront-worker exec vitest run tests/fix-d1-public-inquiry-verification-consent.test.ts tests/launch-p0-inquiry-worker-pg.test.ts` → `2 passed (2)` 测试文件、`7 passed (7)` 用例全绿
  - `pnpm --filter @platform/storefront-worker run test` → `73 passed (73)` 测试文件、`259 passed (259)` 用例全绿（零回归）
- 交叉评审报告结构与异体角色核验：
  - `node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT-cross-review.md` → `ok: true`
- 统一规范与密钥门禁：
  - `pnpm lint`、`pnpm gate:secrets`（亦对应 CI `pnpm accept` 统一门禁）→ 全部通过
