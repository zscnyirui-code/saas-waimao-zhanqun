# 独立交叉评审报告：A6-INQUIRY-ESCALATION-THRESHOLDS-PG

- 评审任务：`XR-A6-INQUIRY-ESCALATION-THRESHOLDS-PG`
- 评审对象：`A6-INQUIRY-ESCALATION-THRESHOLDS-PG`（保存租户询盘提醒与升级时限，关联 `POST/GET /api/notifications/inquiry-escalation`）
- 实现作者：`codex:dot4`（原始实现分支 `agent/xyz-a6-inquiry-escalation-thresholds`，作者 `lfs`，后续读取接口由 `kimi438` 补充）
- 评审作者：`gemini:swarm`
- 评审日期：2026-12-14
- 评审结论：`APPROVED`

## 评审范围与核对文件

- `apps/admin/src/app/api/notifications/inquiry-escalation/route.ts`
- `apps/admin/tests/a6-inquiry-escalation-thresholds.test.ts`
- `packages/db-repositories/src/notification-inquiry-escalation.ts`
- `packages/db/migrations/0154_a6_notification.sql`
- `docs/spec/modules/A6-通知中心.md`（A6-05）

## 1. 租户隔离

- **结论：通过**
- `POST` 与 `GET` 均仅从服务端 `currentSession()` 获取 `tenantId` 与 `userId`，不接受请求体或查询参数中的租户与成员标识（`z.strictObject({ remindMinutes, escalateMinutes })` 且存在 query string 时返回 `400 invalid_input`）。
- 写路径在 `db.asTenant({ ...session, actor: 'MEMBER' })` 事务内执行，对 `membership` 与 `tenant` 加 `FOR SHARE OF t,m` 锁并核验 `m.status = 'ACTIVE'` 及 `t.status IN ('ONBOARDING','ACTIVE')`。
- 数据库 `notification_pref` 启用强制行级安全（`app_secure_tenant_table('notification_pref')`）及限制性策略 `own_or_system` / `own_or_system_write` / `own_or_system_update`，确保租户级默认行（`user_id IS NULL AND event_type = '*'`）仅能在本租户内读写。
- 验收测试覆盖跨租户会话（`403`）、已停用租户/成员（`403`）及邻近租户与同租户相邻偏好行（`channels`、`digest`、`quiet_start_minute`、`quiet_end_minute` 及个人/单事件行）不受影响。

## 2. 权限矩阵

- **结论：通过**
- 写路径在事务内通过 `app_member_can($1, 'member.manage', 'write')` 复核写权限，且数据库限制性策略同样要求 `app_member_can(app_tenant_id(), 'member.manage')`，与 `packages/core/src/authz.ts` 权限矩阵一致：仅 `OWNER` 与 `ADMIN` 可写，`EDITOR`、`SALES`、`FINANCE`、`VIEWER` 均被拒绝并返回 `403 forbidden`。
- 写路径校验 `request.headers.get('origin') === url.origin` 防止跨站请求伪造，未登录请求在接触数据库前即返回 `401 unauthenticated`。
- 读路径 `readTenantInquiryEscalation` 仅对在任成员返回当前租户配置或系统默认值（5 / 30 分钟），无权访问直接抛出 `forbidden` 而不回落默认值。

## 3. 幂等性

- **结论：通过**
- 写路径依赖 `0154_a6_notification.sql` 的 `CONSTRAINT notification_pref_one_row UNIQUE NULLS NOT DISTINCT (tenant_id, user_id, event_type)` 执行原子 `INSERT ... ON CONFLICT ON CONSTRAINT notification_pref_one_row DO UPDATE ... WHERE (pref.inquiry_remind_minutes, pref.inquiry_escalate_minutes) IS DISTINCT FROM (EXCLUDED.inquiry_remind_minutes, EXCLUDED.inquiry_escalate_minutes) RETURNING id`。
- 相同参数重复提交时 `WHERE ... IS DISTINCT FROM` 为假，不触发无意义更新与重复审计，返回 `{ changed: false }`；并发首次相同写入通过唯一约束收敛为恰好 1 行偏好与 1 条审计记录（返回结果集合 `[false, true]`）。

## 4. 错误处理

- **结论：通过**
- 请求体流式读取严格限制上限 `4096` 字节（超限返回 `413`），强制 `application/json`（否则 `415`），严格 UTF-8 解码与 Zod 整数范围校验（`remindMinutes: 1..1440`，`escalateMinutes: 1..10080`，非法入参返回 `400 invalid_input`）。
- 偏好写入与审计日志在同一事务中完成；若审计写入失败，整个事务回滚并返回 `503 { code: 'external_unavailable' }`，不产生无审计的静默写入，亦不向客户端泄露底层 SQL 或堆栈信息。
- 所有响应均附带 `Cache-Control: private, no-store`。

## 5. 敏感数据

- **结论：通过**
- 接口仅处理两项分钟级数值配置与布尔标志 `{ changed }`，不涉及 PII、凭证或外部通道密钥。
- `audit_log` 仅记录 `actor_type='USER'`、`actor_id`、`action='notification.inquiry_escalation.update'`、`target_type='notification_pref'`、`target_id` 与空对象 `metadata='{}'::jsonb`，无敏感数据泄露风险。

## 6. 规格逐条对照

- **A6-05 询盘升级时限配置**：规格要求默认 5 分钟未读再推一次、30 分钟未处理通知管理员、可按租户调整。库表约束（`1..1440`、`1..10080`）、仓储默认值（`5`、`30`）与写接口范围完全一致。
- **边界约束核对**：代码与测试明确验证仅持久化租户级时限，不派发 `notification` / `notification_delivery`，不产生 `usage_charge` / `wallet_ledger` 计费副作用。
- **证据边界说明**：台账记录的 `TR-000288`（PGlite）与 `TR-000289`（node-postgres 内存桥）属于双驱动进程内验收结果，不等同于原生 PostgreSQL 或测试服实测部署证据，应在后续真库上线证据阶段补充核验。
- **低级别观察项（不阻断合入）**：当前库表 CHECK 与接口均允许 `remindMinutes > escalateMinutes`（如 `[1440, 1]`，且已有锁定用例显式覆盖该边界组合）；若后续产品需要强制 `remindMinutes <= escalateMinutes`，应经产品裁定并通过新迁移与新测试演进，本次不阻断通过。
