# 独立交叉评审报告：D1-SKU-QUANTITY-CRM

- **评审任务 ID**：`XR-D1-SKU-QUANTITY-CRM`
- **原任务 ID**：`D1-SKU-QUANTITY-CRM`（锁测清单 `.eng/test-locks/D1-SKU-QUANTITY-CRM-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 CRM 询盘服务（`createCrmInquiriesService`）对结构化采购数量字段 `requestedQuantity` 的落库、幂等重放保护、高意向归因及商户收件箱读取实现与锁定验收测试：
- `packages/crm-inquiries/tests/d1-sku-quantity-crm.test.ts`
- `.eng/test-locks/D1-SKU-QUANTITY-CRM-tests.json`
- `packages/crm-inquiries/src/index.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D1-SKU-QUANTITY-CRM-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/crm-inquiries exec vitest run tests/d1-sku-quantity-crm.test.ts` → `1 passed (1)`、`3 passed (3)`（17ms）

## 2. 六维必查项核验

### 租户隔离
询盘提交与商户收件箱列表查询（`listMerchantInquiries(owner)`）严格限定在 `owner.tenantId` 范围内；全链路未触发任何外部钱包扣费或跨租户事实查询。

### 权限矩阵
通过带 `OWNER` 角色的授权 `TenantContext` 读取商户收件箱；交错提交不同买家（`alice` / `bob`）询盘时各自保留独立 `id`、商品 `productIds`、`sourceSocialPostId` 与 `requestedQuantity`，不发生串单。

### 幂等性
同一 `idempotencyKey` 交错重放返回 `deduplicated: true` 且不重复触发 `mail.sendMail`；若过期重试携带不同的 `requestedQuantity`（`84` 对比首次 `37`），严格保留首次提交的结构化数量而不被覆盖。

### 错误处理
当买家未提交结构化 `requestedQuantity` 字段时，即使留言正文中包含年份数字（如 `2026 catalogue`）或产品编号（`DESK-A-01`），也绝不从正文误推断数量，且 `intentReasons` 不误标记 `specific_quantity`。

### 敏感数据
测试环境严格运行在 `mail.sandbox === true` 模式下，无真实外发邮件、无真实钱包扣款或外部事实泄漏，仅持久化必要的脱敏业务字段。

### 规格逐条对照
逐条核对 D1-01 / D1-06 / D1-10 结构化数量留存、交错幂等重放防覆盖、高意向标签归因及未提供字段零误推断四项要求，3 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
