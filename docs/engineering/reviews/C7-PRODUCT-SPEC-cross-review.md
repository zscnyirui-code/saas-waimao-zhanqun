# 交叉评审报告：XR-C7-PRODUCT-SPEC · 按商品绑定的规格表展示已确认公开参数与单品增量失效

- 评审任务：`XR-C7-PRODUCT-SPEC`
- 任务编号：`C7-PRODUCT-SPEC`（Wave 4 Track-5 P1，PR #1208，合并提交 `e9f8c2c6`，实现分支 `agent/agy1-c7-product-spec`）
- 实现作者（actor）：`gemini-agy1`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy1` 异体工位（`gemini:agy4`，工作分支 `agent/xr-c7-product-spec`）执行，逐行核查 PR #1208（`e9f8c2c6` / `51531536`）在渲染器编译、增量失效与边缘 Worker 锁测上的全部改动：

1. `apps/renderer/src/compiler.ts`（`+193` 行）与 `apps/renderer/src/types.ts`：新增 `resolveProductSpecRowsForLocale`、公开规格属性白名单与 `NEVER_PUBLIC_SPEC_KEYS` 内部价键阻断；
2. `apps/renderer/src/incremental.ts`（`+62` 行）：按商品维度的规格增量失效追踪；
3. `apps/storefront-worker/tests/c7-product-spec.test.ts`（`+510` 行，2 组边缘 Worker 集成测试）；
4. `.eng/test-locks/c7-product-spec-tests.json`：独立测试锁清单（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`resolveProductSpecRowsForLocale` 在当前单站点发布快照的 `confirmedFacts` 上按 `productId` 精确过滤，增量失效亦严格按单商品维度触发，绝不跨站点或跨商品串显规格参数。
- [x] **权限矩阵**：面向公开买家页面的编译期投影，严格执行公开白名单与非公开显式排除（`isFactExplicitlyNonPublic` 拦截 `dataLevel !== 'PUBLIC'`、`publicVisible === false`、`publicOnSite === false`、`isPublic === false` 及已替代事实 `supersededByFactId`），未确认或非公开参数绝不进入 HTML。
- [x] **幂等性**：纯函数确定性编译与增量计算，同一 `confirmedFacts` 与 `publicSpecAttributes` 输入重复编译产出完全一致的规格表 HTML 与增量失效集合。
- [x] **错误处理**：`productId` 为空或未命中任何已确认公开规格时安全返回空数组不崩溃；未知自定义公开属性键通过 `humanizeSpecAttributeKey` 兜底格式化且统一经 HTML 转义。
- [x] **敏感数据**：内置硬性黑名单 `NEVER_PUBLIC_SPEC_KEYS`（`cost_price`、`floor_price`、`unit_cost`、`bottom_price`）强制阻断成本与底价外泄；所有标签与值经安全转义输出；密钥扫描 0 命中。
- [x] **规格逐条对照**：完整覆盖 C7 商品绑定规格表（仅展示该商品已确认的公开参数、支持多语言标签与枚举翻译、按商品增量失效不误伤其他商品页）；锁单指纹与 2/2 Storefront Worker 测试全绿。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 1 项低危观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `apps/renderer/src/compiler.ts:454` | `NEVER_PUBLIC_SPEC_KEYS` 目前硬编码 4 个常见内部价格键（`cost_price`、`floor_price`、`unit_cost`、`bottom_price`），若后续数据字典扩展新的内部敏感键，仍依赖上游正确标注 `dataLevel !== 'PUBLIC'` 或同步扩充黑名单。 | 读代码核验 | 非阻塞（已有 `isFactExplicitlyNonPublic` 双重防线） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/c7-product-spec-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定测试实测：`pnpm --filter @platform/storefront-worker exec vitest run tests/c7-product-spec.test.ts` → `1 passed (1)`，`2 passed (2)`
- 类型检查：`pnpm --filter @platform/storefront-worker typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/C7-PRODUCT-SPEC-cross-review.md` → `ok: true`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `0 处疑似密钥`
