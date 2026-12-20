# 交叉评审报告：XR-BUYER-QUOTE-CHECKOUT-PG · 买家公开报价单与分期收银台真库链（PG + Edge Worker）

- 评审任务：`XR-BUYER-QUOTE-CHECKOUT-PG`
- 任务编号：`BUYER-QUOTE-CHECKOUT-PG`（Wave 4 P0，PR #1456，合并提交 `4606db28`，实现分支 `agent/swarm-buyer-quote-checkout-pg`）
- 实现作者（actor）：`swarm`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-buyer-quote-checkout-pg`）执行，逐行核查 PR #1456（`4606db28`）新增的公共只读仓储、边缘渲染入口、后台发单与 Worker 路由，并在真实全量迁移 PGlite 上实测全部 3 份锁定测试：

1. `packages/db-repositories/src/public-quote-read.ts`（`+363` 行）：`readPublicQuoteByTokenInDb` 只读边缘仓储；
2. `apps/renderer/src/buyer-quote-live-entry.ts`（`+662` 行）与 `apps/renderer/src/buyer-site-pages.ts`：买家公开报价与分期收银台渲染入口；
3. `apps/storefront-worker/src/{api,index,server-runtime}.ts` 与 `apps/admin/src/{app/api/merchant/quotes/[quoteId]/send/route.ts,server/merchant-quotes-payments.ts,server/merchant-site-compile.ts}`：发单令牌与边缘只读查询链路；
4. `.eng/test-locks/buyer-quote-checkout-pg-tests.json`：三包联合测试锁清单（3 个文件 SHA-256 指纹全部核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`readPublicQuoteByTokenInDb` 强制校验 `db.roles.length === 1 && db.roles[0] === 'app_public'`，并在 `db.asPublic({ tenantId })` 事务内执行 `SET TRANSACTION READ ONLY` 与事务局部 `set_config('app.buyer_token', $1, true)`；当传入 `hostname` 时，通过 `public.edge_route` 强制核对 `tenant_id`、`site_id`、`site_status NOT IN ('FROZEN', 'OFFLINE')` 与 `release_id IS NOT NULL`，与 PostgreSQL `0610`/`0620` RLS 共同杜绝跨租户或冻结/下线站点越权访问。
- [x] **权限矩阵**：拒绝一切非 `app_public` 入口（返回 `403 forbidden`）；公开视图仅放行匹配口令哈希的 `SENT` / `VIEWED` / `ACCEPTED` 报价单；草稿、修订中、已过期、错误口令及跨租户访问均统一收敛为 `404 not_found`，不向匿名调用方暴露存在性预言机。
- [x] **幂等性**：数据库事务显式声明 `SET TRANSACTION READ ONLY`，零写库、零状态副作用，买家重复打开公开报价链接或刷新分期收银台完全幂等。
- [x] **错误处理**：严格失败关闭（fail-closed）。口令非字符串、长度超出 `20..256`、含空白或空字节直接返回 `404 not_found` 不触发数据库查询；`quoteRes.rows.length !== 1` 直接返回 `404 not_found`；所有底层错误统一经 `toAppError(err)` 安全映射，不透传内部 SQL 或堆栈。
- [x] **敏感数据**：仅白名单投影冻结报价快照（`sellerLegalName`、`incoterm`、`lines`、`paymentTerms`、`leadTime`、`terms` 与分期请求公开字段），并设置单字段长度上限与最多 200 行上限；严禁查询或回显买家邮箱/电话、私有 PDF `storage_key` 或明文口令；密钥扫描 0 命中。
- [x] **规格逐条对照**：完整打通 Wave 4 P0 买家公开报价单与分期收银台真库链（DB 仓储 + Admin 发单 + Renderer 渲染 + Storefront Worker 路由）；三包全部 7 条锁定 PGlite 用例与类型检查全绿。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 1 项低危观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `packages/db-repositories/src/public-quote-read.ts:315-316` | `totalAmountMinor` 在超过 `Number.MAX_SAFE_INTEGER`（约 9e15 分）时回退为 `0`；虽远超常规外贸报价金额，建议前端与渲染层始终优先消费精确字符串字段 `totalMinor`。 | 读代码核验 | 非阻塞（已同步提供 `totalMinor` 精确字符串） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/buyer-quote-checkout-pg-tests.json` → `{ "ok": true, "checked": 3, "mismatches": [] }`
- 全量迁移 PGlite 锁定测试实测：
  - `pnpm --filter @platform/db-repositories exec vitest run tests/buyer-quote-checkout-pg.test.ts` → `1 passed (1)`，`3 passed (3)`
  - `pnpm --filter @platform/admin exec vitest run tests/buyer-quote-checkout-pg.test.ts` → `1 passed (1)`，`2 passed (2)`
  - `pnpm --filter @platform/storefront-worker exec vitest run tests/buyer-quote-checkout-pg.test.ts` → `1 passed (1)`，`2 passed (2)`
- 类型检查：`pnpm --filter @platform/db-repositories typecheck`、`pnpm --filter @platform/storefront-worker typecheck`、`pnpm --filter @platform/admin typecheck` → 全部零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/BUYER-QUOTE-CHECKOUT-PG-cross-review.md` → `ok: true`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `0 处疑似密钥`
