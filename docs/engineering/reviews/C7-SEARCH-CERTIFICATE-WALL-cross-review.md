# 独立交叉评审报告：C7-SEARCH-CERTIFICATE-WALL

- **评审任务 ID**：`XR-C7-SEARCH-CERTIFICATE-WALL`
- **原任务 ID**：`C7-SEARCH-CERTIFICATE-WALL`（锁测清单 `.eng/test-locks/C7-SEARCH-CERTIFICATE-WALL-tests.json`）
- **实现作者**：`codex`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅证书墙区块买家离线搜索索引提取与增量构建一致性实现及锁定验收测试：
- `apps/renderer/tests/c7-search-certificate-wall.test.ts`
- `.eng/test-locks/C7-SEARCH-CERTIFICATE-WALL-tests.json`
- `apps/renderer/src/index.ts`（`compileStaticSiteRelease` / `compileIncrementalSiteRelease`）

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/C7-SEARCH-CERTIFICATE-WALL-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/renderer exec vitest run tests/c7-search-certificate-wall.test.ts` → `1 passed (1)`、`9 passed (9)`（147ms）

## 2. 六维必查项核验

### 租户隔离
离线搜索索引（`search-index.<locale>.json`）严格基于当前站点 `confirmedFacts` 映射编译，仅纳入该站点关联且 `subjectType = 'CERTIFICATE'` 的已确认事实。

### 权限矩阵
严格排除 `DRAFT` 草稿、`EXPIRED` 过期证书与非 `CERTIFICATE` 类型事实；证书到达 `validUntil` 失效日后自动从全量与增量搜索索引中移除。

### 幂等性
全量构建与 `compileIncrementalSiteRelease` 增量构建产出的各语种搜索索引字节级一致；全选模式按 Fact ID 确定性排序，仅改变输入数组顺序时复用页面且索引不变。

### 错误处理
`selected` 模式严格遵循商户选中顺序而不误引入未选事实；`noindex` 页面不进入搜索索引。

### 敏感数据
搜索摘要与关键词严格过滤内部 `id`、`$fact` 引用、`attributeKey`、`wallMarker`、`showNumber` 与区块类型名，仅输出买家可见文本与本地化分隔符（英文 `, ` / 中文 `、`）。

### 规格逐条对照
逐条核对 C7-10 / C6-12 / B2-10 本地化展示顺序、全选确定性排序、到期剔除、增量复用一致及内部标记脱敏五项要求，9 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
