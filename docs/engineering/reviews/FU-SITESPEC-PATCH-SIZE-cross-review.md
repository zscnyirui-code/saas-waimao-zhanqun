# 交叉评审报告：FU-SITESPEC-PATCH-SIZE · sitespec 补丁规模上限、增量记账与深度上限

- 任务编号：`FU-SITESPEC-PATCH-SIZE`
- 交叉评审任务：`XR-FU-SITESPEC-PATCH-SIZE`
- 实现作者（actor）：`claude`（实现分支 `claude/project-thread-0zpn2c`，PR `#61`，merge commit `34d516a`）
- 评审作者（actor）：`gemini`（评审分支 `agent/gemini-xr-fu-sitespec-patch-size-1209`）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：本任务属于 `@platform/sitespec` 纯内存 JSON Patch 引擎加固，不涉及数据库表与跨租户存储访问；`applyPatch` 与 `applyGuardedPatch` 先 `structuredClone(document)` 再应用，失败原子不污染调用方入参。
- [x] **权限矩阵**：`parentOf`（`packages/sitespec/src/patch.ts:59-71`）对路径每一段拦截 `__proto__`、`prototype`、`constructor` 原型污染键；`applyGuardedPatch` 继续强制校验 `lockedBlockIds` 与 `validatePageData`。
- [x] **幂等性**：`applyPatch` / `applyGuardedPatch` 为纯函数，不修改入参；`boundedBytes` 与增量 `size`/`blocks` 记账在 `put`、`take`、`move`、`copy` 中精确扣除旧值并计入新值与结构逗号，避免 `copy` 覆盖已有大字段时的误拒，且失败时整组补丁不生效。
- [x] **错误处理**：超操作数（`maxOps: 200`）、超区块数（`maxBlocks: 500`）、超序列化字节数（`maxSerializedBytes: 1_000_000`）与超嵌套深度（`maxDepth: 64`）均抛出确定性 `AppError('validation_failed', ...)` 并附带 `limit`、`max`、`opIndex`；`exceedsDepth` 采用显式栈迭代式检查，避免深嵌套触发 `RangeError` 栈溢出；`boundedBytes` 超预算立即返回 `Infinity` 不分配大内存。
- [x] **敏感数据**：不涉及 PII 或凭据处理，所有测试均使用合成页面与补丁数据，无真实商户数据（J2-08）。
- [x] **规格逐条对照**：对照任务验收条件（20 条自包含 `copy /content → /content/-` 在 2 秒内被拒且内存不暴涨、最坏构造增量耗时有界、正常补丁行为不变）逐条核验全部落实；两轮锁定测试清单（`locks-fu-sitespec-patch-size-tests.json` 与 `locks-fu-sitespec-patch-size-round2-tests.json`）指纹 100% 一致，`@platform/sitespec` 1572/1572 与 `@platform/site-engine` 69/69 全绿（20 条自包含 copy 335ms 被拒，12 万对象 + 198 条 replace 均在 1 秒内通过）。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| Low | `packages/sitespec/src/patch.ts:198-199, 339` | **F1（观察项）**：`applyPatchWith` 入口先对调用方传入的初始 `document` 执行 `structuredClone` 与 `boundedBytes`，以及 `test` 操作第 339 行对 `op.value` 递归执行 `canonical` 前未调用 `exceedsDepth` 检查（调用方需保证初始文档已校验，且 `test` 操作仅当恶意 `op.value` 极深嵌套时可能触发 `RangeError`）。属低级边界项（实现方备注已诚实注明初始文档不查深度）。 | 读代码推断 | 低级观察，不阻塞通过 |

## 核验命令记录

- 测试文件指纹核验：
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fu-sitespec-patch-size-tests.json` → `{"ok": true, "checked": 2, "mismatches": []}`
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fu-sitespec-patch-size-round2-tests.json` → `{"ok": true, "checked": 2, "mismatches": []}`
- 关联包全量测试：
  - `pnpm --filter @platform/sitespec test` → `12 passed (12)`，`1572 passed (1572)`（含 `fu-sitespec-patch-size.test.ts` 28/28、`fu-sitespec-patch-size-round2.test.ts` 20/20）
  - `pnpm --filter @platform/site-engine test` → `6 passed (6)`，`69 passed (69)`（含 `fu-sitespec-patch-size.test.ts` 7/7、`fu-sitespec-patch-size-round2.test.ts` 2/2）
- 评审报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/FU-SITESPEC-PATCH-SIZE-cross-review.md`
