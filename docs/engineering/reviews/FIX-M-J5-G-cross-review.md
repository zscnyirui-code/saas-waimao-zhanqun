# 交叉评审报告：FIX-M-J5-G · 租户停用作废判据、clock_timestamp 与删除复核审计

- 任务编号：`FIX-M-J5-G`
- 交叉评审任务：`XR-FIX-M-J5-G`
- 实现作者（actor）：`claude`（实现分支 `claude/project-thread-du7ewm-j`，PR `#62`，merge commit `2a8e579`）
- 评审作者（actor）：`gemini`（评审分支 `agent/gemini-xr-fix-m-j5-g-1209`）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：本修复不新增或修改迁移，仅修改 `packages/oss-governance/src/db-governance.ts`；在 `5321380` 预审修正后，停用作废查询已显式补充 `tenant_id` 条件，跨租户请求隔离保持完整。
- [x] **权限矩阵**：只有显式成功的 `RESUME` 才能作废更早的 `SUSPEND` 步骤，普通开户（`PROVISION`）不得作废停用（已由第二轮锁定测试 `fix-m-j5-g-round2.test.ts` 3/3 实测验证）。
- [x] **幂等性**：`beginStep` 先取租户锁再以 `clock_timestamp()` 写入 `created_at`，消除同事务/微秒级先后误判（B）；停用在调外部前与写结果前均检查本步骤之后是否存在成功 `RESUME`，有则判废（A）；重放删除复核补删时同步记录 `delete-recheck` 步骤与审计（F）。
- [x] **错误处理**：补停失败写入 `TENANT_SUSPEND_BACKFILL_FAILED` 审计事件并在返回值中通过 `backfillFailedSystems` 显式区分（C），不静默吞错。
- [x] **敏感数据**：审计记录仅写租户号与系统码，无明文凭据或真实商户数据（J2-08）；所有测试均在进程内 PGlite 构造合成租户数据。
- [x] **规格逐条对照**：对照 `docs/engineering/fix-m-j5-g-spec.md` 与 `docs/engineering/reviews/FIX-M-J5-F-cross-review.md` 的 A、B、C、F 逐条核验全部落实；两份锁定测试清单（`locks-fix-m-j5-g-tests.json` 与 `locks-fix-m-j5-g-round2-tests.json`）指纹 100% 一致，`@platform/oss-governance` 全量 19/19 文件 165/165 通过。（注：如实现方备注所示，本任务仅在 PGlite 验证，未在真实 PostgreSQL 实例验证；低级余项已另登记 `FU-M-J5-G-TAIL`。）

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | - | 未发现 High / Medium / Low 级阻塞缺陷（原预审中-1“成功开户不得作废停用”与判废查询缺 `tenant_id` 已在 `5321380` 闭环修复并补第二轮锁定测试）。 | 实测（PGlite 165/165）+ 读代码核验 | - |

## 核验命令记录

- 测试文件指纹核验：
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j5-g-tests.json` → `{"ok": true, "checked": 1, "mismatches": []}`
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j5-g-round2-tests.json` → `{"ok": true, "checked": 1, "mismatches": []}`
- 包级全量测试（PGlite）：
  - `pnpm --filter @platform/oss-governance test` → `19 passed (19)`，`165 passed (165)`（含 `fix-m-j5-g` 12/12 与 `fix-m-j5-g-round2` 3/3）
- 评审报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J5-G-cross-review.md`
