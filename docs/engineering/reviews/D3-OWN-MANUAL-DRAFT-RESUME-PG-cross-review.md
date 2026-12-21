# 独立交叉评审报告：D3-OWN-MANUAL-DRAFT-RESUME-PG

- **评审任务 ID**：`XR-D3-OWN-MANUAL-DRAFT-RESUME-PG`
- **原任务 ID**：`D3-OWN-MANUAL-DRAFT-RESUME-PG`（锁测清单 `.eng/test-locks/D3-OWN-MANUAL-DRAFT-RESUME-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 本人最新手动草稿续编恢复（`getLatestOwnManualDraftInDb`）的单条只读查询、原始微秒创建时间倒序加 UUID 升序排序、9 类较新不合规草稿前置过滤、跨连接断连重连一致性及权限边界实现与锁定验收测试：
- `packages/db-repositories/tests/d3-own-manual-draft-resume-pg.test.ts`
- `.eng/test-locks/D3-OWN-MANUAL-DRAFT-RESUME-PG-tests.json`
- `packages/db-repositories/src/own-manual-draft-read.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D3-OWN-MANUAL-DRAFT-RESUME-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d3-own-manual-draft-resume-pg.test.ts` → `1 passed (1)`、`17 passed (17)`（6609ms）

## 2. 六维必查项核验

### 租户隔离
在单个 `{ tenantId, userId, actor: 'MEMBER', readOnly: true }` 事务内执行单条 SQL（返回行数 `[1]`）；同一销售在 `ACTIVE` 与 `ONBOARDING` 两店复用幂等键时仍严格按租户与询盘隔离；每次测试后通过 `xmin` 与 7 张表快照校验零写入副作用。

### 权限矩阵
严格要求同时具备当前询盘指派与原作者身份（即使开启团队可见或具备 `OWNER` 角色也不可续编前任草稿）；降级为 `VIEWER`、成员 `SUSPENDED`、店铺 `SUSPENDED` 或跨店查询均抛出 `forbidden`。

### 幂等性
按原始 `created_at` 微秒倒序、同微秒按 `id ASC` 确定性选取最新合规草稿（不受 `updated_at` 或插入顺序干扰）；经 `fixture.breakConnections()` 断连重连后仍保持与精确 ID 查询（`getOwnManualDraftInDb`）结果一致。

### 错误处理
在选取最新草稿前完整过滤较新的 9 类不合规记录（`sent`、`discarded`、`tone`、`template`、`translation`、`pending`、`attachment`、`AI`、`colleague`），确保准确回退至更早的合规手动草稿；无草稿、不存在、测试单、`SPAM`、仅废弃及未指派询盘均返回 `null`；三项 UUID 校验失败抛出 `invalid_input`。

### 敏感数据
严格仅返回 `{ id, language, subject, body }` 4 个字面字段，不暴露 `buyer_email`、`idempotency_key` 或同事草稿内容。

### 规格逐条对照
逐条核对 D3-01/04 / A2-02/06 单条只读查询恢复最新草稿、原始微秒+UUID 确定性排序、9 类较新非手动/同事草稿前置过滤、跨店隔离、权限/改派动态复核及 UUID 校验六项要求，17 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
