# 独立交叉评审报告：I6-SCHEDULER-PUBLISHED-HOST

- **评审任务 ID**：`XR-I6-SCHEDULER-PUBLISHED-HOST`
- **原任务 ID**：`I6-SCHEDULER-PUBLISHED-HOST`（锁测清单 `.eng/test-locks/I6-SCHEDULER-PUBLISHED-HOST-tests.json`）
- **实现作者**：`dot1`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅本地集群与定时调度器（`packages/scheduler/src/jobs.ts` 中 `SYNTHETIC_STOREFRONT_PROBE` 调用 `deps.getPublishedStorefrontHost?.(tenantId)`）按最近一次成功发布的规范化实际主机执行合成巡检的实现及锁定验收测试：
- `packages/scheduler/src/jobs.ts`
- `packages/local-server/tests/i6-scheduler-published-host.test.ts`
- `.eng/test-locks/I6-SCHEDULER-PUBLISHED-HOST-tests.json`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/I6-SCHEDULER-PUBLISHED-HOST-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/local-server exec vitest run tests/i6-scheduler-published-host.test.ts` → `1 passed (1)`、`7 passed (7)`（338ms）

## 2. 六维必查项核验

### 租户隔离
多商户使用非默认平台子域发布（含大写与尾点规范化）时，巡检精准定位各自规范化后的实际发布主机；当某租户最新路由消失（`missing`）或被改派至另一租户（`reassigned`）时，严格跳过该租户，既不回退已过时的默认子域别名，也不串租户或影响其余正常商户巡检。

### 权限矩阵
商户编译发布由租户管理员会话经 `admin.platform.local/api/rpc/site.compileAndPublish` 执行，全量巡检由 `PLATFORM_ADMIN` 会话携带工单号 `x-ops-ticket-id` 与理由 `x-ops-reason` 经 `ops.runSchedulerSweep` 触发，边界清晰。

### 幂等性
即使租户旧默认主机仍可访问，连续切换多个新域名（`daisy-co` → `daisy-shop` → `daisy-works`）后每轮仍仅探测最近一次成功发布的主机一次，绝不重复采样；未发布租户零采样；直接通过 `publishStaticRelease` 发布默认平台子域的旧调用者在本地集群与独立调度器下均无需额外配置即可继续正常探测。

### 错误处理
新域名上传进行中（并发触发 `sweep`）以及上传中断返回 `503` 后，均保持沿用上一次已成功发布的主机回执（`poppy-lights`），直至新域名重试发布成功才原子切换至新主机（`poppy-shop`），杜绝半发布态污染巡检目标。

### 敏感数据
巡检全链路在内存集群内执行，全局 `fetch` 拦截零外呼、沙盒邮件适配器零发送，合成询盘统一标记 `syntheticProbe: true` 且不泄露任何敏感字段。

### 规格逐条对照
逐条核对 I6-02 / runbook 01 规范化非默认主机巡检、单次最新回执防重、上传中与失败保持旧回执、最新路由缺失或改派禁止回退默认别名、未发布跳过及旧默认子域调用方兼容全部要求，7 项锁定测试全绿且锁测 SHA-256 零篡改。结论 `APPROVED`。
