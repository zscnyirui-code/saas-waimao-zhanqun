# 交叉评审报告：BUYER-FOOTER-I18N · 买家站页脚合规栏多语言化独立交叉评审

- 任务编号：`XR-BUYER-FOOTER-I18N`（评审对象：`BUYER-FOOTER-I18N` / PR #1330 / 合并提交 `eb74bc84`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-20`

## 必查六维清单（J2-04）

- [x] **租户隔离**：纯静态站编译器页脚渲染层改动（`apps/renderer/src/compiler.ts`），无数据库表、无 SQL 或跨租户共享状态。`privacyHref` / `termsHref` 基于当前编译站点 `ctx.pagesById` 与 `locale`/`defLoc` 计算，`BUYER_REPORT_FORM_HREF` 为相对站点路径 `/_api/report`，不会串站或跨租户泄漏。
- [x] **权限矩阵**：未变更 `packages/core/src/authz.ts`、`TRUST_REQUIREMENTS` 或任何鉴权入口；页脚举报链接仅指向公开只读表单页 `GET /_api/report` 并附 `rel="nofollow"`，与 #1265 设计一致。
- [x] **幂等性**：`renderFooter` 与 `FOOTER_LEGAL_COPY` 为纯函数与 `Readonly` 常量映射，无副作用、无外部调用；增量重编译（`compileIncrementalSiteRelease`）下对单页变更实测输出一致。
- [x] **错误处理**：`FOOTER_LEGAL_COPY[locale] ?? FOOTER_LEGAL_COPY.en` 提供类型完备（`Record<SiteLocale, FooterLegalCopy>`）的运行时安全兜底；`privacyPage?.route ?? '/privacy'` 与 `termsPage?.route ?? '/terms'` 修复了页面缺失时未加语言前缀的回退缺陷。
- [x] **敏感数据**：仅包含多语通用合规 UI 文案与常量路径 `/_api/report`，无 PII、无真实商户数据（J2-08）、无硬编码密钥。所有动态文本与路由均经过 `escapeHtml(...)` 转义。
- [x] **规格逐条对照**：对照 `BUYER-FOOTER-I18N`（UI-BY-04）逐条核验：覆盖全部 15 个 `SiteLocale`；文案与 `apps/renderer/src/buyer-pages-templates.ts`（`en` / `zh-CN` / `zh-TW` / `ar`）逐项对齐；自定义路由与非英文默认语言（`zh-CN`）及 `/inquiry` 站点外壳同步正确；举报链接指向 `/_api/report`；锁定测试文件 SHA-256 核验通过且未改写。

## 静态编译安全专项核查（HTML 转义 / 多语零串语 / RTL / 无障碍）

- **HTML 转义**：`legalCopy.heading`、`legalCopy.privacy`、`legalCopy.terms`、`legalCopy.report`、`legalCopy.aiNotice`、`privacyHref`、`termsHref`、`copyright` 及 `contactItems` 均通过 `escapeHtml(...)` 输出；`BUYER_REPORT_FORM_HREF` 为模块级常量 `'/_api/report'`。未发现 XSS 注入面。
- **多语零串语**：`FOOTER_LEGAL_COPY` 以 `Readonly<Record<SiteLocale, FooterLegalCopy>>` 约束 15 个语种全覆盖；实测 `zh-CN`、`zh-TW`、`ar` 及全部非英语语种均无 `Legal` / `Privacy Policy` / `Terms of Use` / `Report this site` 英文残留，`zh-TW` 无简体残留。
- **RTL 与无障碍**：阿拉伯语（`ar`）文档壳层在 `apps/renderer/src/compiler.ts` 第 2856、2964 行输出 `<html lang="ar" dir="rtl">`；页脚保持语义化 `<footer>` → `<h2>` → `<ul><li><a>` 结构，`rel="nofollow"` 正确设置在举报入口上。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 提示（非阻塞） | `apps/renderer/src/compiler.ts:1539` | `detectInteractiveNeeds` 函数签名由多行折为单行，属无关格式微调，无行为变更 | 读代码推断（`git diff 45d24722..4f9cf34c`） | 无需阻塞合并 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/buyer-footer-i18n-tests.json` → `{"ok": true, "checked": 1, "mismatches": []}`
- 单元测试（复用主仓依赖）：`(cd /working_dir/c_0d439532830842d6/repo/apps/renderer && ./node_modules/.bin/vitest run tests/buyer-footer-i18n.test.ts)` → `1 passed (1)`, `4 passed (4)`（耗时 836ms）
- 类型检查（复用主仓依赖）：`(cd /working_dir/c_0d439532830842d6/repo/apps/renderer && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)` → 退出码 0（零错误）
- 评审报告校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/BUYER-FOOTER-I18N-cross-review.md` → 执行见 PR 交付回执
- 敏感信息扫描：`node tools/accept/secret-scan.mjs` → 执行见 PR 交付回执
