# 独立交叉评审报告：C7-SEARCH-PRODUCT-TABLE-TEXT

- **评审任务 ID**：`XR-C7-SEARCH-PRODUCT-TABLE-TEXT`
- **原任务 ID**：`C7-SEARCH-PRODUCT-TABLE-TEXT`（锁测清单 `.eng/test-locks/C7-SEARCH-PRODUCT-TABLE-TEXT-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅嵌套容器内产品对比表（`ComparisonTable`）与数据表（`DataTable`）的表头、行标签及已解析事实单元格在买家离线搜索索引中的提取与增量构建实现及锁定验收测试：
- `apps/renderer/tests/c7-search-product-table-text.test.ts`
- `.eng/test-locks/C7-SEARCH-PRODUCT-TABLE-TEXT-tests.json`
- `apps/renderer/src/index.ts`（`compileStaticSiteRelease` / `compileIncrementalSiteRelease`）

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/C7-SEARCH-PRODUCT-TABLE-TEXT-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/renderer exec vitest run tests/c7-search-product-table-text.test.ts` → `1 passed (1)`、`6 passed (6)`（117ms）

## 2. 六维必查项核验

### 租户隔离
离线搜索索引（`search-index.<locale>.json`）严格基于当前站点 `confirmedFacts` 映射解析表格内 `$fact` 引用，仅提取当前站点与对应语种页面内的可见文本，无跨站或跨语种污染。

### 权限矩阵
`noindex` 页面在 `en` 与 `zh-CN` 双语种下均不进入搜索索引；仅对比表与数据表中已解析的买家可见表头、行特征及单元格文本入索引，无关区块（`CategoryGrid.summary`、`DownloadList` 文件大小与链接）不越界进入。

### 幂等性
更新对比表单元值或数据表单元格后，`compileIncrementalSiteRelease` 仅重编译受影响页面，产出的双语搜索索引与全量编译结果字节级一致，未变更语种文档保持原样。

### 错误处理
单元格多空格自动折叠为单空格；跨多行拼接文本严格遵守 220 个 UTF-16 码元摘要上限与 16 词关键词预算，并在补充平面字符（如 `𠮷`）前安全截断而不破坏 UTF-16 代理对。

### 敏感数据
搜索摘要与关键词严格排除区块 `id`、锚点 `anchor`、`attributeKey`、UUID、样式开关（`striped` / `highlightRecommended` / `showUnitRow`）及原始 URL，无内部标识泄漏。

### 规格逐条对照
逐条核对 C7-10 嵌套表格展示顺序提取、已确认事实解析、无关字段隔离、`noindex` 排除、Unicode 安全截断及增量构建一致性六项要求，6 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
