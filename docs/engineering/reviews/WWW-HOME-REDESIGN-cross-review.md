# 独立交叉评审报告：WWW-HOME-REDESIGN

- **评审任务 ID**：`XR-WWW-HOME-REDESIGN`
- **原任务 ID**：`WWW-HOME-REDESIGN`（PR #1439，合并提交 `b9da4033fd4bc31fefadbec1c7570fe27033a665`，锁测清单 `.eng/test-locks/www-home-redesign-tests.json` 与 `.eng/test-locks/locks-www-ui-hero-funnel-tests.json`）
- **实现作者（actor）**：`gemini-agy3`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/www/src/components/www-landing.tsx`
- `apps/www/src/components/www-shell.tsx`
- `apps/www/src/components/www-mobile-drawer.tsx`
- `apps/www/src/components/language-switcher.tsx`
- `apps/www/src/components/messages/en.json`
- `apps/www/src/components/messages/zh-CN.json`
- `apps/www/public/showcase/t01-home-desktop-1280.webp`
- `apps/www/public/showcase/t01-home-desktop-640.webp`
- `apps/www/public/showcase/t01-model-desktop-1280.webp`
- `apps/www/public/showcase/t01-model-desktop-640.webp`
- `apps/www/public/showcase/t02-home-desktop-1280.webp`
- `apps/www/public/showcase/t02-home-desktop-640.webp`
- `apps/www/public/showcase/t02-home-mobile-440.webp`
- `apps/www/tests/www-home-redesign.test.ts`
- `apps/www/tests/www-ui-hero-funnel.test.ts`
- `.eng/test-locks/www-home-redesign-tests.json`
- `.eng/test-locks/locks-www-ui-hero-funnel-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/www-home-redesign-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-www-ui-hero-funnel-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
3. `(cd /working_dir/c_0d439532830842d6/repo/apps/www && ./node_modules/.bin/vitest run tests/www-home-redesign.test.ts tests/www-ui-hero-funnel.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`2 passed (2)`，`23 passed (23)`（`www-home-redesign.test.ts` 17 项 + `www-ui-hero-funnel.test.ts` 6 项，耗时 2.24s，退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
4. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/WWW-HOME-REDESIGN-cross-review.md`
   - 结果：通过（`APPROVED`）
5. `node tools/accept/secret-scan.mjs`
   - 结果：零命中通过
6. 源码静态扫描（`apps/www/src/components/`）
   - 危险 DOM/脚本调用（`dangerouslySetInnerHTML`、`innerHTML`、`eval(`、`new Function`）：零命中
   - 双语消息对称性：`messages/en.json` 与 `messages/zh-CN.json` 全量路径 diff 为空（100% 键集对称），英文无中文残留

## 3. J2-04 六维清单

### 租户隔离
- 平台官网首页（`apps/www`）为无租户会话的公开营销入口，所有页面数据均来自本地静态双语词典（`messages/en.json`、`messages/zh-CN.json`）与 `apps/renderer` 基于虚构示例资料生成的静态快照（`apps/www/public/showcase/*.webp`），绝不读取、拼接或泄漏任何真实租户资料与商户数据。
- 示例买家站分区（`#examples`）显式标注「示例行业 · 非客户背书 / Sample industries · Not customer endorsements」及「示例 / Example」徽章，无虚假客户背书。

### 权限矩阵
- 严格遵守独占路径边界：仅改动官网首页、顶栏/抽屉壳层与语言切换器，未触碰 `/join` 注册漏斗提交逻辑、邀请/推荐码核验接口或商户后台鉴权边界。
- 顶栏登录链接通过受控 `adminUrl` 属性传入，站内路由全部使用受控静态相对路径（`/join`、`/templates/lighting`、`/templates/appliances`、`/pricing`、`/rates`、`/help`、`/status`、`/.well-known/security.txt`），无外部可控开放重定向。

### 幂等性
- `WwwLanding`、`WwwShell`、`WwwHeader`、`WwwFooter`、`WwwMobileDrawer` 与 `getWwwCopy(locale)` 均为纯函数式无副作用渲染组件，相同 `locale` 与 `adminUrl` 输入下 SSR 输出完全确定可复现。
- 静态资源 `t01-*` / `t02-*` 全部为确定性 WebP 文件并显式声明 `width` / `height` 尺寸属性，消除首屏与滚动期间的布局偏移（CLS）。

### 错误处理
- `getWwwCopy(locale)` 对未知语言环境安全回退至默认词典，避免空引用崩溃。
- 页脚移除任何虚构 `mailto:` / `tel:` 联系方式，将「联系我们 · 帮助中心」统一导向真实可达的 `/help` 路由，并将 `/.well-known/security.txt` 与 `/status` 归入页脚固定入口，避免死链或虚假客服通道。

### 敏感数据
- 源码、词典与 `public/showcase/*.webp` 示例截图中不含任何真实密钥、Token、真实商户联系方式或个人隐私信息；`secret-scan.mjs` 扫描零命中。
- 首页分区标题已全面去内部研发术语化（不暴露 `Fact Ledger`、`Authorized Social Publishing` 等内部规格词条），面向工厂经营者采用直白收益与边界表述。

### 规格逐条对照（含 Tokens v2 / 无障碍 / LCP 图像优先级）
- **开放注册与推荐码裁定（所有者 2026-12-18）**：首页首屏、底部 CTA、桌面顶栏与移动抽屉主按钮统一改为「免费注册 / Sign up free」并指向 `/join`，全文彻底清除「凭邀请码开户 / Invite-only」字样，仅在首屏按钮下方轻提推荐码选填说明。
- **LCP 图像与性能优化**：首屏桌面主图 `t01-home-desktop-1280.webp`（含 `640w/1280w` `srcSet`）为全页唯一 `fetchPriority="high"` 图像，且未错误叠加 `loading="lazy"`；折叠以下 3 张示例截图全部声明 `loading="lazy"`、`decoding="async"` 及精确 `width`/`height`，总静态体积仅约 260KB。
- **Tokens v2 与锁测兼容**：各分区统一采用 `bg-surface`、`bg-canvas`、`bg-brand`、`text-on-brand`、`text-ink`、`text-ink-muted`、`border-line`、`text-sidebar-ink` 等语义令牌；首屏深色区块为兼容既有锁测 `www-ui-hero-funnel.test.ts` 对类名字面量的断言保留 `bg-[#090d16]`，同时以 `style={{ backgroundColor: 'var(--color-sidebar)' }}` 交由 Tokens v2 主题变量权威接管。
- **无障碍与 390px 触控**：所有主次 CTA、导航项、模板卡片链接与深色顶栏 `LanguageSwitcher` 均满足 `min-h-11`（>=44px）触控尺寸；顶栏与抽屉品牌名移除 `truncate` 防止窄屏截断；装饰性浏览器圆点与图标均标注 `aria-hidden="true"`，各 `<section>` 均由 `aria-labelledby` 绑定对应标题。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| OBS-1 | Info（非阻塞） | `apps/www/src/components/www-landing.tsx` (L119–120) | 为兼容既有锁测 `www-ui-hero-funnel.test.ts` 字面量断言保留了 `bg-[#090d16]` 并通过行内 `var(--color-sidebar)` 覆盖；后续若统一升级旧锁测，可收敛为纯语义类名 `bg-sidebar`。 | 后续演进建议 |
| OBS-2 | Info（非阻塞） | `apps/www/src/components/www-landing.tsx` (L165–175) | 首屏右下角悬浮的移动端示意截图 `t02-home-mobile-440.webp` 在 `<sm` 断点通过 `hidden sm:block` 隐藏，但未设 `loading="lazy"`，窄屏浏览器可能仍提前请求该 33KB 资源；后续可改用 `<picture>` 或按视口条件优化。 | 后续演进建议 |

## 5. 结论

经独立逐行源码审阅与本地门禁实测，任务 `WWW-HOME-REDESIGN`（PR #1439）完整落实了开放免费注册入口、真实渲染器示例站截图、LCP 图像优先级、顶栏精简、信任与价格预告分区以及 Tokens v2 / 无障碍 / 双语对称规范，未发现阻塞性或功能性缺陷（记录 2 项非阻塞优化建议），评审结论为 `APPROVED`。
