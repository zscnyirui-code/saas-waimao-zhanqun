# 独立交叉评审报告：I6-SCHEDULER-PUBLISHED-ENROLLMENT

- **评审任务 ID**：`XR-I6-SCHEDULER-PUBLISHED-ENROLLMENT`
- **原任务 ID**：`I6-SCHEDULER-PUBLISHED-ENROLLMENT`（锁测清单 `.eng/test-locks/I6-SCHEDULER-PUBLISHED-ENROLLMENT-tests.json`）
- **实现作者**：`dot1`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅本地集群（`packages/local-server`）与调度器（`packages/scheduler/src/jobs.ts`）在本地档位下将成功发布站点自动纳入孤域清扫活跃保护与合成巡检名单、并在异常/停用/非本地档位下严格收敛边界的实现及锁定验收测试：
- `packages/scheduler/src/jobs.ts`
- `packages/local-server/tests/i6-scheduler-published-enrollment.test.ts`
- `.eng/test-locks/I6-SCHEDULER-PUBLISHED-ENROLLMENT-tests.json`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/I6-SCHEDULER-PUBLISHED-ENROLLMENT-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/local-server exec vitest run tests/i6-scheduler-published-enrollment.test.ts` → `1 passed (1)`、`10 passed (10)`（264ms）

## 2. 六维必查项核验

### 租户隔离
仅在本地内置集群档位自动合并已发布回执租户到 `DANGLING_DOMAIN_SWEEP` 与 `SYNTHETIC_STOREFRONT_PROBE`，其余 6 项业务作业仍严格只处理显式 `trackTenantForScheduler` 名单；已发布主机路由消失或归属变更至其他租户时绝不越租户采样、不自行补路由、不回退旧别名；无对应活跃租户的孤域（`orphan`）以及已停用（`SUSPENDED`）或消失租户的旧路由均被 `DANGLING_DOMAIN_SWEEP` 准确清退。

### 权限矩阵
`ops.runSchedulerSweep` 入口严格校验鉴权与工单审计头：无会话返回 `401`、角色不符（`SUPPORT`）返回 `403`、缺少 `x-ops-ticket-id` 或 `x-ops-reason` 返回 `400`，拒绝请求时零触发调度执行、零采样、零改写路由。

### 幂等性
重复发布同一站点（含大写域名与末尾点号规范化）或与显式追踪名单交叠时，自动去重且按最近一次成功发布回执巡检一次（`checkedTenants` 与采样次数精确不重复）；在 `injected`、`nonlocal`（`staging`）与 `live` 三类非默认本地运行时不自动扩大巡检名单，原有显式手动追踪路径保持兼容。

### 错误处理
首发上传中断返回 `503` 时绝不纳入巡检（`checkedTenants: 0`）；重试发布成功后立即入列；再次发布中断返回 `503` 时保留并继续指向上一次已成功发布的线上站点，不破坏既有健康巡检。

### 敏感数据
合成巡检全流程在进程内完成（拦截全局 `fetch` 零外呼、零发邮件、零写入路由），且合成探针询盘标记 `syntheticProbe: true` 不污染商户 `inquiries.list` 真实收件箱。

### 规格逐条对照
逐条核对 I6-02 / I6-11、runbook 01 §2.3 与 C8-08 自动入列去重、孤域清扫优先、发布失败回滚隔离、停用/消失租户清退、跨租户路由防护、OPS 鉴权工单闸门及非本地档位零扩面全部要求，10 项锁定测试全绿且锁测 SHA-256 零篡改。结论 `APPROVED`。
