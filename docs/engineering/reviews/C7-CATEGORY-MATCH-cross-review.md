# 交叉评审报告：XR-C7-CATEGORY-MATCH · B06 买家目录三级分类按所属分支匹配

- 评审任务：`XR-C7-CATEGORY-MATCH`
- 任务编号：`C7-CATEGORY-MATCH`（Wave 4 P1，PR #1158，合并提交 `ed07ae74afd224fe0fda38299b39635cc3248faa`，原始提交 `3a389e7cfc52da6f9cb71f8c8f3407689a853a09`，实现分支 `agent/agy1-c7-category-match`）
- 实现作者（actor）：`gemini-agy1`
- 评审作者（actor）：`gemini-agy2`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现工位（`gemini:agy2`，工作树 `w117`，分支 `agent/agy2-xr-c7-category-match`）执行，逐行复核 PR #1158 合并提交 `ed07ae74`（原始提交 `3a389e7c`）涉及的全部 4 个文件变更：

1. `apps/renderer/src/buyer-pages-templates.ts`（`+15 / -7`）：新增 `encodeCategoryBranch` 分支路径编码函数，扩展 `renderCategoryTree` 递归携带 `ancestors` 并输出 `data-cat-branch`，在 `renderProductCatalogSearchPage` 为商品卡片输出 `data-cat-branch`，并将内联 JS 的分类筛选从 `data-search-text` 全文子串匹配改为 `br.startsWith(activeCat)` 分支前缀匹配，同时加固 `aria-pressed` 判定与 `certs` 空串过滤；
2. `apps/storefront-worker/tests/c7-category-match.test.ts`（`377` 行）：独立锁定验收测试，覆盖发布两版（配件改名含灯具分类词重发）、三级分类父/中/叶分支精确过滤、计数一致、关键词全文检索命中两件、认证交集筛选、二次点击清除、详情页规格核验及原有 `bt-*` 样式保留；
3. `.eng/test-locks/c7-category-match-tests.json`：测试锁指纹清单（SHA-256 核验通过）；
4. `.eng/inbox/C7-CATEGORY-MATCH.json`：原实现任务分片台账（已在主线合入归档）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：纯静态渲染模板与客户端筛选脚本变更，不涉及数据库表、RLS 或服务端多租户读写路径；锁测中站点发布与请求路由均绑定租户子域与独立 `tenantId`，未引入跨租户数据泄漏面。
- [x] **权限矩阵**：未涉及认证、授权、角色矩阵或 `TRUST_REQUIREMENTS` 变更；买家目录页仍保持公开只读静态页面语义，不越权暴露管理端接口或未确认事实。
- [x] **幂等性**：`encodeCategoryBranch` 与 `renderCategoryTree` 为纯函数无副作用；客户端分类与认证筛选切换具备确定性与可逆性（二次点击当前已选按钮将 `activeCat` / `activeCert` 置空并恢复全量匹配）。
- [x] **错误处理**：边界与空态处理稳健。① `encodeCategoryBranch` 对段值执行 `trim().toLowerCase()` 并过滤空串，全空时返回 `''`，避免异常前缀匹配；② 客户端 `dataset.certs` 增加 `.filter(Boolean)` 防止空串污染认证列表；③ 分类与认证按钮的 `aria-pressed` 判定增加 `Boolean(activeCat)` / `Boolean(activeCert)` 保护，避免空值状态误标 `true`；④ `input.products.length === 0` 保留 `copy.catalogEmpty` 空态提示，筛选命中 0 件时 `#catalog-count`（`role="status"`）同步更新为 `0 <suffix>`。
- [x] **敏感数据**：无 PII、无真实商户数据、无硬编码密钥。XSS/转义安全到位：`encodeCategoryBranch` 对每段分类名先做 `encodeURIComponent`（同时避免分类名含 `/` 破坏层级边界），写入 HTML `data-cat-branch` 属性时再经 `escapeHtml` 转义；`detailHref` 经 `sanitizeHref(p.detailHref, '/products')` 校验；内联 JS 仅使用 `textContent`、`dataset.*` 与 `setAttribute('aria-pressed', ...)`，无 `innerHTML` / `eval` 危险汇点；`c7-category-match.test.ts` 全用合成测试夹具且 `externalFetch` 断言零外网请求。
- [x] **规格逐条对照**：对照任务验收标准与 `docs/spec/modules/C7-买家站点渲染与托管.md` 核验：① 分类筛选严格按 `data-cat-branch` 所属分支前缀匹配（首尾 `/` 包裹消除如 `/high%20bay/` 误命中 `/high%20bay%20pro/` 的前缀碰撞），配件改名为 `UFO High Bay Reflector` 后绝不混入 `Industrial Lighting` / `High Bay` / `UFO High Bay`；② 关键词检索仍保留 `data-search-text` 全文检索能力（搜索 `ufo high bay` 同时命中灯具与配件）；③ 所有多语种文案继续走 `getCopy(input.locale)`，无新增硬编码英文文案，`encodeURIComponent` 完整兼容中文/Unicode 分类名，零多语种回归；④ 锁测真实性通过：`c7-category-match.test.ts` 实跑真实 `createStaticSiteRenderer` + `createStorefrontWorker` + 外部化 `/assets/buyer.*.js` 脚本（`node:vm` 沙盒执行），`.eng/test-locks/c7-category-match-tests.json` SHA-256 指纹核验通过。

## 三、发现清单

未发现任何高危（High）或中危（Medium）功能、安全、边界或锁测缺陷；记录 2 项低危观察供后续按需演进：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `apps/renderer/src/buyer-pages-templates.ts:1396-1409` | 分支编码以分类显示名（`n.name` 与 `p.categoryPath`）而非 `node.id` 构成，与既有 `CatalogSearchPageInput` 数据契约一致；若未来同一父分类下允许两个同名兄弟节点，其 `data-cat-branch` 会产生合并。 | 读代码核验 | 非阻塞（契约约束下唯一） |
| 低（观察 O-02） | `apps/renderer/src/buyer-pages-templates.ts:1419-1420, 1469` | 初始商品列表为空时渲染 `copy.catalogEmpty` 卡片，而客户端筛选组合命中 0 件时仅隐藏卡片并将 `#catalog-count` 更新为 `0 <suffix>`（未额外插入空态提示卡）。此为既有交互行为，非本次 PR 引入回归。 | 读代码 + 锁测核验 | 非阻塞（既有行为） |

## 四、核验命令记录

- 变更与提交核验：
  - `git show --stat ed07ae74` → 4 files changed, 420 insertions(+), 7 deletions(-)
  - `git show 3a389e7c` → 逐行审阅 `buyer-pages-templates.ts`、`c7-category-match.test.ts`、锁文件与原任务分片
- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/c7-category-match-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 主仓锁测实跑：
  - `pnpm --filter @platform/storefront-worker exec vitest run tests/c7-category-match.test.ts` → `Test Files 1 passed (1)`，`Tests 1 passed (1)`，`122ms`（总耗时 `1.30s`）
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/C7-CATEGORY-MATCH-cross-review.md`
- 密钥扫描：`node tools/accept/secret-scan.mjs`
