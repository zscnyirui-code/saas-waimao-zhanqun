# 独立交叉评审报告：B7-GLOSSARY-TARGET-LOCALE-CASE

- **评审任务 ID**：`XR-B7-GLOSSARY-TARGET-LOCALE-CASE`
- **原任务 ID**：`B7-GLOSSARY-TARGET-LOCALE-CASE`（锁测清单 `.eng/test-locks/B7-GLOSSARY-TARGET-LOCALE-CASE-tests.json`）
- **实现作者**：`codex`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅目标语言标签大小写无关术语锁匹配实现与锁定验收测试：
- `packages/catalog-facts/tests/b7-glossary-target-locale-case.test.ts`
- `.eng/test-locks/B7-GLOSSARY-TARGET-LOCALE-CASE-tests.json`
- `packages/catalog-facts/src/index.ts`（`applyGlossaryLocks`）

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/B7-GLOSSARY-TARGET-LOCALE-CASE-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/catalog-facts exec vitest run tests/b7-glossary-target-locale-case.test.ts` → `1 passed (1)`、`7 passed (7)`（598ms）

## 2. 六维必查项核验

### 租户隔离
`applyGlossaryLocks('shop-a', locale, text)` 严格限定在当前 `tenantId` 的术语表内查找，不跨租户共享术语定义。

### 权限矩阵
纯领域文本保护与单次重写校验服务，仅在已鉴权的服务调用方内部使用。

### 幂等性
`zh-TW` / `zh-tw` / `ZH-TW` 三种大小写变体均一致命中完整标签译名 `'臺灣漆'` 而非通用 `'zh'`；`en-GB` / `EN-GB` 一致回退基础语言 `'en'`（`'coating'`）且不触发多余重写；未配置语言 `fr-CA` 保持原词不借用他语译名。

### 错误处理
缺失或被模型改写偏离标准译名/禁译原词时，`restoreWithOneRewrite` 精确触发一次重写并返回 `{ status: 'ok', missingTerms: [], rewritten: true }`。

### 敏感数据
仅处理术语词条与语言标签，不涉及任何凭据或个人隐私信息。

### 规格逐条对照
逐条核对 B7-03 完整标签大小写归一化优先匹配、基础语言回退、未配置语言不串语及禁译词跨标签保真四项核心要求，7 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
