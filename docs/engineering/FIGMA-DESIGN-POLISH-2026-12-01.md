# Figma 设计细节补齐与组件统一（2026-12-01，Claude）

- Figma 文件：`7mr9fvY1SlHWP3QUu2ndvK`
- 方向（所有者 12-01 确认）：保留现有页面骨架，补细节、配色、交互状态与缺失组件，全站统一组件；不引入重拟物、光晕、花哨渐变、弹簧动效。
- 与 [FIGMA-THEME-AND-MOTION-UPGRADE.md](FIGMA-THEME-AND-MOTION-UPGRADE.md) 的关系：该方案里的 16 主题、按钮光晕/内高光、弹簧悬停与换肤总控台**不再继续**。按钮的光晕效果已撤掉，换成 1px 细阴影。现有变量集合保留不删，页面只用 `01 Slate Daylight` 模式；深色模式以后按需要单独做一套。

## 改了什么

| 项 | 节点 | 说明 |
|---|---|---|
| 新增语义变量 | 集合 `VariableCollectionId:2:8` 的 `color/surface-muted` `surface-hover` `line-strong` `ink-subtle` `focus-ring` `scrim` `info` `info-soft`（`VariableID:77:26`–`77:33`） | 4 个模式都有值 |
| Badge | `3:36` | 状态图标统一改为彩色圆点（原先所有状态都用时钟图标）；新增 `showIcon` 布尔属性，默认关 |
| Button | `3:20` | 新增 `state` 轴：default / hover / pressed / focus / disabled / loading，共 48 个变体；去掉光晕效果 |
| 新图标 | `77:4943` 起（X、ChevronDown、Bell、MoreHorizontal、Info、Loader2、Filter、Calendar、ChevronLeft、Paperclip、UserPlus、Flag） | Lucide 原版路径 |
| 表单与导航组件 | 画板 `78:61`：Avatar `78:69`、Checkbox `78:86`、Radio `78:97`、Switch `78:111`、Select `78:125`、FilterChip `78:136`、Tab `78:144`、IconButton `78:158` | |
| 浮层与反馈组件 | 画板 `79:69`：Tooltip `79:70`、Toast `79:106`、Alert `79:124`、MenuItem `79:146`、Menu `79:147`、DialogHeader `79:172`、DialogFooter `79:180`、EmptyState `79:190`、Pagination `79:203` | |
| 统一外壳 | AppSidebar `79:7476`、AppTopbar `79:7477` | 取自 D01 |

## 页面

- 全部后台桌面页（`2:2`）和弹窗页（`21:2`）：导航图标颜色修正（首页图标原先看不见）、“通知 3”文字换成铃铛按钮加未读点、空圆圈头像换成 Avatar、搜索框补图标、钱包导航图标去重。
- 全站清除界面文字里的开发编号，例如“(D2-02)”“D3-01..08”。
- 代表页重做细节：D01 `5:2`、D02 `6:113`、D33 `46:4288`（换成统一外壳）、OX5 `52:7477`（弹窗压在真实页面和遮罩上）、OG6 `25:3625`。
- 改前改后对照图放在项目共享目录 `design-review/`。

## 仍待做

1. D33–D53 共 21 页仍是另一套侧栏（菜单项与 D01 不同，比如“实时客服会话”“自动化工作流”）。要先定一版正式菜单，再把这些页换成 `AppSidebar`/`AppTopbar` 实例。D33 已先换成 D01 的菜单。
2. 页面里手搭的弹窗、下拉、提示框逐页换成新组件实例：`21:2` 的 OX1–OX15、OT/OG 系列。
3. 移动端（`2:3`）、运营台（`2:6`）和买家站（`2:7`、`28:2`、`45:2`）按同一套组件补状态。
4. `apps/admin/src/app/globals.css` 里 Gemini 的 16 主题令牌要收敛回单主题，并加上本次新增的语义变量。
