# 交叉评审报告：XR-D4-HISTORY-SPAM-REFILL-QA · 联系人历史询盘标垃圾后按权限范围补位与锚点退役验收

- 评审任务：`XR-D4-HISTORY-SPAM-REFILL-QA`
- 任务编号：`D4-HISTORY-SPAM-REFILL-QA`（Wave 4 Track-6 P1 QA，PR #883，合并提交 `72ec3104`，实现分支 `agent/dot1-d4-history-spam-refill-qa`）
- 实现作者（actor）：`codex-dot1`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-d4-history-spam-refill-qa`）执行，逐行核查 PR #883（`72ec3104`）新增的全量迁移 PGlite 验收用例并在本地实测回归：

1. `packages/db-repositories/tests/d4-history-spam-refill-qa.test.ts`（`+101` 行）：基于全量迁移 PGlite 验证 `listContactInquiryHistoryInDb` 在 `sales_sees_own_inquiries_only = true` 下的垃圾标定补位与锚点退役行为；
2. `.eng/test-locks/D4-HISTORY-SPAM-REFILL-QA-tests.json`：独立测试锁清单（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：在全量迁移隔离 PGlite 实例中通过 `createEntryDb(fixture.appDriver, 'admin')` 执行 `listContactInquiryHistoryInDb`，全程受 `inquiry`/`contact`/`membership` RLS 与 `tenant_id` 绑定约束。
- [x] **权限矩阵**：同时验证 `SALES`（仅本人分配询盘范围，从 1..20 补位至含 21）与 `VIEWER`（全队可见范围，从 0..19 补位至含 20）两种权限视图；任意被标为 `SPAM` 的条目作为锚点查询均返回 `[]`。
- [x] **幂等性**：在初始读、单条标垃圾后读、锚点标垃圾后读三个阶段均通过 `xmin` 行版本快照比对 `inquiry` / `contact` / `audit_log` 全表，严格验证查询函数零写库副作用。
- [x] **错误处理**：`try / finally` 确保 `fixture.close()` 始终释放 PGlite 实例；锚点失效后安全返回空数组 `[]` 不抛未捕获异常。
- [x] **敏感数据**：严格 `toStrictEqual` 断言返回仅含 4 个摘要字段（`id`、`status`、`channel`、`receivedAtIso`），不回传询盘正文或买家邮箱；测试全程使用 `.example.test` 合成数据，密钥扫描 0 命中。
- [x] **规格逐条对照**：精准覆盖 `D4-03` / `D2-03` / `D2-08`（联系人最近 20 条可见询盘窗口补位与锚点退役防回流）；锁单指纹、真实 PGlite 用例与 `@platform/db-repositories` 类型检查全绿。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或低危缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | — | 覆盖双向权限范围补位、锚点退役防回流与 `xmin` 零写证明，断言精准，无缺陷。 | 读代码与真实 PGlite 实测 | — |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/D4-HISTORY-SPAM-REFILL-QA-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 全量迁移 PGlite 锁定测试实测：`pnpm --filter @platform/db-repositories exec vitest run tests/d4-history-spam-refill-qa.test.ts` → `1 passed (1)`，`1 passed (1)`
- 类型检查：`pnpm --filter @platform/db-repositories typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/D4-HISTORY-SPAM-REFILL-QA-cross-review.md` → `ok: true`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `0 处疑似密钥`
