# 交叉评审报告：B3-COMPANY-NUMERIC-PROFILE-READ · 企业五项数值只读事实接口

- 任务编号：`XR-B3-COMPANY-NUMERIC-PROFILE-READ`（评审对象：`B3-COMPANY-NUMERIC-PROFILE-READ`，主线 `apps/admin/src/app/api/company/numeric-facts/route.ts`）
- 实现作者（actor）：`gemini`（核验记录来源 `wave7-lane5/.eng/inbox/B3-COMPANY-NUMERIC-PROFILE-READ.json`；原主线实现提交 `394c9d449` / PR #255）
- 评审作者（actor）：`gemini-agy6`（`gemini:agy6`，独立隔离工作树 `wave8-lane6`）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：查询在 `db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, ...)`（`route.ts:21`）只读成员事务内执行，SQL 显式约束 `tenant_id=$1`（`route.ts:27`），跨租户不可读；响应头强制 `Cache-Control: private, no-store`（`route.ts:7`）。
- [x] **权限矩阵**：未登录返回 `401 unauthenticated`（`route.ts:18`）；事务内校验 `app_member_can($1::uuid, 'fact.manage', 'read')`（`route.ts:22`），无权或非在任 ACTIVE 成员统一返回 `403 forbidden`（`route.ts:38, 41`）。
- [x] **幂等性**：纯 HTTP `GET` 只读查询（`dynamic = 'force-dynamic'`），事务标记 `readOnly: true`，零写入副作用。
- [x] **错误处理**：异常时区分非 ACTIVE 成员错误映射为 `403 forbidden`，其余数据库/外部错误统一 fail-closed 返回 `503 external_unavailable`（`route.ts:40-43`），不泄露堆栈或内部 SQL。
- [x] **敏感数据**：仅投影 `founded_year`、`employee_count`、`factory_area_sqm`、`production_lines`、`annual_capacity` 五项 `COMPANY` 级已确认数值事实；经 `factValueSchema.safeParse` 二次校验（`route.ts:34-35`），不返回编辑者 PII、密钥或草稿内容。
- [x] **规格逐条对照**：精确过滤 `subject_type='COMPANY' AND subject_id IS NULL AND status='CONFIRMED' AND (valid_until IS NULL OR valid_until>(now() AT TIME ZONE 'UTC')::date) AND value->>'t'='number'`（`route.ts:27-30`）；缺失、未确认、过期、非公司主体或非数值字段直接省略，不伪造默认值。锁测 `.eng/test-locks/b3-company-numeric-profile-read-tests.json` SHA-256 核验 `ok: true`。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | - | 未发现高/中/低级别缺陷；已独立通过 PGlite 全迁移实跑验收。 | 读代码 + PGlite `vitest` 实跑 | - |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/b3-company-numeric-profile-read-tests.json --json` → `ok: true, checked: 1, mismatches: []`
- 独立实跑锁定单测（PGlite 全量迁移）：`./node_modules/.bin/vitest run -c /working_dir/c_5964099cbea86855/vitest.xr.config.mjs apps/admin/tests/b3-company-numeric-profile-read.test.ts` → **6/6 passed**（6563ms）
- 报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/B3-COMPANY-NUMERIC-PROFILE-READ-cross-review.md --json`
