# 独立交叉评审报告：J4-CANARY-ERROR-RATE-BOUND

- **评审任务 ID**：`XR-J4-CANARY-ERROR-RATE-BOUND`
- **原任务 ID**：`J4-CANARY-ERROR-RATE-BOUND`（锁测清单 `.eng/test-locks/J4-CANARY-ERROR-RATE-BOUND-tests.json`）
- **实现作者**：`dot1`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-22`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅发布与环境治理服务（`packages/migration-auditor/src/env-and-release.ts`）对金丝雀发布策略 `canaryPolicy.maxErrorRateBps` 上下界（`0 <= maxErrorRateBps <= 10000`）与 `maxP95LatencyMs`（非负毫秒，不设 10000 上限）的启动守卫及运行时校验实现与锁定验收测试：
- `packages/migration-auditor/src/env-and-release.ts`
- `packages/migration-auditor/tests/j4-canary-error-rate-bound.test.ts`
- `.eng/test-locks/J4-CANARY-ERROR-RATE-BOUND-tests.json`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/J4-CANARY-ERROR-RATE-BOUND-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/migration-auditor exec vitest run tests/j4-canary-error-rate-bound.test.ts` → `1 passed (1)`、`18 passed (18)`（15ms）

## 2. 六维必查项核验

### 租户隔离
环境矩阵与金丝雀演练属于平台级发布治理操作，测试通过 `db.asPlatform` 以 `app_platform` 角色（`tenantId: null`）执行审计留痕，明确禁止触达 `asTenant`/`asPublic`/`asAuth`/`asSystem` 角色上下文，无跨租户泄露风险。

### 权限矩阵
每次合法启动与状态推进（`j4.release.canary_started`、`j4.release.canary_promoted`、`j4.release.canary_rolled_back`）均校验平台操作员 `staffId` 与 `reason` 并写入 `audit_log`；当配置边界失真时在入场即拒绝，零审计污染、零越权操作。

### 幂等性
配置超过 10000 bps（含 `10000.000000000002`、`10000.25`、`10001`、`Number.MAX_VALUE`）时，绝不截断、取整或回退默认值，且启动失败不占用 `releaseId`（修正配置后同一 `releaseId` 可正常启动）；演练中途配置失真时既不放量也不误判回滚，修复配置后沿原阶段（5% → 25% → 100%）继续且只晋级一次。

### 错误处理
严格区分启动守卫与服务层错误码：`assertBootEnvironmentFromConfig` 对超上界或负数阈值抛出 `precondition_failed`，服务层 `loadEnvironmentMatrix`/`startCanaryRelease`/`evaluateCanaryStep` 抛出 `invalid_input`；有效边界（`0`、`0.125`、`100`、`9999.875`、`10000` bps 及 `12500.5` ms）完整保留，且等于阈值不触发回滚、超过阈值精确回滚至 `stable`。

### 敏感数据
全部测试以本地合成演练（`isDrill: true`）与内存审计替身运行，不连接真实数据库、不分配线上流量，正式环境矩阵 `infra/environments/environments.json` 保持未篡改（`100 bps`、`500 ms`）。

### 规格逐条对照
逐条核对 J4 / ENV-AND-RELEASE-GUIDE §3 100 bps = 1% 语义、`0..10000` bps 边界、毫秒延迟独立校验、配置错误零状态污染与修复续跑全部要求，18 项锁定测试全绿且锁测 SHA-256 零篡改。结论 `APPROVED`。
