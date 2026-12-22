# 交叉评审报告：E1-PREFILL-CURRENCY · 目录报价预填可核对来源币种兼容契约

- 任务编号：`XR-E1-PREFILL-CURRENCY`（评审对象：`E1-PREFILL-CURRENCY`，提交 `43fb96652`）
- 实现作者（actor）：`gemini`（来源 `.eng/inbox/E1-PREFILL-CURRENCY.json`）
- 评审作者（actor）：`gemini-agy6`（`gemini:agy6`，独立隔离工作树 `wave8-lane6`）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：`prefillQuoteWithSourceCurrency`（`packages/catalog-facts/src/brand-profile-impl.ts:452-507`）强制校验非空 `tenantId` 并经 `getOrCreateStudioTenant(ctx, tenantId)` 与 `requireTenantProduct(ctx, tenantId, item.productId)` 解析商品，杜绝跨租户报价预填读取；跨租户拒绝行为由锁测验证。
- [x] **权限矩阵**：本方法为纯只读预填快照计算，不触发写操作；返回 `requiresHumanApproval: true`（`brand-profile-impl.ts:504`），严格遵守报价须人工审批才可对外发送的红线。
- [x] **幂等性**：纯函数式快照计算，不产生外部副作用；`computePricePolicyVersion`（`brand-profile-impl.ts:433-450`）对 `tiers` 按 `(minQty, unitPriceMinor)` 排序并规范化币种后计算 SHA-256 前 16 位（`pp_<hex16>`），同策略版本指纹确定一致。返回对象及 `lines` 逐行深度 `Object.freeze`（`brand-profile-impl.ts:471, 487, 500, 505`），后续改价不污染既有快照。
- [x] **错误处理**：`tenantId` 为空、`today` 非合法 ISO 日期、`item.quantity <= 0` 或非有限值时抛 `AppError('invalid_input')`；未配置贸易条款抛 `AppError('precondition_failed')`；无价、过期、`INQUIRY_ONLY` 或低于 MOQ 时置 `unitPriceMinor: null`、`currency: null`、`currencyExponent: null`、`sourcePolicyVersion: null` 及 `requiresManualPriceEntry: true`，不猜测默认值或静默换汇（fail-closed）。
- [x] **敏感数据**：仅使用合成测试数据，无 PII、凭据或明文密钥；不解析自由展示文案，仅读取结构化最小单位整数与 `@platform/core` 的 `currencyExponent`。
- [x] **规格逐条对照**：新增类型 `QuotePrefillWithCurrencyLine` / `QuotePrefillWithCurrencyResult` 与入口 `prefillQuoteWithSourceCurrency`（`packages/catalog-facts/src/brand-catalog-studio.ts:156-174, 277-281`），保留既有 `prefillQuoteFromCatalogAndTradeTerms` 行为与契约不变。锁测 `.eng/test-locks/locks-e1-prefill-currency-tests.json` SHA-256 核验 `ok: true`。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | - | 未发现高/中/低级别缺陷；已保留兼容旧入口并深度冻结返回快照。 | 读代码 + `vitest` 实跑 | - |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-e1-prefill-currency-tests.json --json` → `ok: true, checked: 1, mismatches: []`
- 独立实跑锁定单测：`./node_modules/.bin/vitest run -c /working_dir/c_5964099cbea86855/vitest.xr.config.mjs packages/catalog-facts/tests/e1-prefill-currency.test.ts` → **4/4 passed**（13ms）
- 报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/E1-PREFILL-CURRENCY-cross-review.md --json`
