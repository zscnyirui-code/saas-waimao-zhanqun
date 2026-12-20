# 独立交叉评审报告：D5-CHAT-ZH-TW-LEAD-CAPTURE

- **评审任务 ID**：`XR-D5-CHAT-ZH-TW-LEAD-CAPTURE`
- **原任务 ID**：`D5-CHAT-ZH-TW-LEAD-CAPTURE`（锁测清单 `.eng/test-locks/D5-CHAT-ZH-TW-LEAD-CAPTURE-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅买家站客服接口 `/_api/chat` 对繁体中文商业询价/交期/起订量/客制/贴牌问句的留资捕获、普通规格问答、无 Cookie 响应及预算耗尽降级实现与锁定验收测试：
- `apps/storefront-worker/tests/d5-chat-zh-tw-lead-capture.test.ts`
- `.eng/test-locks/D5-CHAT-ZH-TW-LEAD-CAPTURE-tests.json`
- `apps/storefront-worker/src/index.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D5-CHAT-ZH-TW-LEAD-CAPTURE-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/storefront-worker exec vitest run tests/d5-chat-zh-tw-lead-capture.test.ts` → `1 passed (1)`、`14 passed (14)`（90ms）

## 2. 六维必查项核验

### 租户隔离
通过 `allocatePlatformSubdomain` 与 `publishStaticRelease` 绑定独立租户域名路由；全部 14 项测试验证响应无 `set-cookie` 头，且均不触发 `crmInquiries.submitInquiry`、`mail.sendMail` 或 `listContacts` 写入，保持租户数据零副作用。

### 权限矩阵
11 类繁体中文常见商业问句（報價、價格、單價、多少錢、貨期、交貨期、起訂量、客製化、客製、訂製、貼牌）以及既有英文与简中询价意图均准确路由至 `LEAD_CAPTURE_PROMPT`；普通外观颜色问句准确走 `AI_ANSWER` 引用已发布事实。

### 幂等性
同一发布站点与事实配置下，繁/简/英三语商业询价与普通参数问答稳定返回一致的 `mode`、`aiDisclosureIncluded` 标记及合规留资提示。

### 错误处理
当日聊天预算耗尽（`dailyChatBudgetExhausted: true`）严格高于繁中报价请求优先级，直接进入 `BUDGET_DEGRADED_LEAVE_MESSAGE` 降级留言模式。

### 敏感数据
全部 14 项用例回复均强制前置 `[AI Assistant] Please note that you are chatting with an AI support assistant.` 身份披露；留资提示包含订单规格依赖说明且严格排除任何数字、币种符号（`$` / `€` / `¥`）及中英文承诺词汇（`guarantee` / `certified` / `保證` / `認證`）。

### 规格逐条对照
逐条核对 D5-02 / D5-03 繁中 11 类商业表达留资识别、简/英既有流程回归、普通规格问答、无 Cookie/无落库副作用、AI 披露防承诺及预算降级六项要求，14 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
