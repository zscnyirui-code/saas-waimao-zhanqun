# 独立交叉评审报告：D5-CHAT-ZH-CN-LEAD-BOUNDARIES

- **评审任务 ID**：`XR-D5-CHAT-ZH-CN-LEAD-BOUNDARIES`
- **原任务 ID**：`D5-CHAT-ZH-CN-LEAD-BOUNDARIES`（锁测清单 `.eng/test-locks/D5-CHAT-ZH-CN-LEAD-BOUNDARIES-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅买家站客服接口 `/_api/chat` 对简体中文售后/服务类问句（制造日期、退换货期限）与商业询价/货期/定制意图的边界区分、跨型号转人工及预算耗尽降级实现与锁定验收测试：
- `apps/storefront-worker/tests/d5-chat-zh-cn-lead-boundaries.test.ts`
- `.eng/test-locks/D5-CHAT-ZH-CN-LEAD-BOUNDARIES-tests.json`
- `apps/storefront-worker/src/index.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D5-CHAT-ZH-CN-LEAD-BOUNDARIES-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/storefront-worker exec vitest run tests/d5-chat-zh-cn-lead-boundaries.test.ts` → `1 passed (1)`、`15 passed (15)`（54ms）

## 2. 六维必查项核验

### 租户隔离
`/_api/chat` 按请求域名严格路由至对应 `tenantId` 并仅读取当前站点的 `publishedFactsSummary`；全部 15 项用例均确认未调用 `crmInquiries.submitInquiry` 或 `mail.sendMail`，保持租户数据零副作用。

### 权限矩阵
简体中文售后事实问答（制造日期判定、退货/换货/退换货期限）准确命中 `AI_ANSWER`；仅当问句同时或单独包含真实商业意图（货期、定制、报价，含繁中与英文）时才路由至 `LEAD_CAPTURE_PROMPT`；询问未登记型号（`200W` 对 `150W` 事实）严格转交人工（`HANDOFF_TO_COLLEAGUE`）。

### 幂等性
同一站点与已发布事实上下文下，纯售后问答、复合“售后+询价”问句及跨型号问句稳定返回确定性 `mode` 与合规回复，无状态泄漏。

### 错误处理
当日聊天预算耗尽（`dailyChatBudgetExhausted: true`）优先级严格高于售后问答与商业询价，直接进入 `BUDGET_DEGRADED_LEAVE_MESSAGE` 降级留言路径。

### 敏感数据
全部 15 项用例回复均强制前置 `[AI Assistant] Please note that you are chatting with an AI support assistant.` 身份披露，未命中型号时不泄漏其他型号售后条款。

### 规格逐条对照
逐条核对 D5-01 / D5-02 简中售后问答不误触留资、复合句独立商业意图保留、未登记型号转人工、AI 身份披露及预算降级优先级五项要求，15 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
