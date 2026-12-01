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

## 第二轮（同日）

- 合并两套菜单为 14 项统一侧栏，写入 AppSidebar `79:7476`：首页、询盘、实时客服、客户、报价与收款、网站、产品、资料与事实、素材、营销、自动化、数据、钱包与用量、设置。
- `2:2` 全部 53 个桌面页换成 `AppSidebar`/`AppTopbar` 实例，按原高亮项设好当前菜单。D33–D53 原来的页内顶栏改成页面标题区；页面最低高度设为 820，保证侧栏不被裁切。
- `21:2` 弹窗页：背景页换成统一外壳并铺满 900 高；输入框去掉装饰性图标（只保留搜索和日期）；手搭提示框换成 Alert，共 30 处。
- OX1–OX15 弹窗都改成：真实背景页加遮罩，DialogHeader（标题、说明、关闭），正文，DialogFooter（次要按钮 + 主按钮，危险操作用红色）。
- 再次清理界面文字里的规格编号、表情符号和开发备注；指标卡上偷懒用的齿轮图标按标签换成语义图标。

## 第三轮（同日）

- 新组件：运营台外壳 OpsSidebar `88:2037`（11 项菜单，各配语义图标和计数）、OpsTopbar `88:2045`（搜索图标、环境标签、头像）。
- 运营台 `2:6`：O01–O10 全部换成统一外壳并设好当前菜单；清理规格编号。
- 手机端 `2:3`：待办和指标卡的齿轮图标按含义更换；底部“更多”换成省略号图标，“询盘/聊天”统一为“询盘”；M02 筛选项换成 FilterChip；M03、M07 的文字箭头换成 IconButton 返回按钮；M07 快捷动作从方括号文字改成标签组；M06 头像换 Avatar、列表箭头换图标、“退出登录”用危险色；M07–M09 补上与 M01 一致的状态栏、标题栏和底部导航，统一为 390×844。
- 买家站 `2:7` 与报价收款 `45:2`：去掉规格编号、事实编号、勾号和表情；按钮图标按含义更换（付款用钱包、下载用文件、核对用对勾、举报用旗帜、移除用删除）；数量标签改中性色；Cookie 横幅按钮去掉无意义图标；B01–B03 图片占位加图片图标；P01 扫码核验处画出二维码。
- `28:2` 开源基础页型与 T01–T10 行业模板本轮未动。
- 对照图：项目共享目录 `design-review/compare-mobile.png`、`compare-O01-ops-overview.png`、`compare-O05-ops-tenant.png`、`compare-P01-quote.png`、`compare-P03-verify.png`、`compare-B05-rfq.png`。

## 仍待做

1. 页面里个别手搭的下拉、标签页，逐步换成 Select、Tab 组件。
2. `apps/admin/src/app/globals.css` 收敛回单主题，并加上本次新增的语义变量；代码侧导航改成 14 项菜单，运营台导航按 OpsSidebar。
3. 买家站图片占位换成真实或生成的产品图；T01–T10 行业模板按同一套组件过一遍。
