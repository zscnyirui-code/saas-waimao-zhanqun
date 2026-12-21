# 独立交叉评审报告：D2-ASSIGNED-INBOX-COUNTRY-PG

- **评审任务 ID**：`XR-D2-ASSIGNED-INBOX-COUNTRY-PG`
- **原任务 ID**：`D2-ASSIGNED-INBOX-COUNTRY-PG`（锁测清单 `.eng/test-locks/D2-ASSIGNED-INBOX-COUNTRY-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 已分配成员询盘收件箱（`listAssignedMemberInquiryInboxInDb`）的国家代码筛选（`buyerCountry`）、复合状态过滤、游标作用域绑定、微秒级确定性分页与成员权限校验实现及锁定验收测试：
- `packages/db-repositories/tests/d2-assigned-inbox-country-pg.test.ts`
- `.eng/test-locks/D2-ASSIGNED-INBOX-COUNTRY-PG-tests.json`
- `packages/db-repositories/src/inquiry-member-assigned-inbox.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D2-ASSIGNED-INBOX-COUNTRY-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d2-assigned-inbox-country-pg.test.ts` → `1 passed (1)`、`11 passed (11)`（5591ms）

## 2. 六维必查项核验

### 租户隔离
所有查询通过 `db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true })` 执行并绑定 `admin` 入口角色；跨租户（`a` 与 `b`）及同租户内不同指派人数据完全隔离，且自动排除 `is_test = true`、未分配及 `SPAM` 记录。

### 权限矩阵
`OWNER`、`VIEWER`、`SALES` 角色均仅读取当前指派给自己的记录（区分有权限空结果与无权限拒绝）；无读权限的 `EDITOR` 及跨租户成员一律抛出 `forbidden`；成员状态被置为 `SUSPENDED` 后即使持有效续页游标也立即拒绝。

### 幂等性
无国家筛选时完全保留既有 `v1` 与 `v2:<status>` 游标字节级兼容；单页通过 `20+1` 单条 SQL 语句过滤并保持微秒级时间与 UUID 确定性排序，且在断连重连后真实入库与自动分配结果一致。

### 错误处理
游标严格绑定精确的 `(buyerCountry, status)` 组合，跨条件复用或与 `v1`/`v2` 混用一律返回 `invalid_input`；严格按两位大写字母校验 `buyerCountry`（拒绝空串、小写、空格、非 ASCII、非标量等），非法 `status`（如 `SPAM`）与超长/畸形游标均稳定拒收。

### 敏感数据
查询结果严格限定在 4 字段摘要投影（`id`、`channel`、`status`、`receivedAtIso`），绝不将 `buyerCountry` 泄漏为第 5 字段或暴露买家邮箱与正文等敏感信息。

### 规格逐条对照
逐条核对 D2-01 / A2-06 国家筛选零扩投影、前序游标字节兼容、游标作用域强绑定、非法参数拒收、成员停用实时复核及断连持久化六项要求，11 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
