# 独立交叉评审报告：C7-SEARCH-EXCERPT-UNICODE

- **评审任务 ID**：`XR-C7-SEARCH-EXCERPT-UNICODE`
- **原任务 ID**：`C7-SEARCH-EXCERPT-UNICODE`（锁测清单 `.eng/test-locks/C7-SEARCH-EXCERPT-UNICODE-tests.json`）
- **实现作者**：`codex`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅离线搜索摘要 Unicode 代理对边界截断实现与锁定验收测试：
- `apps/renderer/tests/c7-search-excerpt-unicode.test.ts`
- `.eng/test-locks/C7-SEARCH-EXCERPT-UNICODE-tests.json`
- `apps/renderer/src/index.ts`（`compileStaticSiteRelease` / `compileIncrementalSiteRelease`）

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/C7-SEARCH-EXCERPT-UNICODE-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/renderer exec vitest run tests/c7-search-excerpt-unicode.test.ts` → `1 passed (1)`、`6 passed (6)`（98ms）

## 2. 六维必查项核验

### 租户隔离
离线搜索摘要按单站、单语种 `search-index.<locale>.json` 独立生成，中文与英文页面摘要互不干扰。

### 权限矩阵
显式 `noindex: true` 的页面在所有语种搜索索引中均被排除，不对外暴露不可索引页面内容。

### 幂等性
全量构建与变更页增量构建（`compileIncrementalSiteRelease`）生成的各语种搜索索引完全一致；刚好 220 个 UTF-16 单元的文本保持原样不截断。

### 错误处理
在 217 单元处可能劈开辅助平面表意文字（`𠮷`）或 Emoji（`💡`）代理对时自动回退 1 个单元后再追加 `...`，解析后的摘要长度严格 `<= 220` 且完全不含孤立代理项（`\p{Surrogate}`），避免畸形 UTF-16/JSON 输出。

### 敏感数据
仅处理公开富文本摘要截断，不涉及凭据或私有信息。

### 规格逐条对照
逐条核对 C7-10 辅助平面汉字与 Emoji 代理对边界回退、完整代理对保留、普通 ASCII 截断不变、220 单元边界、`noindex` 排除及增量构建一致性六项要求，6 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
