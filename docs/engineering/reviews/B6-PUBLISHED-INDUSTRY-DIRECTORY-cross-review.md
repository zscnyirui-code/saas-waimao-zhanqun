# 交叉评审报告：B6-PUBLISHED-INDUSTRY-DIRECTORY · 商户只读已发布行业目录（含租户状态核验）

- 任务编号：`XR-B6-PUBLISHED-INDUSTRY-DIRECTORY`（评审对象：`B6-PUBLISHED-INDUSTRY-DIRECTORY`，提交 `164bead66` / `b4294d50c` PR #315）
- 实现作者（actor）：`codex-dot4`（`codex:dot4`，来源 `.eng/inbox/B6-PUBLISHED-INDUSTRY-DIRECTORY.json`）
- 评审作者（actor）：`gemini-agy6`（`gemini:agy6`，独立隔离工作树 `wave8-lane6`）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：`GET /api/merchant/industry-packs`（`apps/admin/src/app/api/merchant/industry-packs/route.ts:26-63`）在 `db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, ...)` 只读成员事务起始调用 `readMemberTenantState(tx)`（第 35 行），核对当前成员及当前租户状态（仅 `ACTIVE` / `ONBOARDING` 放行，暂停/关闭租户拒绝）；响应头强制 `Cache-Control: private, no-store`（第 9 行）。
- [x] **权限矩阵**：未登录返回 `401 unauthenticated`（第 29 行）；SQL 显式校验 `app_member_can($1::uuid, 'fact.manage', 'read')`（第 49 行）；无权、非 ACTIVE 成员或停用租户统一返回 `403 forbidden`（第 54、59-60 行）。
- [x] **幂等性**：纯 HTTP `GET` 只读分页接口（`dynamic = 'force-dynamic'`），游标按 `p.code COLLATE "C"` 稳定排序（第 39、43、45 行），`limit + 1` 取数判定 `nextCursor`（第 50、55-56 行）。
- [x] **错误处理**：`pagination`（第 15-22 行）严格拒绝未知查询参数、重复参数、非法 `limit`（仅 `1..100`）与非法 `after`（`^[a-z][a-z0-9_]{1,39}$`），返回 `400 invalid_input`；数据库异常统一 fail-closed 返回 `503 external_unavailable`（第 61 行）。
- [x] **敏感数据**：仅投影 `code` 与 `names`（`en` / `zh-CN`）两项已发布行业目录基础字段，不返回租户固定版本详情、编辑元数据、PII 或内部错误原因。
- [x] **规格逐条对照**：仅列出 `p.enabled` 且存在 `pack_version.status = 'PUBLISHED'` 的行业包（第 43-44 行）；开通中但未选行业包的租户仍可浏览可选目录，暂停/关闭租户被拒绝。锁测 `.eng/test-locks/b6-published-industry-directory-tests.json` SHA-256 核验 `ok: true`。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | - | 未发现高/中/低级别缺陷；已独立通过 PGlite 全量 15 项用例实跑验收。 | 读代码 + PGlite `vitest` 实跑 | - |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/b6-published-industry-directory-tests.json --json` → `ok: true, checked: 1, mismatches: []`
- 独立实跑锁定单测（PGlite 全量迁移）：`./node_modules/.bin/vitest run -c /working_dir/c_5964099cbea86855/vitest.xr.config.mjs apps/admin/tests/b6-published-industry-directory.test.ts` → **15/15 passed**（1571ms）
- 报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/B6-PUBLISHED-INDUSTRY-DIRECTORY-cross-review.md --json`
