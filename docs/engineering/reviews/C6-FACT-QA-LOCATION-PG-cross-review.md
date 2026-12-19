# 交叉评审报告：XR-C6-FACT-QA-LOCATION-PG · C6 受控发布未确认/过期事实阻断项页面、语言与文档位置精确定位

- 评审任务：`XR-C6-FACT-QA-LOCATION-PG`
- 任务编号：`C6-FACT-QA-LOCATION-PG`（Wave 4 P1，PR #1148，合并提交 `6b14357063d9254dba41e21d7b8e7d5cc12613ef`，实现分支 `agent/dot2-c6-fact-qa-location-pg`）
- 实现作者（actor）：`gemini-swarm`
- 评审作者（actor）：`gemini-agy2`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非实现工位（`gemini:agy2`，工作分支 `agent/agy2-xr-c6-fact-qa-location-pg`）执行，逐行复核 PR #1148（合并提交 `6b143570`）的全部变更，并对照 `packages/db/migrations/1013_c6_publish_fact_expiry_utc.sql` 与 `packages/core/src/fact.ts`（`scanFactRefs`）核验一致性：

1. `packages/db/migrations/1018_c6_fact_qa_location.sql`（264 行，追加迁移替换 `c6_member_publish_release(uuid, text)`）；
2. `apps/admin/src/server/release-qa-report.ts`（+2 行：仅在 `f.page_id IS NOT NULL` 时透出 `pageId`）；
3. `apps/admin/tests/c6-fact-qa-location-pg.test.ts`（341 行，独立锁定 PGlite 真库验收测试，2 组用例）与 `.eng/test-locks/c6-fact-qa-location-pg-tests.json`（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：① `1018_c6_fact_qa_location.sql` 维持 `SECURITY DEFINER`、属主 `app_platform` 与固定 `search_path = public, pg_temp`（符合 R-037），函数首部强制校验 `app_tenant_id()` 与 `app_user_id()` 非空；② `site_release`、`site_spec_version`（同时校验 `v.site_id = rel.site_id` 且 `v.status = 'APPROVED'`）、`page`（ID 匹配与 route 回退匹配均带 `p.tenant_id = v_tenant AND p.site_id = rel.site_id`）及 `fact`（`f.tenant_id = v_tenant`）全部限定本租户与同站点范围；③ 伪造他租户 `page.id` 时安全回退为 `page_id = NULL`（已在锁测用例 2 实测）；④ `readReleaseQaReport` 运行在 `db.asTenant(..., { actor: 'MEMBER', readOnly: true })` 下，跨租户读取返回 `not_found`（已在锁测用例 1 实测）。
- [x] **权限矩阵**：① 发布推进保留 `app_member_can(v_tenant, 'site.publish', 'write')` 校验，并限定 `rel.published_by IS DISTINCT FROM v_user` 且 `rel.publish_mode <> 'MANUAL'` 时拒绝（`42501`），仅推进本人发起的人工候选，未扩展任何数据库角色、函数授权或状态流转顺序；② `readReleaseQaReport` 继续以 `can({ role }, 'page.edit', 'read')` 计算 `readerRoles`，未将“读取报告”升级为“可发布”。
- [x] **幂等性**：① `c6_member_publish_release` 对 `site_release` 加 `FOR UPDATE` 行锁，仅允许 `BUILDING` 状态推进，非 `BUILDING` 直接拒绝（`55000`），避免重复推进或并发竞态；② 阻断项按 `(page_id, locale, pointer, ref)` 分组去重；同一页面不同 `pointer` 重复引用同一未确认事实时分别生成独立 `BLOCKER`；③ 逐条确认事实后重新发起发布，新候选报告精确按 `2 -> 1 -> 0` 收敛并推进 `LIVE`，历史 `FAILED` 版本的报告与阻断记录原样冻结不可变（锁测用例 1、2 实测）。
- [x] **错误处理**：默认失败关闭（fail-closed）。① 缺失会话/无发布权限抛 `42501`，`p_checker_version` 长度越界抛 `22023`，发布版本不存在抛 `P0002`，状态不符或规格未批准抛 `55000`；② 保留 UTC 日界到期判定 `f.valid_until <= app_utc_date(now())`（符合 R-001）；③ `raw_page_id` 与 `lr.ref` 均先经 UUID 正则预检再执行 `::uuid` 转换，避免畸形值触发运行期转换异常；④ 非法 `locale` 经 `app_site_locales()` 校验，不合法时安全回退 `NULL`；⑤ 只要存在 `BLOCKER`，`qa_report.status` 置 `FAILED`、`site_release.status` 置 `FAILED` 并立即返回，绝不放行 `READY`/`LIVE`。
- [x] **敏感数据**：① `apps/admin/src/server/release-qa-report.ts` 采用严格字段白名单构造 JSON（`id`、`severity`、`code`、`locale`、`pointer`、`message`，以及仅当 `f.page_id IS NOT NULL` 时合并 `pageId`），不暴露内部 `fix_url` / `fixUrl` 或未授权列；② `qa_finding.message` 仅回显 `left(lr.ref, 200)`；③ 锁测全部使用 `.example` 合成夹具（符合 J2-08），无真实商户数据及明文密钥，`secret-scan` 通过。
- [x] **规格逐条对照**：对照 C6-02（未确认/过期事实阻断）、C6-04（质检报告定位页面、语言与区块/属性路径）、R-001（UTC 到期日界）与 R-037（定义者函数属主与 `search_path`）逐条核验；覆盖多语种（`document.locales` / `locales`）、单语种（`document`）、扁平页面与顶层附加字段四类形态；`replace(replace(kv.k, '~', '~0'), '/', '~1')` 与 `packages/core/src/fact.ts:91` 的 `scanFactRefs` RFC 6901 转义规则逐字一致；锁单 `.eng/test-locks/c6-fact-qa-location-pg-tests.json` SHA-256 指纹核验通过。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 2 项低危演进观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `packages/db/migrations/1018_c6_fact_qa_location.sql:151, 158` | `doc_walk` 递归深度硬上限为 `w.depth < 64` 以防超深畸形 JSON 拖垮数据库，且在 `kv.k <> '$fact'` 处停止继续下探；正常页面文档远低于 64 层，且应用层 `scanFactRefs` 已负责畸形 `$fact` 检查，与 `1013` 的全深 `jsonb_path_query` 仅在极端构造下存在边界差异。 | 读代码核验 | 非阻塞（防 DoS 与正常路径兼容） |
| 低（观察 O-02） | `packages/db/migrations/1018_c6_fact_qa_location.sql:190-191` | `pointer` 在超过 600 字符时截断为 `left(w.ptr, 600)`；不影响阻断判定和 `fact_id` 关联，仅影响极深路径的展示文本完整性。 | 读代码核验 | 非阻塞 |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/c6-fact-qa-location-pg-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定真库集成测试（主仓实跑）：`pnpm --filter @platform/admin exec vitest run tests/c6-fact-qa-location-pg.test.ts` → `Test Files 1 passed (1)`，`Tests 2 passed (2)`
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/C6-FACT-QA-LOCATION-PG-cross-review.md` → `ok: true`
- 密钥与敏感信息扫描：`node tools/accept/secret-scan.mjs` → 通过
