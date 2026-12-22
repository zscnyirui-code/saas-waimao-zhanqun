# 独立交叉评审报告：D2-OWN-INQUIRY-FORM-QUANTITY-READ-PG

- **评审任务 ID**：`XR-D2-OWN-INQUIRY-FORM-QUANTITY-READ-PG`
- **原任务 ID**：`D2-OWN-INQUIRY-FORM-QUANTITY-READ-PG`（模块 `D2` / 优先级 `P1`）
- **目标 PR / 合并提交**：PR `#1707` / `d6bc719e0674abafa003db758039a2fbaed035bd`（合入提交 `b338a030f243f0f6d83c8942eacb3df3bd06fd32`，`2026-12-21T22:21:08Z`）
- **锁测清单**：`.eng/test-locks/locks-d2-own-inquiry-form-quantity-read-pg-tests.json`
- **评审作者**：`gemini:agy6`（独立异构于实现方 `gemini`）
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 规格与裁定符合度

- **白名单提取**：`packages/db-repositories/src/own-inquiry-message.ts`（第 36–53 行）新增纯函数 `extractUnboundContactFormQuantity`，严格要求 `channel === 'WEB_FORM'`、`intakeEntryKind === 'CONTACT_FORM'`、`isUnbound === true`、`isTest !== true`、`status !== 'SPAM'`，且 `intake_signals->'requestedQuantity'` 必须为 JSON `number` 且 `Number.isFinite(quantity) && quantity > 0`；否则返回 `null` 并省略 `formQuantity` 字段。
- **零猜测约束**：不读取 `message` 正文猜测数量，不推断单位/价格/报价，不追挂商品，不向调用方透出整段 `intake_signals`。
- **双路径接线**：`getOwnInquiryMessageInDb`（第 56–96 行）与 `apps/admin/src/server/merchant-inquiries-workbench.ts` 的 `readMerchantInquiryDetail`（第 212–323 行）均复用 `extractUnboundContactFormQuantity`；未选品判定严格同时校验 `viewed_product_ids` 为空、`product_ids` 为空且 `inquiry_item` 无绑定记录。
- **边界保持**：未改动写入仓储、Worker、公开回执、三步询盘、数据库权限及既有测试锁。

## 2. 多租户隔离与权限安全

- `getOwnInquiryMessageInDb` 在 `db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true })` 内执行单快照查询，JOIN `membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'`，并通过 `LEFT JOIN inquiry i ... AND i.assignee_id = m.user_id` 限制仅当前指派成员可读。
- `readMerchantInquiryDetail` 使用 `WHERE tenant_id = app_tenant_id() AND id = $1::uuid` 且 `NOT EXISTS` 子查询显式带 `it.tenant_id = inquiry.tenant_id AND it.inquiry_id = inquiry.id`，严格隔离租户并保留原有 `piiRedacted` 脱敏语义。

## 3. 数据模型/事务与幂等性

- 仅扩展只读 SELECT 投影字段（`intake_entry_kind`、`intake_requested_quantity_text`、`is_unbound`），无 DDL、无迁移变更、无写入副作用。
- 在 PostgreSQL 中通过 `jsonb_typeof(intake_signals->'requestedQuantity') = 'number'` 先过滤类型，再以 `Number(...)` 与 `Number.isFinite` 复核有限正数，避免非法字符串/对象/数组/布尔值/NaN/0/负数穿透。
- 对同键重放与未填写数量场景天然幂等：仅读取已落库权威值，不修改记录也不新增计数。

## 4. 锁测覆盖率与实跑复核

- **锁测完整性校验**：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-d2-own-inquiry-form-quantity-read-pg-tests.json` → `{"ok": true, "checked": 1, "mismatches": []}`
- **本地实跑命令**：`./node_modules/.bin/vitest run packages/db-repositories/tests/d2-own-inquiry-form-quantity-read-pg.test.ts`
- **实跑结果**：`Test Files 1 passed (1)`，`Tests 4 passed (4)`（耗时 `8.88s`，隔离 PostgreSQL/PGlite 实例）。

## 5. 双语/Tokens v2/无外泄合规

- 本次仅涉及服务端与仓储层只读数据结构，不新增 UI 组件，无硬编码色值或未国际化文案。
- 响应仅在满足条件时附带白名单对象 `{ entryKind: 'CONTACT_FORM', quantity }`，不透出 `intake_signals` 原始 JSON、买家敏感信息或系统凭据。

## 6. 结论与余项分级

- **评审结论**：`APPROVED`
- **阻断项**：无。
- **非阻断观察项（低风险）**：
  - `apps/admin/src/server/merchant-inquiries-workbench.ts:260` 当前向 `extractUnboundContactFormQuantity` 硬编码传入 `isTest: false`（未在 SELECT 中读取 `is_test`）；`packages/db-repositories/src/own-inquiry-message.ts:63-82` 的 SELECT 投影未显式包含 `i.status` 与 `i.is_test`。虽然既有指派/查看权限已过滤测试与垃圾询盘，建议后续加固时核查数据库列并在两处 SQL 中显式透传 `status`（及若存在则 `is_test`），消除依赖上游过滤的隐含假设。
