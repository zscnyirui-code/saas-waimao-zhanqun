# 独立交叉评审报告：D3-DRAFT-COMMERCIAL-PENDING

- **评审任务 ID**：`XR-D3-DRAFT-COMMERCIAL-PENDING`
- **原任务 ID**：`D3-DRAFT-COMMERCIAL-PENDING`（锁测清单 `.eng/test-locks/D3-DRAFT-COMMERCIAL-PENDING-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅后台回复草稿 RPC（`POST /api/rpc/inquiries.draftReply`）对英文商务条款（单价、交期、认证）的逐项事实核验与 `[PRICE]` / `[LEAD_TIME]` / `[CERTIFICATION]` 待确认占位替换、疑问句/拒绝承诺免误标、跨属性/跨币种/跨单位防误匹配及权限与状态门禁实现与锁定验收测试：
- `packages/api-server/tests/d3-draft-commercial-pending.test.ts`
- `.eng/test-locks/D3-DRAFT-COMMERCIAL-PENDING-tests.json`
- `packages/api-server/src/index.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D3-DRAFT-COMMERCIAL-PENDING-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/api-server exec vitest run tests/d3-draft-commercial-pending.test.ts` → `1 passed (1)`、`11 passed (11)`（93ms）

## 2. 六维必查项核验

### 租户隔离
所有请求经由 `resolveAdminSession` 绑定当前租户上下文与成员身份；每次起草前后核验 `crmInquiries.listMerchantInquiries(ctx)` 零变动、`firstRespondedAtIso` 保持 `null`，且全程拦截邮件、模型与网络外呼。

### 权限矩阵
`VIEWER` 角色（`observer` 会话）调用 `inquiries.draftReply` 精准返回 `403 forbidden` 且零写入审计日志；仅授权起草请求记录 `inquiry.reply_drafted` 审计事件。

### 幂等性
当单价、交期、认证全部具备对应已确认引用事实时完整保留原文并按引用顺序附加事实清单；仅部分支持时精准保留已支持项并将未支持项替换为对应占位符；未显式引用的库内事实绝不自动背书。

### 错误处理
严格防范语义与单位误匹配：疑问句与否定承诺（`We do not guarantee...`）不误替换为占位符；功率 `18 W`、运费 `18 USD`、退货期 `12 days`、目标认证 `target_certification`、不同币种 `18 EUR`、不同单位 `12 weeks` 及更长交期 `21 days` 均绝不错误背书商务承诺；引用未确认（`draft`）或过期（`expired`）事实时返回 `422 fact_unconfirmed` 而不静默脱敏。

### 敏感数据
审计日志仅记录 `targetId`、`actorKind`、`actorId` 与 `safeMetadata: { referencedFactIds }`，零暴露买家邮箱或草稿正文。

### 规格逐条对照
逐条核对 D3-01/02/06 商务承诺逐项核验占位、疑问/否定句免误标、跨属性与跨币种/单位防误匹配、未确认/过期引用 422 拒收及 `VIEWER` 403 鉴权六项要求，11 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
