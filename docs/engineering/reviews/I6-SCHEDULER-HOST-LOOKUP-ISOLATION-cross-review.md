# 独立交叉评审报告：I6-SCHEDULER-HOST-LOOKUP-ISOLATION

- **评审任务 ID**：`XR-I6-SCHEDULER-HOST-LOOKUP-ISOLATION`
- **原任务 ID**：`I6-SCHEDULER-HOST-LOOKUP-ISOLATION`（锁测清单 `.eng/test-locks/I6-SCHEDULER-HOST-LOOKUP-ISOLATION-tests.json`）
- **实现作者**：`dot1`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅定时调度器合成探针任务（`packages/scheduler/src/jobs.ts` 中 `SYNTHETIC_STOREFRONT_PROBE`）对 `edgeKv.resolveHost` 站点指针解析异常按租户隔离、跳过归属不明站点并在巡检完毕后统一脱敏告警的实现及锁定验收测试：
- `packages/scheduler/src/jobs.ts`
- `packages/scheduler/tests/i6-scheduler-host-lookup-isolation.test.ts`
- `.eng/test-locks/I6-SCHEDULER-HOST-LOOKUP-ISOLATION-tests.json`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/I6-SCHEDULER-HOST-LOOKUP-ISOLATION-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/scheduler exec vitest run tests/i6-scheduler-host-lookup-isolation.test.ts` → `1 passed (1)`、`7 passed (7)`（41ms）

## 2. 六维必查项核验

### 租户隔离
中间租户指针解析同步抛错或异步拒绝时仅置位 `hostLookupFailed` 并 `continue`，绝不伪造该租户首页或询盘样本，且前后正常租户仍各自完整采集 `HOMEPAGE` 与 `INQUIRY_API` 两份真实样本并完成 SLO 评估；对跨租户指针（`pointer.tenantId !== tenantId`）、未发布、暂停或未知租户严格跳过，绝不发起跨租户请求。

### 权限矩阵
任务通过正式 `scheduler.runJob` 入口结合租约 `holderId` 执行，即便最后一个租户解析失败触发 `FAILED_ISOLATED`，租约仍在 `finally` 中释放，下一轮由另一工位（`worker-next`）重试时不继承旧错误或旧锁；审计链 `verifyChainIntegrity().intact` 始终为 `true`。

### 幂等性
多租户同时发生指针解析失败与单租户解析失败均收敛为同一条固定脱敏错误 `'synthetic storefront probe host lookup failed'`，结果、死信与审计日志各记一条且互为一致；所有故障租户均不写入虚假采样或健康汇总，故障恢复后下一轮重试可平滑回到 `SUCCEEDED`。

### 错误处理
`SYNTHETIC_STOREFRONT_PROBE` 区分三类异常层级：指针解析异常按租户隔离并在循环结束后统一抛出脱敏 `AppError`；首页请求异常保留既有单点降级（记录 `HOMEPAGE` 状态码 `0` 后继续询盘探测）；后续采样器自身抛错（如 `sample sink unavailable`）不被吞没或误判为指针故障，直接进入任务级 `FAILED_ISOLATED` 留痕。

### 敏感数据
适配器在同步抛错与异步拒绝中携带的租户标识、原始适配器前缀及邮箱形态字段在循环 `catch` 中被完全拦截，统一替换为固定内部告警文案，返回值、死信队列与全量审计调用记录中均零残留敏感片段。

### 规格逐条对照
逐条核对 I6-01 / I6-02 与 C7-11 站点指针解析按租户隔离、禁止未知当已探测、跨租户指针拦截、与首页异常隔离共存、采样器异常透传及跨工位重试恢复全部要求，7 项锁定测试全绿且锁测 SHA-256 零篡改。结论 `APPROVED`。
