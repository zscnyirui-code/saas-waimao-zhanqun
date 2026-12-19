# 交叉评审报告：XR-D1-PUBLIC-INQUIRY-TARGET-READ-PG · 校验公开询盘请求对应的已发布站点归属与 `LIVE` 版本只读仓储

- 评审任务：`XR-D1-PUBLIC-INQUIRY-TARGET-READ-PG`
- 任务编号：`D1-PUBLIC-INQUIRY-TARGET-READ-PG`（Wave 4 Track-5 P1，PR #1464，合并提交 `e6eb1a9b1ec72a8094ed60ed03dbbb631be1d0de`，实现分支 `agent/swarm-d1-public-inquiry-target-read-pg`）
- 实现作者（actor）：`gemini-swarm`
- 评审作者（actor）：`gemini-agy6`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `swarm` 异体工位（`gemini:agy6`，工作分支 `agent/xr-d1-public-inquiry-target-read-pg`）执行，逐行核查 PR #1464 合并提交 `e6eb1a9b` 的全部 4 个新增文件，并穿透核查 `0440_c6_release_qa.sql`、`0460_c7_c8_edge_and_domain.sql`、`0965_posting_inquiry_trust.sql` 及前序评审 `LAUNCH-P0-INQUIRY-WORKER-PG-cross-review.md`（F-02、F-05）：

1. `packages/db-repositories/src/public-inquiry-target-read.ts`（`+174` 行）：`readPublicInquirySiteTargetInDb`、`requirePublicInquirySiteTargetInDb`；
2. `packages/db-repositories/tests/d1-public-inquiry-target-read-pg.test.ts`（`+299` 行，3 组全量迁移 PGlite 双租户/冻结/版本失配只读隔离验收测试）；
3. `.eng/test-locks/d1-public-inquiry-target-read-pg-tests.json`：独立测试锁清单（SHA-256 指纹核验通过，零改动既有锁测）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：不改动已应用数据库迁移或角色授权。在 `db.asPublic({ tenantId: pointerTenantId })` 事务内执行 `SET TRANSACTION READ ONLY`，双重交叉比对 `public.edge_route`（`tenant_id === pointerTenantId`、`release_id === pointerReleaseId`）与受 `0460` `public_live_read` RLS 保护的 `public.site_release`（`tenant_id = $1::uuid AND id = $2::uuid AND site_id = $3::uuid AND status = 'LIVE'`），同时核对 `storage_prefix` 必须以 `releases/${pointerTenantId}/` 开头且与 `site_release.storage_prefix` 归一化完全相等，跨租户伪造指针或存储前缀失配一律返回 `null` / `not_found`。
- [x] **权限矩阵**：严格强制 `db.roles.length === 1 && db.roles[0] === 'app_public'`（`DB_ENTRY=edge` 单一最小角色守卫，非 `edge` 入口直接抛 `403 forbidden`），全事务显式只读（`SET TRANSACTION READ ONLY`），绝不查询 `inquiry` 表或任何商户私有表。
- [x] **幂等性**：纯只读校验函数，零数据库写副作用；同一输入并发或重复调用始终返回确定性一致的 4 字段最小站点归属 `{ tenantId, siteId, releaseId, canonicalSiteUrl }` 或 `null`。
- [x] **错误处理**：严格失败关闭（fail-closed）且不猜测站点。非法非对象入参抛 `invalid_input`；主机名格式非法、`pointer.hostname` 与服务端规范化主机名不一致、UUID 非法、`edge_route` 缺失、`site_status` 处于 `FROZEN` 或 `OFFLINE`（闭合 F-02 仓储层冻结/下线阻断）、`SUBDOMAIN_ONLY` 下使用非平台子域自有域名、或 `site_release` 非 `LIVE` 均确定性返回 `null`（`requirePublicInquirySiteTargetInDb` 转为 `404 not_found`）。
- [x] **敏感数据**：仅依据服务端已规范化主机名与边缘可信指针核对公开路由表，绝不读取买家请求正文，亦不返回租户内部资料、历史询盘或非 `LIVE` 草稿信息；测试全部使用 `.test` / `.example` 合成域名，符合 J2-08（`secret-scan` 0 命中）。
- [x] **规格逐条对照**：完整对齐 `.eng/state.json` `D1-PUBLIC-INQUIRY-TARGET-READ-PG` 权威验收标准（最小权限公开只读事务、核实 `edge_route` 与同租户同站点 `LIVE` 版本、冻结/下线/失配拒绝、不读取询盘、不改数据库授权/迁移/表单/公开回执）；锁单 `.eng/test-locks/d1-public-inquiry-target-read-pg-tests.json` 指纹校验通过。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 1 项下游装配衔接观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `packages/db-repositories/src/public-inquiry-target-read.ts:66-174`（联动 `apps/storefront-worker/src/server-runtime.ts`） | 本单按任务契约专注交付独立可验收的内部只读归属校验仓储（不跨界改 Worker 入口）；`storefront-worker` 默认 `connectEdgeDbFromEnv` 路径挂载 `resolveSiteTarget: ({ hostname, pointer }) => readPublicInquirySiteTargetInDb(edgeDb, ...)` 已在赛道 5 后续接线检查中跟进。 | 台账边界核对 + 实测 | 非阻塞（符合本单“只做内部只读归属校验”边界） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/d1-public-inquiry-target-read-pg-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 类型检查：`pnpm --filter @platform/db-repositories run typecheck` → `tsc -p tsconfig.json` 零错误通过
- PGlite 全量迁移锁定测试实测：`pnpm --filter @platform/db-repositories exec vitest run tests/d1-public-inquiry-target-read-pg.test.ts` → `1 passed (1)`，`3 passed (3)`
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/D1-PUBLIC-INQUIRY-TARGET-READ-PG-cross-review.md` → `ok: true`
- 统一门禁与密钥扫描：`pnpm lint`、`node tools/accept/secret-scan.mjs` → 全部通过
