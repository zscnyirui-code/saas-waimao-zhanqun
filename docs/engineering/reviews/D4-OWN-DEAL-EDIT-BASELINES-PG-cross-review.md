# 独立交叉评审报告：D4-OWN-DEAL-EDIT-BASELINES-PG

- **评审任务 ID**：`XR-D4-OWN-DEAL-EDIT-BASELINES-PG`
- **原任务 ID**：`D4-OWN-DEAL-EDIT-BASELINES-PG`（锁测清单 `.eng/test-locks/D4-OWN-DEAL-EDIT-BASELINES-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 当前成员本人未结商机编辑基线列表（`listOwnDealEditBaselinesInDb`）的单次只读成员事务、严格按本人 `owner_membership_id` 与进行中阶段过滤、默认 50 条 UUID 游标分页（满页零虚报）、停用/复职实时复核及参数校验实现与锁定验收测试：
- `packages/db-repositories/tests/d4-own-deal-edit-baselines-pg.test.ts`
- `.eng/test-locks/D4-OWN-DEAL-EDIT-BASELINES-PG-tests.json`
- `packages/db-repositories/src/own-deal-edit-baselines.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D4-OWN-DEAL-EDIT-BASELINES-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d4-own-deal-edit-baselines-pg.test.ts` → `1 passed (1)`、`9 passed (9)`（6690ms）

## 2. 六维必查项核验

### 租户隔离
在单次 `{ tenantId, userId, actor: 'MEMBER', readOnly: true }` 事务内执行；严格绑定当前店铺的个人归属（即便 `OWNER` 或 `ADMIN` 也仅见本人名下未结商机），在 `a` 店停用成员仅影响 `a` 店访问而不影响该账号在 `ONBOARDING` `b` 店的正常读取。

### 权限矩阵
严格要求 `inquiry.reply` 写权限与在职成员及活跃/引导期店铺：`VIEWER`、`FINANCE`、`EDITOR`、跨店成员、停用成员及暂停店铺一律抛出 `forbidden`（绝不返回空列表掩盖无权访问）。

### 幂等性
按 UUID 升序执行 `limit + 1` 前瞻分页（默认 50，范围 `[1, 50]`），恰好满页时 `nextCursor` 精准为 `null` 不虚报下一页，第 51 条仅在第二页返回一次；商机更新日期/金额后下次读取即时反映，阶段变更为 `WON`/`LOST` 后自动退场。

### 错误处理
拒绝空 `tenantId`、空 `userId`、非 UUID 游标及非 `[1, 50]` 整数的 `limit`（`0`、`51`、`1.5`），统一抛出 `invalid_input`。

### 敏感数据
返回值严格投影 `{ id, expectedNextFollowUpOn, expected: { amountMinor, currency } | null }` 三字段，绝不泄漏商机标题、联系人、询盘正文或创建人。

### 规格逐条对照
逐条核对 D4-02 / A2-02 / A2-05 单次只读成员基线投影、本人未结商机归属与写权限校验、实时停用/复职与结单退场、默认 50 条精确游标分页及输入范围校验六项要求，9 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
