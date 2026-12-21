# 独立交叉评审报告：D1-SOURCE-FIELDS-CRM

- **评审任务 ID**：`XR-D1-SOURCE-FIELDS-CRM`
- **原任务 ID**：`D1-SOURCE-FIELDS-CRM`（锁测清单 `.eng/test-locks/D1-SOURCE-FIELDS-CRM-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 CRM 询盘服务（`createCrmInquiriesService`）对来源渠道（`utmSource`）与着陆路径（`landingPath`）的留存、查询参数/锚点剥离、幂等重放防覆盖及缺失字段零推断实现与锁定验收测试：
- `packages/crm-inquiries/tests/d1-source-fields-crm.test.ts`
- `.eng/test-locks/D1-SOURCE-FIELDS-CRM-tests.json`
- `packages/crm-inquiries/src/index.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D1-SOURCE-FIELDS-CRM-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/crm-inquiries exec vitest run tests/d1-source-fields-crm.test.ts` → `1 passed (1)`、`4 passed (4)`（15ms）

## 2. 六维必查项核验

### 租户隔离
询盘写入与商户收件箱读取（`listMerchantInquiries(owner)`）严格隔离在当前 `tenantId` 内；同一商品由不同买家提交时，各自来源渠道与着陆路径完全独立，不发生交叉污染。

### 权限矩阵
收件箱查询通过具备 `OWNER` 权限的 `TenantContext` 执行；全过程不触发非授权的钱包变动或外部事实查询。

### 幂等性
当同一买家以相同 `idempotencyKey` 携带修改后的 `utmSource`（`other`）与 `landingPath`（`/sale`）重放提交时，返回 `deduplicated: true`，回执邮件不重发，且首次提交的原始 `utmSource` 与 `landingPath` 保持不变。

### 错误处理
着陆路径含查询串或片段锚点（`/desk?campaign=spring#details`、`/desk#details`）时自动规范化并仅保留本地路径 `/desk`；当未传入 `utmSource` 或 `landingPath` 时，绝不从关联社媒贴文或商品 ID 反向臆造来源字段。

### 敏感数据
剥离 URL 查询参数与片段可有效防止追踪令牌或敏感查询串落库；测试全程在 `mail.sandbox === true` 沙箱模式运行，无外部传输副作用。

### 规格逐条对照
逐条核对 D1-05 / D1-06 多买家独立来源归因、变更重放防覆盖、着陆路径查询/锚点清洗及缺失来源零推断四项要求，4 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
