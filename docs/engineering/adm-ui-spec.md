# ADM-UI 后台接 shadcn/ui + Magic UI + motion · 实现规格

依据：`docs/engineering/SITE-GAP-AUDIT-2026-12-03.md` §5.2 选型（shadcn/ui + Radix、Magic UI、motion 14.14.0，均 MIT）与 ADM-UI 条目；`docs/engineering/FIGMA-THEME-AND-MOTION-UPGRADE.md` 的色板与动效约束；FRZ-09 的外壳（`apps/admin/src/components/app-shell.tsx`）。
范围只在 `apps/admin`。不改路由、会话、鉴权、数据库与国际化文案键（可新增键，中英文必须成对）。

## A. 依赖与基础

1. A1 `apps/admin/package.json` 新增：`radix-ui`（统一包）、`class-variance-authority`、`clsx`、`tailwind-merge`、`motion`。版本锁到当前稳定版，许可证为 MIT 或 Apache-2.0（class-variance-authority），经 `pnpm gate:license` 通过。不改根 `package.json`。
2. A2 `apps/admin/src/lib/utils.ts` 导出 `cn(...inputs)`（clsx + tailwind-merge）。
3. A3 shadcn 组件源码拷入 `apps/admin/src/components/ui/`（shadcn 的“复制进仓库”模式，不引入 shadcn CLI 运行时）：至少 `button.tsx`（cva 变体 default / secondary / ghost / outline，尺寸 sm / default / icon；支持 `asChild` 经 Radix Slot）、`sheet.tsx`（基于 Radix Dialog）、`dropdown-menu.tsx`（基于 Radix DropdownMenu）。
4. A4 Magic UI 组件源码拷入 `apps/admin/src/components/magicui/`：`number-ticker.tsx`（数字滚动，基于 motion）。

## B. 外壳替换

1. B1 页头的语言切换改用 `DropdownMenu`：触发按钮有可读名称（`aria-label` 来自 i18n），菜单项为“中文 / English”，当前语言项带 `aria-current` 或选中态；键盘可开合（Enter/Space/方向键/Esc，由 Radix 提供）。切换动作沿用现有 server action，不新增客户端存储。
2. B2 手机端新增“更多”入口，点开 `Sheet` 显示完整桌面导航列表（底部五个入口之外的项也能到达）；`Sheet` 有标题（可为视觉隐藏）与关闭按钮，焦点被困在面板内、Esc 关闭后焦点回到触发按钮（Radix 提供）。
3. B3 退出登录等按钮改用 `Button` 组件。桌面左侧导航保留现有结构与 `aria-current="page"` 语义；当前项高亮用 motion 的共享布局指示（`layoutId`）。
4. B4 跳到正文链接、`<nav aria-label>`、`<main id="main">` 等现有无障碍结构保持不变。
5. B5 首页待办卡片里已接入的数字用 `NumberTicker` 显示；“待接入”的项仍显示“待接入”，不放假数字。

## C. 动效与主题约束

1. C1 所有 motion 动画只动合成器属性（opacity、transform）。
2. C2 尊重 `prefers-reduced-motion`：根部用 `MotionConfig reducedMotion="user"`；`NumberTicker` 在减少动效时直接显示终值。
3. C3 色彩令牌沿用 `globals.css` 现有变量，shadcn 组件使用这些令牌（不另起一套硬编码色值）；深色模式下可读。

## D. 验收

1. D1 现有 `apps/admin/tests` 全部通过；`pnpm --filter @platform/admin run typecheck` 与 `next build` 通过。
2. D2 新增锁定测试覆盖：`cn` 合并与冲突类去重；`Button` 变体与 `asChild`；语言切换菜单的可访问名称、两种语言项与当前项标记；手机“更多”`Sheet` 的触发按钮名称、标题与导航项完整性；`NumberTicker` 在减少动效时渲染终值；外壳保留跳到正文链接与主导航 `aria-label`；i18n 新增键中英文成对。
3. D3 浏览器桌面（1440×900）与手机（390×844）截图各一张，键盘走查（Tab 到语言菜单、打开、方向键选择、Esc；手机打开“更多”、Esc 回焦）。
4. D4 Figma：本会话没有 Figma MCP，无法做 Figma 与浏览器的对照，如实记录为未完成。
