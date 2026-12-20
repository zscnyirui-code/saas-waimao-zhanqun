# 交叉评审报告：XR-A7-OWN-TICKET-LIST-READ-PG · 商户按当前身份只读查看本人已提交的普通工单列表（`GET /api/support/tickets`）

- 评审任务：`XR-A7-OWN-TICKET-LIST-READ-PG`
- 任务编号：`A7-OWN-TICKET-LIST-READ-PG`（Wave 4 Track-1 P1，PR #1459，合并提交 `1141ee543f6ebecc28f47961c8f3d5f9ace7c96a`，实现分支 `agent/agy1-a7-own-ticket-list-read-pg`）
- 实现作者（actor）：`gemini-agy1`
- 评审作者（actor）：`gemini-agy6`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy1` 异体工位（`gemini:agy6`，工作分支 `agent/xr-a7-own-ticket-list-read-pg`）执行，逐行核查 PR #1459 合并提交 `1141ee54` 的全部 4 个文件，并对照 `0140_a7_support.sql`（`ticket` RLS 策略与列结构）及 `docs/spec/modules/A7-客服与反馈.md` 穿透核验：

1. `apps/admin/src/app/api/support/tickets/route.ts`（`+66 / -0`）：新增 `GET` 处理函数，完整保留既有 `POST` 实现零改动；
2. `apps/admin/tests/a7-own-ticket-list-read-pg.test.ts`（`+191` 行，3 组全量迁移 PGlite 会话隔离、同租户成员隔离与敏感工单分类排除测试）；
3. `.eng/test-locks/a7-own-ticket-list-read-pg-tests.json`：独立测试锁清单（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`GET /api/support/tickets` 严禁从请求参数接收 `tenantId` 或 `userId`（任何非空 `url.search` 直接返回 `400 invalid_input`），仅信任服务端 `currentSession()`，并在 `db.asTenant({ ...session, actor: 'MEMBER', readOnly: true })` 只读事务与 `0140` 租户强制 RLS 下显式约束 `WHERE tenant_id = $1::uuid AND opened_by = $2::uuid`，跨租户与同租户其他成员工单一律零可见。
- [x] **权限矩阵**：未登录会话返回 `401 unauthenticated`；在事务内核实 `membership.status = 'ACTIVE' AND tenant.status IN ('ONBOARDING', 'ACTIVE')`（停用成员或暂停/关闭租户一律返回 `403 forbidden`）；查询严格收敛至 `source = 'ADMIN' AND category IN ('GENERAL', 'SITE')`，排除 `ACCOUNT_RECOVERY`、`BILLING_DISPUTE`、`DATA_SUBJECT_REQUEST` 及非后台来源记录。
- [x] **幂等性**：纯只读事务（`readOnly: true` → `SET TRANSACTION READ ONLY`），固定排序 `ORDER BY created_at DESC, id DESC LIMIT 50`，重复调用零副作用且返回确定性结果。
- [x] **错误处理**：默认失败关闭（fail-closed）。会话缺失 `401`、携带查询串 `400`、非活跃成员 `403`、底层数据库异常统一映射为 `503 external_unavailable` 且不回显任何 SQL 或内部堆栈。
- [x] **敏感数据**：响应强制 `Cache-Control: private, no-store`，单条记录严格白名单投影 `{ id, status, firstResponseDueAt, firstRespondedAt }` 4 个字段，不暴露 `subject`、`body`、`context`、`assignee_id`、`opened_by` 或 `tenant_id`；测试采用 `.test` 合成数据，符合 J2-08（`secret-scan` 0 命中）。
- [x] **规格逐条对照**：完整对齐 `A7-02` 商户普通工单本人进度查询契约与既有 `POST /api/support/tickets` 边界；锁单 `.eng/test-locks/a7-own-ticket-list-read-pg-tests.json` 指纹核验通过。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 1 项低危演进观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `apps/admin/src/app/api/support/tickets/route.ts:82, 118` | 当前接口按最小权限无参契约返回本人最近 `50` 条 `GENERAL`/`SITE` 工单且拒绝一切查询参数；若后续帮助抽屉需翻页查看更多历史工单，可在白名单模式下引入游标参数。 | 读代码核验 | 非阻塞（符合本单无参最小表面契约） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/a7-own-ticket-list-read-pg-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 类型检查：`pnpm --filter @platform/admin run typecheck` → `tsc -p tsconfig.json` 零错误通过
- PGlite 全量迁移锁定测试实测：`pnpm --filter @platform/admin exec vitest run tests/a7-own-ticket-list-read-pg.test.ts` → `1 passed (1)`，`3 passed (3)`
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/A7-OWN-TICKET-LIST-READ-PG-cross-review.md` → `ok: true`
- 统一门禁与密钥扫描：`pnpm lint`、`node tools/accept/secret-scan.mjs` → 全部通过
