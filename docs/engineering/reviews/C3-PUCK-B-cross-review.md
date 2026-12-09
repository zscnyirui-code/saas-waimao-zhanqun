# 交叉评审报告：C3-PUCK-B · 编辑器页面草稿入库与事实绑定

- 任务编号：`C3-PUCK-B`
- 交叉评审任务：`XR-C3-PUCK-B`
- 实现作者（actor）：`claude`（实现分支 `claude/project-thread-du7ewm-c`，PR `#51`，随 PR `#54` `f924d21` 合入 `main`）
- 评审作者（actor）：`gemini`（评审分支 `agent/gemini-xr-c3-puck-b-1209`）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：`apps/admin/src/server/pages.ts` 中 `loadHomeDraft`、`createHomeDraft`、`saveDraft` 全部通过 `db.asTenant({ tenantId, userId, actor: 'MEMBER' }, tx => ...)` 执行，租户号与用户号只取自服务端 `session`；所有 SQL 均参数化且 `WHERE` 子句显式限定 `tenant_id = $1`；`missingFactIssues` 强制校验所有 `{ $fact }` 引用均为本租户 `status = 'CONFIRMED'` 事实，防止跨租户或未确认事实注入。已在 PGlite（全量 72 份迁移）实测跨租户读写拦截（`c3-puck-b-pages.test.ts`、`c3-puck-b-facts.test.ts`）。
- [x] **权限矩阵**：所有页面加载与 Server Action（`saveDraftAction`、`createHomeAction`、`publishAction`）均调用 `requireSession()`；发布校验与保存草稿的依据均由服务端查库决定，客户端无法绕过切换为“演示模式”。（注：`actions.ts:145` 调用的 `requiredBlockIdsOf` 漏扫插槽子区块属于 `C3-PUCK` 第一刀缺陷，已在 `XR-C3-PUCK` F1 登记 `FIX-C3-PUCK` 统一修复，不归咎于本任务新增入库逻辑。）
- [x] **幂等性**：`saveDraft` 在同一事务中采用 `SELECT ... FOR UPDATE` 加 `draft_version !== baseVersion` 乐观并发检查，并兜底捕获 PostgreSQL 锁冲突（`55P03`）与触发器版本冲突（`23514`），并发写入后到者返回 `{ ok: false, conflict: true, currentVersion }` 且不覆盖；写入成功同步记录 `page_version` 历史版本。
- [x] **错误处理**：`fromPuckData` 校验失败、`missingFactIssues` 缺失/未确认事实、`assertFactBindingsUnchanged` 与 `assertRequiredBlocksKept` 违例均返回 `{ ok: false, issues }` 不落库；`factRefSchema` 强约束 `$fact` 为合法 UUID（`packages/core/src/fact.ts:63-72`），避免 `ANY($2::uuid[])` 触发 `22P02` 异常；`createHomeAction` 捕获唯一约束冲突 `23505` 返回友好提示。
- [x] **敏感数据**：日志、报错与测试均不泄露其他租户数据或明文凭据；`factValues` 仅返回本租户已确认事实的展示文字；测试均在进程内 PGlite 构造假数据，无真实商户数据（J2-08）。
- [x] **规格逐条对照**：对照 `docs/engineering/c3-puck-b-spec.md` §A、§B、§C 逐条核验全部落实；两份锁定测试清单（`locks-c3-puck-b-tests.json`、`locks-c3-puck-b-facts-tests.json`）SHA-256 指纹 100% 一致，28 条专项测试（20 + 8）在 PGlite 全绿。（注：如任务备注所记，本任务仅在 PGlite 验证、尚未在真实 PostgreSQL 端到端验证，且多语言首次保存的必需区块约束已按规格 §C.3 拆入 `FU-C3-PUCK-B-LOCALE`。）

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| Low | `apps/admin/src/app/editor/actions.ts:143-145` 与 `apps/admin/src/server/pages.ts:154-174` | **B-F1（观察项）**：`saveDraftAction` 在事务外调用 `loadHomeDraft` 计算 `requiredBlockIds` 后再传入 `saveDraft`；`saveDraft` 事务内已通过 `FOR UPDATE` 锁定 `old`，建议后续在 `saveDraft` 内部直接从 `old` 兜底合并计算必需区块，避免其他调用方漏传 `requiredBlockIds`。（注：同一处的 `requiredBlockIdsOf` 漏扫插槽子区块已由 `XR-C3-PUCK` F1 登记 `FIX-C3-PUCK` 追踪。） | 读代码推断 | 低级观察，不阻塞通过（可随 `FIX-C3-PUCK` 或 `FU-C3-PUCK-B-LOCALE` 顺手收敛） |
| Low | `apps/admin/src/server/pages.ts:113-132` | **B-F2（观察项）**：`createHomeDraft` 未在 `INSERT INTO page` 前显式查询 `site` 是否归属 `session.tenantId`，依赖 `(tenant_id, site_id)` 复合外键与 RLS 拦截跨租户写入（会抛出底层 PG 错误而非确定性 `AppError('not_found')`）；现有唯一入口 `createHomeAction` 已前置校验 `cur.siteId === siteId`，无实际越权风险。 | 读代码推断 | 低级观察，不阻塞通过 |

## 核验命令记录

- 测试文件指纹核验：
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c3-puck-b-tests.json` → `{"ok": true, "checked": 1, "mismatches": []}`
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c3-puck-b-facts-tests.json` → `{"ok": true, "checked": 1, "mismatches": []}`
- 单元测试与 PGlite 迁移实测：
  - `pnpm --filter @platform/admin test` → `20 passed (20)`，`485 passed (485)`（其中 `c3-puck-b-pages.test.ts` 20/20、`c3-puck-b-facts.test.ts` 8/8）
- 评审报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/C3-PUCK-B-cross-review.md`
