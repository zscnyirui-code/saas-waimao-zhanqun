# 独立交叉评审报告：D2-PLATFORM-FIRST-REPLY

- **评审任务 ID**：`XR-D2-PLATFORM-FIRST-REPLY`
- **被评审任务**：`D2-PLATFORM-FIRST-REPLY`（平台邮件投递完成后在数据库层自动记录询盘 `first_replied_at`）
- **评审日期**：2026-12-14
- **评审结论**：`APPROVED`（未发现高/中级缺陷，无需登记修复分片）
- **核心核查文件**：
  - `packages/db/migrations/1003_d2_platform_first_reply.sql`
  - `packages/db/tests/d2-platform-first-reply.test.ts`
  - `packages/db/migrations/0540_d3_reply_mail.sql`
  - `docs/spec/modules/D2-询盘收件箱.md`

## 1. 租户隔离
- 触发器函数 `record_platform_first_reply()` 在更新 `public.inquiry` 时同时约束 `tenant_id = NEW.tenant_id AND id = NEW.inquiry_id`，杜绝跨租户误写或利用相同/碰撞 `inquiry_id` 越权修改他租户首次回复时间戳。
- `outbound_message` 与 `inquiry` 均在既有迁移中启用行级安全策略（RLS），真库测试 `packages/db/tests/d2-platform-first-reply.test.ts` 覆盖租户作用域下的行更新与未命中跨租户数据场景。
- **结论**：通过。

## 2. 权限矩阵
- 核对 `packages/db/migrations/0540_d3_reply_mail.sql`：`app_user` 角色对 `outbound_message` 仅允许 `INSERT`（且限定 `kind = 'REPLY'`、`approved_by = app_user_id()`），不允许直接 `UPDATE status`；仅有平台投递角色 `app_platform` 可执行 `QUEUED -> SENT` 状态流转并由既有触发器写入 `NEW.sent_at := now()`。
- `1003_d2_platform_first_reply.sql` 仅在 `AFTER UPDATE OF status ON public.outbound_message` 且 `WHEN (NEW.kind = 'REPLY' AND OLD.status = 'QUEUED' AND NEW.status = 'SENT')` 时触发，租户侧无法绕过投递状态机伪造 `first_replied_at`。
- **结论**：通过。

## 3. 幂等性
- 更新语句包含 `AND first_replied_at IS NULL` 守卫：当同一询盘后续再次发送第二封回复邮件，或重放/重试进入 `SENT` 时，均不会覆盖首次有效回复时间，满足“只记第一次真实回复时间”的幂等语义。
- 迁移本身使用 `CREATE OR REPLACE FUNCTION` 与 `DROP TRIGGER IF EXISTS ... CREATE TRIGGER`，具备可重复部署安全性。
- **结论**：通过。

## 4. 错误处理
- 对非回复类外发邮件（`RECEIPT`、`FORWARD`）、投递失败或被压制的记录（`QUEUED -> FAILED` / `SUPPRESSED`）以及测试探针询盘（`is_test = true`）均被精确过滤，不污染真实 SLA 统计。
- 触发器仅补写 `inquiry.first_replied_at`，不擅自变更 `inquiry.status`，避免与业务侧显式状态流转冲突。
- **结论**：通过。

## 5. 敏感数据
- 触发器仅传递时间戳字段 `NEW.sent_at` 与主键/租户键 `(NEW.tenant_id, NEW.inquiry_id)`，不读取、不复制、不落盘任何买家邮箱、正文、附件或个人敏感信息（PII）。
- **结论**：通过。

## 6. 规格逐条对照
- 对照 `docs/spec/modules/D2-询盘收件箱.md` 中关于首次回复时间（`first_replied_at`）与 SLA 统计口径的要求：
  1. 仅在平台实际完成人工审批回复的首次邮件投递（`kind = 'REPLY'` 且 `QUEUED -> SENT`）时记录 `first_replied_at = NEW.sent_at`：已满足。
  2. 测试询盘（`is_test = true`）不计入首次回复与 SLA：已通过 `AND NOT is_test` 满足。
  3. 后续回复不得覆盖首次回复时间：已通过 `AND first_replied_at IS NULL` 满足。
  4. 自动回执、转发、失败/压制投递不得触发记录：已通过触发器 `WHEN` 条件满足。
  5. 真库测试 `packages/db/tests/d2-platform-first-reply.test.ts` 已完整覆盖上述正反路径。
- **结论**：通过。

## 遗留低级观察（非阻塞）
- 无高/中/低级缺陷发现；实现简洁且紧贴 PostgreSQL 触发器边界。
