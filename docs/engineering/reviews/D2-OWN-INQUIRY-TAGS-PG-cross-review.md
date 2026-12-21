# 独立交叉评审报告：D2-OWN-INQUIRY-TAGS-PG

- **评审任务 ID**：`XR-D2-OWN-INQUIRY-TAGS-PG`
- **原任务 ID**：`D2-OWN-INQUIRY-TAGS-PG`（锁测清单 `.eng/test-locks/D2-OWN-INQUIRY-TAGS-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 本人指派询盘标签读写（`getOwnInquiryTagsInDb` / `setOwnInquiryTagsInDb`）的乐观并发快照比较（`expectedTags`）、无变更静默零写入、无文本审计与时间线联动、事务中止原子回滚及 SQL 边界校验实现与锁定验收测试：
- `packages/db-repositories/tests/d2-own-inquiry-tags-pg.test.ts`
- `.eng/test-locks/D2-OWN-INQUIRY-TAGS-PG-tests.json`
- `packages/db-repositories/src/own-inquiry-tags.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D2-OWN-INQUIRY-TAGS-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d2-own-inquiry-tags-pg.test.ts` → `1 passed (1)`、`9 passed (9)`（5225ms）

## 2. 六维必查项核验

### 租户隔离
读写均在单次 `{ tenantId, userId, actor: 'MEMBER' }` 作用域内完成（读取带 `readOnly: true`）；跨租户（`a` 与 `b`）及不同询盘行 `xmin` 零串扰，店铺状态切为 `SUSPENDED` 后读写立时拒访并保持零副作用。

### 权限矩阵
严格要求当前指派关系与 `inquiry.reply` 写权限，即使租户开启全队可见也不放宽；非指派人、`OWNER` 跨人读取、`VIEWER`、停用成员、未指派、测试单、`SPAM` 及不存在的询盘一律抛出 `forbidden`；改派后原销售失权、新指派人承接既有标签与修改权。

### 幂等性
按有序字面标签数组精确比对 `expectedTags`：与现值一致且目标值相同时走无变更静默路径（不改 `xmin`、不增事件与审计）；同快照双并发修改仅一胜一报 `conflict`；提交前事务中止时标签、时间线事件与审计日志整体回滚，重试后精确落库一次。

### 错误处理
严格对齐 SQL 约束：上限 20 个元素、逗号拼接总计 800 个 Unicode 码点（含 Emoji 满额边界），拒绝 `null`/非数组/空串/零字节/孤立代理项/越界长度与非法 UUID，返回 `invalid_input` 且零修改数据库。

### 敏感数据
写入标签后仅记录无文本 `TAGS_CHANGED` 事件（`payload: {}`）与 `inquiry.tags_changed` 审计（`metadata: {}`），绝不在事件或审计中泄漏内部标签内容，且不修改询盘其他字段（如 `first_replied_at`）。

### 规格逐条对照
逐条核对 D2-06 / A2-02/06 / I3-06 原样字面标签保留、有序快照乐观锁与无变更零写、无文本时间线/审计联动、原子事务回滚、双权限/改派/店铺状态复核及 20 项 800 码点上限六项要求，9 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
