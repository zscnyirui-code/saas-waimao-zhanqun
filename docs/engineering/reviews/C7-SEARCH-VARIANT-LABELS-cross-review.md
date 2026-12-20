# 独立交叉评审报告：C7-SEARCH-VARIANT-LABELS

- **评审任务 ID**：`XR-C7-SEARCH-VARIANT-LABELS`
- **原任务 ID**：`C7-SEARCH-VARIANT-LABELS`（锁测清单 `.eng/test-locks/C7-SEARCH-VARIANT-LABELS-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅嵌套变体选择器（`VariantSelector`）标题、属性图例与选项标签（含已确认事实解析）在买家离线搜索索引中的提取顺序、预算截断及增量构建一致性实现与锁定验收测试：
- `apps/renderer/tests/c7-search-variant-labels.test.ts`
- `.eng/test-locks/C7-SEARCH-VARIANT-LABELS-tests.json`
- `apps/renderer/src/index.ts`（`compileStaticSiteRelease` / `compileIncrementalSiteRelease`）

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/C7-SEARCH-VARIANT-LABELS-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/renderer exec vitest run tests/c7-search-variant-labels.test.ts` → `1 passed (1)`、`8 passed (8)`（244ms）

## 2. 六维必查项核验

### 租户隔离
离线搜索索引（`search-index.<locale>.json`）严格基于当前站点 `confirmedFacts` 映射解析变体标签中的 `$fact` 引用（列表与带单位数值事实），未引用事实不会混入索引，亦无跨站或跨语种泄漏。

### 权限矩阵
`noindex` 页面在 `en` 与 `zh-CN` 双语种下即使包含可见变体选项也完全不进入索引；空选项列表仅提取可见属性图例，不凭空构造标题或引入配置项；无关下载元信息（文件大小、链接）不进入索引。

### 幂等性
当被引用的功率数值事实从 `28 W` 变更为 `42 W` 时，`compileIncrementalSiteRelease` 仅重编译受影响页面，产出文件集合与全量构建字节级一致，且除对应页面与英文索引外其余产物保持不变。

### 错误处理
多空格标签自动规范化折叠，HTML 渲染文案与本地化分隔符（英文 `, ` / 中文 `、`）保持不变；超长选项列表严格遵循 220 UTF-16 码元摘要与 16 词关键词上限，并在补充平面字符（`𠮷`）边界安全截断无孤立代理项。

### 敏感数据
搜索摘要与关键词严格过滤 `code`、`skuRef`、`$fact`、UUID、`VariantSelector`、`showInquiryAction`、`striped`、区块 `id`、锚点及外部 URL，仅保留买家可见文案。

### 规格逐条对照
逐条核对 C7-10 本地化展示顺序、事实解析、无选项图例处理、`noindex` 排除、Unicode 安全截断及全量/增量字节级一致六项要求，8 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
