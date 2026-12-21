# 独立交叉评审报告：E1-QUOTE-LINE-UNIT

- **评审任务 ID**：`XR-E1-QUOTE-LINE-UNIT`
- **原任务 ID**：`E1-QUOTE-LINE-UNIT`（锁测清单 `.eng/test-locks/E1-QUOTE-LINE-UNIT-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅报价行计量单位（`quote_line.unit`）在领域服务、管理端 RPC 与形式发票双语渲染三层的端到端透传、校验与展示实现及 3 份锁定验收测试：
- `packages/api-server/tests/e1-quote-line-unit-rpc.test.ts`
- `packages/trade-payments/tests/e1-quote-line-unit.test.ts`
- `packages/transactional-docs/tests/e1-proforma-line-unit.test.ts`
- `.eng/test-locks/E1-QUOTE-LINE-UNIT-tests.json`
- `packages/trade-payments/src/payout-and-quotes.ts`、`packages/transactional-docs/src/proforma.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/E1-QUOTE-LINE-UNIT-tests.json` → `ok: true, checked: 3, mismatches: []`
- `pnpm --dir packages/api-server exec vitest run tests/e1-quote-line-unit-rpc.test.ts` → `5 passed (5)`（53ms）
- `pnpm --dir packages/trade-payments exec vitest run tests/e1-quote-line-unit.test.ts` → `5 passed (5)`（18ms）
- `pnpm --dir packages/transactional-docs exec vitest run tests/e1-proforma-line-unit.test.ts` → `4 passed (4)`（11ms）

## 2. 六维必查项核验

### 租户隔离
RPC 与领域服务均通过 `TenantContext` 与会话解析器严格绑定单租户草稿存储及审计台账，测试显式拦截外部 `fetch`、邮件、支付与自动审批，确保零越权副作用。

### 权限矩阵
`VIEWER` 角色在管理端 RPC（`403 forbidden`）与领域层新建/修订路径（`forbidden`）均被稳定拒绝，无权限用户无法写入带计量单位的报价草稿。

### 幂等性
管理端 `quotes.createDraft` 完整保留幂等重放语义：相同 `idempotencyKey` 与相同明细返回一致规范化结果（首尾空白裁剪如 `' cartons '` → `'cartons'`），更换计量单位（如 `'sets'`）则触发 `409 idempotency_conflict`；领域层修订 `v1 -> v2` 重排顺序后 `v1` 快照独立不变；形式发票中 `unit: null` 与省略 `unit` 产出完全一致的 HTML/纯文本与 SHA-256。

### 错误处理
`normalizeLineUnit` 与 `formatLineQuantity` 统一约束计量单位为裁剪后 1..30 个 Unicode 码点且不含控制符/换行符（`\p{Cc}\p{Zl}\p{Zp}`）的单行文本；空串、纯空白、31 码点及非文本类型（`false`/`42`/`['pair']`）均抛出 `validation_failed`（RPC 返回 `422`），且不消耗幂等键、不消耗报价编号、不作废原版本亦不写审计日志。

### 敏感数据
草稿形式发票渲染严格隐藏收款开户行、脱敏账号与防伪核验链接，计量单位中的 `&` 等特殊字符在 HTML 表格中经 `escapeHtml` 安全转义（如 `sets &amp; pairs`），测试断言不泄露签名令牌。

### 规格逐条对照
逐条核对 E1-01 / E1-05 / E1-07 及 `0610 quote_line.unit` 的跨层规范化、1..30 Unicode 码点上限、RPC 幂等冲突、修订独立性与中英双语形式发票逐行数量旁显要求，3 份锁测共 14 项测试全部通过且锁测零篡改。结论 `APPROVED`。
