# 独立交叉评审报告：I6-SCHEDULER-PROBE-ISOLATION

- **评审任务 ID**：`XR-I6-SCHEDULER-PROBE-ISOLATION`
- **原任务 ID**：`I6-SCHEDULER-PROBE-ISOLATION`（锁测清单 `.eng/test-locks/I6-SCHEDULER-PROBE-ISOLATION-tests.json`）
- **实现作者**：`dot1`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅定时调度器五分钟合成巡检（`packages/scheduler/src/jobs.ts` 中 `SYNTHETIC_STOREFRONT_PROBE`）对首页请求同步抛错与异步拒绝的单点隔离降级实现及锁定验收测试：
- `packages/scheduler/src/jobs.ts`
- `packages/scheduler/tests/i6-scheduler-probe-isolation.test.ts`
- `.eng/test-locks/I6-SCHEDULER-PROBE-ISOLATION-tests.json`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/I6-SCHEDULER-PROBE-ISOLATION-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/scheduler exec vitest run tests/i6-scheduler-probe-isolation.test.ts` → `1 passed (1)`、`6 passed (6)`（32ms）

## 2. 六维必查项核验

### 租户隔离
首页探测 `handleStorefrontRequest` 发生同步抛错或异步拒绝时，仅将当前租户（`alpha`）的 `HOMEPAGE` 样本记为状态码 `0` 且继续完成同租户 `INQUIRY_API` 与后续租户（`beta`）的完整双探针采集；对未知、停用（`SUSPENDED`）、未发布及指针归属不符（`foreign`）租户严格跳过，绝不发起跨租户请求。

### 权限矩阵
任务通过 `scheduler.runJob` 正式入口执行，合成询盘始终显式标记 `syntheticProbe: true`，成功完成后写入 `scheduler.job_succeeded` 审计事件；对真实上游返回（如 HTTP `503`）原样保留，不篡改响应语义。

### 幂等性
当首页与询盘在同一轮内双双失败时保留两份独立失败样本（`HOMEPAGE: 0` 与 `INQUIRY_API: 500`），且在汇总中仅将同一租户计为 `1` 个不健康租户（`unhealthyTenants: 1`）；SLO 健康结论严格基于租户累计样本窗口（例如 100 条历史 `200` 叠加 1 条失败后 `errorRateBps: 98` 仍判 `healthy: true`），不因单次偶发抖动误报超标。

### 错误处理
严格区分探针目标异常与基础设施异常：首页请求异常在 `try/catch` 内收敛为 `pageStatusCode = 0` 并记录有限非负时延 `latencyMs`，任务正常 `SUCCEEDED` 且不产生死信；而采样器 `recordSyntheticProbe` 自身抛错（如 `sample sink failed`）不被误判为首页失败或伪报成功，直接交由任务级隔离标记 `FAILED_ISOLATED` 并写入死信队列。

### 敏感数据
首页异常携带的上游诊断文本在捕获降级时被完全丢弃，任务返回值、审计日志、采样记录与询盘调用参数四处序列化输出中均零残留原始异常内容。

### 规格逐条对照
逐条核对 I6-01 / I6-02 与 runbook 01 首页同步/异步异常隔离、同轮双失败去重计户、累计 SLO 判健康、无效/跨租户跳过、真实 HTTP 503 保留及采样器异常任务级隔离全部要求，6 项锁定测试全绿且锁测 SHA-256 零篡改。结论 `APPROVED`。
