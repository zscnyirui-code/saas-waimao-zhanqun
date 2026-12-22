# 独立交叉评审报告：I6-SCHEDULER-FAILURE-ISOLATION

- **评审任务 ID**：`XR-I6-SCHEDULER-FAILURE-ISOLATION`
- **原任务 ID**：`I6-SCHEDULER-FAILURE-ISOLATION`（锁测清单 `.eng/test-locks/I6-SCHEDULER-FAILURE-ISOLATION-tests.json`）
- **实现作者**：`dot1`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅定时调度器（`packages/scheduler/src/index.ts`）中 `describeJobFailure` 与 `runJob` / `runAllDueJobs` 的单任务异常故障隔离、不可读异常安全格式化及重试恢复实现与锁定验收测试：
- `packages/scheduler/src/index.ts`
- `packages/scheduler/tests/i6-scheduler-failure-isolation.test.ts`
- `.eng/test-locks/I6-SCHEDULER-FAILURE-ISOLATION-tests.json`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/I6-SCHEDULER-FAILURE-ISOLATION-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/scheduler exec vitest run tests/i6-scheduler-failure-isolation.test.ts` → `1 passed (1)`、`17 passed (17)`（90ms）

## 2. 六维必查项核验

### 租户隔离
整轮调度在离线夹具（全局 `fetch` 拦截零外呼）下依次执行全部 8 项 `SCHEDULED_JOB_KEYS` 定时任务；无论首项同步抛出或中间项 `SYNTHETIC_STOREFRONT_PROBE` 异步拒绝，均仅将故障任务标记为 `FAILED_ISOLATED` 且 `summary` 为空对象，其余任务照常完成 `SUCCEEDED`，不阻断整轮也不跨任务传染。

### 权限矩阵
调度器基于独立 `holderId` 获取并释放代际租约（`worker-a` 失败退出后 `finally` 精确比对 `leases.get(jobKey) === runLease` 释放锁，`worker-b` 可立即无阻塞接管重试）；审计台账记录 `scheduler.job_failed_isolated` 后哈希链完整性（`verifyChainIntegrity().intact`）保持 `true`。

### 幂等性
同一轮内同时出现多类不可读异常（无原型对象与 `message` getter 抛错）时，各自独立留痕且统一回退至固定安全摘要 `'Scheduled job failed'`；失败结果、死信队列（`listDeadLetters()`）与审计元数据三处诊断完全一致，后续重试恢复 `SUCCEEDED` 时不篡改既有死信记录。

### 错误处理
`describeJobFailure` 仅对非对象/非函数原始值（字符串、数字 `0`、布尔 `false`、`null`、`undefined`）及原生 `Error` 的自有字符串 `message` 属性描述（`Object.getOwnPropertyDescriptor`）读取并最小化；对无原型对象、`message` getter 抛错、`message` 为对象、自定义 `toString` 抛错或返回内部资料的五类不透明异常绝不触发二次求值或字符串化，直接安全回退固定摘要。

### 敏感数据
五类不透明异常中携带的测试诊断标记（含邮箱形态字段）在返回值、死信记录与审计日志三处序列化输出中均零残留，既不复制任意对象内容，也不泄露二次异常详情。

### 规格逐条对照
逐条核对 PKG-19 / I6-01 单任务故障隔离、不透明异常安全格式化、常规错误与安全原始值向后兼容、审计链完整性及跨工位重试恢复全部要求，17 项锁定测试全绿且锁测 SHA-256 零篡改。结论 `APPROVED`。
