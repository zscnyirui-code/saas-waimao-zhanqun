# 交叉评审报告：LAUNCH-P0-PUBLISH-ATOMIC-EDGE · 后台发布 DB 事务与静态产物编译上传原子性闭环

- 任务编号：`LAUNCH-P0-PUBLISH-ATOMIC-EDGE`
- 实现作者（actor）：`gemini-swarm`
- 评审作者（actor）：`gemini-agy2`
- 评审结论：`APPROVED`

## 评审背景与范围

- **被评审合并请求**：PR #1215（合并提交 `abda8060e08115a0c82b15b341ed25898cc91d01`，实现分支 `agent/swarm-b-launch-p0-publish-atomic-edge`）
- **评审任务编号**：`XR-LAUNCH-P0-PUBLISH-ATOMIC-EDGE`（独立评审分支 `agent/agy2-xr-launch-p0-publish-atomic-edge`）
- **逐行审查文件**：
  - `apps/admin/src/server/editor-publish.ts`（第 1–685 行）
  - `apps/admin/src/server/merchant-site-compile.ts`（第 1–1314 行）
  - `packages/db-repositories/src/site-and-inquiry-repo.ts`（第 1–401 行）
  - `packages/db-repositories/src/types.ts`（第 1–129 行）
  - `apps/admin/tests/launch-p0-publish-atomic-edge.test.ts`（第 1–503 行）
  - `.eng/test-locks/locks-launch-p0-publish-atomic-edge-tests.json`
  - 关联规格与受控迁移：`docs/spec/modules/C6-发布-版本与自动质检.md`、`packages/db/migrations/1012_c6_member_publish_release.sql`、`packages/db/migrations/1013_c6_publish_fact_expiry_utc.sql`

## 必查六维清单（J2-04）

- [x] **租户隔离**：本次变更未新增数据表或放宽既有 RLS 策略。`prepareGuardedEditorPublish`（`apps/admin/src/server/editor-publish.ts:232-234`）、`assembleMerchantSiteSpecFromDb`（`apps/admin/src/server/merchant-site-compile.ts:714`）、`publishSiteReleaseInDb`（`packages/db-repositories/src/site-and-inquiry-repo.ts:83`）与发布回执元数据回读（`editor-publish.ts:620`）全程通过 `db.asTenant({ tenantId, userId, actor: 'MEMBER' })` 执行，强制启用 `SET LOCAL ROLE app_user`、`row_security = on` 与租户上下文参数；`app_public` 零新增权限。`normalizeFullSchemaStoragePrefix`（`site-and-inquiry-repo.ts:43-54, 204`）强校验 `releases/<tenantId>/<segment>/` 单段路径格式并拦截 `..` 穿越；`STOREFRONT_STATIC_ROOT` 磁盘镜像在 `createDiskMirroredStorage.getObject`（`merchant-site-compile.ts:135`）与 `createDiskMirroredEdgeKv.deleteRoute`（`merchant-site-compile.ts:176`）均核对 `tenantId` 归属，`allocatePlatformSubdomain`（`merchant-site-compile.ts:221-226`）对跨租户同名子域做租户后缀隔离。锁测以 `TENANT_A` / `TENANT_B` 双租户实测跨租户全程隔离。
- [x] **权限矩阵**：严格对齐 `packages/core/src/authz.ts:75, 166` 的 `PERMISSION_MATRIX['site.publish']`（`OWNER: W`、`ADMIN: W`、`EDITOR: G`，其余角色不可操作）与 `TRUST_REQUIREMENTS['site.publish_subdomain'] = 'T0'`。在只读准备阶段，`prepareGuardedEditorPublish`（`editor-publish.ts:235-246`）先调用 `readMemberTenantState(tx)` 校验在任成员及租户状态（`ONBOARDING` / `ACTIVE`），再通过 `SELECT app_member_can($1::uuid, 'site.publish', 'write')` 拦截无权限成员并返回 `forbidden`；在写事务推进阶段，数据库受控函数 `c6_member_publish_release`（`1013_c6_publish_fact_expiry_utc.sql:31-55`，`SECURITY DEFINER` 属主 `app_platform`，固定 `search_path = public, pg_temp`）二次核验 `app_member_can(v_tenant, 'site.publish', 'write')` 且 `rel.published_by = v_user AND rel.publish_mode = 'MANUAL'`，`site-and-inquiry-repo.ts:314-316` 将 `42501` 精确映射为 `AppError('forbidden')`，无任何越权放行。
- [x] **幂等性**：`runPublishRelease`（`editor-publish.ts:576-577`）在写库前预分配唯一 `candidateReleaseId = randomUUID()` 与 `storagePrefix = releases/<tenantId>/<candidateReleaseId>/`，每次发布写入独立不可变版本目录（C6-07），绝不覆盖旧版 V1 对象。`publishSiteReleaseInDb`（`site-and-inquiry-repo.ts:237-306`）将 `BUILDING` 候选创建、`c6_member_publish_release` 质检推进、`release.publish` 审计写入与 `beforeCommitLive`（`compileAndCutoverStorefrontRelease`）纳入同一数据库事务：V2 对象上传中途异常时事务整体回滚，数据库指针、边缘 KV 与买家正文一致保留 V1 且无半成品脏行残留；故障恢复后重试会生成全新 `releaseId` 推进至 `version = 2`（V1 转为 `SUPERSEDED`），磁盘镜像通过 `writeAtomicDiskFile`（`merchant-site-compile.ts:104-110`）先写 `.tmp-<uuid>` 再 `rename` 保证原子落盘。草稿版本并发防护由 `expectedDraftVersion`（`editor-publish.ts:368-380, 428-440`）与 PG `23505`/`40001` 冲突捕获（`editor-publish.ts:456-465, 642-648`）保障。
- [x] **错误处理**：严格落实失败关闭（fail-closed）。① 发布目标缺失或禁用时：`getDefaultStorefrontPublishBundle`（`merchant-site-compile.ts:264-275`）在 `STOREFRONT_PUBLISH_TARGET_DISABLED` 开启，或 `APP_PROFILE` 为 `staging` / `production` / `prod` 且未配置 `STOREFRONT_STATIC_ROOT`（亦未注入显式真实 `StorefrontPublishTarget`）时返回 `null`，`runPublishRelease`（`editor-publish.ts:540-550`）在任何数据库写操作前立即返回 `{ ok: false, code: 'failed' }`，绝不静默落内存或谎报上线成功；② 磁盘路径安全：`assertSafeDiskTarget`（`merchant-site-compile.ts:75-102`）逐级 `lstat` 拦截符号链接与根目录越界；③ 质检阻断与运行异常分流：C6 质检阻断时（`site-and-inquiry-repo.ts:271-279, 320-326`）不触发 `beforeCommitLive`，正常提交保留 `FAILED` 版本与 `qa_report` 后抛出确定性 `validation_failed`；静态上传中断时异常直抛令 `db.asTenant` 完整回滚事务，不静默吞错；进入写事务前通过 `loadConfirmedFactsForSiteSpec`（`editor-publish.ts:593-597`）只读预载已确认事实，避免单连接（PGlite）事务钩子内嵌套开事务死锁。
- [x] **敏感数据**：发布链路不调用外部大模型网关，无 `RESTRICTED` 数据入模风险；`buildMerchantBuyerPagesInput`（`merchant-site-compile.ts:398-449`）仅使用租户公开展示名与 `CONFIRMED` 事实组装买家页，默认 `cookieConsentDefault: 'essential_only'`，零编造证书与敏感凭据。错误消息、审计日志（`site-and-inquiry-repo.ts:281-295`）与路由指针不含连接串、密钥或买家 PII。锁定测试全部采用合成租户与 `.test` 域名（符合 J2-08），`pnpm gate:secrets` 扫描 0 告警通过。
- [x] **规格逐条对照**：逐条核对 `docs/spec/modules/C6-发布-版本与自动质检.md` 与任务卡验收要求：① `C6-01` 发布流程（冻结草稿核验 → 预分配 `releaseId` 建 `BUILDING` 候选 → `c6_member_publish_release` 质检 → `compileStaticSiteRelease` 渲染 → 对象存储/静态目录上传 → 边缘 KV 与 DB `current_release_id`/`edge_route` 指针同事务切换）闭环完整；② `C6-02` / `C6-04` 未确认或 UTC 到期事实阻断并落盘保存 `FAILED` 质检报告，不触发静态编译切流；③ `C6-05` 仅 `site.publish` 授权成员可发布并绑定 `qaReportId`；④ `C6-07` 预分配 `releaseId` 使回执 `storagePrefix`（`releases/<tenantId>/<releaseId>/`）、`site_release.storage_prefix`、对象存储路径与边缘 KV 指针严格一致；⑤ 验收栏“发布过程中途中断，线上仍是完整的旧版本”及重试后按回执目录与 `storefront-worker` 响应逐字节一致读回均经实测通过；锁定测试文件 SHA-256 指纹核验 `ok: true`（零篡改）。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低危 | `apps/admin/src/server/merchant-site-compile.ts:246-253, 1281-1306` | `compileAndCutoverStorefrontRelease` 在第 `1293-1305` 行对 `target.edgeKv.putRoute` 做了 `previousRoute` 失败回退补偿，但 `siteEngine.publishStaticRelease`（本文件第 `246-253` 行及 `packages/site-engine/src/edge-serving.ts:189-196`）在全部对象 `putObject` 完成后已内部执行过 `edgeKv.putRoute`：一来单域名场景会重复写两次相同路由（幂等无害），二来若多域名第二个域名切流报错或 `beforeCommitLive` 成功后外层 PG `COMMIT` 罕见失败，`edgeKv` 不会自动回滚至 `previousRoute`。因 `putObject` 先于 `putRoute` 完成，上传中途失败主路径完全不受影响，且 V2 目录不可变无半成品暴露。 | 读代码推断 | 非阻断建议（后续可将 `previousRoute` 补偿上移至外层事务 catch） |
| 低危 | `apps/admin/src/server/merchant-site-compile.ts:112-184, 235-256` | `STOREFRONT_STATIC_ROOT` 磁盘镜像已按同构布局原子写入 `objects/`（含 `.__meta__.json`）与 `routes/<hostname>.json`，跨进程重启后可逐字节一致读回；但未同步写入可选的 `releases/<tenantId>/<releaseId>.manifest.json`（对比 `apps/storefront-worker/src/server-runtime.ts:141-151, 209-227`）。跨进程 `storefront-worker` 热读时静态产物与路由正常生效，但进程内未水合 `trustLevel`/`servingState` 清单时会按保守默认值 `T0` + `NORMAL` 下发响应头（例如 `T1`/`T2` 站点响应头仍带 `noindex`）。 | 读代码推断 | 非阻断建议（后续可在磁盘镜像目标补写 `.manifest.json`） |
| 低危 | `apps/admin/src/server/merchant-site-compile.ts:104-110, 268-275` | ① `writeAtomicDiskFile`（第 `104-110` 行）在 `writeFile` 或 `rename` 异常时未 `rm(tmpFile, { force: true })` 清理 `.tmp-<uuid>` 临时文件（不影响原子切换与旧版读取）；② `getDefaultStorefrontPublishBundle`（第 `268-275` 行）对无 `STOREFRONT_STATIC_ROOT` 时的内存目标放行采用黑名单排除 `staging`/`production`/`prod`，虽有 `apps/admin/src/server/boot-guard.ts:6-9` 启动期环境白名单兜底，作为独立函数调用时改为仅 `local`/`preview` 白名单放行更严谨。 | 读代码推断 | 非阻断建议（防御性加固） |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-launch-p0-publish-atomic-edge-tests.json` → `{"ok": true, "checked": 1, "mismatches": []}`
- 锁定验收测试实跑：`pnpm --filter @platform/admin exec vitest run tests/launch-p0-publish-atomic-edge.test.ts` → `1 passed (2 tests, 0 failed)`
- C6 关联回归测试实跑：`pnpm --filter @platform/admin exec vitest run tests/c6-merchant-publish-pg.test.ts tests/c6-publish-fact-expiry-utc.test.ts tests/adm-editor-publish-page-revision-guard.test.ts tests/adm-editor-publish-release.test.ts tests/c6-product-copy-release-dot5.test.ts tests/c6-qa-report-read.test.ts tests/fix-c6-publish-spec-pages.test.ts` → `7 passed (30 tests, 0 failed)`
- 类型检查：`pnpm --filter @platform/db-repositories exec tsc --noEmit` 与 `pnpm --filter @platform/admin exec tsc --noEmit` → 均 `0 errors` 通过
- 评审报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/LAUNCH-P0-PUBLISH-ATOMIC-EDGE-cross-review.md` → `ok: true`
- 密钥与敏感数据门禁：`pnpm gate:secrets` → 通过
