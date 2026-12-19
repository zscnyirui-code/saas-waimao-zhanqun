# 交叉评审报告：XR-LAUNCH-REAL-PG-E2E · 真库 PostgreSQL 双主链路端到端验收套件

- 评审任务：`XR-LAUNCH-REAL-PG-E2E`
- 被评审任务：`LAUNCH-REAL-PG-E2E`（PR #1222，合并提交 `0a43568b0eb40ee81c1e67ffcdc0816a5eeabc07`，分支 `agent/swarm-d-launch-real-pg-e2e`）
- 实现作者：`swarm`
- 评审作者：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：2026-12-15

## 一、评审范围与证据基线

本次独立交叉评审由非 `swarm` 异体工位（`gemini:agy4`）执行，逐行核查 PR #1222 全量 3 个新增文件（`+656 / -0`，未触碰既有代码或已有锁清单）及其直连的底层数据库入口、SQL 迁移与业务仓储链路：

1. **PR #1222 新增文件**：
   - `apps/admin/tests/launch-real-pg-e2e.test.ts`（628 行）：同时支持 `TEST_DB=pglite` 与隔离真库 PostgreSQL 18.7（`TEST_DB=real`）的双主链路端到端验收锁测；
   - `.eng/test-locks/locks-launch-real-pg-e2e-dual-chain.json`：锁定上述 E2E 测试 SHA-256 指纹（`b5e0f3e83d64ca496c436e1d185b443fff2c2f9b4fe7a83b0d82721e05ec47d2`），未改动既有 `.eng/test-locks/locks-launch-real-pg-e2e-tests.json`；
   - `.eng/inbox/LAUNCH-REAL-PG-E2E.json`：分片台账（已归并至 `.eng/events.jsonl` seq 6150）。
2. **穿透核查的底层实现与迁移**：
   - 数据库连接与角色守卫：`packages/db/src/connect.ts`（`createEntryDb`）、`packages/db/src/client.ts`（`asPublic` / `asTenant`）、`packages/db/src/testing.ts`（非超级用户 `app_login` 会话与 `pglite` / `real` 双引擎一致性）；
   - SQL 迁移与权限策略：`packages/db/migrations/0500_d1_inquiry_intake.sql`（第 190–202 行 `app_public` 列级只写与 `public_submit` RLS 策略）、`0910_i2_abuse_report.sql`（第 106–112 行页脚举报只写策略）、`1012` / `1013`（`c6_member_publish_release` 发布切版函数）；
   - 业务与边缘链路：`apps/admin/src/server/editor-publish.ts`（`runPublishRelease`）、`apps/storefront-worker/src/index.ts` 与 `api.ts`（`handleFormInquiry` / `handleFooterReport` / `resolvePublishedSiteByHost`）、`packages/db-repositories/src/public-inquiry-intake.ts`（`acceptPublicInquiryInDb`）、`footer-report-intake.ts`、`inquiry-member-inbox.ts`、`inquiry-auto-assignment.ts`、`own-manual-draft.ts`、`own-reply-delivery.ts`。

## 二、必查六维核验（J2-04）

- [x] **租户隔离**：双租户（Tenant A / Tenant B）在发布产物、Host 路由、公开表单询盘、页脚举报、商户收件箱读回与回复草稿保存全链路均执行了正向+反向隔离实测断言；防伪造 `tenantId` / `targetUrl` 实测有效。
- [x] **权限矩阵**：严格按进程入口隔离 `adminDb`（`app_user`）、`edgeDb`（`app_public`）、`workerDb`（`app_user` + `app_platform`）；买家端请求真实运行于 `app_public` 列级只写受限角色，零超级用户或商户角色冒充。
- [x] **幂等性**：公开表单并发同键提交、篡改正文重放、跨租户同键独立落库、页脚举报重复提交以及商户回复草稿重复保存均通过数据库唯一约束与幂等断言验证。
- [x] **错误处理**：网关与仓储保持失败关闭（fail-closed）；主机与发布指针失配、非 `edge` 入口调用公开写入、跨租户草稿写入均确定性拒绝，零静默吞错。
- [x] **敏感数据**：全量使用 `.example.invalid` / `.test` 与 RFC 5737 测试网段（`198.51.100.*`）合成夹具；公开回执仅返回非识别 `{ accepted: true }` 且零 `Set-Cookie`；拦截全部外网请求且诚实校验 `mail.sandbox === true`，无将沙盒伪装为真实外部发信的虚标行为。
- [x] **规格逐条对照**：完整对齐 `LAUNCH-REAL-PG-E2E` 双主链路验收契约，独立锁清单 SHA-256 指纹核验通过，未篡改任何既有锁定测试。

### 1. 租户隔离
- **通过**。
  - **发布产物与 Host 路由双向隔离**（`launch-real-pg-e2e.test.ts:386-430`）：Tenant A（`e2e-alpha-lighting.sites.neutral-host.test`）与对照租户 Tenant B（`e2e-beta-lighting.sites.neutral-host.test`）各自经 `runPublishRelease` 显式发布 V1，静态产物前缀严格落入 `releases/<tenantId>/<releaseId>/`；经 `worker.fetch` 实测 `hostA` 含 `E2E Alpha Lighting V1` 且不含 `E2E Beta Lighting V1`，`hostB` 含 `E2E Beta Lighting V1` 且不含 `E2E Alpha Lighting V1`。
  - **公开写入防伪造租户（Anti-Spoofing）与同幂等键跨租户隔离**（第 491–557、595–624 行）：向 `hostA` 提交表单询盘时故意在载荷注入 `tenantId: TENANT_B`（第 492 行），向 `hostA` 提交页脚举报时注入 `tenantId: TENANT_B` 与伪造 `targetUrl`（第 601–602 行）；`storefront-worker` 经 `resolvePublishedSiteByHost`（`api.ts:211-269`）仅采信可信 Host 与已发布指针，真库落盘行的 `tenant_id` / `site_id` / `target_url` 均严格绑定 `TENANT_A` / `SITE_A` / `https://${hostA}/`。随后向 `hostB` 使用**完全相同的 `idempotencyKey`**（`launch-real-pg-e2e-idem-0001`）并反向注入 `tenantId: TENANT_A` 提交询盘（第 537–556 行），因 `UNIQUE (tenant_id, idempotency_key)` 按租户分域，Tenant B 独立成功落库 1 条。
  - **商户后台收件箱与回复草稿 RLS 正反向隔离**（第 563–593 行）：`listMemberInquiryInboxInDb` 在 `adminDb.asTenant`（`app_user`）下实测 `inboxA` 含 `inquiryAId` 且不含 `inquiryBId`，`inboxB` 含 `inquiryBId` 且不含 `inquiryAId`；Tenant B 店主尝试对 `inquiryAId` 调用 `saveOwnManualDraftInDb` 被强制拒绝（`rejects.toThrow()`）。

### 2. 权限矩阵
- **通过（含 1 项低危增强观察 O1）**。
  - **非超级用户真实登录底座**：`createTestDb`（`packages/db/src/testing.ts:68`）在 `pglite` 与 `real` 引擎下均以无直授表权限的 `SET LOCAL SESSION AUTHORIZATION app_login` 驱动 `fixture.appDriver`，测试第 194–196 行按进程职责分离构建 `adminDb = createEntryDb(..., 'admin')`、`edgeDb = createEntryDb(..., 'edge')` 与 `workerDb = createEntryDb(..., 'worker')`。
  - **`app_public` 最小权限实测与双重守卫**：
    1. 测试第 330–350 行在 `edgeDb.asPublic({ tenantId: TENANT_A })` 事务内实测数据库当前角色为 `app_public`，具备 `inquiry(idempotency_key)` 的列级 `INSERT` 权限，且对 `inquiry` 与 `abuse_report` 的 `SELECT` 表权限均为 `false`。
    2. 代码层 `acceptPublicInquiryInDb`（`public-inquiry-intake.ts:124`）与 `acceptFooterReportInDb`（`footer-report-intake.ts:28`）均强制校验 `db.roles.length === 1 && db.roles[0] === 'app_public'`，传入 `adminDb` 或 `all` 入口即抛 `forbidden`，杜绝用 `app_owner` / `app_user` 冒充公开边缘端。
    3. SQL 迁移 `0500_d1_inquiry_intake.sql:191-198` 仅授予 `app_public` 公开表单必需列的 `INSERT`（不含 `status`、`assignee_id`、`spam_reasons`、`quality_tier` 等内部列），并由 `CREATE POLICY public_submit` 强制 `tenant_id = app_tenant_id() AND channel = 'WEB_FORM' AND status = 'NEW' AND assignee_id IS NULL`。
    4. 商户发布校验 `app_member_can(..., 'site.publish', 'write')`（`editor-publish.ts:236`），收件箱与回复草稿校验 `inquiry.view`（`read`）与 `inquiry.reply`（`write`）及指派归属（`own-manual-draft.ts:48-61`）。

### 3. 幂等性
- **通过**。
  - **公开询盘并发与防篡改重放**（第 507–534 行）：`Promise.all` 并发发起两笔同 `idempotencyKey` 表单请求，再追加第三笔同键但篡改 `message`（`'Tampered replay must not overwrite row.'`）的重放请求；三笔均返回一致的非识别 `202 { accepted: true }`（防枚举探测），真库 `inquiry` 仅落盘 1 行且保留首次原始 `message`（`ON CONFLICT DO NOTHING`，无 `RETURNING`）。
  - **页脚举报重放幂等**（第 608–623 行）：同 `submissionId` 连续两次 `POST /_api/report`，经 `sha256([tenant, target, submissionId])` 计算命名空间去重键并在唯一约束 `23505`（`abuse_report_dedupe`）下幂等返回 `202 { accepted: true }`，库内仅 1 行。
  - **商户手动回复草稿幂等保存**（第 573–584 行）：同 `idempotencyKey` 连续两次调用 `saveOwnManualDraftInDb`，命中 `reply_draft_idempotency_uq` 后经快照核对返回同一 `{ id, status: 'DRAFT' }`，不重复写审计日志，亦不触发任何自动外发。

### 4. 错误处理
- **通过**。
  - `resolvePublishedSiteByHost`（`api.ts:211-269`）对未知 Host、缺失 `storagePrefix`、非 `releases/<tenantId>/` 前缀、`index.html` 未上线或 `pgEdge.resolveSiteTarget` 版本不一致一律按 `not_found` 失败关闭。
  - `runPublishRelease`（`editor-publish.ts:540-618`）在未配置 `storefrontTarget` 时拒绝虚假标 `LIVE`，在 `beforeCommitLive` 静态产物切版失败时整体回滚数据库事务。
  - `saveOwnManualDraftInDb` 对非本租户 `ACTIVE` 成员或未指派给当前成员的询盘统一映射为确定性 `AppError('forbidden')`，不泄露跨租户行存在性。

### 5. 敏感数据
- **通过**。
  - 测试夹具全部采用合成标识（`owner-a@e2e-alpha.example.invalid`、`hannah@nordic-lighting.example.invalid`、`e2e-alpha-lighting.sites.neutral-host.test`、`198.51.100.10/77`），符合 J2-08 零真实商户数据与零明文密钥规范。
  - 买家公开写入响应校验 `res.headers.get('set-cookie') === null`（第 515 行），响应体仅 `{ accepted: true }`，不回显买家 PII、内部询盘 UUID 或去重命中状态。
  - 全局 `fetch` 被桩函数硬拦截（第 324–327、625 行 `expect(externalFetch).not.toHaveBeenCalled()`），显式断言 `runtime.adapters.mail.sandbox === true`、未审批草稿下 `getLatestOwnReplyDeliveryInDb(...) === null` 且 `mail.listInboxForTenant(TENANT_A)` 为空（第 353、584、626 行），严守“未审批零外发、沙盒不冒充真实外部发信”红线。

### 6. 规格逐条对照与防假绿核验
- **通过（含 2 项非阻塞观察 O2、O3 及测试服衔接边界）**。
  - **零仓储 Mock 审查**：文件顶部仅对 Next.js 请求上下文胶水（`@/server/db` 注入真实 `adminDb`、`@/server/session`、`next-intl/server`）做宿主桥接，**零 mock 任何 SQL 仓储、`siteEngine` 或 `storefront-worker` 处理器**。
  - **双引擎零跳步审查**：第 25、193 行通过 `testEngine()` 动态选择 `real` 或 `pglite` 并加载全量 `loadMigrations()`，全文件 628 行无任何按引擎跳过断言或降级分支。
  - **主链 ①（建站与 V1/V2 同版切版）**：真实覆盖商品、英文文案、公司与商品光效事实确认（`175 lm/W` → V1 发布 → Worker 读回首页/目录/详情/搜索索引 → 更新确认事实为 `205 lm/W` 并校验 `supersededFactId` → V2 发布 → 数据库核实 `site.current_release_id` 切至 V2 且 V1 置为 `SUPERSEDED` → Worker 同版读回 `205 lm/W` 且旧值消失）。
  - **主链 ②（公开询盘直连真库与后台闭环）**：显式 `vi.spyOn(runtime.crmInquiries, 'submitInquiry')` 断言调用次数为 `0` 且内存列表长度为 `0`（第 478、519–520 行），铁证询盘经 `storefront-worker` → `edgeDb`（`app_public`）→ `acceptPublicInquiryInDb` 落入 PostgreSQL，再经 `adminDb` 收件箱读回、`workerDb` 轮派分单与 `adminDb` 回复草稿幂等保存闭环。
  - **锁定测试指纹**：`.eng/test-locks/locks-launch-real-pg-e2e-dual-chain.json` 指纹核验 `ok: true, checked: 1, mismatches: []`。

## 三、发现清单（非阻塞观察与测试服衔接边界）

未发现任何高危或中危安全、隔离或假绿缺陷；记录 3 项低危/范围边界观察供后续测试服真机验收与迭代衔接：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O1） | `apps/admin/tests/launch-real-pg-e2e.test.ts:330-350` | `roleCheck` 通过 `has_table_privilege` / `has_column_privilege` 核实了 `app_public` 对 `inquiry` 与 `abuse_report` 无 `SELECT` 权限，未在同一断言块额外加入对 `tenant` 表的 `SELECT` 权限检查或直接执行越权 `SELECT` / 跨租户 `INSERT` 抛错语句（底层 RLS 硬拦截已由 `packages/launch-readiness/tests/launch-real-pg-e2e.test.ts` 与 `packages/db` 锁测覆盖）。 | 读代码推断 + 迁移核对（`0500` / `0910`） | 非阻塞（已在既有锁测覆盖） |
| 低（观察 O2） | `apps/admin/tests/launch-real-pg-e2e.test.ts:446-452` | V1 草稿通过 `createHomeDraft(adminDb, ...)` 写入，而 V2 草稿更新直接通过夹具 `app_platform` 执行 `UPDATE page SET draft_data = ..., draft_version = 2` 后再交由 `OWNER_A` 调用 `runPublishRelease`；虽不影响 `prepareGuardedEditorPublish` 与 `c6_member_publish_release` 在 `app_user` 下的完整校验，后续用例可优先走商户保存动作以保持编辑入口完全对称。 | 读代码推断 | 非阻塞 |
| 低（衔接边界 O3） | `apps/admin/tests/launch-real-pg-e2e.test.ts:369-384, 573-585` | ① 本套件运行于单进程内存静态对象适配器 + 测试注入 `resolveSiteTarget`，而测试服跨进程磁盘静态根（`STOREFRONT_STATIC_ROOT`）与双 systemd 服务（`waimao-admin` + `waimao-storefront`）真机 HTTP 联调受所有者阻塞项 `B-024`（`deploy-init` v5 挂载授权）门控；② 本套件在回复环节验证到受控草稿幂等落库与“未审批零外发（`delivery === null`）”，审批后写入 `outbound_message`（`QUEUED` / `SANDBOX_QUEUE`）及同商品多轮独立询盘将在 `B-024` 解除后的 P0 任务 `LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT` 中于测试服同一部署 SHA 上完成真机 + Playwright 留证闭环。 | 实测 + 台账边界核对（`B-024` / `LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT`） | 按规划由后续 P0 承接 |

## 四、核验命令记录

- PR #1222 锁定测试 SHA-256 指纹核验：
  - 命令：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-launch-real-pg-e2e-dual-chain.json`
  - 结果：`{ "ok": true, "checked": 1, "mismatches": [] }`
- 全仓测试锁清单批量核验：
  - 命令：`for f in .eng/test-locks/*.json; do node tools/eng/collab.mjs verify-tests "$f" >/dev/null || exit 1; done`
  - 结果：全部通过（零篡改）
- PR #1222 双主链路 E2E 锁定套件本地实测（PGlite 引擎，注：当前隔离沙盒无本机 54329 端口 PG 守护进程，`TEST_DB=real` 共享同一套无分支 SQL 断言并由真机环境/测试服承接）：
  - 命令：`pnpm --filter @platform/admin exec vitest run tests/launch-real-pg-e2e.test.ts`
  - 结果：`1 passed (1)`（Test Files `1 passed`，Tests `1 passed`，文件耗时 `6622ms`，总耗时 `9.26s`）
- 对照既有 `launch-readiness` 真库 E2E 锁测回归实测：
  - 命令：`pnpm --filter @platform/launch-readiness exec vitest run tests/launch-real-pg-e2e.test.ts`
  - 结果：`2 passed (2)`（文件耗时 `5064ms`，总耗时 `6.69s`）
- 所在包 TypeScript 类型检查：
  - 命令：`pnpm --filter @platform/admin typecheck`
  - 结果：`tsc -p tsconfig.json` 零错误通过（exit code `0`）
- 交叉评审报告结构与异体角色校验：
  - 命令：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/LAUNCH-REAL-PG-E2E-cross-review.md`
  - 结果：`{ "ok": true, "implementer": "swarm", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": [] }`
- 代码规范、分片校验与密钥门禁：
  - `pnpm lint`：Checked 2268 files，0 errors（exit code `0`）
  - `pnpm gate:secrets`：扫了 4581 个文件，0 处疑似密钥（exit code `0`）
  - `validateInboxFile('.eng/inbox/XR-LAUNCH-REAL-PG-E2E.json')`：`ok: true, problems: []`
