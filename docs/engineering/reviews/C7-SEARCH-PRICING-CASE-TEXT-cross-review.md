# 独立交叉评审报告：C7-SEARCH-PRICING-CASE-TEXT

- **评审任务 ID**：`XR-C7-SEARCH-PRICING-CASE-TEXT`
- **原任务 ID**：`C7-SEARCH-PRICING-CASE-TEXT`（锁测清单 `.eng/test-locks/C7-SEARCH-PRICING-CASE-TEXT-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅价格方案（`Pricing`）档位名称与案例展示（`CaseStudies`）摘要在买家离线搜索索引中的提取顺序、预算截断及增量构建一致性实现与锁定验收测试：
- `apps/renderer/tests/c7-search-pricing-case-text.test.ts`
- `.eng/test-locks/C7-SEARCH-PRICING-CASE-TEXT-tests.json`
- `apps/renderer/src/index.ts`（`compileStaticSiteRelease` / `compileIncrementalSiteRelease`）

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/C7-SEARCH-PRICING-CASE-TEXT-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/renderer exec vitest run tests/c7-search-pricing-case-text.test.ts` → `1 passed (1)`、`6 passed (6)`（115ms）

## 2. 六维必查项核验

### 租户隔离
离线搜索索引（`search-index.<locale>.json`）严格按当前站点及语种文档编译，仅提取该站点页面中公开的 `Pricing` 档位名称与 `CaseStudies` 标题及摘要，不跨站或跨语种混入文本。

### 权限矩阵
`noindex` 页面在 `en` 与 `zh-CN` 双语种下均被完全排除出搜索索引；仅公开可见的方案档位名称与案例标题/摘要进入索引，无关字段（`CategoryGrid.summary`、阶梯价 `quantityLabel`、样品 `description`）不越界进入。

### 幂等性
当单页档位名称或案例摘要变更时，`compileIncrementalSiteRelease` 仅重编译受影响页面，产出的双语搜索索引文件与全量构建字节级完全一致，未变更语种索引保持不变。

### 错误处理
连续空白被规范化折叠为单空格；超长文本严格遵循既有 220 个 UTF-16 码元摘要上限与 16 词关键词预算，且在补充平面字符（如 `𠮷`）边界处完整截断不产生半个代理对。

### 敏感数据
搜索文档严格排除价格事实值（如 `USD 12.45`）、成果指标数值（如 `42 percent`）、内部备注 `note`、特性列表、客户名、按钮文案及外部链接等非搜索文案字段，避免泄漏未授权或内部标记信息。

### 规格逐条对照
逐条核对 C7-10 方案档位与案例摘要展示顺序、无关字段排除、`noindex` 过滤、220 码元/16 词与 Unicode 边界截断及增量构建一致性五项要求，6 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
