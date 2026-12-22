# 交叉评审报告：B4-MERCHANT-PRODUCT-COPY-READ-PG · 商户精确读取单件商品已存英简繁文案

- 任务编号：`XR-B4-MERCHANT-PRODUCT-COPY-READ-PG`（评审对象：`B4-MERCHANT-PRODUCT-COPY-READ-PG`，提交 `8e8b53af0` / PR #418）
- 实现作者（actor）：`codex-dot2`（`codex:dot2`，来源 `.eng/inbox/B4-MERCHANT-PRODUCT-COPY-READ-PG.json`）
- 评审作者（actor）：`gemini-agy6`（`gemini:agy6`，独立隔离工作树 `wave8-lane6`）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：`readMerchantProductCopy`（`packages/db-repositories/src/merchant-product-copy.ts:16-56`）强制在 `db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, ...)` 内执行；SQL 同时绑定 `t.id = $1`、`p.tenant_id = t.id AND p.id = $2` 与 `c.tenant_id = p.tenant_id`（第 32-35 行），跨租户商品与不存在商品返回一致的 `not_found`。
- [x] **权限矩阵**：同一事务快照内校验 `t.status IN ('ONBOARDING', 'ACTIVE')` 与 `app_member_can(t.id, 'product.manage', 'read')`（第 35-36 行）；无权成员或非 ACTIVE 成员统一抛 `AppError('forbidden')`（第 40、52 行）。
- [x] **幂等性**：纯只读 `readOnly: true` 事务，单条参数化 SQL 查询完成鉴权与取数，无写入或状态变更。
- [x] **错误处理**：入参经 `assertUuidInput` 与 `OPEN_SITE_LOCALES` 白名单校验（第 22-25 行）；`sellingPoints` / `applications` 校验为一维字符串数组，异常格式抛 `AppError('internal')`（第 45-47 行），fail-closed 不吞错。
- [x] **敏感数据**：仅投影 `locale`、`title`、`description`、`sellingPoints`、`applications` 五项公开文案字段，不返回编辑者身份/PII 或凭据。
- [x] **规格逐条对照**：精确区分 `en` / `zh-CN` / `zh-TW`，不做语言回退；商品存在但缺该语言文案时返回 `null`（第 42 行）。锁测 `.eng/test-locks/b4-merchant-product-copy-tests.json` SHA-256 核验 `ok: true`。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | - | 未发现高/中/低级别缺陷；已独立通过 PGlite 全量迁移实跑验收。 | 读代码 + PGlite `vitest` 实跑 | - |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/b4-merchant-product-copy-tests.json --json` → `ok: true, checked: 1, mismatches: []`
- 独立实跑锁定单测（PGlite 全量迁移）：`./node_modules/.bin/vitest run -c /working_dir/c_5964099cbea86855/vitest.xr.config.mjs packages/db-repositories/tests/b4-merchant-product-copy.test.ts` → **5/5 passed**（4374ms）
- 报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/B4-MERCHANT-PRODUCT-COPY-READ-PG-cross-review.md --json`
