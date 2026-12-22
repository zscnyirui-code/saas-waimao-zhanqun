# 独立交叉评审报告：G3-INQUIRY-DIGEST-BRIDGE

- **评审任务 ID**：`XR-G3-INQUIRY-DIGEST-BRIDGE`
- **原任务 ID**：`G3-INQUIRY-DIGEST-BRIDGE`（锁测清单 `.eng/test-locks/G3-INQUIRY-DIGEST-BRIDGE-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅边缘独立站 Worker（`apps/storefront-worker`）将有效询盘与社媒归因访问实时桥接至商户周报摘要（`growthOps.buildWeeklyDigest`）的实现及锁定验收测试：
- `apps/storefront-worker/tests/g3-inquiry-digest-bridge.test.ts`
- `.eng/test-locks/G3-INQUIRY-DIGEST-BRIDGE-tests.json`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/G3-INQUIRY-DIGEST-BRIDGE-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir apps/storefront-worker exec vitest run tests/g3-inquiry-digest-bridge.test.ts` → `1 passed (1)`、`3 passed (3)`（79ms）

## 2. 六维必查项核验

### 租户隔离
两家商户（`fixture-north` 与 `fixture-south`）即使共用相同合成买家邮箱与相同提交幂等键（`fixture-first`），其独立站路由、CRM 收件箱与周报统计（`totalVisits`/`totalInquiries`/`socialAttributedVisits`/`socialAttributedInquiries`/`conversionRateBps`）均按 `tenantId` 严格隔离，互不串数。

### 权限矩阵
商户收件箱查询通过 `tenancy.switchTenantContext` 绑定所有者租户上下文；前端 `/_api/pageview` 与 `/_api/inquiry` 严格区分直访与社媒归因路径，未放宽任何后台访问权限。

### 幂等性
跨 UTC 零点重放相同幂等键（HTTP `200`, `deduplicated: true`）以及同买家在合并窗口内的补充提交均完整保留原 `sourceSocialPostId`、首日 `createdAtIso` 且不重复计入周报询盘数；第 7 个 UTC 日末（`2026-12-19T23:59:59.000Z`）仍在 7 日滚窗内，下一秒（`2026-12-20T00:00:00.000Z`）准确滚出周报而 CRM 收件箱原记录保持完整。

### 错误处理
合成巡检探针（`syntheticProbe: true`）与被判定隔离的垃圾询盘（`status: 'SPAM', quarantinedAsSpam: true`）均严格不计入周报有效询盘数与社媒转化数，避免污染转化率基点（`conversionRateBps`）。

### 敏感数据
测试全程处于本地沙箱模式且拦截外部 `fetch` 与 `modelGateway.invoke`，退信抑制名单生效确保不向外发送真实邮件（`listInboxForTenant` 为空）。

### 规格逐条对照
逐条核对 G3-02 / G4-01 / D1-05..07 多租户隔离计数、直访与社媒归因转化率计算、跨 UTC 日界重放/合并防重复计数、7 日滚窗精确边界以及探针/垃圾询盘排除全部要求，3 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
