# 独立交叉评审报告：B7-DNT-LOOKUP

- **评审任务 ID**：`XR-B7-DNT-LOOKUP`
- **原任务 ID**：`B7-DNT-LOOKUP`（锁测清单 `.eng/test-locks/B7-DNT-LOOKUP-tests.json`）
- **实现作者**：`codex`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅术语表禁译原词批量查询仓储实现与锁定验收测试：
- `packages/db-repositories/tests/b7-dnt-lookup.test.ts`
- `.eng/test-locks/B7-DNT-LOOKUP-tests.json`
- `@platform/db-repositories/do-not-translate-repo`（`lookupDoNotTranslateTerms`）

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/B7-DNT-LOOKUP-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/b7-dnt-lookup.test.ts` → `1 passed (1)`、`3 passed (3)`（5.35s）

## 2. 六维必查项核验

### 租户隔离
`lookupDoNotTranslateTerms` 在真实迁移 `0100-0360` 的 `glossary_term` 表上严格按租户隔离查询；租户 A 查询不会命中租户 B 的 `Tenant-B-only`，且跨租户成员（`ownerB`）查询租户 A 时即使候选列表为空也会被拒绝。

### 权限矩阵
`EDITOR` 与只读角色 `VIEWER` 可查询；停用成员（`SUSPENDED`）、无术语读权限角色（`FINANCE`）与跨租户成员均在空候选及非空候选路径下先校验权限并抛错拒绝。

### 幂等性
查询为纯只读操作，严格区分大小写（`lumen-x` 不匹配 `Lumen-X`）、尾随空格与源/目标语言对，结果按输入顺序去重输出（`['A-03', 'Lumen-X']`）。

### 错误处理
严格限制单次最多 256 个候选词（257 个抛错拒绝），并拒绝无效语言码（`xx`/`xy`）与相同源目标语言（`en -> en`）。

### 敏感数据
仅返回命中的公开禁译原词字符串数组，不回显其他租户术语或成员信息。

### 规格逐条对照
逐条核对 B7-02 明确 `do_not_translate = true` 标志过滤、大小写/语言对/租户精确隔离、空候选前置权限校验与 256 上限四项核心要求，3 项锁定集成测试全部通过且锁测零篡改。结论 `APPROVED`。
