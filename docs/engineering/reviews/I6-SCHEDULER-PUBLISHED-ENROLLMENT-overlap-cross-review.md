# 独立交叉评审报告：I6-SCHEDULER-PUBLISHED-ENROLLMENT-overlap

- **评审任务 ID**：`XR-I6-SCHEDULER-PUBLISHED-ENROLLMENT-overlap`
- **原任务 ID**：`I6-SCHEDULER-PUBLISHED-ENROLLMENT-overlap`（锁测清单 `.eng/test-locks/I6-SCHEDULER-PUBLISHED-ENROLLMENT-overlap-tests.json`）
- **实现作者**：`dot1`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅定时调度器孤域清扫（`packages/scheduler/src/jobs.ts` 中 `DANGLING_DOMAIN_SWEEP`）在显式追踪名单（`trackTenantForScheduler`）与本地发布回执名单（`getLocalPublishedTenantIds`）发生交叠时，优先按租户实时状态清退失效/停用租户路由的实现及锁定验收测试：
- `packages/scheduler/src/jobs.ts`
- `packages/local-server/tests/i6-scheduler-published-enrollment-overlap.test.ts`
- `.eng/test-locks/I6-SCHEDULER-PUBLISHED-ENROLLMENT-overlap-tests.json`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/I6-SCHEDULER-PUBLISHED-ENROLLMENT-overlap-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/local-server exec vitest run tests/i6-scheduler-published-enrollment-overlap.test.ts` → `1 passed (1)`、`2 passed (2)`（132ms）

## 2. 六维必查项核验

### 租户隔离
`DANGLING_DOMAIN_SWEEP` 对交叠在显式名单与本地发布回执中的租户（`published.has(tenantId)`）严格跳过旧联调兜底分支，改以 `runtime.tenancy.getTenant(tenantId)?.status === 'ACTIVE'` 实时状态裁决；当租户状态变为 `SUSPENDED` 或消失（`missing`）时立即解绑其域名路由，而仅由旧调用方显式追踪且无本集群编译发布回执的对照合成站点（`legacy-fixture`）仍保持原有保护规则，互不干扰。

### 权限矩阵
测试经由 `admin.platform.local/api/rpc/site.compileAndPublish` 携带租户管理员 Bearer 会话完成发布与重建；在租户失效清退后即便后续租户状态恢复，调度器也绝不擅自调用 `edgeKv.putRoute` 回写旧路由，必须由租户重新授权发布方可恢复线上路由与探针采样。

### 幂等性
租户清退后连续运行 `SYNTHETIC_STOREFRONT_PROBE`（含失效期间与恢复但未重发期间）均稳定返回 `probedTenants: 0` 且零路由写操作；重新调用 `site.compileAndPublish` 后再次巡检立即恢复 `probedTenants: 1`，状态机切换清晰幂等。

### 错误处理
对 `missing`（`getTenant` 返回 `null`）与 `SUSPENDED` 两类非活跃状态均统一纳入清退集合，`DANGLING_DOMAIN_SWEEP` 准确在 `unboundHostnames` 中返回已解绑域名并使 `edgeKv.resolveHost` 返回 `null`，不抛出未捕获异常。

### 敏感数据
全流程在本地进程内集群（`profile: 'local'`、`builtin` edgeKv/storage、沙盒邮件）下执行，全局 `fetch` 拦截器零触发，无任何外网泄露或敏感信息落库。

### 规格逐条对照
逐条核对 C8-08 / I6 显式追踪与发布回执交叠防免退、旧调用方无回执对照兼容、租户恢复后禁止自动补路由及重新发布恢复探测全部要求，2 项参数化锁定测试全绿且锁测 SHA-256 零篡改。结论 `APPROVED`。
