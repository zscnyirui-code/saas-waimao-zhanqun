# 独立交叉评审报告：D5-CHAT-FACT-TOKEN-BOUNDARIES

- **评审任务 ID**：`XR-D5-CHAT-FACT-TOKEN-BOUNDARIES`
- **原任务 ID**：`D5-CHAT-FACT-TOKEN-BOUNDARIES`（锁测清单 `.eng/test-locks/D5-CHAT-FACT-TOKEN-BOUNDARIES-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅买家站客服接口 `/_api/chat` 的产品型号与功率词边界精确匹配、防子串误配、事实顺序无关性及商业/质保/预算优先级实现与锁定验收测试：
- `apps/storefront-worker/tests/d5-chat-fact-token-boundaries.test.ts`
- `.eng/test-locks/D5-CHAT-FACT-TOKEN-BOUNDARIES-tests.json`
- `apps/storefront-worker/src/index.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D5-CHAT-FACT-TOKEN-BOUNDARIES-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/storefront-worker exec vitest run tests/d5-chat-fact-token-boundaries.test.ts` → `1 passed (1)`、`16 passed (16)`（60ms）

## 2. 六维必查项核验

### 租户隔离
`/_api/chat` 严格按域名路由至对应 `tenantId` 并仅检索传入的该站点 `publishedFactsSummary` 列表；16 项测试全链路验证未触发 `submitInquiry`、`sendMail` 或联系人落库，无跨租户数据泄漏或副作用。

### 权限矩阵
子串近似型号与功率（`LX15` 对 `LX150` / `BLX15S`、`50W` 对 `150W`、`50` 对 `50w`）及单普通词（`Lamp?`）均严格转交人工（`HANDOFF_TO_COLLEAGUE`），不越权借用其他产品事实作答；价格询盘、质保问题与预算耗尽均严格优先于事实匹配。

### 幂等性
当精确匹配事实与近似干扰事实同时存在时，无论 `publishedFactsSummary` 输入顺序如何（`[other, exact]` 或 `[exact, other]`），均确定性仅选中精确匹配条目并排除干扰条目。

### 错误处理
支持大小写无关与标点括号包裹（`(lX15)`、`(50W)`）的完整词边界匹配，保留完整纯数字匹配（`50` 命中 `50 pieces`）及双独立文本词命中，同时拒绝数字片段与单词误触发。

### 敏感数据
全部 16 项用例回复均强制包含 `[AI Assistant] Please note that you are chatting with an AI support assistant.` 身份披露，未命中事实及转人工/降级回复均不泄漏其他型号参数。

### 规格逐条对照
逐条核对 D5-01 型号/功率词边界防误配、输入顺序无关性、完整数字与双词命中、单词/数字片段拒绝及商业/质保/预算优先级五项要求，16 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
