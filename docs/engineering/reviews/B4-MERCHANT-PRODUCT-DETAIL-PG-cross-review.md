# 交叉评审报告：B4-MERCHANT-PRODUCT-DETAIL-PG · 商户按编号读取本租户单件商品主数据

- 任务编号：`XR-B4-MERCHANT-PRODUCT-DETAIL-PG`（评审对象：`B4-MERCHANT-PRODUCT-DETAIL-PG`，提交 `5de4fc60f` / PR #413）
- 实现作者（actor）：`codex-dot2`（`codex:dot2`，来源 `.eng/inbox/B4-MERCHANT-PRODUCT-DETAIL-PG.json`）
- 评审作者（actor）：`gemini-agy6`（`gemini:agy6`，独立隔离工作树 `wave8-lane6`）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：`readMerchantProductDetail`（`packages/db-repositories/src/merchant-product-detail.ts:9-37`）在 `db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, ...)` 只读成员事务内执行，SQL 绑定 `t.id = $1` 与 `p.tenant_id = t.id AND p.id = $2`（第 20-21 行）；跨租户商品与不存在商品均返回一致 `not_found`（第 27 行）。
- [x] **权限矩阵**：同一快照内同时核验 `t.status IN ('ONBOARDING', 'ACTIVE')` 与 `app_member_can(t.id, 'product.manage', 'read')`（第 21-22 行）；无权或非 ACTIVE 成员抛 `AppError('forbidden')`（第 26、33 行）。
- [x] **幂等性**：纯只读 `readOnly: true` 单 SQL 查询，零写入副作用。
- [x] **错误处理**：入参 `tenantId`、`userId`、`productId` 均经 `assertUuidInput` 校验（第 10-12 行）；非 ACTIVE 成员错误显式映射为 `AppError('forbidden')`，其余错误继续上抛不静默吞错。
- [x] **敏感数据**：仅投影七项商品主数据字段（`id`、`categoryId`、`sku`、`modelNo`、`nameZh`、`slug`、`status`），不含价格、事实、媒体、变体、文案或任何 PII。
- [x] **规格逐条对照**：精确满足 B4-02 只读主数据规格，保留空值并按存储状态区分草稿/上架/下架，不决定买家可见性。锁测 `.eng/test-locks/b4-merchant-product-detail-tests.json` SHA-256 核验 `ok: true`。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | - | 未发现高/中/低级别缺陷；已独立通过 PGlite 全量迁移实跑验收。 | 读代码 + PGlite `vitest` 实跑 | - |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/b4-merchant-product-detail-tests.json --json` → `ok: true, checked: 1, mismatches: []`
- 独立实跑锁定单测（PGlite 全量迁移）：`./node_modules/.bin/vitest run -c /working_dir/c_5964099cbea86855/vitest.xr.config.mjs packages/db-repositories/tests/b4-merchant-product-detail.test.ts` → **5/5 passed**（4225ms）
- 报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/B4-MERCHANT-PRODUCT-DETAIL-PG-cross-review.md --json`
