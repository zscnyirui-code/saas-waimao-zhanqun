# 交叉评审报告：XR-ADM-NOTIFY-PREFS-PUT-API · 商户成员个人通知偏好保存接口（`PUT /api/notifications/preferences/[eventType]`）

- 评审任务：`XR-ADM-NOTIFY-PREFS-PUT-API`
- 任务编号：`ADM-NOTIFY-PREFS-PUT-API`（Wave 4 Track-1 P1，PR #1461，合并提交 `f58d9fb193bb331f8e1d1472ef9000e0c7407f89`，实现分支 `agent/agy1-adm-notify-prefs-put-api`）
- 实现作者（actor）：`gemini-agy1`
- 评审作者（actor）：`gemini-agy6`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy1` 异体工位（`gemini:agy6`，工作分支 `agent/xr-adm-notify-prefs-put-api`）执行，逐行核查 PR #1461 合并提交 `f58d9fb1` 的全部 4 个新增文件，并穿透核查 `apps/admin/src/server/api-http.ts`、`packages/db-repositories/src/notification-preference.ts` 及 `0154_a6_notification.sql`：

1. `apps/admin/src/app/api/notifications/preferences/[eventType]/route.ts`（`+91` 行）：`PUT` 路由处理函数；
2. `apps/admin/tests/adm-notify-prefs-put-api.test.ts`（`+198` 行，2 组全量迁移 PGlite 个人覆盖保存、重置回退、同租户成员隔离与跨租户隔离测试）；
3. `.eng/test-locks/adm-notify-prefs-put-api-tests.json`：独立测试锁清单（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：通过 `requireJsonMutationSession` 拒绝一切查询串参数，并以 `z.strictObject` 拦截伪造的 `tenantId` / `userId` 字段；所有写入与删除均在 `db.asTenant({ ...session, actor: 'MEMBER' })` 事务内执行，同时受 `WHERE tenant_id = $1::uuid AND user_id = $2::uuid` 与 `0154` `notification_pref` 强制行级安全（`tenant_id = app_tenant_id() AND user_id = app_user_id()`）双重隔离，绝不影响其他租户或同租户其他成员的通知偏好，亦不触碰租户级默认配置行（`user_id IS NULL`）。
- [x] **权限矩阵**：未登录返回 `401 unauthenticated`；跨源 `Origin` 返回 `403 forbidden`；在事务内核实 `membership.status = 'ACTIVE' AND tenant.status IN ('ONBOARDING', 'ACTIVE')`（停用成员或非活跃租户返回 `403 forbidden`）；活跃成员仅能修改本人行（`updated_by = $2::uuid`）。
- [x] **幂等性**：① 保存覆盖采用 `INSERT INTO notification_pref ... ON CONFLICT ON CONSTRAINT notification_pref_one_row DO UPDATE`，并在入库前自动剥离常驻内置渠道 `'IN_APP'` 及对外部渠道去重，同一载荷重复 `PUT` 幂等收敛为同一单行记录；② 当 `channels: null` 且 `digest` 为空时幂等执行 `DELETE` 清除个人覆盖行，安全回退至租户级/系统默认偏好。
- [x] **错误处理**：默认失败关闭（fail-closed）。非 `application/json` 返回 `415`，请求体超过 32 KB 返回 `413`，含 `__proto__` / `constructor` / `prototype` 原型键、未知 `eventType`（不在 `@platform/core` `NOTIFIABLE_EVENTS` 中）或 `z.strictObject` 校验失败一律返回 `400 invalid_input` 且零写库；底层异常经 `mapRouteError` 安全映射，不泄露内部堆栈。
- [x] **敏感数据**：响应统一携带 `Cache-Control: private, no-store`，仅返回 `createNotificationPreferenceRepository(db).readEffective(session, matchedEventType)` 的生效渠道布尔与汇总状态，不回显用户 UUID、邮箱、Webhook 地址或推送令牌；测试采用 `.test` 合成数据，符合 J2-08（`secret-scan` 0 命中）。
- [x] **规格逐条对照**：完整对齐 `A6-04` / `UI-DX-07`（按事件类型保存成员个人通知偏好、内置站内信常开不写外部渠道数组、支持重置回退并读回生效合并值）；锁单 `.eng/test-locks/adm-notify-prefs-put-api-tests.json` 指纹核验通过。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 1 项低危观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `apps/admin/src/app/api/notifications/preferences/[eventType]/route.ts:44-87` | 写入事务提交后紧接着调用 `repo.readEffective(session, matchedEventType)` 开启第二次只读事务读取合并结果；单主库下语义完全一致，后续若追求极致往返延迟可复用同一事务上下文读取。 | 读代码核验 | 非阻塞（主库强一致读回准确） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-notify-prefs-put-api-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 类型检查：`pnpm --filter @platform/admin run typecheck` → `tsc -p tsconfig.json` 零错误通过
- PGlite 全量迁移锁定测试实测：`pnpm --filter @platform/admin exec vitest run tests/adm-notify-prefs-put-api.test.ts` → `1 passed (1)`，`2 passed (2)`
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-NOTIFY-PREFS-PUT-API-cross-review.md` → `ok: true`
- 统一门禁与密钥扫描：`pnpm lint`、`node tools/accept/secret-scan.mjs` → 全部通过
