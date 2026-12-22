# 独立交叉评审报告：I6-SCHEDULER-INQUIRY-RECEIPT

- **评审任务 ID**：`XR-I6-SCHEDULER-INQUIRY-RECEIPT`
- **原任务 ID**：`I6-SCHEDULER-INQUIRY-RECEIPT`（锁测清单 `.eng/test-locks/I6-SCHEDULER-INQUIRY-RECEIPT-tests.json`）
- **实现作者**：`dot1`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅定时调度器合成探针任务（`packages/scheduler/src/jobs.ts` 中 `SYNTHETIC_STOREFRONT_PROBE` 询盘回执严格校验逻辑）及锁定验收测试：
- `packages/scheduler/src/jobs.ts`
- `packages/scheduler/tests/i6-scheduler-inquiry-receipt.test.ts`
- `.eng/test-locks/I6-SCHEDULER-INQUIRY-RECEIPT-tests.json`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/I6-SCHEDULER-INQUIRY-RECEIPT-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/scheduler exec vitest run tests/i6-scheduler-inquiry-receipt.test.ts` → `1 passed (1)`、`16 passed (16)`（35ms）

## 2. 六维必查项核验

### 租户隔离
`SYNTHETIC_STOREFRONT_PROBE` 校验 `inqRes.inquiry` 时强制要求 `receiptTenantId === tenantId`（精确匹配，拒绝其他已巡检租户、缺失或带首尾空格的租户 ID）；若某租户回执校验失败，仅将原巡检租户的 `INQUIRY_API` 样本记为 `500`，既不污染首页样本，也不影响后续租户（`beta`）的正常采集与健康判定。

### 权限矩阵
任务经由正式公开入口 `scheduler.runJob` 发起并始终携带 `syntheticProbe: true`，严格要求回执同时满足 `syntheticProbe === true` 与 `quarantinedAsSpam === false`（拒绝布尔伪值、字符串 `'true'`、数字 `0` 或被隔离为 `SPAM` 的记录），防止非自测或风控拦截记录混充可用性达标。

### 幂等性
合法回执仅要求 `id` 为非空非全空白字符串（`typeof id === 'string' && id.trim().length > 0`），接受不透明字符串编号而不硬编码 UUID 正则；单次订正为 `500` 的失败样本正常纳入累计 SLO 窗口（例如 100 条历史成功样本叠加 1 条失败后 `errorRateBps: 98` 仍保持 `healthy: true`），不将单次抖动武断判为必然超标。

### 错误处理
严格区分两层异常：回执不合规或 `submitInquiry` 抛错仅将当前租户 `INQUIRY_API` 样本降级为 `500` 且保留首页独立状态（如首页 `503` 与询盘 `500` 并存）；而采样器 `recordSyntheticProbe` 自身抛错（如 `sink unavailable`）直接透传至任务级 `FAILED_ISOLATED` 与死信队列，既不吞没也不重复写入样本。

### 敏感数据
采样调用、审计记录与任务返回摘要中仅保留状态码、时延与租户计数，完全不落库回执中的买家姓名、邮箱、消息正文或询盘编号（锁定测试验证三处序列化输出对私密诊断文本与不透明编号均零匹配）。

### 规格逐条对照
逐条核对 I6-01 / I6-02 / I6-08 与 D1-07 有效自测询盘回执归属校验、12 类畸形/跨租户/垃圾隔离回执拒收、不透明编号兼容、累计 SLO 计分与采样器异常任务级隔离全部要求，16 项锁定测试全绿且锁测 SHA-256 零篡改。结论 `APPROVED`。
