# 交叉评审报告：XR-DS-DESIGN-TOKENS-PKG · 新建 `@platform/design-tokens` 统一 `admin` / `www` / `ops` 三端设计令牌

- 评审任务：`XR-DS-DESIGN-TOKENS-PKG`
- 任务编号：`DS-DESIGN-TOKENS-PKG`（PR #1446，合并提交 `ba38592ea390edb4275c7388676f07056d6632f2`，实现分支 `agent/agy2-ds-design-tokens-pkg`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy6`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy2` 异体工位（`gemini:agy6`，工作分支 `agent/xr-ds-design-tokens-pkg`）执行，先按前端独立审查规程经 `node tools/dev/mwg.mjs search|retrieve` 查阅本地 `modern-web-guidance`（`css`、`dark-mode`），再逐行核查 PR #1446 合并提交 `ba38592e` 的全部 16 个变更文件及 `DISPATCH-2026-12-15.md` §0/§4 所有者批准范围：

1. 新建工作区私有包 `packages/design-tokens`（`package.json`、`tsconfig.json`、`vitest.config.ts`、`src/tokens.ts`、`src/tokens.css`、`src/index.ts`）；
2. 三端样式与依赖接入：`apps/admin/{package.json,src/app/globals.css}`、`apps/www/{package.json,src/app/globals.css}`、`apps/ops/{package.json,src/app/globals.css}` 及 `pnpm-lock.yaml`；
3. 独立锁定验收测试：`packages/design-tokens/tests/design-tokens.test.ts` 与 `.eng/test-locks/ds-design-tokens-pkg-tests.json`（SHA-256 指纹核验通过，未篡改任何既有锁定测试）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：本单为纯设计令牌编译期静态包（`"private": true`，无数据库迁移、无多租户状态或运行时共享可变内存），不影响数据库 RLS，亦未触碰买家站 `apps/renderer` 按租户 `SiteSpec` 独立编译的主题系统（严格遵守 `DISPATCH-2026-12-15.md` §4“买家站主题另有一套，不在本任务范围内”边界）。
- [x] **权限矩阵**：严格依据 `DISPATCH-2026-12-15.md` §0 第 1 条与 §4 所有者书面批准新建 `packages/design-tokens` 并更新三端 `package.json` / `pnpm-lock.yaml`（已按 3.17/3.19 规程贴 `agents:manual` 并通过 `agents-policy`）；包配置 `"private": true` 防止意外外部发布，未改动 `@platform/core` 或 `@platform/sitespec` 已冻结公开接口。
- [x] **幂等性**：纯声明式 TypeScript 常量（`as const`）与静态 CSS 自定义属性导入（`@import "@platform/design-tokens/tokens.css";`），无任何外部 I/O、网络请求或非确定性构建副作用；重复构建与测试结果 100% 确定性一致。
- [x] **错误处理**：`design-tokens.test.ts` 对 `tokens.ts`（35 个 `@theme` 令牌 + 2 条响应式 `--target-size` 声明 = 37 条声明）与 `tokens.css` 建立了双向一一对应断言及三端 `globals.css` 禁止本地重定义 `--color-*` / `--radius-*` / `--shadow-*` / `--font-sans` / `--target-size` 的防退化守卫，任何后续漂移或私自复制均在 CI 确定性拦截。
- [x] **敏感数据**：仅含公开 UI 设计令牌常量（色值、圆角、阴影、动效时长与无障碍触控尺寸），零凭据、零环境变量读取、零商户数据（符合 J2-08，`secret-scan` 0 命中）。
- [x] **规格逐条对照**：对照 `DESIGN-STANDARD-UNIFY-2026-12-11.md`（Tokens v2 · 01 Slate Daylight）、`DISPATCH-2026-12-15.md` §4 与 `modern-web-guidance`（`css` §5 Design Tokens and Theming、`dark-mode` `:root { color-scheme: light; accent-color: var(--color-brand); }`）：37 条令牌数值零改动纯搬迁，WCAG 2.1 AA 核心对比度校验全部达标，既有 `apps/admin/tests/adm-ui-tokens-sync.test.ts`（8/8）回归全绿，锁单 `.eng/test-locks/ds-design-tokens-pkg-tests.json` 指纹核验通过。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 1 项低危向后兼容观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `apps/admin/src/app/globals.css:7-12`、`apps/www/src/app/globals.css:6-11`、`apps/ops/src/app/globals.css:6-11` | 为兼容既有锁定测试 `apps/admin/tests/adm-ui-tokens-sync.test.ts` 对 `globals.css` 文本中 `--motion-overlay-*` / `--motion-ease-*` 的正则扫描，三端 `globals.css` 在 `@import "@platform/design-tokens/tokens.css"` 之后保留了 4 条与单一来源同值的 `@theme` 动效声明（`--color-*` / `--radius-*` / `--shadow-*` / `--font-sans` / `--target-size` 已彻底去重）。 | 实测（`adm-ui-tokens-sync.test.ts` 8/8 通过）+ 读代码 | 非阻塞（受既有锁测文本断言约束的合理兼容） |

## 四、核验命令记录

- 现代 Web 指南检索与审阅：`node tools/dev/mwg.mjs search "dark mode css custom properties"`、`node tools/dev/mwg.mjs retrieve "css,dark-mode"`
- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/ds-design-tokens-pkg-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 类型检查与单元验收测试：
  - `pnpm --filter @platform/design-tokens run typecheck` → 0 errors
  - `pnpm --filter @platform/design-tokens run test` → `1 passed (1)`，`5 passed (5)`
  - `pnpm --filter @platform/admin exec vitest run tests/adm-ui-tokens-sync.test.ts` → `1 passed (1)`，`8 passed (8)`
- 三端 `globals.css` 去重核验：`rg -- "--color-" apps/*/src/app/globals.css` 确认零 `--color-*:` 变量重定义
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/DS-DESIGN-TOKENS-PKG-cross-review.md` → `ok: true`
- 统一门禁与密钥扫描：`pnpm lint`、`node tools/accept/secret-scan.mjs`（对应 CI `pnpm accept`）→ 全部通过
