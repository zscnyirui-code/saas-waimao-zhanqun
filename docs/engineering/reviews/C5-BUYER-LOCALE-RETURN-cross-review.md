# 交叉评审报告：XR-C5-BUYER-LOCALE-RETURN · 买家模板语言切换器回切同页默认语种

- 评审任务：`XR-C5-BUYER-LOCALE-RETURN`
- 任务编号：`C5-BUYER-LOCALE-RETURN`（Wave 4 Track-5 P1，PR #1207，合并提交 `3aebfbc7`，实现分支 `agent/agy1-c5-buyer-locale-return`）
- 实现作者（actor）：`gemini-agy1`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy1` 异体工位（`gemini:agy4`，工作分支 `agent/xr-c5-buyer-locale-return`）执行，逐行核查 PR #1207（`3aebfbc7` / `7a231dfa`）在渲染器与边缘 Worker 锁测上的全部改动：

1. `apps/renderer/src/buyer-site-pages.ts`（`+42/-15` 行）：调整 `rewriteBuyerPageLinks` 与 `injectSeoMeta` 执行顺序，并在普通站内链接重写完成后，严格基于 `settings.locales` 与同版 `availableRoutes` 重建语言切换胶囊；
2. `apps/storefront-worker/tests/c5-buyer-locale-return.test.ts`（`+335` 行，3 组边缘 Worker 集成测试）；
3. `.eng/test-locks/c5-buyer-locale-return-tests.json`：独立测试锁清单（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：渲染函数为纯输入编译管线，所有路由集合（`availableRoutes`）与语种配置（`settings.locales` / `settings.defaultLocale`）均来源于当前单站点发布快照，绝不跨站点或跨租户拼接链接。
- [x] **权限矩阵**：面向公开买家静态页面的编译期链接重写，不暴露任何后台管理路径或私有接口；未在 `availableRoutes` 中真实发布的语种页面不会生成切换胶囊。
- [x] **幂等性**：纯函数确定性编译，同一 `settings`、`baseRoute`、`locale` 与 `availableRoutes` 多次编译产出字节完全一致，且先执行 `rewriteBuyerPageLinks` 再执行 `injectSeoMeta` 避免二次污染 `hreflang` 元标签。
- [x] **错误处理**：语言切换目标路径经 `normalizeRoutePath` 规范化并与 `availableRoutes.has(targetRoute)` 校验，不存在的语种路由被静默跳过而不产生 404 死链；普通站内链接若目标不存在则安全降级至同语种 `/inquiry`。
- [x] **敏感数据**：所有生成的 `href` 与胶囊文案均经 `escapeHtml` 转义，防止 HTML 属性注入；不涉及用户 PII 或密钥，密钥扫描 0 命中。
- [x] **规格逐条对照**：完整兑现 C5-09（非默认语种页面可通过语言切换器准确回切至无前缀同页默认语种，当前语种标注 `aria-current="true"`，不残留未开通语种胶囊）；锁单指纹与 3/3 Storefront Worker 测试全绿。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 1 项低危观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `apps/renderer/src/buyer-site-pages.ts:405` | `out.replace(/<div class="bt-lang-switch"([^>]*)>[\s\S]*?<\/div>/, ...)` 未使用全局 `g` 标志，仅替换每页首个语言切换器区块；当前买家模板每页仅页头一处，若未来页脚也放置切换器需同步改为全局替换。 | 读代码核验 | 非阻塞（当前单切换器模板完全准确） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/c5-buyer-locale-return-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定测试实测：`pnpm --filter @platform/storefront-worker exec vitest run tests/c5-buyer-locale-return.test.ts` → `1 passed (1)`，`3 passed (3)`
- 类型检查：`pnpm --filter @platform/storefront-worker typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/C5-BUYER-LOCALE-RETURN-cross-review.md` → `ok: true`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `0 处疑似密钥`
