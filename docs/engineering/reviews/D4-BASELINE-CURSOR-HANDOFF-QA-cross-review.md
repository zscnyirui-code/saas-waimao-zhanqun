# 交叉评审报告：XR-D4-BASELINE-CURSOR-HANDOFF-QA · 商机编辑基线游标在改派、降权与切租户下的隔离验收

- 评审任务：`XR-D4-BASELINE-CURSOR-HANDOFF-QA`
- 任务编号：`D4-BASELINE-CURSOR-HANDOFF-QA`（Wave 4 Track-6 P1 QA，PR #876，合并提交 `c1c2f761`，实现分支 `agent/dot1-d4-baseline-cursor-handoff-qa`）
- 实现作者（actor）：`codex-dot1`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-d4-baseline-cursor-handoff-qa`）执行，逐行核查 PR #876（`c1c2f761`）新增的全量迁移 PGlite 验收套件并在本地实测回归：

1. `apps/admin/tests/d4-baseline-cursor-handoff-qa.test.ts`（`+147` 行，3 组真实全量迁移 PGlite 集成测试，直连 `GET /api/crm/deals/edit-baselines`）；
2. `.eng/test-locks/D4-BASELINE-CURSOR-HANDOFF-QA-tests.json`：独立测试锁清单（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：使用全量迁移 PGlite 与真实 `createEntryDb(fixture.appDriver, 'admin')`，验证同一账号切换租户并沿用上一租户游标 `after` 时仅看到当前租户自身商机，空尾页绝不串租户。
- [x] **权限矩阵**：验证销售人员在首次分页读取后被降权为 `VIEWER` 时，携带原游标续读必须返回 `403 { code: 'forbidden' }` 而非静默返回空页；恢复 `SALES` 角色后方可继续翻页。
- [x] **幂等性**：每次 `GET` 前后通过只读事务对比 `deal`、`membership`、`audit_log` 三表全量 `xmin` 行版本快照，严格证明读取接口零写入副作用。
- [x] **错误处理**：通过 `vi.stubGlobal('fetch', network)` 阻断任何外部网络调用并在 `afterAll` 断言 `network` 未被调用、`fixture.close()` 完整释放资源。
- [x] **敏感数据**：验证每次响应均带 `Cache-Control: private, no-store`，同时校验超 `Number.MAX_SAFE_INTEGER` 金额（`'9007199254740993'`）以精确字符串返回；全程使用合成 `.example.test` 数据，密钥扫描 0 命中。
- [x] **规格逐条对照**：精准覆盖 `D4-02` / `A2-02` / `A2-05`（边界行与预读行改派交接、降权拒绝、跨租户游标隔离）；锁单指纹、3/3 真实 PGlite 用例与 `@platform/admin` 类型检查全绿。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或低危缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | — | 全量迁移 PGlite + `xmin` 只读版本比对设计严谨，3 组场景无懈可击，无缺陷。 | 读代码与真实 PGlite 实测 | — |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/D4-BASELINE-CURSOR-HANDOFF-QA-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 全量迁移 PGlite 锁定测试实测：`pnpm --filter @platform/admin exec vitest run tests/d4-baseline-cursor-handoff-qa.test.ts` → `1 passed (1)`，`3 passed (3)`
- 类型检查：`pnpm --filter @platform/admin typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/D4-BASELINE-CURSOR-HANDOFF-QA-cross-review.md` → `ok: true`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `0 处疑似密钥`
