# 独立交叉评审报告：D5-CHAT-EN-HOW-MUCH

- **评审任务 ID**：`XR-D5-CHAT-EN-HOW-MUCH`
- **原任务 ID**：`D5-CHAT-EN-HOW-MUCH`（锁测清单 `.eng/test-locks/D5-CHAT-EN-HOW-MUCH-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅买家站客服接口 `/_api/chat` 对英文“how much”批量询价与产品功耗参数问询的意图分流、预算耗尽降级及合规 AI 披露实现与锁定验收测试：
- `apps/storefront-worker/tests/d5-chat-en-how-much.test.ts`
- `.eng/test-locks/D5-CHAT-EN-HOW-MUCH-tests.json`
- `apps/storefront-worker/src/index.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D5-CHAT-EN-HOW-MUCH-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/storefront-worker exec vitest run tests/d5-chat-en-how-much.test.ts` → `1 passed (1)`、`4 passed (4)`（55ms）

## 2. 六维必查项核验

### 租户隔离
`/_api/chat` 严格按请求域名路由至对应 `tenantId`；在所有询价、参数问答及预算降级场景下，均不误触 `crmInquiries.submitInquiry`、`listContacts` 或 `mail.sendMail`，确保租户联系人与邮件箱保持纯净无副作用。

### 权限矩阵
批量报价意图（`How much for 100 units...` / `What is the price for 100 units...`）严格路由至 `LEAD_CAPTURE_PROMPT` 留资模式而不越权编造报价；参数问询（`How much power...`）正确路由至 `AI_ANSWER` 并引用已发布事实；当日预算耗尽时优先进入 `BUDGET_DEGRADED_LEAVE_MESSAGE` 降级模式。

### 幂等性
同一站点路由与已发布事实上下文下，相同问句多次请求稳定返回一致的 `mode`、`aiDisclosureIncluded` 标记及合规回复文案，无状态污染或重复落库/发信行为。

### 错误处理
预算耗尽标志 `dailyChatBudgetExhausted: true` 严格高于批量询价与事实匹配优先级，直接输出降级留言提示且不泄漏留资模板或产品参数文本。

### 敏感数据
所有聊天回复均在首句包含 AI 身份披露（`[AI Assistant] Please note that you are chatting with an AI support assistant.`）；批量询价回复严格排除任何数字、币种符号（`$` / `€` / `£` / `¥`）及货币代码（`USD` / `EUR` / `GBP` / `CNY` / `dollars`），杜绝幻觉报价风险。

### 规格逐条对照
逐条核对 D5-02 英文批量询价留资分流、功耗参数事实回答、无幻觉数字/币种约束、AI 身份强制披露及预算耗尽优先降级五项要求，4 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
