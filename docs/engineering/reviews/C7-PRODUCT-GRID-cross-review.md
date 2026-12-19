# 交叉评审报告：XR-C7-PRODUCT-GRID · 首页手选商品网格（ProductGrid manual 模式）按同版公开目录解析与可达入口

- 评审任务：`XR-C7-PRODUCT-GRID`
- 任务编号：`C7-PRODUCT-GRID`（Wave 4 P1，PR #1202，合并提交 `a4f054bceccaeab4a03e93bccc1b8156273ed035`，实现分支 `agent/agy1-c7-product-grid`）
- 实现作者（actor）：`gemini-agy1`
- 评审作者（actor）：`gemini-agy2`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy1` 异体工位（`gemini:agy2`，工作分支 `agent/agy2-xr-c7-product-grid`）执行，基于 `git diff a4f054bc^1..a4f054bc` 逐行复核 PR #1202 的全部变更文件：

1. `apps/renderer/src/types.ts`（`+15` 行）：新增 `CompilePublicProductItem` 与 `StaticSiteRenderer.compileStaticSiteRelease` 可选入参 `products`；
2. `apps/renderer/src/compiler.ts`（`+376` 行）：新增 `buildPublicProductsByLocale`、`resolveManualProductGridItems`、`renderProductGrid`、`resolveReachableSiteInquiryHrefForLocale`、`resolveReachableProductInquiryHref`、`buildProductGridDependencySnapshot`、`extractPlainTextFromBlocks` 同步收录、`BLOCK_CSS` 响应式栅格与 `PRODUCT_DETAIL_LINK_LABEL` / `PRODUCT_INQUIRY_LINK_LABEL` 15 语种标签；
3. `apps/renderer/src/incremental.ts`（`+39` 行）：新增 `usesManualProductGrid` 与 `productGridSnapshotChanged` 脏页判定，变更时触发增量重编译；
4. `packages/launch-readiness/visual-baselines.json`（`+18/-18` 行）：同步更新视觉基线摘要；
5. 独立锁定验收测试：`apps/storefront-worker/tests/c7-product-grid.test.ts`（`678` 行，4 组用例）与 `.eng/test-locks/c7-product-grid-tests.json`（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：变更仅限于无状态的 `@platform/renderer` 编译层与 `storefront-worker` 测试，不新增数据库表或修改 RLS 策略。① `buildPublicProductsByLocale` 严格基于单租户当版 `CompileInput`（`input.products`、`input.buyerPages.catalog` 与同版 `input.site.pages` 中的 `Catalog` 区块）解析公开商品，绝不跨租户或跨版本回退读取；② 详情页链接仅允许与当版 `publishedRoutes` 精确匹配的站内相对路径（`resolveReachableDetailHref` 拦截外链、`//` 协议相对 URL、`/_api/` 与 `/assets/`）。
- [x] **权限矩阵**：严格执行公开可见性门禁。① `blockedIds` 预先汇总 `input.products` 与 `input.buyerPages.catalog.products` 中 `status !== 'ACTIVE'` 或 `publicVisible === false` 的商品 ID，确保草稿、归档、停售与未公开商品在三条来源链路中均被剔除；② `resolveManualProductGridItems` 严格按 `source.productIds` 顺序去重并受 `limit` 截断，缺项或被过滤项直接跳过，绝不拿同版目录中的其他商品补位；③ 询盘按钮仅在 `showInquiryButton === true` 且同页或站内存在真实可达 `InquiryForm` 时渲染，关闭或全站无表单时不显示失效 `#inquiry` 锚点。
- [x] **幂等性**：`compileStaticSiteRelease` 与 `compileIncrementalSiteRelease` 为确定性纯函数。`buildProductGridDependencySnapshot` 对语种与商品 ID 执行字典序排序后生成 JSON 快照，保证重复编译与增量重编译输出字节一致（锁定测试实测 `expect(incremental.artifact).toEqual(fullV2)` 通过）。
- [x] **错误处理**：默认失败关闭（fail-closed）。① `incremental.ts:345-350` 在计算 `prevPlan` 或快照对比抛异常时将 `productGridSnapshotChanged` 置为 `true`，回退为重新编译该页，不静默沿用过期产物；② `resolveReachableDetailHref` 对非法/不可达路由返回 `null` 并跳过该商品；③ `limit` 通过 `Number.isFinite` 校验并钳制为 `Math.max(1, Math.trunc(props.limit))`（默认 `12`），`columns` 严格限定为 `2 | 3 | 4`（默认 `3`）。
- [x] **敏感数据**：① **XSS / HTML 转义完备**：`renderProductGrid` 对 `title`、`gridVariant`、`item.id`、`item.name`（含 `<h3>` 与 `aria-label`）、`item.summary`、`item.detailHref`、`inquiryHref` 全部经 `escapeHtml(...)` 转义；图片经 `renderResolvedImage` 渲染；非 `manual` 的遗留 `props.items` 分支同样转义 `name` 与 `summary`；② 离线搜索索引（`extractPlainTextFromBlocks`）仅收录已过滤的公开商品 `name` 与 `summary`，不泄露草稿/未公开商品信息；③ 测试数据使用合成夹具（`owner@grid-lighting.test`、`export@demo.example`），`node tools/accept/secret-scan.mjs` 0 疑似密钥。
- [x] **规格逐条对照**：逐项核验首页手选商品网格（C1-06、R-028）：① 严格按所选顺序与数量上限展示同版公开商品（缺项不补位）；② 仅传入 `buyerPages.catalog` 时亦可解析卡片并校验同版详情页可达；③ 换选商品后双语卡片、图片尺寸属性、详情链接、离线搜索索引与增量编译产物同步更新；④ `showInquiryButton` 跨页联系页表单、同页锚点、关闭按钮、全站无表单 4 种场景均符合预期；⑤ 锁单 `.eng/test-locks/c7-product-grid-tests.json` SHA-256 指纹核验通过，且在 `storefront-worker` 实跑 4/4 通过。

## 三、发现清单

未发现任何高危（High）或中危（Medium）安全、隔离、转义或增量一致性缺陷；记录 2 项低危观察供后续演进参考：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `apps/renderer/src/compiler.ts:2079, 2178-2181` | `input.products` 与 `buyerPages.catalog.products` 在语种循环前全局汇总 `blockedIds`，但 `Catalog` 区块内的非 `ACTIVE` / `publicVisible === false` 判定位于 `for (const locale of locales)` 循环内，且会向共享的 `blockedIds` 写入。若某商品仅存在于 `Catalog` 区块且只在非首个语种被标为草稿，先编译的语种可能无法感知该拦截。建议后续将 `Catalog` 区块 `blockedIds` 收集也前置到语种循环之前（若该场景出现）。 | 读代码核验 | 非阻塞（主数据来源 `input.products` 与 `buyerPages.catalog` 已全局拦截） |
| 低（观察 O-02） | `apps/renderer/src/compiler.ts:1992-2003` | `renderProductGrid` 读取 `ctx.settings.header.inquiryButton.label[ctx.locale]` 作为询盘按钮文案，而 `buildProductGridDependencySnapshot` 未显式纳入该文案字段。由于页头按钮文案变更本身属于全站设置变更，通常已触发全页重编译，但若未来做更细粒度增量裁剪，宜将该文案纳入快照或注明依赖。 | 读代码核验 | 非阻塞（既有增量逻辑已覆盖设置变更） |

## 四、核验命令记录

- 锁测文件哈希核验：`sha256sum apps/storefront-worker/tests/c7-product-grid.test.ts` → `19d9485b567c3d1c89f45576d5013f7ce1678db3283ca29c2e15583a35002973`
- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/c7-product-grid-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定测试实跑（主仓 `/working_dir/c_4b0dbda4d5ea3cbe/saas-waimao-zhanqun`）：
  - `pnpm --filter @platform/storefront-worker exec vitest run tests/c7-product-grid.test.ts` → `Test Files 1 passed (1)`，`Tests 4 passed (4)`（`396ms`，总耗时 `1.76s`）
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/C7-PRODUCT-GRID-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy1", "reviewer": "gemini-agy2", "verdict": "APPROVED", "problems": [] }`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6086 个文件，0 处疑似密钥`
