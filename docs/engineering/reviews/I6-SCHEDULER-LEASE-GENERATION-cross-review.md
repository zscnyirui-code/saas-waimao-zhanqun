# 独立交叉评审报告：I6-SCHEDULER-LEASE-GENERATION

- **评审任务 ID**：`XR-I6-SCHEDULER-LEASE-GENERATION`
- **原任务 ID**：`I6-SCHEDULER-LEASE-GENERATION`（锁测清单 `.eng/test-locks/I6-SCHEDULER-LEASE-GENERATION-tests.json`）
- **实现作者**：`dot1`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅定时调度器（`packages/scheduler/src/index.ts`）中 `acquireJobLease`、`releaseJobLease` 与 `runJob` `finally` 代际租约对象引用比对释放机制及锁定验收测试：
- `packages/scheduler/src/index.ts`
- `packages/scheduler/tests/i6-scheduler-lease-generation.test.ts`
- `.eng/test-locks/I6-SCHEDULER-LEASE-GENERATION-tests.json`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/I6-SCHEDULER-LEASE-GENERATION-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/scheduler exec vitest run tests/i6-scheduler-lease-generation.test.ts` → `1 passed (1)`、`14 passed (14)`（26ms）

## 2. 六维必查项核验

### 租户隔离
租约映射 `leases` 按 `ScheduledJobKey` 独立分键管理，单个任务（如 `SYNTHETIC_STOREFRONT_PROBE`）续租或持锁期间不阻塞其他任务键（如 `CERT_EXPIRY_SWEEP`）的正常获取与调度，保障不同巡检赛道并发互不干扰。

### 权限矩阵
`normalizeHolderId` 对 `holderId` 执行 `trim()` 归一化并拒绝空串；`releaseJobLease` 严格校验 `existing.holderId === normalizedHolder`，非持有者（`worker-b`）调用无法提前释放 `worker-a` 持有的未过期租约，且不同持有者接任后可正常续租并主动提前释放。

### 幂等性
每次调用 `acquireJobLease`（含到期续租与显式释放后同一毫秒重取）均构造全新 `JobLease` 对象引用写入 `leases`；`runJob` 的 `finally` 块通过严格引用相等 `leases.get(jobKey) === runLease` 判断代际归属，确保迟到的旧执行无论以 `SUCCEEDED` 还是 `FAILED_ISOLATED` 结束，都绝不会误删同名或异名新一代租约，无接任时则自动释放不泄漏锁。

### 错误处理
旧执行在异步钩子抛错进入 `FAILED_ISOLATED` 路径时同样受 `finally` 代际比对保护：正确写入 `scheduler.job_failed_isolated` 审计与死信计数，同时保留新一代执行对竞争工位的 `SKIPPED_LOCKED` 互斥屏障，直至新租约到期或新一轮执行收尾后才开放接管。

### 敏感数据
调度租约状态仅驻留内存 `Map`（含 `holderId` 与到期毫秒戳），审计日志仅记录任务键、持有者 ID 与执行摘要/脱敏错误，不涉及任何租户敏感信息或密钥凭据。

### 规格逐条对照
逐条核对 PKG-19 租约代际隔离契约：覆盖到期同名重取、同名并发重叠、同毫秒释放重取、无接任自动释放、手工续租防非持有者释放及异名接任续租释放 6 类共 14 项锁定测试全部通过，锁测 SHA-256 零篡改。结论 `APPROVED`。
