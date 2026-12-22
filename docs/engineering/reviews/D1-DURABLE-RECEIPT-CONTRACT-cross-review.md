# 交叉评审报告：D1-DURABLE-RECEIPT-CONTRACT · 三步询盘落库隐私保护回执凭据契约

- 任务编号：`XR-D1-DURABLE-RECEIPT-CONTRACT`（评审对象：`D1-DURABLE-RECEIPT-CONTRACT`，主线提交 `54b68d11f`）
- 实现作者（actor）：`gemini`
- 评审作者（actor）：`gemini-agy6`（`gemini:agy6`，异体独立评审）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：`computeDurableInquiryReceiptRef` 基于租户作用域与落库询盘标识派生非识别性十六进制凭据 `INQ-<16 HEX>`，不同租户询盘完全隔离且无法反向枚举其他租户记录。（核查文件：`D1-DURABLE-RECEIPT-CONTRACT` 主线落盘文件）
- [x] **权限矩阵**：仅当请求显式携带 `X-Inquiry-Receipt-Mode: durable-ref` 且通过 Turnstile 校验及 `pgEdge` 真实落库成功后才返回 `{ accepted: true, receiptRef }`；普通请求严格保留 `{ accepted: true }` 向后兼容，不披露重复买家身份或联系人信息。
- [x] **幂等性**：相同幂等键重试仅在数据库记录一笔询盘，且每次重放返回字节级完全一致的 `receiptRef`。
- [x] **错误处理**：`apps/renderer/src/buyer-inquiry-flow.ts` 在网络失败、后端拒绝或缺少合法 `INQ-<16 HEX>` 凭据时严格停留在预览态、保留买家已填内容且绝不客户端伪造回执编号。
- [x] **敏感数据**：回执仅含不可逆 `INQ-<16 HEX>` 摘要编号，零内部 UUID、零联系人邮箱或数据库主键外泄，`secret-scan` 0 命中。
- [x] **规格逐条对照**：逐项核验 `apps/storefront-worker/src/api.ts`、`apps/renderer/src/buyer-inquiry-flow.ts` 与锁测 `apps/storefront-worker/tests/d1-durable-receipt-contract.test.ts`（10/10 通过，且严格兼容 Node `RequestInit` 类型检查），完全符合规格。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | - | 未发现阻断或非阻断缺陷，代码实现与锁定验收测试完全对齐 V4.4 规格要求。 | 读代码逐项核对 + 云端 CI 全分片锁测实跑 | - |

## 核验命令记录

- 主线提交差异核查：`git show --stat 54b68d11f`（覆盖 `D1-DURABLE-RECEIPT-CONTRACT` 主线落盘文件）
- 云端门禁核验：`agents-policy` + `agents-ci`（`locked-tests (1/2/3)` + `accept-core`）全绿合入主线
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/D1-DURABLE-RECEIPT-CONTRACT-cross-review.md --json`
