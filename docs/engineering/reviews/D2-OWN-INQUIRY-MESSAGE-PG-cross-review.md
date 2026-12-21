# 独立交叉评审报告：D2-OWN-INQUIRY-MESSAGE-PG

- **评审任务 ID**：`XR-D2-OWN-INQUIRY-MESSAGE-PG`
- **原任务 ID**：`D2-OWN-INQUIRY-MESSAGE-PG`（锁测清单 `.eng/test-locks/D2-OWN-INQUIRY-MESSAGE-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 本人指派询盘原始正文读取（`getOwnInquiryMessageInDb`）的单条只读查询、原样正文保真、实时改派隔离、多店铺隔离与双权限门禁实现及锁定验收测试：
- `packages/db-repositories/tests/d2-own-inquiry-message-pg.test.ts`
- `.eng/test-locks/D2-OWN-INQUIRY-MESSAGE-PG-tests.json`
- `packages/db-repositories/src/own-inquiry-message.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D2-OWN-INQUIRY-MESSAGE-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d2-own-inquiry-message-pg.test.ts` → `1 passed (1)`、`7 passed (7)`（4934ms）

## 2. 六维必查项核验

### 租户隔离
查询通过单个 `{ tenantId, userId, actor: 'MEMBER', readOnly: true }` 事务执行单条 SQL（返回行数 `[1]`）；同一成员同时属于 `ACTIVE` 与 `ONBOARDING` 两个店铺时严格按选定 `tenantId` 隔离，跨店读取一律返回 `null`；每个用例结束后通过 `xmin` 与 6 张审计/草稿/外发表行数校验零写入副作用。

### 权限矩阵
严格要求同时具备 `inquiry.view` 与 `inquiry.reply` 权限、在职成员状态及可用店铺状态：`VIEWER`（仅有读无回复权）、`EDITOR`、停用成员、非该店成员及 `SUSPENDED` 店铺均抛出 `forbidden`；即使具备全店可见权限的 `OWNER` 也仅能读取当前指派给自己的询盘正文，改派后原销售立即返回 `null`。

### 幂等性
同一授权会话多次读取返回完全一致的 `{ id, message }` 对象，完整保留原始前后空白、换行、Emoji 及组合 Unicode 字符，不自动替换为 `translations` 中的译文或摘要。

### 错误处理
不存在的询盘、未指派、测试单（`is_test = true`）与 `SPAM` 在授权会话下统一返回 `null`；对 `inquiryId`、`userId`、`tenantId` 三项 UUID 参数均执行严格校验并抛出 `invalid_input`。

### 敏感数据
返回对象严格限定在 `{ id, message }` 两字段，绝不额外暴露 `translations`、`buyer_email` 或其他内部审计与草稿记录。

### 规格逐条对照
逐条核对 D2-02/08 / A2-02/06 单条只读查询、原样正文保真、实时改派收敛、多店隔离、view+reply 双权限门禁及三项 UUID 校验六项要求，7 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
