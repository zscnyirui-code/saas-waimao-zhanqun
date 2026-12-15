# Figma 7mr9fvY1SlHWP3QUu2ndvK ↔ 代码覆盖台账

- Figma 文件：外贸AI建站平台 · 商户后台设计稿（FRZ-09），lastModified 2026-12-13T00:03:14Z；19 个页面、4428 个顶层节点。
- 代码基线：main @ 54932659（2026-12-14）。
- 方法：按帧名编号聚合为分组（同一编号的加载/空/出错/回执/语言/断点变体归一组），逐组对照路由与组件判定；组内状态不一时按帧名子串拆子组。逐帧明细见 `frames-status.tsv`（含全部节点 ID）。
- 状态：已实现 = 路由/组件与主要状态齐；部分 = 有入口但缺状态/子流程、仅只读预览或“待接入”；未实现 = 无对应界面或只落在 `[...section]` 占位。

## 总览（按帧计数；括号内为分组/子组数）

| 页面 | 顶层节点 | 已实现 | 部分 | 未实现 | 未判定 |
|---|---|---|---|---|---|
| 00 设计令牌与组件 | 18 | 8 (5) | 10 (3) | 0 (0) | 0 |
| 01 商户后台 · 桌面 | 1578 | 45 (36) | 224 (117) | 1309 (205) | 0 |
| 02 商户后台 · 移动 | 320 | 11 (11) | 149 (52) | 160 (77) | 0 |
| 03 登录与开通 | 250 | 31 (14) | 88 (42) | 131 (58) | 0 |
| 04 平台官网 | 100 | 62 (15) | 34 (10) | 4 (1) | 0 |
| 05 平台运营台 | 244 | 0 (0) | 119 (39) | 125 (29) | 0 |
| 06 买家站点模板 | 19 | 12 (8) | 7 (7) | 0 (0) | 0 |
| 07 弹窗 · 抽屉 · 状态 | 128 | 1 (1) | 40 (40) | 87 (46) | 0 |
| 08 买家站点模板库（开源） | 98 | 40 (9) | 45 (19) | 13 (2) | 0 |
| 09 报价与买家支付闭环 | 436 | 56 (18) | 369 (29) | 11 (4) | 0 |
| 插画素材 Illustrations | 36 | 0 (0) | 0 (0) | 36 (11) | 0 |
| 网站组件库 Site Blocks | 44 | 42 (3) | 1 (1) | 1 (1) | 0 |
| 10 模板网站 · 组件拼装 | 191 | 73 (9) | 107 (5) | 11 (2) | 0 |
| 11 可视化编辑器 · 拖拽与 AI 修改 | 129 | 20 (6) | 109 (6) | 0 (0) | 0 |
| 12 交互状态与动效 Interactions & Motion | 83 | 79 (10) | 3 (3) | 1 (1) | 0 |
| 13 SEO 工作台 · Search & AI Visibility | 101 | 7 (1) | 64 (10) | 30 (5) | 0 |
| 14 前端开发交接 · 入口与验收 | 22 | 0 (0) | 16 (5) | 6 (6) | 0 |
| 15 行业站 · 三语响应式交付 / Buyer mobile | 461 | 334 (16) | 96 (4) | 31 (11) | 0 |
| 商户内容工作台 · 产品／品牌／素材／草稿 | 170 | 4 (2) | 38 (18) | 128 (39) | 0 |
| **合计** | 4428 | 825 (164) | 1519 (410) | 2084 (498) | 0 |

## 00 设计令牌与组件

帧计数：已实现 8 / 部分 10 / 未实现 0（分组/子组：5 / 3 / 0）

| Figma 编号 | 帧名（示例） | 节点ID | 帧数 | 状态 | 代码证据 | 缺口说明 |
|---|---|---|---|---|---|---|
| 组件库 | 组件库 · Components 等 | 3:2, 78:61, 79:69 …(+2) | 5 | 部分 | `apps/admin/src/components/ui/index.ts`<br>`apps/admin/src/components/ui/button.tsx`<br>`apps/admin/src/components/ui/sheet.tsx`<br>`apps/admin/src/app/globals.css` | ui/ 有 15 个组件，缺 Input/Select/Checkbox/Switch/Tabs/Toast/Modal 等通用件 |
| Icons | Icons · Lucide Vector System (36) | 65:2 | 1 | 部分 | `apps/admin/src/components/icons.tsx`<br>`apps/admin/src/components/nav-icons.tsx` | 仅约 8 个通用图标+导航图标，未覆盖 36 个 Lucide 图标集 |
| AppSidebar | AppSidebar | 79:7476 | 1 | 已实现 | `apps/admin/src/components/app-shell.tsx#L30-L38`<br>`apps/admin/src/components/desktop-nav.tsx` | — |
| AppTopbar | AppTopbar | 79:7477 | 1 | 已实现 | `apps/admin/src/components/app-shell.tsx#L41-L70` | — |
| OpsSidebar | OpsSidebar | 88:2037 | 1 | 已实现 | `apps/ops/src/components/ops-shell.tsx#L39-L67`<br>`apps/ops/src/components/ops-nav.ts` | — |
| OpsTopbar | OpsTopbar | 88:2045 | 1 | 已实现 | `apps/ops/src/components/ops-shell.tsx#L70-L85` | — |
| FRZ09/misc | FRZ09/OverlayShell/Modal 等 | 164:46794, 164:46796, 164:46798 …(+1) | 4 | 已实现 | `apps/admin/src/components/ui/sheet.tsx#L28-L35`<br>`apps/admin/src/components/ui/skeleton.tsx`<br>`apps/admin/src/app/editor/editor-client.tsx` | Modal 无独立通用组件，Drawer/BottomSheet 由 Sheet 承担 |
| FRZ09/misc ⟨Progress⟩ | FRZ09/Loading/Progress/Active 等 | 165:75449, 165:75451, 165:75453 …(+1) | 4 | 部分 | `apps/admin/src/components/ui/upload-dropzone.tsx#L138`<br>`apps/admin/src/components/mobile/mobile-list-shell.tsx#L97` | 仅上传进度与不定进度条，无 Complete/Unavailable 通用进度组件 |

## 01 商户后台 · 桌面

帧计数：已实现 45 / 部分 224 / 未实现 1309（分组/子组：36 / 117 / 205）

| Figma 编号 | 帧名（示例） | 节点ID | 帧数 | 状态 | 代码证据 | 缺口说明 |
|---|---|---|---|---|---|---|
| D01 | D01 首页 · Home | 5:2 | 1 | 部分 | `apps/admin/src/app/page.tsx` | 五类待办/四卡片均显示“待接入”，无真实计数 |
| D01 ⟨D01b⟩ | D01b 首页 · 空状态（FRZ-09 实现） | 136:10052 | 1 | 已实现 | `apps/admin/src/app/page.tsx` | 空首页（FRZ-09 骨架）已落地 |
| D01 ⟨· 加载⟩ | D01 首页 · 加载 | 2288:110886 | 1 | 未实现 | — | 无加载态 |
| D01 ⟨· 出错⟩ | D01 首页 · 出错 | 2288:111200 | 1 | 未实现 | — | 无出错态（仅数据库自检） |
| D02 | D02 询盘收件箱 · Inquiries | 6:113 | 1 | 部分 | `apps/admin/src/components/desktop/sales-inquiries.tsx`<br>`apps/admin/src/components/desktop/assigned-inquiries.tsx`<br>`apps/admin/src/app/inquiries/page.tsx` | 收件箱主表默认空，仅“分配给我”读真实数据 |
| D02 ⟨· 加载⟩ | D02 询盘收件箱 · 加载 | 2288:111476 | 1 | 已实现 | `apps/admin/src/components/desktop/sales-inquiries.tsx` | 有骨架屏加载态 |
| D02 ⟨· 空⟩ | D02 询盘收件箱 · 空 | 2288:111736 | 1 | 已实现 | `apps/admin/src/components/desktop/sales-inquiries.tsx` | 有诚实空态 |
| D02 ⟨· 出错⟩ | D02 询盘收件箱 · 出错 | 2288:111985 | 1 | 已实现 | `apps/admin/src/components/desktop/sales-inquiries.tsx` | 有出错提示与重试 |
| D03 | D03 客户 · Customers | 6:329 | 1 | 部分 | `apps/admin/src/components/desktop/sales-customers.tsx`<br>`apps/admin/src/app/customers/page.tsx` | 客户主表默认空态，无真实列表数据源 |
| D03 ⟨· 加载⟩ | D03 客户 · 加载 | 2288:112230 | 1 | 已实现 | `apps/admin/src/components/desktop/sales-customers.tsx` | 有骨架屏加载态 |
| D03 ⟨· 空⟩ | D03 客户 · 空 | 2288:112522 | 1 | 已实现 | `apps/admin/src/components/desktop/sales-customers.tsx` | 有诚实空态 |
| D03 ⟨· 出错⟩ | D03 客户 · 出错 | 2288:112801 | 1 | 已实现 | `apps/admin/src/components/desktop/sales-customers.tsx` | 有出错提示与重试 |
| D04 | D04 报价与收款 · Quotes & Payments | 6:578 | 1 | 部分 | `apps/admin/src/components/desktop/sales-quotes.tsx`<br>`apps/admin/src/app/quotes/page.tsx`<br>`apps/admin/src/components/desktop/sales-quotes-readonly.tsx` | 报价/收款主表为空壳，收款单无真实数据 |
| D04 ⟨· 加载⟩ | D04 报价与收款 · 加载 | 2288:113076 | 1 | 已实现 | `apps/admin/src/components/desktop/sales-quotes.tsx` | 有骨架屏加载态 |
| D04 ⟨· 空⟩ | D04 报价与收款 · 空 | 2288:113342 | 1 | 已实现 | `apps/admin/src/components/desktop/sales-quotes.tsx` | 有诚实空态 |
| D04 ⟨· 出错⟩ | D04 报价与收款 · 出错 | 2288:113595 | 1 | 已实现 | `apps/admin/src/components/desktop/sales-quotes.tsx` | 有出错提示与重试 |
| D05 | D05 网站 · 页面 · Site Pages | 7:342 | 1 | 部分 | `apps/admin/src/app/site/pages/page.tsx`<br>`apps/admin/src/app/editor/lifecycle-panel.tsx`<br>`apps/admin/src/server/editor-lifecycle.ts` | /site/pages 仅静态示例路径；真实多页管理在编辑器内 |
| D05 ⟨· 加载⟩ | D05 网站 · 页面 · 加载 | 2288:113844 | 1 | 未实现 | — | 无加载态（服务端直出，无 loading.tsx/骨架） |
| D05 ⟨· 空⟩ | D05 网站 · 页面 · 空 | 2288:114157 | 1 | 部分 | `apps/admin/src/app/site/pages/page.tsx` | 空态仅占位文案 |
| D05 ⟨· 出错⟩ | D05 网站 · 页面 · 出错 | 2288:114457 | 1 | 未实现 | — | 无出错态与重试 |
| D06 | D06 网站 · 主题 · Theme | 7:629 | 1 | 部分 | `apps/admin/src/app/site/theme/page.tsx`<br>`apps/admin/src/app/site/theme/theme-catalog.tsx`<br>`apps/admin/src/app/editor/theme-panel.tsx` | 主题页为只读目录，保存在编辑器样式面板 |
| D07 | D07 网站 · 域名 · Domains | 7:793 | 1 | 部分 | `apps/admin/src/app/site/domains/page.tsx` | 仅静态 DNS 指引，无域名添加/验证/TLS 流程 |
| D07 ⟨d/⟩ | D07 · 域名归属 / d/www/detail 等 | 415:170633, 415:173803, 415:173847 …(+33) | 36 | 未实现 | — | 域名归属验证、TLS、挑战/拒绝/回执等子流程均无界面 |
| D07 ⟨T0⟩ | D07 · 域名 · 当前企业未完成验证（T0） | 2061:100614 | 1 | 部分 | `apps/admin/src/app/site/domains/page.tsx` | 有 T0 提示文案，未读取真实 KYB 状态 |
| D08 | D08 网站 · 发布记录 · Releases | 7:1044 | 1 | 部分 | `apps/admin/src/app/site/releases/page.tsx` | 发布记录为静态清单+空表，未读取真实 release |
| D08 ⟨审阅发布记录⟩ | D08 · 审阅发布记录 / v18 等 | 1184:155174, 1184:155203 | 2 | 未实现 | — | 无发布版本审阅视图（qa-report 仅 API） |
| D08 ⟨· 加载⟩ | D08 网站 · 发布记录 · 加载 | 2288:114753 | 1 | 未实现 | — | 无加载态 |
| D08 ⟨· 空⟩ | D08 网站 · 发布记录 · 空 | 2288:115027 | 1 | 已实现 | `apps/admin/src/app/site/releases/page.tsx` | 有空记录说明 |
| D08 ⟨· 出错⟩ | D08 网站 · 发布记录 · 出错 | 2288:115290 | 1 | 未实现 | — | 无出错态 |
| D09 | D09 产品 · Products | 8:727 | 1 | 部分 | `apps/admin/src/components/desktop/catalog-products.tsx`<br>`apps/admin/src/app/products/page.tsx` | 产品主表默认空，无真实列表与编辑 |
| D09 ⟨· 加载⟩ | D09 产品 · 加载 | 2288:115549 | 1 | 已实现 | `apps/admin/src/components/desktop/catalog-products.tsx` | 有骨架屏加载态 |
| D09 ⟨· 空⟩ | D09 产品 · 空 | 2288:115843 | 1 | 已实现 | `apps/admin/src/components/desktop/catalog-products.tsx` | 有诚实空态 |
| D09 ⟨· 出错⟩ | D09 产品 · 出错 | 2288:116124 | 1 | 已实现 | `apps/admin/src/components/desktop/catalog-products.tsx` | 有出错提示与重试 |
| D10 | D10 资料与事实 · Facts | 8:971 | 1 | 部分 | `apps/admin/src/components/desktop/catalog-facts.tsx`<br>`apps/admin/src/app/facts/page.tsx` | 进件与候选事实表为空壳，确认/驳回无交互 |
| D10 ⟨· 加载⟩ | D10 资料与事实 · 加载 | 2288:116401 | 1 | 已实现 | `apps/admin/src/components/desktop/catalog-facts.tsx` | 有骨架屏加载态 |
| D10 ⟨· 空⟩ | D10 资料与事实 · 空 | 2288:116691 | 1 | 已实现 | `apps/admin/src/components/desktop/catalog-facts.tsx` | 有诚实空态 |
| D10 ⟨· 出错⟩ | D10 资料与事实 · 出错 | 2288:116968 | 1 | 已实现 | `apps/admin/src/components/desktop/catalog-facts.tsx` | 有出错提示与重试 |
| D11 | D11 素材 · Assets | 8:1205 | 1 | 部分 | `apps/admin/src/components/desktop/catalog-assets.tsx`<br>`apps/admin/src/app/assets/page.tsx` | 素材网格空态，上传仅本地选择未入库 |
| D11 ⟨· 加载⟩ | D11 素材 · 加载 | 2288:117241 | 1 | 已实现 | `apps/admin/src/components/desktop/catalog-assets.tsx` | 有骨架屏加载态 |
| D11 ⟨· 空⟩ | D11 素材 · 空 | 2288:117476 | 1 | 已实现 | `apps/admin/src/components/desktop/catalog-assets.tsx` | 有诚实空态 |
| D11 ⟨· 出错⟩ | D11 素材 · 出错 | 2288:117698 | 1 | 已实现 | `apps/admin/src/components/desktop/catalog-assets.tsx` | 有出错提示与重试 |
| D12 | D12 营销 · 账号 · Social Accounts | 8:1398 | 1 | 部分 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx` | 营销分区为空表壳+占位抽屉，未接聚合商 |
| D12 ⟨· 加载⟩ | D12 营销 · 账号 · 加载 | 2288:117916 | 1 | 未实现 | — | 无加载态（服务端直出，无 loading.tsx/骨架） |
| D12 ⟨· 空⟩ | D12 营销 · 账号 · 空 | 2288:118126 | 1 | 已实现 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx` | 仅诚实空态 |
| D12 ⟨· 出错⟩ | D12 营销 · 账号 · 出错 | 2288:118320 | 1 | 未实现 | — | 无出错态与重试 |
| D13 | D13 营销 · 内容计划 · Content Plan | 9:1035 | 1 | 部分 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx` | 营销分区为空表壳+占位抽屉，未接聚合商 |
| D13 ⟨· 加载⟩ | D13 营销 · 内容计划 · 加载 | 2290:114887 | 1 | 未实现 | — | 无加载态（服务端直出，无 loading.tsx/骨架） |
| D13 ⟨· 空⟩ | D13 营销 · 内容计划 · 空 | 2290:115129 | 1 | 已实现 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx` | 仅诚实空态 |
| D13 ⟨· 出错⟩ | D13 营销 · 内容计划 · 出错 | 2290:115358 | 1 | 未实现 | — | 无出错态与重试 |
| D14 | D14 营销 · 帖子 · Posts | 9:1255 | 1 | 部分 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx` | 营销分区为空表壳+占位抽屉，未接聚合商 |
| D14 ⟨· 加载⟩ | D14 营销 · 帖子 · 加载 | 2290:115577 | 1 | 未实现 | — | 无加载态（服务端直出，无 loading.tsx/骨架） |
| D14 ⟨· 空⟩ | D14 营销 · 帖子 · 空 | 2290:115804 | 1 | 已实现 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx` | 仅诚实空态 |
| D14 ⟨· 出错⟩ | D14 营销 · 帖子 · 出错 | 2290:116018 | 1 | 未实现 | — | 无出错态与重试 |
| D15 | D15 营销 · 自动化授权 · Grants | 9:1468 | 1 | 部分 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx` | 授权页空表+签署占位抽屉，无真实授权 |
| D15 ⟨GRANT⟩ | D15 / GRANT / ACK / REVIEW · 询盘首封撤销核对 等 | 1695:98675, 1695:98822, 1695:98968 …(+2) | 5 | 未实现 | — | 首封撤销/到期续签/回执子流程未实现 |
| D15 ⟨· 加载⟩ | D15 营销 · 自动化授权 · 加载 | 2290:116222 | 1 | 未实现 | — | 无加载态（服务端直出，无 loading.tsx/骨架） |
| D15 ⟨· 空⟩ | D15 营销 · 自动化授权 · 空 | 2290:116475 | 1 | 已实现 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx` | 仅诚实空态 |
| D15 ⟨· 出错⟩ | D15 营销 · 自动化授权 · 出错 | 2290:116715 | 1 | 未实现 | — | 无出错态与重试 |
| D15 ⟨自主度与升级建议⟩ | D15 自动化授权 · 自主度与升级建议 | 2294:303 | 1 | 未实现 | — | 无自主度分级与升级建议 |
| D16 | D16 数据 · Analytics | 9:1692 | 1 | 部分 | `apps/admin/src/app/analytics/overview-panel.tsx`<br>`apps/admin/src/app/analytics/traffic-sources.tsx`<br>`apps/admin/src/app/analytics/page.tsx` | 指标卡全“待接入”，仅流量来源读真实数据 |
| D16 ⟨P.⟩ | D16–D47 period / D16 / P.initial 等 | 1925:122018, 1925:122175, 1925:122332 | 3 | 部分 | `apps/admin/src/app/analytics/overview-panel.tsx` | 有 7/30/90 天区间切换，无按日/空期间态 |
| D16 ⟨/ day⟩ | D16–D47 period / D16 / day | 1925:122489 | 1 | 未实现 | — | 无按日明细视图 |
| D16 ⟨/ empty⟩ | D16–D47 period / D16 / empty | 1925:122714 | 1 | 部分 | `apps/admin/src/app/analytics/traffic-sources.tsx` | 仅流量来源空列表 |
| D16 ⟨/ D47 /⟩ | D16–D47 period / D47 / P.initial 等 | 1925:122946, 1925:123103, 1925:123260 …(+2) | 5 | 未实现 | — | D47 期间切换态无桌面实现 |
| D17 | D17 钱包与用量 · Wallet | 10:1362 | 1 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx` | 余额/流水为诚实空态，充值/预算为占位抽屉 |
| D17 ⟨· 加载⟩ | D17 钱包与用量 · 加载 | 2290:116945 | 1 | 未实现 | — | 无加载态（服务端直出，无 loading.tsx/骨架） |
| D17 ⟨· 空⟩ | D17 钱包与用量 · 空 | 2290:117230 | 1 | 已实现 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx` | 仅诚实空态 |
| D17 ⟨· 出错⟩ | D17 钱包与用量 · 出错 | 2290:117502 | 1 | 未实现 | — | 无出错态与重试 |
| D18 | D18 设置 · 成员与权限 · Members | 10:1580 | 1 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | 成员表空态+RBAC 矩阵只读，邀请为占位抽屉 |
| D18 ⟨· 加载⟩ | D18 设置 · 成员与权限 · 加载 | 2290:117764 | 1 | 未实现 | — | 无加载态（服务端直出，无 loading.tsx/骨架） |
| D18 ⟨· 空⟩ | D18 设置 · 成员与权限 · 空 | 2290:118188 | 1 | 已实现 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | 仅诚实空态 |
| D18 ⟨· 出错⟩ | D18 设置 · 成员与权限 · 出错 | 2290:118593 | 1 | 未实现 | — | 无出错态与重试 |
| D19 | D19 设置 · 企业验证 · Verification | 10:1956 | 1 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | 企业验证步骤条与材料只读，提交为占位抽屉 |
| D20 | D20 设置 · 审计日志 · Audit Log | 10:2114 | 1 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | 审计日志空表+日期筛选，导出为占位抽屉 |
| D20 ⟨商户审计导出⟩ | D20 · 商户审计导出 · 选择范围 等 | 2110:104642, 2110:104974, 2110:105306 …(+3) | 6 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | 导出抽屉仅状态说明，无范围/预览/二次验证/回执 |
| D20 ⟨Merchant audit · Log⟩ | D20 EN · Merchant audit · Log | 2134:103808 | 1 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | 英文日志视图同中文，空表 |
| D20 ⟨Merchant audit⟩ | D20 EN · Merchant audit · Scope 等 | 2134:103928, 2134:103937, 2134:103952 …(+3) | 6 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | 导出抽屉仅占位 |
| D21 | D21 可视化编辑器 · Editor | 11:1623 | 1 | 已实现 | `apps/admin/src/app/editor/editor-client.tsx`<br>`apps/admin/src/app/editor/lifecycle-panel.tsx`<br>`apps/admin/src/app/editor/actions.ts`<br>`apps/admin/src/server/editor-publish.ts` | Puck 编辑器含自动保存/锁/版本/多页/发布 |
| D22 | D22 经营助手 · AI Assistant | 11:1724 | 1 | 未实现 | — | 无经营助手页面（导航无入口） |
| D23 | D23 报价单编辑 · Quote Editor | 11:1849 | 1 | 部分 | `apps/admin/src/components/desktop/sales-quotes.tsx` | 报价编辑抽屉为结构预览，发送/保存/PDF 按钮禁用 |
| D23 ⟨Q-2026-0142⟩ | D23 · Q-2026-0142 / PDF 等 | 1184:156492, 1184:156507, 1184:156521 …(+10) | 13 | 未实现 | — | PDF/保存失败/审批/条款编辑等状态未实现 |
| D24 | D24 产品编辑 · Product Detail | 26:1777 | 1 | 部分 | `apps/admin/src/components/desktop/catalog-products.tsx`<br>`apps/admin/src/components/desktop/catalog-data.ts` | D24 为只读结构预览抽屉 |
| D24 ⟨product-⟩ | D24 · 产品 · product-sync · 确认 等 | 165:73382, 165:73416, 165:73445 …(+9) | 12 | 未实现 | — | 同步/分享/保存确认-失败-回执-加载四态未实现 |
| D25 | D25 客户详情 · Customer | 26:2004 | 1 | 部分 | `apps/admin/src/components/desktop/sales-customers.tsx` | 客户详情抽屉为空档案结构 |
| D25 ⟨privacy⟩ | D25 · 客户 · privacy · 确认 等 | 165:73742, 165:73776, 165:73805 …(+1) | 4 | 未实现 | — | 隐私导出/删除确认流程未实现 |
| D26 | D26 收款单详情 · Payment Request | 26:2181 | 1 | 未实现 | `apps/admin/src/server/payment-request-status.ts` | 收款单详情无界面，仅有状态 API |
| D26 ⟨payment-⟩ | D26 · 收款单 · payment-copy · 确认 等 | 165:73850, 165:73881, 165:73910 …(+21) | 24 | 未实现 | — | 复制/分享/提醒/编辑/线下/取消各四态均无界面 |
| D27 | D27 设置 · 公司资料 · Company | 26:2329 | 1 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx`<br>`apps/admin/src/app/facts/company-story.tsx` | 公司资料只读卡片，编辑为占位 |
| D27 ⟨company-save⟩ | D27 · 公司资料 · company-save · 确认 等 | 165:74641, 165:74672, 165:74701 …(+1) | 4 | 未实现 | — | 保存确认/失败/回执/加载未实现 |
| D28 | D28 设置 · 通知 · Notifications | 27:2080 | 1 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx`<br>`apps/admin/src/app/settings/inquiry-preferences.tsx` | 通知矩阵全“未配置”，询盘偏好仅只读 |
| D28 ⟨notice-save⟩ | D28 · 通知 · notice-save · 确认 等 | 165:74746, 165:74777, 165:74806 …(+1) | 4 | 未实现 | — | 通知保存四态未实现 |
| D29 | D29 帮助中心 · Help Center | 27:2298 | 1 | 部分 | `apps/admin/src/app/settings/support-ticket.tsx`<br>`apps/admin/src/app/settings/page.tsx` | 帮助中心文章/指南无界面（仅 help API） |
| D29 ⟨support-ticket⟩ | D29 · 帮助中心 · support-ticket · 确认 等 | 165:74851, 165:74885, 165:74914 …(+1) | 4 | 已实现 | `apps/admin/src/app/settings/support-ticket.tsx` | 工单提交含校验/失败重试/回执/提交中 |
| D30 | D30 钱包 · 账单与发票 · Billing | 27:2461 | 1 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx` | 账单发票空表，开票为占位抽屉 |
| D30 ⟨invoice-apply⟩ | D30 · 账单与发票 · invoice-apply · 确认 等 | 165:74959, 165:74993, 165:75022 …(+1) | 4 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx` | 开票抽屉仅占位说明，无确认/失败/回执 |
| D31 | D31 AI 建站 · 新建站点向导 等 | 27:2652, 160:38007, 160:38083 …(+2) | 5 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx`<br>`apps/admin/src/app/onboarding/onboarding-industry-confirm.tsx` | 开通向导含选行业/市场/主题/草稿，生成为本地态 |
| D31 ⟨Wizard summary⟩ | D31 / Wizard summary row | 161:38896 | 1 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 有步骤条，无汇总行 |
| D31 ⟨站点规划与预计消耗⟩ | D31 AI 建站 · 站点规划与预计消耗 | 2294:1131 | 1 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 费用预估显示“待接入” |
| D32 | D32 网站 · 模板中心 · Templates 等 | 36:2324, 165:75454 | 2 | 部分 | `apps/admin/src/app/site/theme/theme-catalog.tsx`<br>`apps/renderer/src/builtin-themes.ts` | 主题页列出全部内置主题，无模板中心卡片/筛选/切换 |
| D32 ⟨询盘配色⟩ | D32 · T01 当前模板 · 询盘配色 / 默认靛蓝 等 | 165:79755, 165:79777 | 2 | 未实现 | — | 无当前模板配色切换 |
| D32 ⟨筛选⟩ | D32 · 筛选 / 全部 · 浅色 / 5 套 等 | 165:81774, 165:82350, 165:82924 …(+26) | 29 | 未实现 | — | 无行业×明暗筛选 |
| D32 ⟨完整站套件索引⟩ | D32 · 完整站套件索引 / 10 行业 × 8 桌面页 | 254:72051 | 1 | 部分 | `apps/renderer/src/builtin-site-templates.ts` | 渲染器有 T03–T10 八页模板，后台无索引 |
| D32 ⟨T02 小家电预览⟩ | D32 · T02 小家电预览 / 返回小家电 · 不限 等 | 2115:102280, 2126:102863 | 2 | 部分 | `apps/admin/src/app/site/theme/theme-catalog.tsx` | 无模板预览返回流程 |
| D33 | D33 询盘详情与双语回复工作台 · Inquiry & Reply Studio | 46:4288 | 1 | 部分 | `apps/admin/src/components/desktop/sales-inquiries.tsx`<br>`apps/admin/src/app/inquiries/message-action.ts` | 双语回复工作台为结构抽屉，起草/发送禁用 |
| D33 ⟨INQ-2026-0189⟩ | D33 · INQ-2026-0189 / junk 等 | 1184:177080, 1184:177094, 1184:177108 …(+7) | 10 | 未实现 | — | 垃圾/隔离/转报价/备注/附件/审批/拦截等态未实现 |
| D34 | D34 多渠道实时客服工作台 · Live Chat & WhatsApp Inbox | 46:4424 | 1 | 部分 | `apps/admin/src/app/live-chat/page.tsx` | 实时客服仅引导页与空态，无会话收件箱 |
| D34 ⟨· 加载⟩ | D34 多渠道实时客服工作台 · 加载 | 2290:118994 | 1 | 未实现 | — | 无加载态 |
| D34 ⟨· 空⟩ | D34 多渠道实时客服工作台 · 空 | 2290:119201 | 1 | 部分 | `apps/admin/src/app/live-chat/page.tsx` | 有空态引导 |
| D34 ⟨· 出错⟩ | D34 多渠道实时客服工作台 · 出错 | 2290:119398 | 1 | 未实现 | — | 无出错态 |
| D35 | D35 资料进件解析与表格列映射确认 · Document Parsing & Mapping | 46:4564 | 1 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx`<br>`apps/admin/src/components/desktop/catalog-facts.tsx` | 有上传队列/进件抽屉，无解析结果与列映射 |
| D36 | D36 事实账本批量核验与术语库 · Fact Ledger Audit & Glossary | 46:4703 | 1 | 部分 | `apps/admin/src/components/desktop/catalog-facts.tsx` | D36 批量复核区为步骤条+空抽屉 |
| D37 | D37 AI 对话改站与整批补丁预览 · AI Site Copilot & Patch Diff | 46:4820 | 1 | 部分 | `apps/admin/src/app/editor/ai-panel.tsx`<br>`apps/admin/src/editor/ai-edit.ts` | AI 一句话改站+审查/撤销已有，无整批跨页补丁 diff |
| D38 | D38 网站发布前自动质检与上线闸门 · Pre-Publish QA Gate | 47:4604 | 1 | 部分 | `apps/admin/src/app/editor/editor-client.tsx`<br>`apps/admin/src/server/editor-publish.ts`<br>`apps/admin/src/server/release-qa-report.ts`<br>`apps/admin/src/app/site/releases/page.tsx` | 发布时质检不过即阻断，无独立质检闸门页 |
| D39 | D39 社媒图文视频制作工作台 · Social Media Creative Studio | 47:4739 | 1 | 未实现 | — | 无社媒图文视频制作工作台 |
| D40 | D40 对账流水、水单核销与拒付争议举证 · Reconciliation & Disputes | 47:4853 | 1 | 部分 | `apps/admin/src/app/quotes/dispute-evidence.tsx`<br>`apps/admin/src/app/quotes/page.tsx` | 仅争议举证清单只读，无对账流水/水单核销 |
| D40 ⟨· 加载⟩ | D40 对账流水、水单核销与拒付争议举证 · 加载 | 2290:119582 | 1 | 部分 | `apps/admin/src/app/quotes/dispute-evidence.tsx` | 举证清单有读取中 |
| D40 ⟨· 空⟩ | D40 对账流水、水单核销与拒付争议举证 · 空 | 2290:119765 | 1 | 部分 | `apps/admin/src/app/quotes/dispute-evidence.tsx` | 举证清单空态 |
| D40 ⟨· 出错⟩ | D40 对账流水、水单核销与拒付争议举证 · 出错 | 2290:119940 | 1 | 部分 | `apps/admin/src/app/quotes/dispute-evidence.tsx` | 举证清单失败态 |
| D41 | D41 自动化工作流监控与人工审批中心 · Workflows & Approvals | 47:4977 | 1 | 部分 | `apps/admin/src/app/automation/page.tsx` | 自动化页仅三张入口卡，无工作流监控/审批 |
| D41 ⟨· 加载⟩ | D41 自动化工作流监控与人工审批中心 · 加载 | 2290:120100 | 1 | 未实现 | — | 无 |
| D41 ⟨· 空⟩ | D41 自动化工作流监控与人工审批中心 · 空 | 2290:120292 | 1 | 未实现 | — | 无 |
| D41 ⟨· 出错⟩ | D41 自动化工作流监控与人工审批中心 · 出错 | 2290:120473 | 1 | 未实现 | — | 无 |
| D42 | D42 设置 · 模型路由偏好与数据合规权利 · AI Routing & Privacy | 47:5094 | 1 | 未实现 | — | 模型路由偏好与合规权利整页未实现 |
| D42 ⟨task routes⟩ | D42 task routes / DE / HOME 等 | 1925:96637, 1925:96670, 1925:96722 …(+109) | 112 | 未实现 | — | 按任务路由/预算/拦截 90 态均未实现 |
| D42 ⟨consent v1.3⟩ | D42 consent v1.3 / DE / UP12 等 | 2075:100627, 2075:100658, 2075:100689 …(+15) | 18 | 未实现 | — | 同意书 v1.3 签署/撤回/成员确认未实现 |
| D43 | D43 设置 · 品牌视觉、语气禁词与自托管字体 · Brand Profile | 56:4915 | 1 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx`<br>`apps/admin/src/app/settings/logo-preflight.tsx` | 品牌分区只读+Logo 预检，无语气禁词/自托管字体 |
| D44 | D44 素材修图与 AI 场景合成工作台 · Asset & Scene Studio | 56:4998 | 1 | 未实现 | — | 无素材修图与 AI 场景合成工作台 |
| D45 | D45 多语言翻译矩阵与过期译文同步 · Localization Matrix | 56:5087 | 1 | 部分 | `apps/admin/src/app/editor/locale-coverage.tsx` | 编辑器有页面语种覆盖(R1 三行)，无翻译矩阵 |
| D45 ⟨fact version⟩ | D45 fact version / D / baseline 等 | 1933:188955, 1933:189003, 1933:189051 …(+19) | 22 | 未实现 | — | 事实版本过期译文同步各态未实现 |
| D46 | D46 商机管道看板与订单发货尾款跟踪 · Deals & Fulfillment | 56:5195 | 1 | 部分 | `apps/admin/src/app/customers/open-deals/open-deals.tsx`<br>`apps/admin/src/app/customers/follow-ups/due-follow-ups.tsx`<br>`apps/admin/src/app/customers/reschedule/deal-reschedule.tsx` | 有未结商机/到期跟进/改期，无看板与发货尾款 |
| D46 ⟨个人跟进任务⟩ | D46 / 个人跟进任务 / choose 等 | 2092:101751, 2092:101776, 2092:101801 …(+8) | 11 | 部分 | `apps/admin/src/app/customers/follow-ups/due-follow-ups.tsx`<br>`apps/admin/src/app/customers/reschedule/deal-reschedule.tsx` | 有到期跟进与改期，缺指派/回执/拒绝/完成 |
| D46 ⟨· 加载⟩ | D46 商机管道看板与订单发货尾款跟踪 · 加载 | 2290:120642 | 1 | 部分 | `apps/admin/src/app/customers/open-deals/open-deals.tsx` | 列表有读取态 |
| D46 ⟨· 空⟩ | D46 商机管道看板与订单发货尾款跟踪 · 空 | 2290:120823 | 1 | 部分 | `apps/admin/src/app/customers/open-deals/open-deals.tsx` | 列表空态 |
| D46 ⟨· 出错⟩ | D46 商机管道看板与订单发货尾款跟踪 · 出错 | 2290:120991 | 1 | 部分 | `apps/admin/src/app/customers/open-deals/open-deals.tsx` | 列表失败态 |
| D47 | D47 询盘七步漏斗、社媒 ROI 与经营周报 · Funnel & Weekly Report | 56:5303 | 1 | 部分 | `apps/admin/src/app/mobile/analytics/mobile-analytics-detail.tsx`<br>`apps/admin/src/app/analytics/traffic-sources.tsx` | 桌面无漏斗/周报，仅手机端漏斗与流量来源 |
| D47 ⟨社媒效果⟩ | D47 数据 · 社媒效果与平台对比 | 2294:1555 | 1 | 未实现 | — | 社媒效果与平台对比未实现 |
| D48 | D48 设置 · 登录设备管理、通行密钥与自助诊断工单 · Security & Diagnostics | 56:5385 | 1 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | 两步验证抽屉为待接入占位，无设备/通行密钥/诊断 |
| D49 | D49 询盘垃圾隔离箱、自动分配规则与退信抑制名单 · Inquiry Rules 等 | 60:5241, 1184:177242, 1184:177260 …(+7) | 10 | 未实现 | — | 无询盘隔离箱/分配规则/退信抑制界面 |
| D50 | D50 常驻 AI 经营助手抽屉（带权限确认卡）与支持工单聊天 · Copilot & Ticket Chat | 60:5324 | 1 | 未实现 | — | 无常驻 AI 助手抽屉与工单聊天 |
| D51 | D51 收款渠道凭据配置、沙箱过关切正式与白名单链接页 · PSP Onboarding | 60:5412 | 1 | 未实现 | — | 无收款渠道凭据/沙箱切正式界面（报价内连接按钮禁用） |
| D52 | D52 编辑器具体操作 · 素材选图防伪拦截、行内 AI 改写与版本差异恢复 | 60:5495 | 1 | 已实现 | `apps/admin/src/editor/fields.tsx`<br>`apps/admin/src/editor/factual-photo-guard.ts`<br>`apps/admin/src/app/editor/saved-versions.tsx`<br>`apps/admin/src/app/editor/ai-panel.tsx` | 选图防伪拦截/版本差异恢复已有；AI 改写为整页面板 |
| D53 | D53 产品批量操作、完整度上架门禁与自定义属性管理 · Batch & Attributes | 60:5581 | 1 | 部分 | `apps/admin/src/app/products/custom-attributes/new/custom-attribute.tsx`<br>`apps/admin/src/server/product-category-label.ts` | 自定义属性创建已落库，无批量操作/上架门禁 |
| D53 ⟨未经评估品类⟩ | D53 产品 · 未经评估品类提示 | 2294:641 | 1 | 部分 | `apps/admin/src/server/product-category-label.ts` | 有品类标签服务，提示条未见界面 |
| FRZ09/T ⟨模板预览⟩ | FRZ09 · T03 工业机械 · 模板预览 等 | 161:38903, 161:40434, 161:41222 …(+7) | 10 | 部分 | `apps/admin/src/app/site/theme/theme-catalog.tsx`<br>`apps/renderer/src/builtin-site-templates.ts` | 仅主题目录与渲染器模板，无预览页 |
| FRZ09/T ⟨换用确认⟩ | FRZ09 · T03 工业机械 · 换用确认 等 | 161:40156, 161:42010, 161:42833 …(+6) | 9 | 未实现 | — | 无换用模板确认 |
| FRZ09/T | FRZ09 · T0 · 预览短视频，选择交付方式 等 | 237:63461, 237:63620, 237:63778 …(+5) | 8 | 未实现 | — | 模板预览/换用确认与短视频公开发布均无后台界面 |
| FRZ09/misc | FRZ09 · 草稿确认回执（原型演示） 等 | 161:40299, 161:40321, 161:40387 …(+2) | 5 | 未实现 | — | 原型演示/验收入口/社区模板授权复核无界面 |
| FRZ09/A | FRZ09 · A1 · 让助手处理一件事 等 | 237:33923, 237:34094, 237:34247 …(+5) | 8 | 未实现 | — | 经营助手 A1–A8 无界面 |
| RD02 | RD02 · 导入结果与失败行 | 237:35151 | 1 | 部分 | `apps/admin/src/app/customers/import/contact-import.tsx` | 导入后仅显示已导入/跳过计数，无失败行 |
| RD08 | RD08 · 移交客户跟进 | 237:35322 | 1 | 未实现 | — | 无客户跟进移交 |
| 站点交付 ⟨gate⟩ | 站点交付 · gate · 发布前检查 · v19 | 237:35882 | 1 | 部分 | `apps/admin/src/app/editor/editor-client.tsx`<br>`apps/admin/src/server/editor-publish.ts` | 质检不过阻断发布，无清单页 |
| 站点交付 ⟨fix⟩ | 站点交付 · fix · 修复站内链接 | 237:35928 | 1 | 未实现 | — | 无站内链接修复 |
| 站点交付 ⟨ready⟩ | 站点交付 · ready · 质检完成 · v19 等 | 237:35963, 237:74877 | 2 | 部分 | `apps/admin/src/app/editor/editor-client.tsx` | 发布成功回执，无质检完成页 |
| 站点交付 ⟨schedule⟩ | 站点交付 · schedule · 定时发布 | 237:36001 | 1 | 未实现 | — | 无定时发布 |
| 站点交付 ⟨compare⟩ | 站点交付 · compare · 对比发布版本 | 237:50287 | 1 | 部分 | `apps/admin/src/app/editor/lifecycle-panel.tsx`<br>`apps/admin/src/server/editor-lifecycle.ts` | 有草稿版本 diff，非发布版本对比 |
| 站点交付 ⟨revert⟩ | 站点交付 · revert16 · 以 v16 为来源重新发布？ 等 | 237:50359, 237:50393, 237:50415 …(+3) | 6 | 未实现 | — | 无以旧版本重新发布/回滚 |
| 站点交付 ⟨domain⟩ | 站点交付 · domainManage · 主域与健康检查 等 | 237:50667, 237:50705 | 2 | 未实现 | — | 无主域健康检查/解绑 |
| 站点交付 ⟨detached⟩ | 站点交付 · detached · 已解除示例绑定 | 237:50731 | 1 | 未实现 | — | 无解绑 |
| 站点交付 ⟨tier⟩ | 站点交付 · tier · 当前仅可使用平台子域 | 237:50753 | 1 | 部分 | `apps/admin/src/app/site/domains/page.tsx` | 仅 T0 文案 |
| 站点交付 ⟨locqa⟩ | 站点交付 · locqa · 译文质量与版本报告 | 237:50855 | 1 | 部分 | `apps/admin/src/app/editor/locale-coverage.tsx` | 仅语种覆盖，无译文质量报告 |
| 站点交付 ⟨· page⟩ | 站点交付 · pageNew · 新建草稿页面 等 | 237:50972, 237:51014 | 2 | 已实现 | `apps/admin/src/app/editor/lifecycle-panel.tsx`<br>`apps/admin/src/server/editor-lifecycle.ts` | 新建页面/路由设置已实现 |
| 站点交付 ⟨themeSaved⟩ | 站点交付 · themeSaved · 主题已保存到演练草稿 | 237:51052 | 1 | 已实现 | `apps/admin/src/app/editor/theme-panel.tsx` | 整站样式入库保存 |
| 站点交付 ⟨stat⟩ | 站点交付 · stat · 站点统计设置 等 | 237:52366, 237:52400 | 2 | 未实现 | — | 无站点统计设置 |
| 站点交付 | 站点交付 · factGate14 · 候选 v14 仍被事实校验阻断 等 | 237:74847, 237:74903 | 2 | 部分 | `apps/admin/src/app/editor/editor-client.tsx`<br>`apps/admin/src/app/editor/lifecycle-panel.tsx`<br>`apps/admin/src/server/editor-publish.ts` | 编辑器内发布/质检阻断已有，缺定时/回滚发布/域名/统计 |
| 站点交付 ⟨rev13⟩ | 站点交付 · rev13 · 恢复到稳定版本 v13？ | 237:74929 | 1 | 未实现 | — | 无发布版本回滚 |
| 站点交付 ⟨rolled13⟩ | 站点交付 · rolled13 · 已恢复 v13（模拟） | 237:74955 | 1 | 未实现 | — | 无发布版本回滚 |
| 站点交付 ⟨newNav⟩ | 站点交付 · newNav · 站点维护台 | 237:78911 | 1 | 部分 | `apps/admin/src/app/site/page.tsx` | 站点总览为入口卡 |
| 站点交付 ⟨context⟩ | 站点交付 · contextcategory · 产品中心 · 页面设置 等 | 237:78965, 237:78999, 237:79033 …(+2) | 5 | 部分 | `apps/admin/src/app/seo/seo-workbench.tsx` | SEO 工作台逐页标题摘要，无页面设置面板 |
| 站点交付 ⟨· restore⟩ | 站点交付 · restored · 恢复草稿到 v13.0？ 等 | 237:133093, 237:133119 | 2 | 已实现 | `apps/admin/src/app/editor/saved-versions.tsx`<br>`apps/admin/src/server/editor-lifecycle.ts` | 恢复草稿为新修订已实现 |
| 站点交付 ⟨R107⟩ | 站点交付 · R107 / v16 · 新报告阻断 等 | 1925:121853, 1925:121889, 1925:121925 …(+3) | 6 | 未实现 | — | 质检报告档案无界面（仅 API） |
| FRZ09/TD | FRZ09 · TD1 · 允许上传到 TikTok 草稿箱？ 等 | 237:64077, 237:64233, 237:64385 …(+3) | 6 | 未实现 | — | TikTok 草稿箱上传确认/回执未实现 |
| RD01 | RD01 · 运营待办 | 237:66982 | 1 | 未实现 | — | 无运营待办视图 |
| RD03 | RD03 · 核对失败行 | 237:67161 | 1 | 未实现 | — | 无失败行核对 |
| RD04 | RD04 · 失败行已修正 | 237:67331 | 1 | 未实现 | — | 无失败行修正 |
| RD05 | RD05 · 文件未进入解析 | 237:67488 | 1 | 未实现 | `apps/admin/src/app/api/parse-jobs/[jobId]/retry/route.ts` | 解析重试仅 API，无界面 |
| RD06 | RD06 · 唯一证据与引用影响 | 237:67644 | 1 | 未实现 | — | 无唯一证据引用影响 |
| RD07 | RD07 · 证据缺失处理 | 237:67804 | 1 | 未实现 | — | 无证据缺失处理 |
| RD09 | RD09 · 接手后的跟进清单 | 237:67964 | 1 | 部分 | `apps/admin/src/app/customers/follow-ups/due-follow-ups.tsx` | 有到期跟进列表，无接手清单 |
| RD10 | RD10 · 修订报价并保留旧版 | 237:69498 | 1 | 未实现 | — | 无报价修订版本 |
| RD11 | RD11 · 当前角色不能发送 | 237:69669 | 1 | 未实现 | — | 无角色发送拦截态 |
| RD12 | RD12 · 报价版本已更新 | 237:69833 | 1 | 未实现 | — | 无报价版本更新回执 |
| RD13 | RD13 · 水单与流水核对 | 237:69990 | 1 | 未实现 | — | 无水单流水核对 |
| RD14 | RD14 · 当前不能手工核销 | 237:70165 | 1 | 未实现 | — | 无手工核销拦截 |
| RD15 | RD15 · 匹配流水后的结果 | 237:70322 | 1 | 未实现 | — | 无流水匹配结果 |
| RD16 | RD16 · 查看分渠道送达 | 237:70486 | 1 | 部分 | `apps/admin/src/components/desktop/inquiries-notification-recovery.tsx` | 分渠道送达组件已写但未挂载 |
| RD17 | RD17 · 超时提醒已升级 | 237:71097 | 1 | 部分 | `apps/admin/src/app/inquiries/escalation/escalation.tsx` | 仅升级时限设置，无已升级事件视图 |
| RD18 | RD18 · 核对单笔用量 | 237:71254 | 1 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx` | 单笔用量为占位抽屉 |
| RD19 | RD19 · 账单争议与调整分录 | 237:71418 | 1 | 未实现 | — | 无账单争议与调整分录 |
| RD20 | RD20 · 余额为零时还能做什么 | 237:71582 | 1 | 未实现 | — | 无余额为零引导 |
| RD21 | RD21 · 漏斗、指标缺口与待办 | 237:71742 | 1 | 部分 | `apps/admin/src/app/mobile/analytics/mobile-analytics-detail.tsx` | 仅手机端漏斗，无指标缺口与待办 |
| RD22 | RD22 · 从经营周报处理待办 | 237:71906 | 1 | 未实现 | — | 无经营周报待办（周报收件人仅 API） |
| RD23 | RD23 · 规格变体与过期价格 | 237:72071 | 1 | 部分 | `apps/admin/src/components/desktop/products-content-states.tsx` | 变体/过期价格态组件已写但未挂载 |
| RD24 | RD24 · 回复被拦如何继续 | 237:72317 | 1 | 未实现 | — | 无回复被拦处理 |
| RD25 | RD25 · 客户数据导出与交接 | 237:72477 | 1 | 未实现 | — | 无客户数据导出交接 |
| RD26 | RD26 · 收款通道受限 | 237:72644 | 1 | 未实现 | — | 无收款通道受限态 |
| RD27 | RD27 · 退款金额与授权检查 | 237:72804 | 1 | 未实现 | — | 无退款金额与授权检查 |
| RD28 | RD28 · 等待机构退款回执 | 237:72975 | 1 | 未实现 | — | 无退款回执等待 |
| RD29 | RD29 · 周报的收件时间与语言 | 237:73132 | 1 | 未实现 | `apps/admin/src/app/api/reports/weekly/recipients/route.ts` | 周报收件设置仅 API，无界面 |
| FRZ09/S ⟨S1 ·⟩ | FRZ09 · S1 · 发布工作台 | 237:76397 | 1 | 部分 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx` | D14 帖子空表壳 |
| FRZ09/S ⟨S2 ·⟩ | FRZ09 · S2 · 签署前核对授权范围 | 237:76568 | 1 | 部分 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx` | 授权签署仅占位抽屉 |
| FRZ09/S | FRZ09 · S3 · 如何处理符合规则的帖子？ 等 | 237:76725, 237:76885, 237:77042 …(+12) | 15 | 未实现 | — | 社媒发布工作台闸门/排期/重试/撤销未实现 |
| FRZ09/W | FRZ09 · W1 · 资料抽取进度 等 | 237:122465, 237:122635, 237:122792 …(+6) | 9 | 未实现 | `apps/admin/src/app/api/parse-jobs/[jobId]/retry/route.ts` | 资料抽取进度/仅重试失败页无界面（仅 API） |
| FRZ09/W ⟨W7⟩ | FRZ09 · W7 · 网站草稿已生成，尚未上线 | 237:123708 | 1 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 向导 L05 生成草稿为本地态 |
| FRZ09/P | FRZ09 · P0 · 选择一套自动化配方 等 | 237:126557, 237:126723, 237:126876 …(+7) | 10 | 未实现 | `apps/admin/src/app/automation/page.tsx` | 自动化配方与流程画布未实现 |
| FRZ09/F0 | FRZ09 · F0 · 连接一个发布平台 | 237:133559 | 1 | 部分 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx` | 连接账号为占位抽屉 |
| FRZ09/F1 | FRZ09 · F1 · 核对 Facebook 主页 账号与范围 等 | 237:133746, 237:135002 | 2 | 未实现 | — | 平台账号范围核对/已连接回执未实现 |
| FRZ09/F2 | FRZ09 · F2 · 核对 Instagram 专业账号 账号与范围 等 | 237:133903, 237:135160 | 2 | 未实现 | — | 平台账号范围核对/已连接回执未实现 |
| FRZ09/F3 | FRZ09 · F3 · 核对 LinkedIn 公司页 账号与范围 等 | 237:134060, 237:135318 | 2 | 未实现 | — | 平台账号范围核对/已连接回执未实现 |
| FRZ09/F4 | FRZ09 · F4 · 核对 Pinterest 账号与范围 等 | 237:134217, 237:135476 | 2 | 未实现 | — | 平台账号范围核对/已连接回执未实现 |
| FRZ09/F5 | FRZ09 · F5 · 核对 YouTube 账号与范围 等 | 237:134374, 237:135634 | 2 | 未实现 | — | 平台账号范围核对/已连接回执未实现 |
| FRZ09/F6 | FRZ09 · F6 · 核对 TikTok 账号与范围 等 | 237:134531, 237:135792 | 2 | 未实现 | — | 平台账号范围核对/已连接回执未实现 |
| FRZ09/F7 | FRZ09 · F7 · 核对 X 账号与范围 等 | 237:134688, 237:135950 | 2 | 未实现 | — | 平台账号范围核对/已连接回执未实现 |
| FRZ09/F8 | FRZ09 · F8 · 核对 Threads 账号与范围 等 | 237:134845, 237:136108 | 2 | 未实现 | — | 平台账号范围核对/已连接回执未实现 |
| FRZ09/FH | FRZ09 · FH · 发帖权限异常，已暂停该账号 | 237:136266 | 1 | 未实现 | — | 账号异常/断开/导入流程未实现 |
| FRZ09/FD | FRZ09 · FD · 确认断开所选账号？ | 237:136418 | 1 | 未实现 | — | 账号异常/断开/导入流程未实现 |
| FRZ09/FDONE | FRZ09 · FDONE · 账号已断开，待发已取消 | 237:136565 | 1 | 未实现 | — | 账号异常/断开/导入流程未实现 |
| FRZ09/FR | FRZ09 · FR · 仅导入已发布内容 | 237:136712 | 1 | 未实现 | — | 账号异常/断开/导入流程未实现 |
| FRZ09/D ⟨· D0 ·⟩ | FRZ09 · D0 · 下一个四周，分别为谁发布？ | 237:137491 | 1 | 部分 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx` | D13 内容计划空表壳 |
| FRZ09/D ⟨· D1 ·⟩ | FRZ09 · D1 · 发布预告与单帖操作 | 237:137660 | 1 | 部分 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx` | D13 内容计划空表壳 |
| FRZ09/D | FRZ09 · D2 · 调整目标市场时段 等 | 237:137818, 237:137969, 237:138129 …(+31) | 34 | 未实现 | — | 内容日历/报价审批/D42 预设与供应商资格未实现 |
| FRZ09/V | FRZ09 · V0 · 选择作品类型与交付规格 等 | 237:138578, 237:138736, 237:138893 …(+1) | 4 | 未实现 | — | 视频生成派发与比对未实现 |
| FRZ09/SIG | FRZ09 · SIG · UL 认证说法缺证，不能排期 | 254:48006 | 1 | 未实现 | — | 认证说法缺证拦截未实现 |
| FRZ09/GALL | FRZ09 · GALL · 暂停本租户的全部自动化？ | 254:60748 | 1 | 部分 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx` | 一键停止全部自动化为占位抽屉 |
| FRZ09/GALLOFF | FRZ09 · GALLOFF · 本租户的全部自动化已暂停 | 254:60905 | 1 | 未实现 | — | 全部暂停回执未实现 |
| FRZ09/GKEEP | FRZ09 · GKEEP · 没有改变本租户自动化状态 | 254:61056 | 1 | 未实现 | — | 取消停用回执未实现 |
| 完整站套件 | 完整站套件 / T01 灯饰照明 等 | 254:71423, 254:71493, 254:71555 …(+7) | 10 | 部分 | `apps/renderer/src/builtin-site-templates.ts`<br>`apps/renderer/src/builtin-themes.ts` | 渲染器有行业 8 页模板，后台无完整站浏览入口 |
| FRZ09/EA | FRZ09 · EA · 编辑询盘未回复的提醒时间 等 | 254:72248, 254:72397 | 2 | 已实现 | `apps/admin/src/app/inquiries/escalation/escalation.tsx` | 未读提醒分钟数编辑/校验/保存核实已实现 |
| FRZ09/EAON | FRZ09 · EAON · 4 小时询盘提醒已启用 | 254:72548 | 1 | 部分 | `apps/admin/src/app/inquiries/escalation/escalation.tsx` | 可保存时限，无启用开关与已启用回执 |
| FRZ09/WSEL | FRZ09 · WSEL · 准备采用来源 B 的旧画册值？ | 254:72695 | 1 | 未实现 | — | 多来源取值选择未实现 |
| FRZ09/WSELECTED | FRZ09 · WSELECTED · 已记录人工选择来源 B | 254:72846 | 1 | 未实现 | — | 人工选择回执未实现 |
| FRZ09/WREJECT | FRZ09 · WREJECT · 候选已拒绝，不用于公开内容 | 254:72993 | 1 | 未实现 | — | 候选拒绝未实现 |
| FRZ09/TEN | FRZ09 · TEN · 第10条常规帖子仍需确认 | 254:73140 | 1 | 未实现 | — | 前10条确认未实现 |
| FRZ09/ELEVEN | FRZ09 · ELEVEN · 第10条已批准；常规第11条按授权自动 | 254:73287 | 1 | 未实现 | — | 授权内自动发布未实现 |
| RD33 | RD33 · 选择要导入的内容 | 254:89190 | 1 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 向导 L09 列出导入来源，无选择流程 |
| RD42 | RD42 · 分风险复核候选事实 | 254:89366 | 1 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 向导 L12 高风险事实确认卡为本地态 |
| RD43 | RD43 · 验证本人后再提交退款 | 254:89530 | 1 | 未实现 | — | 无退款前本人验证 |
| RD45 | RD45 · 切换正式前检查沙箱 | 254:89698 | 1 | 未实现 | — | 无沙箱检查 |
| FRZ09/RAT | FRZ09 · RAT0 · 媒体画布 · 1:1 等 | 254:89964, 254:90121, 254:90278 …(+2) | 5 | 未实现 | — | 媒体画布比例未实现 |
| FRZ09/VPICK | FRZ09 · VPICK · 选择已配置的视频模型 | 254:90749 | 1 | 未实现 | — | 视频模型选择未实现 |
| FRZ09/VB | FRZ09 · VB · 模型 B：生成前重新估价 | 254:90907 | 1 | 未实现 | — | 视频重新估价未实现 |
| FRZ09/VN | FRZ09 · VN · 未配置可用的视频模型 | 254:91058 | 1 | 未实现 | — | 无视频模型空态 |
| FRZ09/UNPUB | FRZ09 · UNPUB · 如何处理已公开的受影响帖子？ | 254:91205 | 1 | 未实现 | — | 受影响帖子撤下未实现 |
| FRZ09/UNOK | FRZ09 · UNOK · 原帖已由平台确认撤下 | 254:91358 | 1 | 未实现 | — | 撤下回执未实现 |
| FRZ09/UNMAN | FRZ09 · UNMAN · 请在平台内处理此帖 | 254:91497 | 1 | 未实现 | — | 平台内处理指引未实现 |
| RD34 | RD34 · 旧网站有页面不允许抓取 | 254:91640 | 1 | 未实现 | — | 无 robots 拒抓处理 |
| RD35 | RD35 · 旧站已从公开页继续 | 254:91797 | 1 | 未实现 | — | 无旧站续抓 |
| RD36 | RD36 · 阿里店铺链接不属于本店 | 254:91954 | 1 | 未实现 | — | 无阿里店铺归属校验 |
| RD37 | RD37 · 本店的阿里商品已进入候选区 | 254:92111 | 1 | 未实现 | — | 无阿里商品候选区 |
| RD38 | RD38 · 亚马逊商品页暂不可访问 | 254:92268 | 1 | 未实现 | — | 无亚马逊不可访问态 |
| RD39 | RD39 · 已用产品表补回缺失条目 | 254:92425 | 1 | 未实现 | — | 无产品表补回 |
| RD40 | RD40 · 社媒只读连接暂不可用 | 254:92582 | 1 | 未实现 | — | 无社媒只读连接 |
| RD41 | RD41 · 社媒导出包已解析 | 254:92739 | 1 | 未实现 | — | 无社媒导出包解析 |
| RD44 | RD44 · 验证未通过，退款未提交 | 254:92896 | 1 | 未实现 | — | 无验证失败态 |
| RD46 | RD46 · 沙箱回执不完整 | 254:93060 | 1 | 未实现 | — | 无沙箱回执 |
| RD47 | RD47 · 沙箱验证已通过 | 254:93217 | 1 | 未实现 | — | 无沙箱通过态 |
| FRZ09/F08 ⟨/ INDEX⟩ | FRZ09 · F08 Grant 2 / 1440 / INDEX 等 | 312:115860, 312:116034 | 2 | 部分 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx` | D15 授权空表壳 |
| FRZ09/F08 ⟨.FORM⟩ | FRZ09 · F08 Grant 2 / 1440 / FB.FORM 等 | 312:128109, 312:128276, 312:133610 …(+13) | 16 | 部分 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx` | 签署授权仅占位抽屉 |
| FRZ09/F08 | FRZ09 · F08 Grant 2 / 1440 / FB.EDIT 等 | 312:128326, 312:128485, 312:128527 …(+269) | 272 | 未实现 | — | F08 Grant 各平台授权签署/续期/撤销及 OPS 闸门未实现 |
| FRZ09/F08 ⟨/ OPS.⟩ | FRZ09 · F08 Grant 2 / 1440 / OPS.ROOT 等 | 312:204794, 312:204941, 312:204971 …(+37) | 40 | 未实现 | — | 排期/重试/撤下等运营态未实现 |
| FRZ09/F08 ⟨/ OPS.PREF⟩ | FRZ09 · F08 Grant 2 / 1440 / OPS.PREF 等 | 312:205148, 312:205290, 415:196510 …(+3) | 6 | 未实现 | — | 发布偏好未实现 |
| FRZ09/F08 ⟨/ OPS.RATIO⟩ | FRZ09 · F08 Grant 2 / 1440 / OPS.RATIO 等 | 312:206470, 312:206623, 524:197722 …(+4) | 7 | 未实现 | — | 媒体比例画布未实现 |
| FRZ09/F08 ⟨/ OPS.G⟩ | FRZ09 · F08 Grant 2 / 1440 / OPS.GONE 等 | 312:208269, 312:208401, 312:208563 …(+75) | 78 | 未实现 | — | 七道发布闸门各态未实现 |
| FRZ09/F08 ⟨/ OPS.V.⟩ | FRZ09 · F08 Grant 2 / 390 / OPS.V.WPRE 等 | 415:179982, 415:180009, 415:180036 …(+18) | 21 | 未实现 | — | 视频派发/比对/估价未实现 |
| FRZ09/F08 ⟨/ OPS.WORD⟩ | FRZ09 · F08 Grant 2 / 390 / OPS.WORD1 等 | 524:202598, 524:202692, 524:202786 …(+3) | 6 | 未实现 | — | 禁词/文案检查未实现 |
| XD/M00 | XD/M00 · 询盘消息从哪里来 等 | 312:121299, 415:141749 | 2 | 未实现 | — | 询盘来源说明：入站邮件渠道无界面 |
| XD/M01 | XD/M01 · 检查一封会话回信 等 | 312:121475, 415:141914 | 2 | 未实现 | — | 邮件回信核对：入站邮件渠道无界面 |
| XD/M02 | XD/M02 · 查看已接入渠道 等 | 312:121653, 415:142083 | 2 | 未实现 | — | 已接入渠道：入站邮件渠道无界面 |
| XD/M03 | XD/M03 · 回信已归入原会话 等 | 312:121829, 415:142248 | 2 | 未实现 | — | 回信归入原会话：入站邮件渠道无界面 |
| XD/M04 | XD/M04 · 发件人未通过验证 等 | 312:122005, 415:142441 | 2 | 未实现 | — | 发件人验证失败：入站邮件渠道无界面 |
| XD/M05 | XD/M05 · 附件未获放行 等 | 312:122180, 415:142602 | 2 | 未实现 | — | 附件拦截：入站邮件渠道无界面 |
| XD/M06 | XD/M06 · 已拦截重复或循环邮件 等 | 312:122356, 415:142767 | 2 | 未实现 | — | 重复/循环拦截：入站邮件渠道无界面 |
| XD/M07 | XD/M07 · 入站渠道已断开 等 | 312:122531, 415:142928 | 2 | 未实现 | — | 入站渠道断开：入站邮件渠道无界面 |
| XD/M08 | XD/M08 · 转送失败，回信未丢 等 | 312:122706, 415:143089 | 2 | 未实现 | — | 转送失败：入站邮件渠道无界面 |
| XD/M09 | XD/M09 · 转送重试已受理 等 | 312:122882, 415:143252 | 2 | 未实现 | — | 转送重试：入站邮件渠道无界面 |
| XD/C00 | XD/C00 · 导入客户名单 等 | 312:123104, 415:160108 | 2 | 已实现 | `apps/admin/src/app/customers/import/contact-import.tsx` | CSV 导入联系人已落库 |
| XD/C01 | XD/C01 · 先填写数据来源 等 | 312:123288, 415:160279 | 2 | 已实现 | `apps/admin/src/app/customers/import/contact-import.tsx` | 数据来源必填与校验已实现 |
| XD/C02 | XD/C02 · 核对 CSV 预览 等 | 312:123470, 415:160446 | 2 | 未实现 | — | 无 CSV 预览 |
| XD/C03 | XD/C03 · 这两条是同一家公司吗？ 等 | 312:123647, 415:160650 | 2 | 未实现 | — | 无同公司判重 |
| XD/C04 | XD/C04 · 核对合并影响 等 | 312:123823, 415:160843 | 2 | 未实现 | — | 无合并影响核对 |
| XD/C05 | XD/C05 · 已合并到原客户 等 | 312:124006, 415:161049 | 2 | 未实现 | — | 无合并回执 |
| XD/C06 | XD/C06 · 核对逐行处理结果 等 | 312:124181, 415:161210 | 2 | 部分 | `apps/admin/src/app/customers/import/contact-import.tsx` | 仅导入/跳过计数，无逐行结果 |
| XD/C07 | XD/C07 · 只重试出错的行 等 | 312:124357, 415:161375 | 2 | 未实现 | — | 无仅重试失败行 |
| XD/C08 | XD/C08 · 已保留两个独立客户 等 | 312:124539, 415:161542 | 2 | 未实现 | — | 无保留两客户 |
| XD/C09 | XD/C09 · 当前角色不能导入或合并 等 | 312:124714, 415:161703 | 2 | 已实现 | `apps/admin/src/app/customers/import/contact-import.tsx` | 无权限提示已实现 |
| XD/C10 | XD/C10 · 档案更新，请重新比较 等 | 312:124889, 415:161864 | 2 | 未实现 | — | 无档案变更重比 |
| XD/C11 | XD/C11 · 失败行已单独补入 等 | 312:125064, 415:162025 | 2 | 未实现 | — | 无失败行补入 |
| XD/F00 | XD/F00 · 对账报表 等 | 312:145090, 415:166620 | 2 | 未实现 | — | 对账报表未实现 |
| XD/F01 | XD/F01 · 12 月 8 日日结 等 | 312:145268, 415:166789 | 2 | 未实现 | — | 日结未实现 |
| XD/F02 | XD/F02 · 12 月会计月结 等 | 312:145444, 415:166998 | 2 | 未实现 | — | 月结未实现 |
| XD/F03 | XD/F03 · 预览日结 CSV 等 | 312:145620, 415:167209 | 2 | 未实现 | — | 日结 CSV 预览未实现 |
| XD/F04 | XD/F04 · 预览月结 CSV 等 | 312:145796, 415:167419 | 2 | 未实现 | — | 月结 CSV 预览未实现 |
| XD/F05 | XD/F05 · 日结文件已生成 等 | 312:145972, 415:167631 | 2 | 未实现 | — | 日结文件回执未实现 |
| XD/F06 | XD/F06 · 交易明细无权导出 等 | 312:146147, 415:167792 | 2 | 未实现 | — | 交易导出无权未实现 |
| XD/F07 | XD/F07 · 日结导出未完成 等 | 312:146322, 415:167953 | 2 | 未实现 | — | 日结导出失败未实现 |
| XD/F08 | XD/F08 · 准备拒付证据 等 | 312:146497, 415:168114 | 2 | 部分 | `apps/admin/src/app/quotes/dispute-evidence.tsx` | 争议举证清单只读，无准备证据交互 |
| XD/F09 | XD/F09 · 举证包待机构裁决 等 | 312:146674, 415:168311 | 2 | 未实现 | — | 待机构裁决未实现 |
| XD/F10 | XD/F10 · 先补齐签收证明 等 | 312:151385, 415:168474 | 2 | 部分 | `apps/admin/src/app/quotes/dispute-evidence.tsx` | 清单可显示签收材料待补充，无补齐操作 |
| XD/F12 | XD/F12 · 已过机构提交截止 等 | 312:151560, 415:168635 | 2 | 未实现 | — | 超截止未实现 |
| XD/F13 | XD/F13 · 导出钱包用量明细 等 | 312:151735, 415:168796 | 2 | 未实现 | — | 钱包用量导出未实现 |
| XD/F14 | XD/F14 · 钱包用量文件预览 等 | 312:151918, 415:168967 | 2 | 未实现 | — | 用量文件预览未实现 |
| XD/F15 | XD/F15 · 月结文件已生成 等 | 312:152093, 415:169128 | 2 | 未实现 | — | 月结文件回执未实现 |
| XD/F16 | XD/F16 · 月结导出未完成 等 | 312:152268, 415:169289 | 2 | 未实现 | — | 月结导出失败未实现 |
| XD/F17 | XD/F17 · 机构裁决支持商户 等 | 312:152443, 415:169450 | 2 | 未实现 | — | 裁决支持商户未实现 |
| XD/F18 | XD/F18 · 机构维持拒付 等 | 312:152618, 415:169611 | 2 | 未实现 | — | 维持拒付未实现 |
| XD/A00 | XD/A00 · 拆分经营漏斗 等 | 312:155784, 415:171389 | 2 | 部分 | `apps/admin/src/app/mobile/analytics/mobile-analytics-detail.tsx` | 仅手机端漏斗，桌面无拆分 |
| XD/A01 | XD/A01 · 渠道切片：LinkedIn 等 | 312:155963, 415:171601 | 2 | 未实现 | — | 无渠道切片 |
| XD/A02 | XD/A02 · 国家切片：德国 等 | 312:156139, 415:171807 | 2 | 未实现 | — | 无国家切片 |
| XD/A03 | XD/A03 · 产品切片：LP-HB150W 等 | 312:156315, 415:172012 | 2 | 未实现 | — | 无产品切片 |
| XD/A04 | XD/A04 · 落地页切片：/ufo-150w 等 | 312:156491, 415:172217 | 2 | 未实现 | — | 无落地页切片 |
| XD/A05 | XD/A05 · 帖子切片：SP-088 等 | 312:156667, 415:172422 | 2 | 未实现 | — | 无帖子切片 |
| XD/A06 | XD/A06 · 同一询盘，两种来源 等 | 312:156843, 415:172627 | 2 | 未实现 | — | 无询盘双来源归因 |
| XD/A07 | XD/A07 · 首次响应与表单流失 等 | 312:157018, 415:172788 | 2 | 未实现 | — | 无首次响应/表单流失 |
| XD/A08 | XD/A08 · 区分零、未知与取数失败 等 | 312:157193, 415:172949 | 2 | 部分 | `apps/admin/src/app/analytics/traffic-sources.tsx` | 流量来源不补零不重排，指标卡显示— |
| XD/A09 | XD/A09 · 没有符合条件的记录 等 | 312:157370, 415:173116 | 2 | 部分 | `apps/admin/src/app/analytics/traffic-sources.tsx` | 流量来源空列表 |
| XD/A10 | XD/A10 · 渠道刷新失败 等 | 312:157545, 415:173277 | 2 | 部分 | `apps/admin/src/app/analytics/traffic-sources.tsx` | 流量来源读取失败态 |
| XD/A11 | XD/A11 · 刷新完成，保留缺失项 等 | 312:157720, 415:173438 | 2 | 未实现 | — | 无刷新保留缺失项 |
| XD/A12 | XD/A12 · 渠道投入与产出 等 | 312:157895, 415:173599 | 2 | 未实现 | — | 无渠道投入产出 |
| A06 ⟨个人通知偏好⟩ | A6 · 1440 · 个人通知偏好 | 415:170741 | 1 | 部分 | `apps/admin/src/app/settings/inquiry-preferences.tsx` | 仅按事件只读生效偏好 |
| A06 ⟨按事件选择渠道⟩ | A6 · 1440 · 按事件选择渠道 | 415:170775 | 1 | 部分 | `apps/admin/src/app/settings/inquiry-preferences.tsx` | 可选事件查看，不能改渠道 |
| A06 ⟨新询盘 · 通知渠道⟩ | A6 · 1440 · 新询盘 · 通知渠道 | 415:170797 | 1 | 部分 | `apps/admin/src/app/settings/inquiry-preferences.tsx` | 只读 |
| A06 | A6 · 1440 · 新询盘 · 未保存 等 | 415:170819, 415:170842, 415:170861 …(+23) | 26 | 未实现 | `apps/admin/src/app/api/notifications/quiet-hours/route.ts`<br>`apps/admin/src/app/api/notifications/push-devices/route.ts` | A6 个人通知偏好编辑/免打扰/推送/短链未实现 |
| A06 ⟨免打扰 · 按个人时区⟩ | A6 · 1440 · 免打扰 · 按个人时区 | 415:170880 | 1 | 部分 | `apps/admin/src/app/settings/inquiry-preferences.tsx` | 只读显示免打扰与时区，不能编辑 |
| A06 ⟨Notification preferences⟩ | A6 · EN · Notification preferences | 415:193593 | 1 | 部分 | `apps/admin/src/app/settings/inquiry-preferences.tsx` | 仅只读生效偏好 |
| A06 ⟨Choose channels by event⟩ | A6 · EN · Choose channels by event | 415:193612 | 1 | 部分 | `apps/admin/src/app/settings/inquiry-preferences.tsx` | 可选事件查看，不能改渠道 |
| A06 ⟨New inquiry channels⟩ | A6 · EN · New inquiry channels | 415:193629 | 1 | 部分 | `apps/admin/src/app/settings/inquiry-preferences.tsx` | 只读 |
| A06 ⟨Do not disturb⟩ | A6 · EN · Do not disturb | 415:193685 | 1 | 部分 | `apps/admin/src/app/settings/inquiry-preferences.tsx` | 只读显示免打扰 |
| CT ⟨Native.asset ·⟩ | CT/Native.asset · 素材详情 | 415:187085 | 1 | 部分 | `apps/admin/src/components/desktop/catalog-assets.tsx` | D11 素材详情抽屉为结构占位 |
| CT | CT/Native.asset-limits · 素材的使用边界 等 | 415:187123, 415:187161, 415:187199 …(+1) | 4 | 未实现 | — | 内容工作台原生素材详情/事实来源核对未实现 |
| Merchant | EN Merchant Return / 1440 / 0 · Merchant worklist 等 | 524:200305, 524:200478, 524:200648 …(+3) | 6 | 未实现 | — | EN Merchant Return 六个工作区（核销/用量/周报/只读）未实现 |
| F02/D36 ⟨/queue⟩ | F02/D36/1440/ZH/queue · 事实复核队列 等 | 1184:170189, 1184:170204, 1184:170219 …(+1) | 4 | 部分 | `apps/admin/src/components/desktop/catalog-facts.tsx` | D36 批量复核抽屉为空态占位 |
| F02/D36 | F02/D36/1440/ZH/s208 · 核对光效的原始出处 等 | 1184:170190, 1184:170191, 1184:170192 …(+53) | 56 | 未实现 | — | 事实复核单条确认/驳回/证书范围/临期跟进未实现 |
| F06W/Merchant ⟨/home ·⟩ | F06W / Merchant desktop / ZH/home · 钱包操作 等 | 1184:177336, 1184:177924 | 2 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx` | 钱包页概览空态 |
| F06W/Merchant ⟨/transfer ·⟩ | F06W / Merchant desktop / ZH/transfer · 提交内测转账凭证 等 | 1184:177384, 1184:177972 | 2 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx` | 充值为占位抽屉 |
| F06W/Merchant | F06W / Merchant desktop / ZH/pending · 待核对，尚未入账 等 | 1184:177410, 1184:177440, 1184:177458 …(+33) | 36 | 未实现 | — | 钱包转账凭证/自动充值/预算超额/退款/争议未实现 |
| F06W/Merchant ⟨/budget ·⟩ | F06W / Merchant desktop / ZH/budget · 核对月预算与任务冻结 等 | 1184:177557, 1184:178145 | 2 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx` | 预算为占位抽屉 |
| F06W/Merchant ⟨/invoice ·⟩ | F06W / Merchant desktop / ZH/invoice · 核对开票申请 等 | 1184:177775, 1184:178363 | 2 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx` | 开票为占位抽屉 |
| F06W/Merchant ⟨/budgetform ·⟩ | F06W / Merchant desktop / ZH/budgetform · 设置自动化预算 等 | 1184:177848, 1184:178436 | 2 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx` | 预算为占位抽屉 |
| F08.3/D | F08.3 / D / ZH / HOME 等 | 1208:182840, 1208:182909, 1208:182957 …(+50) | 53 | 未实现 | — | 模型价格/任务路由/同意书/规则未实现 |
| F08.3/D ⟨/ DSAR⟩ | F08.3 / D / ZH / DSAR 等 | 1289:92634, 1289:92674, 1289:92694 …(+14) | 17 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | 数据导出/删除账户仅占位抽屉 |
| F04/check | F04–F05 · Nordlicht / check | 1279:92515 | 1 | 未实现 | — | F04–F05 Nordlicht 流程无后台界面 |
| F04/source | F04–F05 · Nordlicht / source | 1279:92530 | 1 | 未实现 | — | F04–F05 Nordlicht 流程无后台界面 |
| F04/denied | F04–F05 · Nordlicht / denied | 1279:92549 | 1 | 未实现 | — | F04–F05 Nordlicht 流程无后台界面 |
| F04/approve | F04–F05 · Nordlicht / approve | 1279:92560 | 1 | 未实现 | — | F04–F05 Nordlicht 流程无后台界面 |
| F04/fail | F04–F05 · Nordlicht / fail | 1279:92575 | 1 | 未实现 | — | F04–F05 Nordlicht 流程无后台界面 |
| F04/ready | F04–F05 · Nordlicht / ready | 1279:92590 | 1 | 未实现 | — | F04–F05 Nordlicht 流程无后台界面 |
| F04/buyer | F04–F05 · Nordlicht / buyer | 1279:92605 | 1 | 未实现 | — | F04–F05 Nordlicht 流程无后台界面 |
| F02/Variant-source | F02/Variant-source/1440/ZH/match · 逐行核对两种规格 等 | 1925:120726, 1925:120756, 1925:120786 …(+13) | 16 | 未实现 | — | 变体逐行核对/重导/单条复核未实现 |
| F06/D30 | F06/D30/Issued-sample/1440/ZH/record · 核对演示账单 等 | 1925:152343, 1925:152372, 1925:152428 …(+9) | 12 | 未实现 | — | 已开具样票预览/附件拦截未实现（D30 为空表） |
| F01/D18 | F01 / D18 / A2-04 / 离任 · START 等 | 1933:174837, 1933:175023, 1933:175213 …(+6) | 9 | 未实现 | — | A2-04 成员离任/转让流程无界面 |
| BrightHome | BrightHome / T3 / F04 / review 等 | 2049:100145, 2049:100176, 2049:100206 …(+1) | 4 | 未实现 | — | BrightHome T3/F04 复核流程无界面 |
| F08/D50 | F08 / D50 / PI-2026-0044 / DRAFT 等 | 2049:100275, 2049:100461, 2049:100643 …(+1) | 4 | 未实现 | — | D50 助手起草 PI 的权限确认卡未实现 |
| F2/日历 | F2-07 · 跨日排期 / 日历 / 纽约10:00 等 | 2076:104662, 2076:104782 | 2 | 未实现 | — | F2-07 跨日排期无界面（D13 为空表） |
| F2/列表 | F2-07 · 跨日排期 / 列表 / 纽约10:00 等 | 2076:104692, 2076:104812 | 2 | 未实现 | — | F2-07 跨日排期无界面（D13 为空表） |
| F2/详情 | F2-07 · 跨日排期 / 详情 / 纽约10:00 等 | 2076:104722, 2076:104842 | 2 | 未实现 | — | F2-07 跨日排期无界面（D13 为空表） |
| F2/编辑 | F2-07 · 跨日排期 / 编辑 / 纽约10:00 等 | 2076:104752, 2076:104872 | 2 | 未实现 | — | F2-07 跨日排期无界面（D13 为空表） |
| F02/B1 | F02/B1-13/1440/ZH/dual-before · 两个出处支持 24 W 等 | 2103:101984, 2103:102142 | 2 | 未实现 | — | B1-13 删除联动出处保留无界面 |
| T02 | T02 · 首屏版式对比 / 极简家电 · 满幅 等 | 2142:103635, 2142:103636, 2142:103637 …(+3) | 6 | 部分 | `apps/admin/src/app/site/theme/theme-catalog.tsx`<br>`apps/renderer/src/builtin-themes.ts` | 主题目录显示首屏版式摘要，无版式对比预览 |
| T02 ⟨Invalid link⟩ | T02 / en / AF-55 / Invalid link preview / Desktop 等 | 2217:127404, 2217:127405 | 2 | 未实现 | — | 无失效链接预览 |

## 02 商户后台 · 移动

帧计数：已实现 11 / 部分 149 / 未实现 160（分组/子组：11 / 52 / 77）

| Figma 编号 | 帧名（示例） | 节点ID | 帧数 | 状态 | 代码证据 | 缺口说明 |
|---|---|---|---|---|---|---|
| M01 | M01 首页 · Home | 12:2 | 1 | 部分 | `apps/admin/src/app/page.tsx#L79`<br>`apps/admin/src/components/app-shell.tsx` | 统计卡与待办数字均“待接入”，无真实数据 |
| M01 ⟨M01b⟩ | M01b 首页 · 空状态（FRZ-09 实现） | 136:10944 | 1 | 已实现 | `apps/admin/src/app/page.tsx`<br>`apps/admin/src/components/app-shell.tsx` | 空首页即 FRZ-09 骨架，五类待办+待接入数字 |
| M02 | M02 询盘 · Inquiries | 12:85 | 1 | 部分 | `apps/admin/src/components/mobile/mobile-list-shell.tsx`<br>`apps/admin/src/app/inquiries/page.tsx` | 列表壳与分类 tab 已有，无真实询盘卡片数据 |
| M02 ⟨· 加载⟩ | M02 询盘 · 加载 | 2292:10661 | 1 | 已实现 | `apps/admin/src/components/mobile/mobile-list-shell.tsx`<br>`apps/admin/src/app/inquiries/page.tsx` | 原生 progress+骨架卡 |
| M02 ⟨· 空⟩ | M02 询盘 · 空 | 2292:10741 | 1 | 已实现 | `apps/admin/src/components/mobile/mobile-list-shell.tsx`<br>`apps/admin/src/app/inquiries/page.tsx` | 空态引导文案 |
| M02 ⟨· 出错⟩ | M02 询盘 · 出错 | 2292:10816 | 1 | 已实现 | `apps/admin/src/components/mobile/mobile-list-shell.tsx`<br>`apps/admin/src/app/inquiries/page.tsx` | role=alert+重新加载 |
| M03 | M03 询盘详情 · Inquiry | 12:173 | 1 | 未实现 | — | 手机端无询盘详情页；桌面三栏工作台在手机隐藏 |
| M04 | M04 网站 · Site | 12:244 | 1 | 部分 | `apps/admin/src/app/site/page.tsx` | 仅桌面网站概览页响应式堆叠，非 M04 手机版设计 |
| M05 | M05 营销 · Marketing | 12:339 | 1 | 部分 | `apps/admin/src/app/marketing/page.tsx`<br>`apps/admin/src/components/desktop/ops-marketing-workbench.tsx` | 桌面营销工作台响应式，非手机专版 |
| M06 ⟨M06 更多⟩ | M06 更多 · More | 12:421 | 1 | 已实现 | `apps/admin/src/app/more/page.tsx`<br>`apps/admin/src/components/mobile/more-grouped-cards.tsx`<br>`apps/admin/src/components/more-sheet.tsx` | 分组卡片+底部更多抽屉 |
| M06 | M06 · 商户审计 · 设置 等 | 2147:110513, 2147:110669, 2147:110831 …(+10) | 13 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx#L130` | 审计仅桌面设置空表+日期筛选；无匹配/无权限/导出验证/回执态 |
| M07 | M07 手机 · 实时客服接管与快捷回复 · Mobile Live Chat | 49:192 | 1 | 部分 | `apps/admin/src/app/mobile/chat/mobile-chat-view.tsx` | 接管/快捷回复为本地草稿预览，未接实时渠道 |
| M08 | M08 手机 · 站点简易模式与 TikTok 待发勾选同意 | 57:211 | 1 | 部分 | `apps/admin/src/app/mobile/products/mobile-products-publish.tsx` | 勾选同意+保存为本地态，未接发布后端 |
| M09 | M09 手机 · 报价单移动审批与快捷样品收款单 | 57:250 | 1 | 部分 | `apps/admin/src/app/mobile/quotes/mobile-quotes-view.tsx` | 审批按钮禁用；样品收款单仅本地草稿 |
| 站点交付 ⟨mobPub⟩ | 站点交付 · mobPub · 手机版发布检查 | 237:75561 | 1 | 部分 | `apps/admin/src/app/editor/editor-client.tsx#L959` | 编辑器发布质检阻断结果，无手机发布检查页 |
| 站点交付 | 站点交付 · mobQaArchive · v17 质检报告（只读） 等 | 2279:184496, 2279:184537 | 2 | 未实现 | — | 质检报告仅 server/release-qa-report.ts+API，无界面 |
| RM02 | RM02 · 导入结果与失败行 | 237:79772 | 1 | 部分 | `apps/admin/src/app/customers/import/contact-import.tsx` | 联系人导入仅显示导入/跳过计数，无失败行明细 |
| RM01 | RM01 · 运营待办 | 237:117495 | 1 | 部分 | `apps/admin/src/app/page.tsx`<br>`apps/admin/src/components/mobile/more-grouped-cards.tsx` | 首页待办五类入口，数字待接入 |
| RM03 | RM03 · 核对失败行 | 237:117556 | 1 | 未实现 | — | 无失败行核对界面 |
| RM04 | RM04 · 失败行已修正 | 237:117611 | 1 | 未实现 | — | 无失败行修正回执 |
| RM06 | RM06 · 唯一证据与引用影响 | 237:117653 | 1 | 未实现 | — | 无唯一证据与引用影响界面 |
| RM07 | RM07 · 证据缺失处理 | 237:117693 | 1 | 未实现 | — | 无证据缺失处理界面 |
| RM08 | RM08 · 移交客户跟进 | 237:117733 | 1 | 未实现 | — | 无客户移交流程 |
| RM09 | RM09 · 接手后的跟进清单 | 237:117792 | 1 | 部分 | `apps/admin/src/app/customers/follow-ups/due-follow-ups.tsx`<br>`apps/admin/src/app/customers/open-deals/open-deals.tsx` | 到期跟进/商机列表为桌面页，无接手清单 |
| RM10 | RM10 · 修订报价并保留旧版 | 237:117837 | 1 | 未实现 | — | 无修订报价保留旧版流程 |
| RM11 | RM11 · 当前角色不能发送 | 237:118299 | 1 | 未实现 | — | 无按角色禁止发送态 |
| RM12 | RM12 · 报价版本已更新 | 237:118348 | 1 | 未实现 | — | 无报价版本更新回执 |
| RM13 | RM13 · 水单与流水核对 | 237:118385 | 1 | 未实现 | — | 水单核对仅 server/payment-request-status.ts 只读，无界面 |
| RM14 | RM14 · 当前不能手工核销 | 237:118441 | 1 | 未实现 | — | 无手工核销受限态 |
| RM15 | RM15 · 匹配流水后的结果 | 237:118478 | 1 | 未实现 | — | 无流水匹配结果界面 |
| RM16 | RM16 · 查看分渠道送达 | 237:118518 | 1 | 部分 | `apps/admin/src/components/desktop/inquiries-notification-recovery.tsx` | 询盘通知失败与恢复态，非分渠道送达明细手机版 |
| RM17 | RM17 · 超时提醒已升级 | 237:118570 | 1 | 部分 | `apps/admin/src/app/inquiries/escalation/escalation.tsx` | 仅超时升级计时设置，无已升级提醒态 |
| RM18 | RM18 · 核对单笔用量 | 237:118612 | 1 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx#L198` | 用量明细抽屉只读空态 |
| RM20 | RM20 · 余额为零时还能做什么 | 237:118688 | 1 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx#L88` | 零余额说明在 FAQ/KPI 文案中，无专门页 |
| RM21 | RM21 · 漏斗、指标缺口与待办 | 237:118728 | 1 | 部分 | `apps/admin/src/app/mobile/analytics/mobile-analytics-detail.tsx`<br>`apps/admin/src/components/mobile/mobile-list-shell.tsx#L155` | 漏斗卡与指标占位“—”，无缺口待办 |
| RM23 | RM23 · 规格变体与过期价格 | 237:118764 | 1 | 未实现 | — | 变体仅 API(products/[id]/variants)，无过期价格界面 |
| RM24 | RM24 · 回复被拦如何继续 | 237:118811 | 1 | 未实现 | — | 无回复被拦处理界面 |
| RM27 | RM27 · 退款金额与授权检查 | 237:118856 | 1 | 未实现 | — | 无退款金额与授权检查 |
| RM28 | RM28 · 等待机构退款回执 | 237:118908 | 1 | 未实现 | — | 无机构退款回执等待态 |
| FRZ09/ML | FRZ09 · ML0 · DL-12 安装演示 · 15s 等 | 254:56769, 254:56797, 254:56822 …(+1) | 4 | 部分 | `apps/admin/src/app/mobile/products/mobile-products-publish.tsx` | M08 有草稿发布同意勾选（本地态），无视频卡/提交/送达回执 |
| FRZ09/MLD | FRZ09 · MLD1 · 允许仅上传草稿？ 等 | 254:56868, 254:56893, 254:56918 | 3 | 部分 | `apps/admin/src/app/mobile/products/mobile-products-publish.tsx` | M08 有草稿发布同意勾选（本地态），无视频卡/提交/送达回执 |
| FRZ09/MH | FRZ09 · MH0 · 150W 工矿灯防水实拍 · 18s 等 | 254:56939, 254:56967, 254:56992 …(+1) | 4 | 部分 | `apps/admin/src/app/mobile/products/mobile-products-publish.tsx` | M08 有草稿发布同意勾选（本地态），无视频卡/提交/送达回执 |
| FRZ09/MHD | FRZ09 · MHD1 · 允许仅上传草稿？ 等 | 254:57038, 254:57063, 254:57088 | 3 | 部分 | `apps/admin/src/app/mobile/products/mobile-products-publish.tsx` | M08 有草稿发布同意勾选（本地态），无视频卡/提交/送达回执 |
| FRZ09/MA | FRZ09 · MA0 · 我可以做什么？ 等 | 254:57109, 254:57155, 254:57176 | 3 | 未实现 | — | 无社媒派发暂停结果/未执行回执 |
| FRZ09/MA ⟨MA1⟩ | FRZ09 · MA1 · 暂停全部社媒派发？ | 254:57134 | 1 | 部分 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx#L518` | “一键停止全部自动化”抽屉仅只读说明 |
| FRZ09/MGALL | FRZ09 · MGALL · 暂停本租户全部自动化？ | 254:61710 | 1 | 部分 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx#L518` | 停止全部自动化抽屉只读，无确认执行 |
| FRZ09/MGALLOFF | FRZ09 · MGALLOFF · 本租户全部自动化已暂停 | 254:61725 | 1 | 未实现 | — | 无“已暂停”回执 |
| FRZ09/MGKEEP | FRZ09 · MGKEEP · 本次未暂停 | 254:61740 | 1 | 未实现 | — | 无“本次未暂停”回执 |
| RM33 | RM33 · 选择要导入的内容 | 254:93379 | 1 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx#L268` | 引导页有旧站/表格/阿里/亚马逊/社媒来源选项 |
| RM34 | RM34 · 旧网站有页面不允许抓取 | 254:93437 | 1 | 未实现 | — | 无抓取受限处理 |
| RM35 | RM35 · 旧站已从公开页继续 | 254:93479 | 1 | 未实现 | — | 无公开页续抓回执 |
| RM36 | RM36 · 阿里店铺链接不属于本店 | 254:93521 | 1 | 未实现 | — | 无阿里店铺归属校验 |
| RM37 | RM37 · 本店的阿里商品已进入候选区 | 254:93563 | 1 | 未实现 | — | 无候选区界面 |
| RM38 | RM38 · 亚马逊商品页暂不可访问 | 254:93605 | 1 | 未实现 | — | 无亚马逊不可访问态 |
| RM39 | RM39 · 已用产品表补回缺失条目 | 254:93647 | 1 | 未实现 | — | 无产品表补回结果 |
| RM40 | RM40 · 社媒只读连接暂不可用 | 254:93689 | 1 | 未实现 | — | 无社媒只读连接失败态 |
| RM41 | RM41 · 社媒导出包已解析 | 254:93731 | 1 | 未实现 | — | 无导出包解析结果 |
| RM43 | RM43 · 验证本人后再提交退款 | 254:93773 | 1 | 未实现 | — | 无退款前本人验证 |
| RM44 | RM44 · 验证未通过，退款未提交 | 254:93826 | 1 | 未实现 | — | 无验证失败态 |
| RM45 | RM45 · 切换正式前检查沙箱 | 254:93875 | 1 | 未实现 | — | 无支付沙箱检查 |
| RM46 | RM46 · 沙箱回执不完整 | 254:93917 | 1 | 未实现 | — | 无沙箱回执不完整态 |
| RM47 | RM47 · 沙箱验证已通过 | 254:93959 | 1 | 未实现 | — | 无沙箱通过态 |
| XM/M00 | XM/M00 · 询盘消息从哪里来 等 | 312:116091, 415:141459 | 2 | 未实现 | — | 无入站邮件渠道/验证/转送界面 |
| XM/M01 | XM/M01 · 检查一封会话回信 等 | 312:116149, 415:141506 | 2 | 部分 | `apps/admin/src/components/desktop/sales-inquiries.tsx`<br>`apps/admin/src/app/inquiries/message-action.ts` | 桌面询盘可读邮件会话；无手机版/归档回执 |
| XM/M02 | XM/M02 · 查看已接入渠道 等 | 312:116209, 415:143413 | 2 | 未实现 | — | 无入站邮件渠道/验证/转送界面 |
| XM/M03 | XM/M03 · 回信已归入原会话 等 | 312:116267, 415:143460 | 2 | 部分 | `apps/admin/src/components/desktop/sales-inquiries.tsx`<br>`apps/admin/src/app/inquiries/message-action.ts` | 桌面询盘可读邮件会话；无手机版/归档回执 |
| XM/M04 | XM/M04 · 发件人未通过验证 等 | 312:116325, 415:143516 | 2 | 未实现 | — | 无入站邮件渠道/验证/转送界面 |
| XM/M05 | XM/M05 · 附件未获放行 等 | 312:116382, 415:143559 | 2 | 未实现 | — | 无入站邮件渠道/验证/转送界面 |
| XM/M06 | XM/M06 · 已拦截重复或循环邮件 等 | 312:116440, 415:143606 | 2 | 未实现 | — | 无入站邮件渠道/验证/转送界面 |
| XM/M07 | XM/M07 · 入站渠道已断开 等 | 312:116497, 415:143649 | 2 | 未实现 | — | 无入站邮件渠道/验证/转送界面 |
| XM/M08 | XM/M08 · 转送失败，回信未丢 等 | 312:116554, 415:143692 | 2 | 未实现 | — | 无入站邮件渠道/验证/转送界面 |
| XM/M09 | XM/M09 · 转送重试已受理 等 | 312:116612, 415:143737 | 2 | 未实现 | — | 无入站邮件渠道/验证/转送界面 |
| XM/C00 | XM/C00 · 导入客户名单 等 | 312:125400, 415:162355 | 2 | 部分 | `apps/admin/src/app/customers/import/contact-import.tsx` | 联系人 CSV 导入页（桌面） |
| XM/C01 | XM/C01 · 先填写数据来源 等 | 312:125466, 415:162408 | 2 | 部分 | `apps/admin/src/app/customers/import/contact-import.tsx` | 导入需填数据来源，校验已有 |
| XM/C02 | XM/C02 · 核对 CSV 预览 等 | 312:125530, 415:162457 | 2 | 未实现 | — | 无 CSV 预览/疑似重复合并/重试界面 |
| XM/C03 | XM/C03 · 这两条是同一家公司吗？ 等 | 312:125589, 415:162520 | 2 | 未实现 | — | 无 CSV 预览/疑似重复合并/重试界面 |
| XM/C04 | XM/C04 · 核对合并影响 等 | 312:125647, 415:162576 | 2 | 未实现 | — | 无 CSV 预览/疑似重复合并/重试界面 |
| XM/C05 | XM/C05 · 已合并到原客户 等 | 312:125712, 415:162641 | 2 | 未实现 | — | 无 CSV 预览/疑似重复合并/重试界面 |
| XM/C06 | XM/C06 · 核对逐行处理结果 等 | 312:125769, 415:162684 | 2 | 部分 | `apps/admin/src/app/customers/import/contact-import.tsx` | 仅导入/跳过计数，无逐行结果 |
| XM/C07 | XM/C07 · 只重试出错的行 等 | 312:125827, 415:162731 | 2 | 未实现 | — | 无 CSV 预览/疑似重复合并/重试界面 |
| XM/C08 | XM/C08 · 已保留两个独立客户 等 | 312:125891, 415:162780 | 2 | 未实现 | — | 无 CSV 预览/疑似重复合并/重试界面 |
| XM/C09 | XM/C09 · 当前角色不能导入或合并 等 | 312:125948, 415:162823 | 2 | 部分 | `apps/admin/src/app/customers/import/contact-import.tsx` | 有 forbidden 结果态，无专门画面 |
| XM/C10 | XM/C10 · 档案更新，请重新比较 等 | 312:126005, 415:162866 | 2 | 未实现 | — | 无 CSV 预览/疑似重复合并/重试界面 |
| XM/C11 | XM/C11 · 失败行已单独补入 等 | 312:126062, 415:162909 | 2 | 未实现 | — | 无 CSV 预览/疑似重复合并/重试界面 |
| XM/F00 | XM/F00 · 对账报表 等 | 312:140012, 415:169772 | 2 | 部分 | `apps/admin/src/components/desktop/sales-quotes.tsx#L27` | 报价页有对账 tab（空态），无报表列表 |
| XM/F01 | XM/F01 · 12 月 8 日日结 等 | 312:140072, 415:169823 | 2 | 未实现 | — | 无日结/月结导出或裁决结果界面 |
| XM/F02 | XM/F02 · 12 月会计月结 等 | 312:140130, 415:169879 | 2 | 未实现 | — | 无日结/月结导出或裁决结果界面 |
| XM/F03 | XM/F03 · 预览日结 CSV 等 | 312:140188, 415:169937 | 2 | 未实现 | — | 无日结/月结导出或裁决结果界面 |
| XM/F04 | XM/F04 · 预览月结 CSV 等 | 312:140246, 415:169990 | 2 | 未实现 | — | 无日结/月结导出或裁决结果界面 |
| XM/F05 | XM/F05 · 日结文件已生成 等 | 312:140304, 415:170045 | 2 | 未实现 | — | 无日结/月结导出或裁决结果界面 |
| XM/F06 | XM/F06 · 交易明细无权导出 等 | 312:140361, 415:170088 | 2 | 未实现 | — | 无日结/月结导出或裁决结果界面 |
| XM/F07 | XM/F07 · 日结导出未完成 等 | 312:140418, 415:170131 | 2 | 未实现 | — | 无日结/月结导出或裁决结果界面 |
| XM/F08 | XM/F08 · 准备拒付证据 等 | 312:140475, 415:170174 | 2 | 部分 | `apps/admin/src/app/quotes/dispute-evidence.tsx` | 争议举证队列（缺失/就绪） |
| XM/F09 | XM/F09 · 举证包待机构裁决 等 | 312:140534, 415:170234 | 2 | 未实现 | — | 无日结/月结导出或裁决结果界面 |
| XM/F10 | XM/F10 · 先补齐签收证明 等 | 312:159577, 415:170279 | 2 | 部分 | `apps/admin/src/app/quotes/dispute-evidence.tsx` | 可显示签收证明缺失项，无补传 |
| XM/F12 | XM/F12 · 已过机构提交截止 等 | 312:159634, 415:170322 | 2 | 未实现 | — | 无日结/月结导出或裁决结果界面 |
| XM/F13 | XM/F13 · 导出钱包用量明细 等 | 312:159691, 415:170365 | 2 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx#L288` | 用量导出按钮仅开只读抽屉 |
| XM/F14 | XM/F14 · 钱包用量文件预览 等 | 312:159756, 415:170418 | 2 | 未实现 | — | 无日结/月结导出或裁决结果界面 |
| XM/F15 | XM/F15 · 月结文件已生成 等 | 312:159813, 415:170461 | 2 | 未实现 | — | 无日结/月结导出或裁决结果界面 |
| XM/F16 | XM/F16 · 月结导出未完成 等 | 312:159870, 415:170504 | 2 | 未实现 | — | 无日结/月结导出或裁决结果界面 |
| XM/F17 | XM/F17 · 机构裁决支持商户 等 | 312:159927, 415:170547 | 2 | 未实现 | — | 无日结/月结导出或裁决结果界面 |
| XM/F18 | XM/F18 · 机构维持拒付 等 | 312:159984, 415:170590 | 2 | 未实现 | — | 无日结/月结导出或裁决结果界面 |
| XM/A00 | XM/A00 · 拆分经营漏斗 等 | 312:163032, 415:175346 | 2 | 部分 | `apps/admin/src/app/mobile/analytics/mobile-analytics-detail.tsx`<br>`apps/admin/src/components/mobile/mobile-list-shell.tsx#L155` | 手机漏斗卡占位 |
| XM/A01 | XM/A01 · 渠道切片：LinkedIn 等 | 312:163093, 415:175440 | 2 | 部分 | `apps/admin/src/app/mobile/analytics/mobile-analytics-detail.tsx`<br>`apps/admin/src/components/mobile/mobile-list-shell.tsx#L155`<br>`apps/admin/src/app/analytics/traffic-sources.tsx` | 渠道切片按钮，数值待接入 |
| XM/A02 | XM/A02 · 国家切片：德国 等 | 312:163151, 415:175528 | 2 | 部分 | `apps/admin/src/app/mobile/analytics/mobile-analytics-detail.tsx`<br>`apps/admin/src/components/mobile/mobile-list-shell.tsx#L155` | 国家切片按钮，数值待接入 |
| XM/A03 | XM/A03 · 产品切片：LP-HB150W 等 | 312:163209, 415:175615 | 2 | 部分 | `apps/admin/src/app/mobile/analytics/mobile-analytics-detail.tsx`<br>`apps/admin/src/components/mobile/mobile-list-shell.tsx#L155` | 产品切片按钮，数值待接入 |
| XM/A04 | XM/A04 · 落地页切片：/ufo-150w 等 | 312:163267, 415:175702 | 2 | 未实现 | — | 无落地页/帖子切片、渠道刷新与投入产出界面 |
| XM/A05 | XM/A05 · 帖子切片：SP-088 等 | 312:163325, 415:175789 | 2 | 未实现 | — | 无落地页/帖子切片、渠道刷新与投入产出界面 |
| XM/A06 | XM/A06 · 同一询盘，两种来源 等 | 312:163383, 415:175876 | 2 | 未实现 | — | 无落地页/帖子切片、渠道刷新与投入产出界面 |
| XM/A07 | XM/A07 · 首次响应与表单流失 等 | 312:163440, 415:175919 | 2 | 部分 | `apps/admin/src/app/mobile/analytics/mobile-analytics-detail.tsx`<br>`apps/admin/src/components/mobile/mobile-list-shell.tsx#L155` | 有首次响应指标占位，无流失分析 |
| XM/A08 | XM/A08 · 区分零、未知与取数失败 等 | 312:163497, 415:175962 | 2 | 部分 | `apps/admin/src/app/mobile/analytics/mobile-analytics-detail.tsx`<br>`apps/admin/src/components/mobile/mobile-list-shell.tsx#L155` | 待接入“—”与出错态，未区分零/未知 |
| XM/A09 | XM/A09 · 没有符合条件的记录 等 | 312:163556, 415:176011 | 2 | 部分 | `apps/admin/src/app/mobile/analytics/mobile-analytics-detail.tsx`<br>`apps/admin/src/components/mobile/mobile-list-shell.tsx#L155` | 有空态，无筛选条件 |
| XM/A10 | XM/A10 · 渠道刷新失败 等 | 312:163613, 415:176054 | 2 | 未实现 | — | 无落地页/帖子切片、渠道刷新与投入产出界面 |
| XM/A11 | XM/A11 · 刷新完成，保留缺失项 等 | 312:163670, 415:176097 | 2 | 未实现 | — | 无落地页/帖子切片、渠道刷新与投入产出界面 |
| XM/A12 | XM/A12 · 渠道投入与产出 等 | 312:163727, 415:176140 | 2 | 未实现 | — | 无落地页/帖子切片、渠道刷新与投入产出界面 |
| A06 | A6 · 390 · 个人通知偏好 等 | 415:171031, 415:171065, 415:171087 …(+23) | 26 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx#L109`<br>`apps/admin/src/app/settings/inquiry-preferences.tsx` | 事件渠道矩阵/免打扰抽屉只读，偏好仅读摘要，无保存回执 |
| A06 ⟨iPhone⟩ | A6 · 390 · 在 iPhone 上启用网页推送 等 | 415:171208, 415:194192 | 2 | 未实现 | — | 推送设备仅 API，无 iOS 网页推送引导 |
| A06 ⟨短链⟩ | A6 · 390 · 通知短链 · 仅限一次 | 415:171271 | 1 | 已实现 | `apps/www/src/app/action/[token]/confirm-client.tsx`<br>`apps/www/src/app/action/[token]/page.tsx` | 签名短链确认页 valid 态 |
| A06 ⟨已过期⟩ | A6 · 390 · 这条通知链接已过期 | 415:171294 | 1 | 已实现 | `apps/www/src/app/action/[token]/confirm-client.tsx`<br>`apps/www/src/app/action/[token]/page.tsx` | expired 态 |
| A06 ⟨已处理⟩ | A6 · 390 · 已处理，链接不再可用 | 415:171306 | 1 | 已实现 | `apps/www/src/app/action/[token]/confirm-client.tsx`<br>`apps/www/src/app/action/[token]/page.tsx` | executed 态 |
| A06 ⟨One-time⟩ | A6 · EN · One-time notification link | 415:194237 | 1 | 已实现 | `apps/www/src/app/action/[token]/confirm-client.tsx`<br>`apps/www/src/app/action/[token]/page.tsx` | EN 同上 |
| A06 ⟨expired⟩ | A6 · EN · This link has expired | 415:194251 | 1 | 已实现 | `apps/www/src/app/action/[token]/confirm-client.tsx`<br>`apps/www/src/app/action/[token]/page.tsx` | EN 同上 |
| A06 ⟨Already processed⟩ | A6 · EN · Already processed | 415:194260 | 1 | 已实现 | `apps/www/src/app/action/[token]/confirm-client.tsx`<br>`apps/www/src/app/action/[token]/page.tsx` | EN 同上 |
| D07 | D07 · 域名归属 / m/www/detail 等 | 415:177219, 415:177263, 415:177307 …(+24) | 27 | 部分 | `apps/admin/src/app/site/domains/page.tsx` | 仅静态 DNS 步骤指引，无域名详情/状态流转 |
| D07 ⟨/tlslog⟩ | D07 · 域名归属 / m/www/tlslog 等 | 415:177391, 415:178008, 415:178498 | 3 | 未实现 | — | 无证书日志 |
| D07 ⟨/challenge⟩ | D07 · 域名归属 / m/www/challenge 等 | 415:177477, 415:178092, 415:178582 | 3 | 未实现 | — | 无身份核验挑战 |
| D07 ⟨/deny⟩ | D07 · 域名归属 / m/www/deny 等 | 415:177524, 415:178139, 415:178629 | 3 | 未实现 | — | 无拒绝态 |
| D07 ⟨/block⟩ | D07 · 域名归属 / m/www/block | 415:177692 | 1 | 未实现 | — | 无拦截态 |
| Merchant | EN Merchant Return / 390 / 0 · Merchant worklist 等 | 524:201292, 524:201409, 524:201490 …(+1) | 4 | 部分 | `apps/admin/src/app/page.tsx`<br>`apps/admin/src/components/desktop/ops-wallet-workbench.tsx`<br>`apps/admin/src/components/desktop/assigned-inquiries.tsx` | 工作清单/用量/销售工作区有桌面雏形，无 390 专版 |
| Merchant ⟨Bank slip⟩ | EN Merchant Return / 390 / 1 · Bank slip reconciliation | 524:201348 | 1 | 未实现 | — | 无水单核对 |
| Merchant ⟨Weekly actions⟩ | EN Merchant Return / 390 / 3 · Weekly actions | 524:201451 | 1 | 未实现 | — | 无周行动页 |
| F06W/Merchant ⟨/home⟩ | F06W / Merchant mobile / ZH/home · 钱包操作 等 | 1184:181531, 1184:182075 | 2 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx` | 钱包概览响应式，非对话框式操作入口 |
| F06W/Merchant | F06W / Merchant mobile / ZH/transfer · 提交内测转账凭证 等 | 1184:181575, 1184:181599, 1184:181627 …(+35) | 38 | 未实现 | — | 转账凭证/自动充值/超额授权/退款/争议等流程缺失 |
| F06W/Merchant ⟨/invoice ·⟩ | F06W / Merchant mobile / ZH/invoice · 核对开票申请 等 | 1184:181937, 1184:182481 | 2 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx#L206` | 开票抽屉只读 |
| F06W/Merchant ⟨/rates⟩ | F06W / Merchant mobile / ZH/rates · 查看版本价目与费用分类 等 | 1184:181982, 1184:182526 | 2 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx`<br>`apps/admin/src/components/desktop/ops-model.ts` | 用量分类与价格规则说明，无版本价目 |
| F06W/Merchant ⟨/budgetform⟩ | F06W / Merchant mobile / ZH/budgetform · 设置自动化预算 等 | 1184:182005, 1184:182549 | 2 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx#L200` | 预算抽屉只读说明，无表单 |
| M10 | M10 客户 · Customers | 2292:9945 | 1 | 部分 | `apps/admin/src/components/mobile/mobile-list-shell.tsx`<br>`apps/admin/src/app/customers/page.tsx` | 手机列表壳三态，无真实列表数据 |
| M11 | M11 产品 · Products | 2292:10119 | 1 | 部分 | `apps/admin/src/components/mobile/mobile-list-shell.tsx`<br>`apps/admin/src/app/mobile/products/page.tsx` | 手机列表壳三态，无真实列表数据 |
| M12 | M12 素材 · Assets | 2292:10293 | 1 | 部分 | `apps/admin/src/components/mobile/mobile-list-shell.tsx`<br>`apps/admin/src/app/assets/page.tsx` | 手机列表壳三态，无真实列表数据 |
| M13 | M13 数据 · Analytics | 2292:10461 | 1 | 部分 | `apps/admin/src/app/mobile/analytics/page.tsx`<br>`apps/admin/src/app/mobile/analytics/mobile-analytics-detail.tsx`<br>`apps/admin/src/components/mobile/mobile-list-shell.tsx#L155` | 分段/指标卡/漏斗占位待接入 |

## 03 登录与开通

帧计数：已实现 31 / 部分 88 / 未实现 131（分组/子组：14 / 42 / 58）

| Figma 编号 | 帧名（示例） | 节点ID | 帧数 | 状态 | 代码证据 | 缺口说明 |
|---|---|---|---|---|---|---|
| L01 | L01 登录 · Sign in | 13:2 | 1 | 已实现 | `apps/admin/src/app/login/page.tsx`<br>`apps/admin/src/app/login/login-form.tsx`<br>`apps/admin/src/app/login/actions.ts` | 邮箱验证码两步登录、桌面品牌区与表单齐备 |
| L02 | L02 注册 · Sign up | 13:40 | 1 | 部分 | `apps/www/src/components/join-funnel.tsx` | 仅官网 /join 前端校验，无真实注册/建租户 |
| L03 | L03 两步验证 · 2FA | 13:79 | 1 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | 仅设置页 TOTP 开启预览抽屉，登录时无两步验证步骤 |
| L04 | L04 开通向导 · 上传资料 | 13:112 | 1 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 上传资料仅本地排队，未接上传/解析接口 |
| L05 | L05 开通向导 · 生成网站 | 13:170 | 1 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 生成草稿为前端状态切换，未调用生成任务 |
| L06 | L06 手机登录 · Mobile Sign in | 13:222 | 1 | 已实现 | `apps/admin/src/app/login/page.tsx`<br>`apps/admin/src/app/login/login-form.tsx` | 登录页 390 响应式单栏表单 |
| L07 | L07 账号恢复与所有者失联 72h 申诉页 | 53:65 | 1 | 未实现 | — | 无账号恢复与 72h 申诉页 |
| L08 | L08 法律条款版本更新重签确认页 | 53:98 | 1 | 未实现 | `packages/tenancy/src/security-and-billing-pro.ts#L92` | 仅后端重签台账，无重签确认页 |
| L09 | L09 开通向导 · 选行业品类与目标市场导入源 | 53:119 | 1 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx`<br>`apps/admin/src/app/onboarding/onboarding-industry-confirm.tsx`<br>`apps/admin/src/app/onboarding/industry-directory.tsx`<br>`apps/admin/src/app/onboarding/onboarding-progress.tsx` | 行业包确认真实落库；市场/导入源仅前端状态 |
| L10 | L10 开通向导 · 费用预估充值与 3 套真内容主题选型 | 53:141 | 1 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 费用预估为静态文案，3 套主题仅文字卡无真内容预览 |
| L11 | L11 开通向导 · 首次发布成功与后续引导任务中心 | 53:168 | 1 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 发布成功与引导任务为前端演示，未接真实发布 |
| L12 | L12 手机 · 车间连拍进件与左右滑卡确认事实 | 53:207 | 1 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 连拍仅记文件名、单张示例事实卡，无左右滑卡与落库 |
| Access/start | Access / d / start · 工作台入口 等 | 237:53339, 237:53369 | 2 | 部分 | `apps/admin/src/app/login/page.tsx`<br>`apps/admin/src/app/login/login-form.tsx` | 入口仅邮箱/短信两种，缺第三方与邀请码入口 |
| Access/email | Access / d / email · 邮箱验证码登录 等 | 237:53395, 237:53419 | 2 | 已实现 | `apps/admin/src/app/login/login-form.tsx`<br>`apps/admin/src/app/login/actions.ts` | 邮箱发码与格式错误行内提示 |
| Access/otp | Access / d / otp · 输入邮箱验证码 等 | 237:53567, 237:53589 | 2 | 已实现 | `apps/admin/src/app/login/login-form.tsx`<br>`apps/admin/src/app/login/actions.ts` | 6 位验证码单框输入与焦点管理 |
| Access/expired | Access / d / expired · 验证码无效 等 | 237:53607, 237:53629 | 2 | 已实现 | `apps/admin/src/app/login/login-form.tsx`<br>`apps/admin/src/app/login/actions.ts` | 验证码无效行内错误态 |
| Access/limited | Access / d / limited · 尝试次数已达上限 等 | 237:53647, 237:53669 | 2 | 未实现 | — | 无尝试次数上限锁定态 |
| Access/sms | Access / d / sms · 使用手机号 等 | 237:53687, 237:53709, 2243:19458 | 3 | 部分 | `apps/admin/src/app/login/login-form.tsx`<br>`apps/admin/src/app/login/sms-flow.ts` | 短信流程 UI 与错误态有，短信通道未接入 |
| Access/smscode | Access / d / smscode · 验证手机号 等 | 237:53727, 237:53749 | 2 | 部分 | `apps/admin/src/app/login/login-form.tsx`<br>`apps/admin/src/app/login/sms-flow.ts` | 短信验证码页有，未接真实校验 |
| Access/oauth | Access / d / oauth · 其他登录方式 等 | 237:53767, 237:53791 | 2 | 未实现 | — | 无第三方登录方式 |
| Access/verifyid | Access / d / verifyid · 通过第三方验证身份 等 | 237:53811, 237:53831 | 2 | 未实现 | — | 无第三方身份验证 |
| Access/invite | Access / d / invite · 凭邀请码开户 等 | 237:53847, 237:53875 | 2 | 部分 | `apps/www/src/components/join-funnel.tsx` | 仅官网 /join 前端校验，无开户后端 |
| Access/badinvite | Access / d / badinvite · 邀请码不可用 等 | 237:63153, 237:63173 | 2 | 部分 | `apps/www/src/components/join-funnel.tsx`<br>`apps/www/src/components/join-validation.ts` | 仅格式校验，无邀请码可用性服务端判定 |
| Access/signupcode | Access / d / signupcode · 验证开户邮箱 等 | 237:63189, 237:63209 | 2 | 未实现 | — | 无开户邮箱验证码页 |
| Access/badreg | Access / d / badreg · 开户验证码已过期 等 | 237:63225, 237:63245 | 2 | 未实现 | — | 无开户验证码过期态 |
| Access/legal | Access / d / legal · 审阅并接受协议 等 | 237:63261, 237:63284 | 2 | 未实现 | — | 登录页仅一句法律提示，无协议审阅接受页 |
| Access/legalhold | Access / d / legalhold · 尚未接受最新条款 等 | 237:63303, 237:63323 | 2 | 未实现 | `packages/tenancy/src/security-and-billing-pro.ts#L92` | 仅后端重签拦截逻辑，无前端拦截页 |
| Access/factor | Access / d / factor · 验证你的身份 等 | 237:63339, 237:63361 | 2 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | 仅设置页 TOTP 预览，登录无二次验证页 |
| Access/setup | Access / d / setup · 设置两步验证 等 | 237:63379, 237:63402 | 2 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | TOTP 开启抽屉为预览，后端未接入 |
| Access/recover | Access / d / recover · 恢复账户 等 | 237:63421, 237:63443 | 2 | 未实现 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | 恢复码抽屉为禁用占位，无账户恢复流程 |
| Access/recoverhold | Access / d / recoverhold · 已进入 72 小时申诉冷静期 等 | 237:64536, 237:64556 | 2 | 未实现 | — | 无 72 小时申诉冷静期页 |
| Access/teams | Access / d / teams · 成员与角色 等 | 237:64572, 237:64601 | 2 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | 成员表为空态占位，无成员名录接口 |
| Access/teamnew | Access / d / teamnew · 邀请同事 等 | 237:64626, 237:64651 | 2 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | 邀请成员抽屉未接后端 |
| Access/invitesent | Access / d / invitesent · 邀请待接受 等 | 237:64672, 237:64694 | 2 | 未实现 | — | 无邀请待接受态 |
| Access/inviteexpired | Access / d / inviteexpired · 成员邀请已过期 等 | 237:64712, 237:64732 | 2 | 未实现 | — | 无邀请过期态 |
| Access/memberok | Access / d / memberok · 成员已加入示例组织 等 | 237:64748, 237:64768 | 2 | 未实现 | — | 无成员加入回执 |
| Access/teamcap | Access / d / teamcap · 不能再添加成员 等 | 237:64784, 237:64802 | 2 | 未实现 | — | 无成员上限拦截 |
| Access/roles | Access / d / roles · 权限与审批人 等 | 237:64816, 237:64842 | 2 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | 仅 6 角色权限矩阵只读，无审批人配置 |
| Access/forbidden | Access / d / forbidden · 当前角色无权操作 等 | 237:64888, 237:64908 | 2 | 未实现 | — | 无角色无权操作提示页 |
| Access/switchorg | Access / d / switchorg · 切换组织 等 | 237:64924, 237:64947, 2279:18664 | 3 | 未实现 | — | 无组织切换 |
| Access/manage | Access / d / manage · 移除成员或转让 等 | 237:64966, 237:64991 | 2 | 未实现 | — | 无移除成员/转让入口 |
| Access/removed | Access / d / removed · 成员会话已撤销 等 | 237:65012, 237:65030 | 2 | 未实现 | — | 无成员会话撤销回执 |
| Access/transfer | Access / d / transfer · 双方确认后等待 24 小时 等 | 237:65044, 237:65064 | 2 | 未实现 | — | 无所有权转让 24h 等待流程 |
| Access/supportgrant | Access / d / supportgrant · 授予客服只读支持权限 等 | 237:65080, 237:65103 | 2 | 未实现 | — | 无授予客服只读权限界面 |
| Access/grantlive | Access / d / grantlive · 客服支持授权生效 等 | 237:65122, 237:65142 | 2 | 未实现 | — | 无客服授权生效态 |
| Access/devices | Access / d / devices · 设备与登录安全 等 | 237:65158, 237:65183 | 2 | 未实现 | — | 无设备与登录会话管理 |
| Access/deviceout | Access / d / deviceout · 已退出所选设备 等 | 237:65204, 237:65222 | 2 | 未实现 | — | 无退出设备回执 |
| Access/trust | Access / d / trust · 企业验证 等 | 237:65236, 237:65261 | 2 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | 设置页企业验证分区与步骤条，状态静态 |
| Access/kyb | Access / d / kyb · 企业与受益人资料 等 | 237:65282, 237:65308 | 2 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | 提交材料抽屉未接上传/审核接口 |
| Access/kybwait | Access / d / kybwait · 尚不能启动企业验证 等 | 237:65330, 237:65350 | 2 | 未实现 | `apps/admin/src/app/api/merchant/kyb/status/route.ts` | 有 KYB 状态接口但无对应界面 |
| Access/kybpending | Access / d / kybpending · 企业验证审核中 等 | 237:65366, 237:65391 | 2 | 未实现 | `apps/admin/src/app/api/merchant/kyb/status/route.ts` | 无审核中界面 |
| Access/kybmore | Access / d / kybmore · 请补充企业材料 等 | 237:65412, 237:65432 | 2 | 未实现 | — | 无补充材料界面 |
| Access/kybdeny | Access / d / kybdeny · 本次未通过核验 等 | 237:65448, 237:65468 | 2 | 未实现 | — | 无未通过界面 |
| Access/appealed | Access / d / appealed · 申诉已提交 等 | 237:65484, 237:65502 | 2 | 未实现 | — | 无申诉已提交界面 |
| Access/tiers | Access / d / tiers · 了解 T0、T1 与 T2 等 | 237:65524, 237:65550 | 2 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | 仅一段 T1/T2 说明文案，无分级说明页 |
| Access/support | Access / d / support · 帮助与自助诊断 等 | 237:65572, 237:65596 | 2 | 未实现 | `apps/admin/src/app/api/help/guides/route.ts` | 有帮助指南接口，无帮助与自助诊断界面 |
| Access/diagnose | Access / d / diagnose · 诊断结果 等 | 237:65616, 237:65639 | 2 | 未实现 | — | 无诊断结果页 |
| Access/ticket | Access / d / ticket · 提交支持工单 等 | 237:65658, 237:65681, 2076:118285 …(+1) | 4 | 已实现 | `apps/admin/src/app/settings/support-ticket.tsx` | 真实提交、校验、失败重试与中英文案 |
| Access/ticketdone | Access / d / ticketdone · 工单已登记 等 | 237:65700, 237:65718, 2076:118403 …(+1) | 4 | 已实现 | `apps/admin/src/app/settings/support-ticket.tsx` | 服务端回执编号与状态、去重提示 |
| Access/changelog | Access / d / changelog · 更新日志 等 | 237:65732, 237:65755 | 2 | 已实现 | `apps/admin/src/app/settings/changelog.tsx` | 真实拉取更新日志含加载/错误 |
| Access/w ⟨/ w1 ·⟩ | Access / d / w1 · 选择行业与业务类型 等 | 237:65774, 237:65799 | 2 | 已实现 | `apps/admin/src/app/onboarding/onboarding-industry-confirm.tsx`<br>`apps/admin/src/app/onboarding/industry-directory.tsx` | 行业包目录与确认真实接口 |
| Access/w ⟨/ w2 ·⟩ | Access / d / w2 · 市场与语言 等 | 237:65820, 237:65845 | 2 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 市场与语言仅前端状态 |
| Access/w ⟨/ w3 ·⟩ | Access / d / w3 · 上传或导入已有资料 等 | 237:66374, 237:66401 | 2 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 上传仅本地排队 |
| Access/w ⟨/ w4 ·⟩ | Access / d / w4 · 免费版面解析 等 | 237:66424, 237:66449 | 2 | 未实现 | — | 无免费版面解析步骤 |
| Access/w ⟨/ w5 ·⟩ | Access / d / w5 · 确认预估与钱包 等 | 237:66550, 237:66575 | 2 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 静态预估，无钱包余额 |
| Access/w ⟨/ w6 ·⟩ | Access / d / w6 · 逐条确认事实 等 | 237:66638, 237:66663 | 2 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 仅单张示例事实卡 |
| Access/w ⟨/ w7 ·⟩ | Access / d / w7 · 选择站点风格 等 | 237:69150, 237:69175 | 2 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 主题仅文字卡 |
| Access/w ⟨/ w8 ·⟩ | Access / d / w8 · 生成与预览草稿 等 | 237:69196, 237:69221 | 2 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 生成为前端演示 |
| Access/w ⟨/ w9 ·⟩ | Access / d / w9 · 在哪里接收新询盘？ 等 | 237:69242, 237:69267 | 2 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 仅手机通知开关 |
| Access/w ⟨/ w10 ·⟩ | Access / d / w10 · 发布前最后检查 等 | 237:69288, 237:69313 | 2 | 未实现 | — | 无发布前检查清单 |
| Access/missing | Access / d / missing · 还差一张产品实拍图 等 | 237:66470, 237:66493 | 2 | 未实现 | — | 无缺实拍图提示态 |
| Access/watermark | Access / d / watermark · 行业示例预览 等 | 237:66512, 237:66533 | 2 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 仅有使用示例水印开关，无行业示例预览 |
| Access/waitfund | Access / d / waitfund · 等待人工入账 等 | 237:66596, 237:66619 | 2 | 未实现 | — | 无等待人工入账态 |
| Access/evidence | Access / d / evidence · 证据不足，无法确认 等 | 237:66684, 237:66704 | 2 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 无证据时禁用确认，无证据不足专页 |
| Access/qahold | Access / d / qahold · 发布被阻止 等 | 237:69334, 237:69357 | 2 | 未实现 | — | 无发布被阻止态 |
| Access/done | Access / d / done · 发布后的下一步 等 | 237:69376, 237:69401 | 2 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 发布后引导为静态任务列表 |
| Access/resume | Access / d / resume · 从上次保存的位置继续 等 | 237:69422, 237:69447 | 2 | 部分 | `apps/admin/src/app/onboarding/onboarding-progress.tsx` | 可真实读取进度会话，但未跳回保存步骤 |
| Access/style | Access / d / styleA · 精密工业 · 方案 A 等 | 237:130790, 237:130817, 237:130840 …(+3) | 6 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 3 方案仅文字卡，无视觉方案预览 |
| Access/sourcefail | Access / d / sourcefail · 这份来源暂时不能导入 等 | 237:130940, 237:130963 | 2 | 未实现 | — | 仅 URL 格式错误，无来源导入失败态 |
| Access/recheck | Access / d / recheck · 企业资料需要复核 等 | 237:130982, 237:131005 | 2 | 未实现 | — | 无企业资料复核态 |
| Access/noaccess | Access / d / noaccess · 不能继续充当临时客服 等 | 237:131024, 237:131044 | 2 | 未实现 | — | 无临时客服权限终止页 |
| Access/deniedrisk | Access / d / deniedrisk · 目前不能自动创建工作区 等 | 237:131060, 237:131083 | 2 | 未实现 | — | 无风控拒绝自动建工作区页 |
| Access/sessiontimeout | Access / d / sessiontimeout · 登录已过期 等 | 237:131102, 237:131122 | 2 | 部分 | `apps/admin/src/server/session.ts`<br>`apps/admin/src/app/settings/support-ticket.tsx` | 仅重定向登录与模块内行内提示，无专页 |
| Access/supportfeedback | Access / d / supportfeedback · 这份回答哪里不合适？ 等 | 237:131138, 237:131161 | 2 | 未实现 | — | 无回答反馈表单 |
| Access/feedbackdone | Access / d / feedbackdone · 已记录示例反馈 等 | 237:131180, 237:131200 | 2 | 未实现 | — | 无反馈回执 |
| Access/diagform | Access / d / diagform · 表单已保存，通知仍待送达 等 | 254:1760, 254:1786 | 2 | 未实现 | — | 无表单通知诊断 |
| Access/diagsocial | Access / d / diagsocial · 社媒连接需要重新授权 等 | 254:1808, 254:1831 | 2 | 未实现 | — | 无社媒重新授权诊断 |
| Access/diagpayment | Access / d / diagpayment · 支付机构审核尚未完成 等 | 254:1850, 254:1875 | 2 | 未实现 | — | 无支付审核诊断 |
| Access/tickettrack | Access / d / tickettrack · 工单与处理进度 等 | 254:1896, 254:1922, 2085:2980 …(+1) | 4 | 未实现 | `apps/admin/src/app/api/support/tickets/[ticketId]/status/route.ts` | 有状态接口，无工单列表/进度界面 |
| Access/langchoice | Access / d / langchoice · 行业示例之外的语言 等 | 254:1944, 254:1964 | 2 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 仅语种多选，无示例外语言说明 |
| F01/i18n ⟨/ 01 ·⟩ | F01 / i18n / 01 · 登录方式与验证码 / Sign-in and verification codes | 254:86985 | 1 | 部分 | `apps/admin/src/app/login/login-form.tsx`<br>`apps/admin/src/app/login/messages/en.json` | 邮箱与短信双语，第三方登录缺失 |
| F01/i18n | F01 / i18n / 02 · 邀请开户与条款 / Registration and agreements 等 | 254:87216, 254:87418, 254:87572 …(+4) | 7 | 部分 | `apps/admin/src/app/login/login-form.tsx`<br>`apps/admin/src/app/settings/support-ticket.tsx`<br>`apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 登录/工单/向导有中英，组织/设备/诊断等无界面 |
| F01/i18n ⟨/ 05 ·⟩ | F01 / i18n / 05 · 所有权与支持代入 / Ownership and delegated support | 254:87798 | 1 | 未实现 | — | 所有权转让与支持代入无界面 |
| F01/i18n ⟨/ 10 ·⟩ | F01 / i18n / 10 · 帮助、诊断与工单 / Help, diagnostics and tickets | 254:88736 | 1 | 部分 | `apps/admin/src/app/settings/support-ticket.tsx`<br>`apps/admin/src/app/settings/support-ticket.en.json` | 工单双语，帮助与诊断缺失 |
| F01/A1 | F01 / A1-09 · returning / desk / review 等 | 312:201122, 312:201139, 312:201155 …(+5) | 8 | 未实现 | `packages/tenancy/src/security-and-billing-pro.ts#L92`<br>`packages/db-repositories/src/extended-sql-repos.ts#L59` | A1-09 回访重签仅后端，无前端拦截态 |
| A03 | A3-11 · d · domain 等 | 1184:174514, 1184:174544, 1184:174574 …(+3) | 6 | 未实现 | — | A3-11 域名/社媒/支付诊断无界面 |
| D48 ⟨/ 01 · 示例草稿⟩ | D48 / 脱敏工单 / 01 · 示例草稿 等 | 2062:116406, 2062:116546, 2076:118317 …(+1) | 4 | 部分 | `apps/admin/src/app/settings/support-ticket.tsx` | 有草稿表单，无自动脱敏示例 |
| D48 ⟨/ 02 · 提交失败⟩ | D48 / 脱敏工单 / 02 · 提交失败 等 | 2062:116434, 2062:116570, 2076:118334 …(+1) | 4 | 已实现 | `apps/admin/src/app/settings/support-ticket.tsx` | 失败保留内容并幂等重试 |
| D48 ⟨/ 03 · 等待回执⟩ | D48 / 脱敏工单 / 03 · 等待回执 等 | 2062:116462, 2062:116594, 2076:118351 …(+1) | 4 | 已实现 | `apps/admin/src/app/settings/support-ticket.tsx` | 回执未确认态与去重回执 |
| D48 ⟨Help and diagnostics⟩ | D48 · EN · Help and diagnostics · Desktop 等 | 2100:104326, 2100:104362 | 2 | 未实现 | — | 无帮助与诊断页 |
| D48 ⟨Diagnostic results⟩ | D48 · EN · Diagnostic results — DNS TXT pending · Desktop 等 | 2100:104394, 2100:104433 | 2 | 未实现 | — | 无 DNS TXT 诊断结果 |
| A05 | A5-05 / 390 / FF01 / pick · 首充币种 等 | 2113:3047, 2115:105576, 2129:137183 …(+3) | 6 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx`<br>`packages/adapters/src/wallet-ledger.ts#L685`<br>`packages/core/src/money.ts#L15` | 充值抽屉为占位，币种锁定仅后端 |
| A05 ⟨等待核对⟩ | A5-05 / 390 / FF01 / pu · 等待核对 等 | 2113:3074, 2113:3101, 2115:105607 …(+1) | 4 | 未实现 | — | 无首充待核对态 |
| A05 ⟨首次入账已确认⟩ | A5-05 / 390 / FF01 / lu · 首次入账已确认 等 | 2113:3128, 2113:3155, 2115:105669 …(+1) | 4 | 未实现 | — | 无首次入账回执 |
| A05 ⟨证据不足⟩ | A5-05 / 390 / FF01 / USD · 证据不足，无法确认 等 | 2166:606, 2176:16625, 2186:103922 …(+1) | 4 | 未实现 | — | 无证据不足态 |
| F01/EN ⟨/ email⟩ | F01 / EN / 390 / email | 2115:105486 | 1 | 已实现 | `apps/admin/src/app/login/login-form.tsx` | 英文邮箱登录 |
| F01/EN ⟨/ otp⟩ | F01 / EN / 390 / otp | 2115:105513 | 1 | 已实现 | `apps/admin/src/app/login/login-form.tsx` | 英文验证码 |
| F01/EN ⟨/ expired⟩ | F01 / EN / 390 / expired | 2115:105537 | 1 | 已实现 | `apps/admin/src/app/login/login-form.tsx` | 英文无效码错误 |
| F01/EN ⟨/ limited⟩ | F01 / EN / 390 / limited | 2129:136936 | 1 | 未实现 | — | 无次数上限态 |
| F01/EN ⟨/ factor⟩ | F01 / EN / 390 / factor | 2139:3161 | 1 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | 仅设置页 TOTP 预览 |
| F01/EN ⟨/ recover⟩ | F01 / EN / 390 / recover | 2147:3224 | 1 | 未实现 | — | 无账户恢复 |
| F01/EN ⟨/ setup⟩ | F01 / EN / 390 / setup | 2164:3190 | 1 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | TOTP 开启预览未接后端 |
| F01/EN ⟨/ recoverhold⟩ | F01 / EN / 390 / recoverhold | 2182:3214 | 1 | 未实现 | — | 无申诉冷静期 |
| F01/EN ⟨Recovery demo⟩ | F01 / EN / 390 / Recovery demo / pick 等 | 2217:3236, 2217:3260, 2217:3284 …(+1) | 4 | 未实现 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx` | 恢复码为禁用占位 |

## 04 平台官网

帧计数：已实现 62 / 部分 34 / 未实现 4（分组/子组：15 / 10 / 1）

| Figma 编号 | 帧名（示例） | 节点ID | 帧数 | 状态 | 代码证据 | 缺口说明 |
|---|---|---|---|---|---|---|
| W01 | W01 平台官网 · 首页 | 15:2 | 1 | 已实现 | `apps/www/src/components/www-landing.tsx`<br>`apps/www/src/app/page.tsx` | 首页各区块与移动抽屉 |
| W02 | W02 平台官网 · 价格 | 15:119 | 1 | 已实现 | `apps/www/src/components/www-pricing-page.tsx` | 价格页 |
| W03 | W03 平台官网 · 核心功能与事实溯源全链路页 | 54:24 | 1 | 已实现 | `apps/www/src/components/www-features-page.tsx` | 功能与事实溯源页 |
| W04 | W04 平台官网 · 模型公开价目表与第三方费用明细页 | 54:54 | 1 | 已实现 | `apps/www/src/components/www-rates-page.tsx` | 价目与第三方费用规则（不伪造报价） |
| W05 | W05 平台官网 · 灯饰与小家电外贸工厂案例页 | 54:79 | 1 | 已实现 | `apps/www/src/components/www-cases-page.tsx` | 两行业示例案例页 |
| W06 | W06 平台官网 · 公开帮助文档与企业邮箱配置指南 | 54:107 | 1 | 已实现 | `apps/www/src/components/www-help-page.tsx` | 按任务帮助与邮箱配置指南 |
| W07 | W07 平台公开状态页、子处理方清单与安全漏洞披露页 | 54:128 | 1 | 部分 | `apps/www/src/components/www-status-page.tsx` | 子处理方与披露有，状态源待接入无历史事件 |
| W08 | W08 邮件/推送 15 分钟一次性签名短链确认页 | 54:150 | 1 | 部分 | `apps/www/src/app/action/[token]/confirm-client.tsx`<br>`apps/www/src/app/action/[token]/page.tsx` | 三态 UI 有，令牌按前缀模拟判定、确认未接后端 |
| Web/home | Web / d / cnhome · 从产品目录，到买家询盘 等 | 237:73345, 237:73374, 237:73987 …(+1) | 4 | 已实现 | `apps/www/src/components/www-landing.tsx` | 中英双端首页 |
| Web/features | Web / d / cnfeatures · 从资料到经营工作台 等 | 237:73399, 237:73424, 237:74041 …(+1) | 4 | 已实现 | `apps/www/src/components/www-features-page.tsx` | 中英双端 |
| Web/price | Web / d / cnprice · 按量付费，不收订阅费 等 | 237:73445, 237:73473, 237:74087 …(+1) | 4 | 已实现 | `apps/www/src/components/www-pricing-page.tsx` | 中英双端 |
| Web/rates | Web / d / cnrates · 计量单位与使用规则 等 | 237:73497, 237:73525, 237:74145 …(+1) | 4 | 已实现 | `apps/www/src/components/www-rates-page.tsx` | 中英双端 |
| Web/cases | Web / d / cncases · 两种外贸经营示例 等 | 237:73549, 237:73574, 237:74197 …(+1) | 4 | 已实现 | `apps/www/src/components/www-cases-page.tsx` | 中英双端 |
| Web/templates | Web / d / cntemplates · 选择买家站示例 等 | 237:73595, 237:73622, 237:74243 …(+1) | 4 | 已实现 | `apps/www/src/components/www-templates-page.tsx` | 中英双端模板列表 |
| Web/light | Web / d / cnlight · 工程灯饰模板 等 | 237:73645, 237:73670, 237:74293 …(+1) | 4 | 部分 | `apps/www/src/components/www-templates-page.tsx` | 仅模板卡片，无工程灯饰模板详情页 |
| Web/app | Web / d / cnapp · 小家电目录模板 等 | 237:73691, 237:73716, 237:74339 …(+1) | 4 | 部分 | `apps/www/src/components/www-templates-page.tsx` | 仅模板卡片，无小家电模板详情页 |
| Web/help | Web / d / cnhelp · 按任务找帮助 等 | 237:73737, 237:73764, 237:74385 …(+1) | 4 | 已实现 | `apps/www/src/components/www-help-page.tsx` | 中英双端 |
| Web/doc | Web / d / cndoc · 连接网站，不影响企业邮箱 等 | 237:73787, 237:73815, 237:74435 …(+1) | 4 | 部分 | `apps/www/src/components/www-help-page.tsx` | 域名/邮箱内容并入帮助页，无独立文档页 |
| Web/status | Web / d / cnstatus · 服务状态与历史事件 等 | 237:73839, 237:73867, 237:74487 …(+1) | 4 | 部分 | `apps/www/src/components/www-status-page.tsx` | 组件状态全为待接入，无历史事件列表 |
| Web/incident | Web / d / cnincident · 历史事件：通知延迟 等 | 237:73891, 237:73916, 237:74539 …(+1) | 4 | 未实现 | — | 无事件详情页 |
| Web/join | Web / d / cnjoin · 凭邀请码开户或登录 等 | 237:73937, 237:73964, 237:74585 …(+1) | 4 | 部分 | `apps/www/src/components/join-funnel.tsx`<br>`apps/www/src/app/join/page.tsx` | 前端校验漏斗，无注册后端 |
| Web/link | Web / d / cnlink · 确认这次快捷操作 等 | 237:139198, 237:139225, 237:139328 …(+1) | 4 | 部分 | `apps/www/src/app/action/[token]/confirm-client.tsx`<br>`apps/www/src/app/action/[token]/page.tsx` | 确认页有，签名校验与执行未接入 |
| Web/receipt | Web / d / cnreceipt · 已模拟撤下待发内容 等 | 237:139248, 237:139270, 237:139378 …(+1) | 4 | 部分 | `apps/www/src/app/action/[token]/confirm-client.tsx`<br>`apps/www/src/app/action/[token]/page.tsx` | 回执为前端模拟状态 |
| Web/expired | Web / d / cnexpired · 快捷链接已失效 等 | 237:139288, 237:139310, 237:139418 …(+1) | 4 | 部分 | `apps/www/src/app/action/[token]/confirm-client.tsx`<br>`apps/www/src/app/action/[token]/page.tsx` | 失效态按令牌前缀模拟 |
| Web/legal | Web / d / cnlegal · 法律与隐私文件 等 | 237:139458, 237:139488, 237:139514 …(+1) | 4 | 已实现 | `apps/www/src/components/www-legal-page.tsx`<br>`apps/www/src/app/legal/[[...doc]]/page.tsx` | 法律文件索引中英 |
| F01/法律文档 | F01 / 法律文档 · cn.desk.terms 等 | 312:180838, 312:180858, 312:180878 …(+21) | 24 | 已实现 | `apps/www/src/components/www-legal-page.tsx`<br>`apps/www/src/app/legal/[[...doc]]/page.tsx` | 5 文档+不可用兜底中英双端 |

## 05 平台运营台

帧计数：已实现 0 / 部分 119 / 未实现 125（分组/子组：0 / 39 / 29）

| Figma 编号 | 帧名（示例） | 节点ID | 帧数 | 状态 | 代码证据 | 缺口说明 |
|---|---|---|---|---|---|---|
| O01 | O01 运营总览 · Ops Overview | 16:2 | 1 | 部分 | `apps/ops/src/components/workbench/overview-tenants.tsx` | KPI 全为待接入，无实时数据 |
| O02 | O02 租户 · Tenants | 16:184 | 1 | 部分 | `apps/ops/src/components/workbench/overview-tenants.tsx` | 租户列表空态，目录源未接 |
| O03 | O03 信任与安全 · Trust & Safety | 16:391 | 1 | 部分 | `apps/ops/src/components/workbench/moderation-audit.tsx` | 信任安全队列筛选与说明卡，无数据 |
| O04 | O04 模型网关与成本 · Model Gateway | 16:532 | 1 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 路由表与准入抽屉，无网关实时数据 |
| O05 | O05 租户 360 详情与受控解密申请 · Tenant 360 & JIT Access | 50:278 | 1 | 部分 | `apps/ops/src/components/workbench/tenant-detail.tsx`<br>`apps/ops/src/app/tenants/[tenantId]/page.tsx` | 五维卡与 JIT 状态机 UI，接口未接 |
| O06 | O06 企业验证与高风险收款人工复核台 · KYB & Risk Review | 50:343 | 1 | 部分 | `apps/ops/src/components/workbench/moderation-audit.tsx` | KYB 复核队列与条件抽屉，无复核操作 |
| O07 | O07 合规运营 · 主体请求与分辖区事件计时 · Compliance | 50:408 | 1 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 合规计时与 DSAR 队列空态 |
| O08 | O08 行业包灰度发布、特性开关与全站公告 · Packs & Flags | 50:484 | 1 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 灰度/开关表与说明抽屉，无发布操作 |
| O09 | O09 提示词版本评估跑分、攻击回归与模型准入台 · Evals & Onboarding | 58:425 | 1 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 仅准入门槛文案，无评估跑分台 |
| O10 | O10 四类夜间告警、跨区备份演练与九系统开源治理 · SRE & OSS Governance | 58:484 | 1 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 告警分级、Runbook、开源治理台账静态 |
| O00 | O00 · 平台运营台 · 研发验收 | 237:29910 | 1 | 未实现 | — | 无研发验收页 |
| O11 | O11 · 五队列工作台 等 | 237:30025, 237:30142, 237:30241 …(+2) | 5 | 部分 | `apps/ops/src/components/workbench/overview-tenants.tsx`<br>`apps/ops/src/components/ops-tristate.tsx` | 五队列切换与空态，无工单数据/处置 |
| O12 | O12 · 审计日志 等 | 237:30542, 237:30647, 237:30748 …(+1) | 4 | 部分 | `apps/ops/src/components/workbench/moderation-audit.tsx` | 审计筛选与导出说明抽屉，无记录与导出 |
| O13 | O13 · 计量与成本 | 237:31313 | 1 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 计量对账表空态 |
| O13 ⟨O13.1⟩ | O13.1 · 计量有差异 · 暂不调账 | 237:31422 | 1 | 未实现 | — | 无差异暂不调账态 |
| O14 | O14 · 运营员工权限 | 237:31527 | 1 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 员工目录与角色矩阵静态 |
| O14 ⟨O14.1⟩ | O14.1 · 没有读取权限 | 237:31634 | 1 | 未实现 | — | 无无读取权限态 |
| O15 | O15 · 申请临时只读 等 | 237:31733, 237:31838, 237:31943 …(+1) | 4 | 部分 | `apps/ops/src/components/workbench/tenant-detail.tsx` | JIT 申请/审批中/已授权倒计时 UI，未接接口 |
| O16 | O16 · 申请冻结站点 等 | 237:32137, 237:32242 | 2 | 部分 | `apps/ops/src/components/workbench/tenant-detail.tsx` | 冻结二次确认弹窗，未接接口 |
| O16 ⟨O16.2⟩ | O16.2 · 已排程 · 站点仍在线 | 237:32347 | 1 | 未实现 | — | 无排程态 |
| O16 ⟨O16.3⟩ | O16.3 · 冻结处置回执（演示） | 237:32446 | 1 | 未实现 | — | 无冻结回执 |
| O21 | O21 · 举报处置与一次申诉 等 | 237:32551, 237:32652, 237:126237 …(+3) | 6 | 部分 | `apps/ops/src/components/workbench/moderation-audit.tsx` | 仅举报队列与说明，无处置/申诉流程 |
| O17 | O17 · 停用租户与跨系统删除 等 | 237:32751, 237:32854, 237:32963 | 3 | 未实现 | — | 无停用与跨系统删除 |
| O18 | O18 · 告警分级和恢复演练 | 237:33062 | 1 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 仅告警分级说明 |
| O18 ⟨O18.⟩ | O18.1 · 恢复演练 · 仅隔离环境 等 | 237:33167, 237:33270 | 2 | 未实现 | — | 无恢复演练与回执 |
| O19 | O19 · 按行业或租户灰度发布 | 237:33369 | 1 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 行业包灰度台账空态 |
| O19 ⟨O19.⟩ | O19.1 · 校验失败 · 原版本保持 等 | 237:33474, 237:33573, 237:33672 …(+1) | 4 | 未实现 | — | 无校验/确认/回退流程 |
| O22 | O22 · 人工入账或冲正 | 237:53899 | 1 | 部分 | `apps/ops/src/components/workbench/tenant-detail.tsx` | 补账/冲正弹窗未接接口 |
| O22 ⟨O22.⟩ | O22.1 · 重复流水 · 不再入账 等 | 237:54004, 237:54103 | 2 | 未实现 | — | 无重复流水与回执态 |
| O23 | O23 · 合规工单与事件边界 | 237:54202 | 1 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 仅辖区计时说明 |
| O23 ⟨O23.1⟩ | O23.1 · 事件计时 · 未提交外部通知 | 237:54307 | 1 | 未实现 | — | 无事件计时态 |
| O24 | O24 · 站内公告 · 选择目标 | 237:54410 | 1 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 仅公告说明抽屉 |
| O24 ⟨O24.⟩ | O24.1 · 公告预览 · 尚未发送 等 | 237:54513, 237:54612 | 2 | 未实现 | — | 无公告预览与回执 |
| O25 | O25 · 模型端点与准入 | 237:54711 | 1 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 准入步骤说明抽屉 |
| O25 ⟨O25.⟩ | O25.1 · 端点配置与预算复核 等 | 254:73941, 254:74046, 254:74145 | 3 | 未实现 | — | 无端点配置/拒绝/回执 |
| O26 | O26 · 租户处置与结案 | 237:54816 | 1 | 部分 | `apps/ops/src/components/workbench/tenant-detail.tsx` | 仅冻结/解冻弹窗，无结案流程 |
| O27 | O27.1 · Acme Lighting Co. · 租户 360 等 | 237:125722, 237:125825, 237:125928 …(+2) | 5 | 部分 | `apps/ops/src/components/workbench/tenant-detail.tsx` | 通用租户360，数据全待接入 |
| O20 | O20.2 · 要求企业补件 等 | 237:131801, 237:131904, 237:132003 …(+2) | 5 | 部分 | `apps/ops/src/components/workbench/moderation-audit.tsx` | 补件不放行队列与说明，无补件/复核操作 |
| O28 | O28 · 全平台暂停自动化 | 237:132306 | 1 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 仅社媒暂停总闸说明抽屉 |
| O28 ⟨O28.1⟩ | O28.1 · 暂停回执 · 恢复前需复核 | 237:132409 | 1 | 未实现 | — | 无暂停回执 |
| O29 | O29 · 按作用范围启用功能 | 254:73434 | 1 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 开关列表空态 |
| O29 ⟨O29.⟩ | O29.1 · 确认单租户变更 等 | 254:73545, 254:73644, 254:73743 …(+1) | 4 | 未实现 | — | 无作用范围确认与回执 |
| O30 | O30 · 合规数据地图与配置 | 254:74244 | 1 | 未实现 | — | 无数据地图配置 |
| O31 | O31 · 申诉复核工作台 等 | 312:110783, 312:110892, 312:111001 …(+6) | 9 | 未实现 | — | 无申诉复核工作台 |
| O32 | O32 · 拒付专案：证据与收款限制 等 | 312:119956, 312:120065, 312:120174 …(+9) | 12 | 未实现 | — | 无拒付专案 |
| O33 | O33 · 合规事件：选择适用责任和辖区 等 | 312:126281, 312:126390, 312:126499 …(+8) | 11 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 仅辖区计时概览，无分辖区事件流程 |
| O34 | O34 · 恢复自动化：先核对授权范围 等 | 312:136593, 312:136702, 312:136811 …(+4) | 7 | 未实现 | — | 无恢复自动化 |
| O35 | O35 · 内容与官方来函：受限证据流 等 | 312:137356, 312:137465, 312:137574 …(+4) | 7 | 未实现 | — | 无侵权通知/来函流程 |
| O36 | O36 · 数据主体请求：先辨明责任角色 | 312:177216 | 1 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 仅 DSAR 队列空态，无请求处理流程 |
| O36 ⟨O36.⟩ | O36.1 · 身份或租户范围未核 等 | 312:177325, 312:177434, 312:177543 …(+10) | 13 | 未实现 | — | 无 DSAR 各处理与回执态 |
| O37 | O37 · 运营调整：限额、补偿与冲正 等 | 312:185134, 312:185243, 312:185352 …(+6) | 9 | 部分 | `apps/ops/src/components/workbench/tenant-detail.tsx` | 仅补账/冲正弹窗，无免费上限与补偿 |
| O38 | O38 · 计量复核与运营成本月报 | 312:186115 | 1 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 计量复核口径说明 |
| O38 ⟨O38.⟩ | O38.FEES · 第三方费用：垫付与回收 等 | 312:186224, 312:186333, 312:186442 …(+2) | 5 | 未实现 | — | 无费用/限速/校准子流程 |
| O39 | O39 · 核验临时访问的复核身份 等 | 415:139187, 415:139230, 415:139273 …(+13) | 16 | 部分 | `apps/ops/src/components/workbench/tenant-detail.tsx`<br>`apps/ops/src/components/workbench/platform-ops.tsx` | 仅 JIT 审批中态，无复核身份/MFA/自审拦截 |
| O40 | O40 · 20% 试点已启用：观察固定分组 | 415:143780 | 1 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 灰度说明，无试点观察 |
| O40 ⟨O40.⟩ | O40.FAIL · 灰度配置未生效：保留原值 等 | 415:143823, 415:143866, 415:143909 …(+1) | 4 | 未实现 | — | 无失败/告警/回退态 |
| O41 | O41 · 数据保留与到期任务 等 | 415:164982, 415:165025, 415:165068 …(+6) | 9 | 未实现 | `apps/ops/src/components/ops-nav.ts` | 导航标 O41 但内容为 DSAR，无数据保留 |
| O42 | O42 · 全体商户公告：单独确认 等 | 415:166181, 415:166224, 415:166267 | 3 | 未实现 | — | 无全体公告确认流程 |
| O42 ⟨平台知识库⟩ | O42 平台知识库 · 法规与平台规则条目 | 2294:1855 | 1 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 条目筛选与新增校验，数据源未接 |
| O43 | O43 · 商户支持队列：工单待领取 等 | 415:185080, 415:185166, 415:185209 …(+2) | 5 | 部分 | `apps/ops/src/components/workbench/ticket-detail.tsx`<br>`apps/ops/src/app/tickets/[ticketId]/page.tsx` | 详情状态流与通知失败态 UI，未接接口 |
| O43 ⟨O43.CLAIM⟩ | O43.CLAIM · 领取冲突：保留原处理人 | 415:185123 | 1 | 未实现 | — | 无领取冲突态 |
| O44 | O44 · 值守手册：按事件进入 等 | 415:185877, 415:185920, 415:185963 …(+5) | 8 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 仅 Runbook 挂载清单，无手册内容 |
| O45 ⟨O45.LOCK⟩ | O45.LOCK · 队列访问受限 | 1184:153138 | 1 | 未实现 | — | 无队列访问受限 |
| O45 | O45.LISTKYB · 企业验证例外 · 待处理队列 等 | 1184:153279, 1184:153408, 1184:153657 …(+9) | 12 | 部分 | `apps/ops/src/components/workbench/overview-tenants.tsx`<br>`apps/ops/src/components/ops-tristate.tsx` | 队列空态/读取失败三态通用 |
| O45 ⟨O45.DEN⟩ | O45.DENKYB · 企业验证例外 · 无访问权限 等 | 1184:153534, 1184:153912, 1184:154290 …(+2) | 5 | 未实现 | — | 无无访问权限态 |
| O46 | O46.TRUST · 处置规则与风险指标 等 | 1184:178676, 1184:178817, 1184:178943 …(+13) | 16 | 未实现 | — | 无处置规则/配置登记各页 |
| O46 ⟨O46.SUB⟩ | O46.SUB · 子处理方变更：待复核 等 | 1184:179588, 1184:179717 | 2 | 部分 | `apps/ops/src/components/workbench/platform-ops.tsx` | 仅子处理方变更说明抽屉 |
| F07/O06 | F07/O06/并发复核/v2 · 在旧版本提交前核对 等 | 1933:183488, 1933:183606, 1933:183724 …(+2) | 5 | 未实现 | — | 无并发版本复核 |

## 06 买家站点模板

帧计数：已实现 12 / 部分 7 / 未实现 0（分组/子组：8 / 7 / 0）

| Figma 编号 | 帧名（示例） | 节点ID | 帧数 | 状态 | 代码证据 | 缺口说明 |
|---|---|---|---|---|---|---|
| B01 | B01 买家站点 · 首页（灯饰模板） | 17:2 | 1 | 已实现 | `apps/renderer/src/compiler.ts`<br>`apps/renderer/src/demo-site.ts`<br>`apps/renderer/src/builtin-themes.ts#L8` | — |
| B02 | B02 买家站点 · 产品详情页 | 17:91 | 1 | 已实现 | `apps/renderer/src/extended-blocks.ts#L128-L200`<br>`apps/renderer/src/compiler.ts` | — |
| B03 | B03 买家站点 · 手机产品页 | 17:203 | 1 | 已实现 | `apps/renderer/src/buyer-pages-templates.ts#L1253`<br>`apps/renderer/src/buyer-site-themes.ts` | — |
| V01 | V01 Warm Architectural · Home 等 | 20:56, 20:2472, 20:2585 | 3 | 已实现 | `apps/renderer/src/buyer-site-themes.ts#L5-L197` | 预设仅作用于买家模板页 |
| V02 | V02 Midnight Technical · Home 等 | 20:2628, 20:2718, 20:2831 | 3 | 已实现 | `apps/renderer/src/buyer-site-themes.ts#L5-L197` | 预设仅作用于买家模板页 |
| B04 | B04 买家站点 · AI 在线客服聊天窗（对话留资态 & 预算触顶转留言态） | 48:164 | 1 | 已实现 | `apps/renderer/src/buyer-chat-widget.ts`<br>`apps/renderer/src/compiler.ts#L1945` | AI 答复/留资/转人工/预算触顶留言 4 态齐全(#1073) |
| B04 ⟨basket confirmation⟩ | B04 · Same-product basket confirmation | 1184:151169 | 1 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1316` | 询盘车无同品去重确认态 |
| B05 | B05 买家站点 · 多产品询盘车与图纸附件提交页（Inquiry Basket） | 48:218 | 1 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1316-L1440`<br>`apps/renderer/src/buyer-site-pages.ts#L137` | 附件只显示扫描徽标，无真实上传/拒收/感染拦截流程 |
| B06 | B06 买家站点 · 产品三级分类筛选与静态搜索页 | 55:214 | 1 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1441`<br>`apps/renderer/src/round2-blocks-render.ts#L252` | /products 模板需 buyerPages.catalog，商户发布链路未传入 |
| B07 | B07 买家站点 · 工厂实力、产线检测与核验认证页 | 55:264 | 1 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1509`<br>`apps/renderer/src/buyer-site-pages.ts#L193` | 模板存在，但 merchant-site-compile 未传 buyerPages，发布不生成 |
| B08 | B08 买家站点 · OEM / ODM 贴牌定制工程方案页 | 55:294 | 1 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1573`<br>`apps/renderer/src/buyer-site-pages.ts#L206` | 模板存在但发布链路未接入；无 OEM 提交/回执 |
| B09 | B09 买家站点 · 技术下载中心与常见问题（IES / PDF / FAQ） | 55:330 | 1 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1636`<br>`apps/renderer/src/buyer-site-pages.ts#L220` | 模板存在但发布链路未接入 |
| B10 | B10 买家站点 · 联系我们与多渠道直连询价页 | 55:361 | 1 | 已实现 | `apps/renderer/src/extended-blocks.ts#L350-L386`<br>`apps/renderer/src/extended-blocks.ts#L546`<br>`apps/renderer/src/buyer-inquiry-flow.ts` | — |
| B11 | B11 买家站点 · 隐私政策、模型披露、Cookie 横幅与 DSAR 页 | 55:395 | 1 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1701-L1760`<br>`apps/renderer/src/compiler.ts#L1566` | 隐私中心需 buyerPages.privacy 才生成；DSAR 无回执态 |
| B12 | B12 买家站点 · 404 未找到与违规冻结中性停用双态页 | 55:431 | 1 | 已实现 | `apps/renderer/src/buyer-pages-templates.ts#L1760`<br>`apps/renderer/src/buyer-site-pages.ts#L151-L175` | — |

## 07 弹窗 · 抽屉 · 状态

帧计数：已实现 1 / 部分 40 / 未实现 87（分组/子组：1 / 40 / 46）

| Figma 编号 | 帧名（示例） | 节点ID | 帧数 | 状态 | 代码证据 | 缺口说明 |
|---|---|---|---|---|---|---|
| OW01 | OW1 钱包 · 充值 | 21:3 | 1 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx#L202` | 充值抽屉只读说明，无金额/支付方式 |
| OW02 | OW2 钱包 · 扫码支付中 | 21:215 | 1 | 未实现 | — | 无扫码支付中 |
| OW03 | OW3 钱包 · 充值成功 | 21:391 | 1 | 未实现 | — | 无充值成功回执 |
| OW04 | OW4 钱包 · 支付失败 | 21:561 | 1 | 未实现 | — | 无支付失败态 |
| OW05 | OW5 钱包 · 自动充值设置 | 21:728 | 1 | 未实现 | — | 无自动充值设置 |
| OW06 | OW6 钱包 · 月度预算 | 21:922 | 1 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx#L200` | 月度预算抽屉只读 |
| OW07 | OW7 钱包 · 余额为零提醒 | 21:1100 | 1 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx#L88`<br>`apps/admin/src/app/settings/inbox.tsx` | 零余额说明+通知事件，无提醒弹窗 |
| OW08 | OW8 钱包 · 发票申请 | 21:1285 | 1 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx#L206` | 发票抽屉只读，无抬头表单 |
| OS01 | OS1 分享 · 网站预览链接 等 | 22:576, 160:30213, 1933:175401 …(+3) | 6 | 未实现 | — | 无预览分享链接/访问密码/撤销 |
| OS02 | OS2 分享 · 发送报价单给买家 | 22:811 | 1 | 未实现 | — | 无发送报价单给买家弹窗 |
| OS03 | OS3 分享 · 经营周报 | 22:1023 | 1 | 未实现 | — | 周报收件人仅 API，无分享界面 |
| OS04 | OS4 分享 · 询盘转给同事 | 22:1255 | 1 | 未实现 | — | 无询盘转给同事 |
| OY01 | OY1 同步 · 产品更新同步到网站 | 22:1421 | 1 | 部分 | `apps/admin/src/app/facts/pending-sync-pages.tsx` | 待同步页面列表，无同步确认弹窗 |
| OY02 | OY2 同步 · 多语言同步 | 22:1630 | 1 | 部分 | `apps/admin/src/app/editor/locale-coverage.tsx` | 多语言覆盖查看，无同步弹窗 |
| OY03 | OY3 同步 · 同步发布到多个社媒 | 22:1868 | 1 | 部分 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx#L518` | 发帖草稿抽屉只读 |
| OY04 | OY4 同步 · 同步记录（抽屉） | 22:2032 | 1 | 未实现 | — | 无同步记录抽屉 |
| OY05 | OY5 发布确认 | 22:2252 | 1 | 部分 | `apps/admin/src/app/editor/editor-client.tsx#L453` | 发布直接执行并显示结果，无发布前确认 |
| OY06 | OY6 回滚确认 | 22:2452 | 1 | 部分 | `apps/admin/src/app/editor/lifecycle-panel.tsx#L384` | 版本“恢复此版”无回滚确认弹窗 |
| OY07 | OY7 删除确认（输入确认） | 22:2633 | 1 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx#L191` | 删除账户抽屉只读，无输入确认 |
| OY08 | OY8 一键停止全部自动化 | 22:2820 | 1 | 部分 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx#L518` | 停止全部自动化抽屉只读 |
| OT01 | OT1 邀请成员 | 23:1723 | 1 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx#L193` | 邀请抽屉只读预览，无提交 |
| OT02 | OT2 绑定域名 · 第 2 步 | 23:2058 | 1 | 部分 | `apps/admin/src/app/site/domains/page.tsx` | 静态 DNS 步骤，无向导第 2 步 |
| OT03 | OT3 连接支付机构 | 23:2258 | 1 | 部分 | `apps/admin/src/components/desktop/sales-quotes.tsx#L404` | 支付机构抽屉显示未连接，无连接流程 |
| OT04 | OT4 连接社媒账号 | 23:2440 | 1 | 部分 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx#L86` | 连接社媒抽屉只读 |
| OT05 | OT5 新建收款单 | 23:2570 | 1 | 部分 | `apps/admin/src/app/mobile/quotes/mobile-quotes-view.tsx`<br>`apps/admin/src/components/desktop/sales-quotes.tsx#L280` | 样品收款单本地草稿/报价编辑抽屉 |
| OT06 | OT6 退款 | 23:2765 | 1 | 未实现 | — | 无退款弹窗 |
| OT07 | OT7 导出数据 | 23:2951 | 1 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx#L189`<br>`apps/admin/src/components/desktop/sales-inquiries.tsx#L394` | 导出抽屉只读说明 |
| OT08 | OT8 标为垃圾询盘 | 23:3157 | 1 | 未实现 | — | 仅有“垃圾”筛选 tab，无标记弹窗 |
| OT09 | OT9 事实确认（抽屉 · 来源对照） | 23:3313 | 1 | 部分 | `apps/admin/src/components/desktop/catalog-facts.tsx#L250` | 事实批量复核抽屉空态，无来源对照 |
| OT10 | OT10 签署自动化授权（抽屉） | 23:3515 | 1 | 部分 | `apps/admin/src/components/desktop/ops-marketing-workbench.tsx#L92` | 授权签署抽屉只读 |
| OT11 | OT11 新建产品（抽屉） | 23:3702 | 1 | 部分 | `apps/admin/src/components/desktop/catalog-products.tsx#L311`<br>`apps/admin/src/app/products/custom-attributes/new/custom-attribute.tsx` | 导入抽屉+自定义属性页，无新建产品抽屉 |
| OT12 | OT12 开启两步验证 | 23:3922 | 1 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx#L162` | 2FA 抽屉有步骤与6位格式校验，后端待接 |
| OG01 | OG1 通知中心（抽屉） | 25:2799 | 1 | 部分 | `apps/admin/src/app/settings/inbox.tsx`<br>`apps/admin/src/app/settings/changelog.tsx` | 站内通知列表嵌在设置页，非抽屉 |
| OG02 | OG2 全局搜索 ⌘K | 25:3011 | 1 | 未实现 | — | 无全局搜索 ⌘K |
| OG03 | OG3 帮助与支持（抽屉） | 25:3212 | 1 | 部分 | `apps/admin/src/app/settings/support-ticket.tsx` | 工单提交在设置页，无帮助抽屉 |
| OG04 | OG4 下拉菜单（用户 / 语言 / 更多操作） | 25:3401 | 1 | 部分 | `apps/admin/src/components/ui/dropdown-menu.tsx`<br>`apps/admin/src/components/language-switcher.tsx` | 仅语言下拉，无用户/更多操作菜单 |
| OG05 | OG5 提示消息 Toast | 25:3595 | 1 | 未实现 | — | 无 Toast 组件 |
| OG06 | OG6 空状态 · 加载 · 错误 | 25:3625 | 1 | 已实现 | `apps/admin/src/components/mobile/mobile-list-shell.tsx`<br>`apps/admin/src/components/desktop/sales-view-state.ts`<br>`apps/ops/src/components/ops-tristate.tsx` | 空/加载/错误三态广泛实现 |
| OG07 | OG7 离开未保存 / 登录过期 | 25:3700 | 1 | 部分 | `apps/admin/src/app/editor/editor-client.tsx#L703`<br>`apps/admin/src/app/settings/inbox.tsx` | 有未保存提示与 401 登录态，无离开/过期弹窗 |
| OG08 | OG8 手机 · 充值（底部弹层） | 25:3796 | 1 | 未实现 | — | 无手机底部充值弹层 |
| OG09 | OG9 手机 · 分享（底部弹层） | 25:3841 | 1 | 未实现 | — | 无手机分享底部弹层 |
| OG10 | OG10 手机 · 询盘更多操作 | 25:3890 | 1 | 未实现 | — | 无手机询盘更多操作 |
| OP01 | OP1 模板预览（全屏）· T03 工业机械 | 37:3401 | 1 | 部分 | `apps/admin/src/app/site/theme/theme-catalog.tsx` | 主题目录卡片，无全屏模板预览 |
| OP02 | OP2 使用模板确认 | 37:4644 | 1 | 未实现 | — | 无使用模板确认 |
| OP03 | OP3 导入 Figma 社区模板 | 37:5378 | 1 | 未实现 | — | 无 Figma 社区模板导入 |
| OX01 | OX1 步进式二次身份验证（Step-up 2FA 弹窗） | 52:7386 | 1 | 未实现 | — | 无 Step-up 2FA 弹窗 |
| OX02 | OX2 财务银行水单人工核销确认弹窗 | 52:7405 | 1 | 未实现 | — | 无水单核销确认 |
| OX03 | OX3 修改收款银行账户与 24h 防诈冷静期告警 | 52:7429 | 1 | 未实现 | — | 无收款账户修改与冷静期 |
| OX04 | OX4 买家端 · 在线报价单留言议价 / 申请修订弹窗 | 52:7453 | 1 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1850` | 买家报价页仅“申请修订”链接，无留言议价弹窗 |
| OX05 | OX5 实时客服 · 一键人工接管 / 转交同事弹窗 | 52:7477 | 1 | 部分 | `apps/admin/src/app/mobile/chat/mobile-chat-view.tsx` | 手机接管切换本地态，无转交同事 |
| OX06 | OX6 境内模型端点数据处理同意书签署弹窗 | 52:7501 | 1 | 未实现 | — | 无数据处理同意书签署 |
| OX07 | OX7 买家个人数据（PII）一键级联擦除输入确认 | 52:7525 | 1 | 未实现 | — | 无 PII 级联擦除确认 |
| OX08 | OX8 运营台 · 高危操作双人复核与临时只读解密申请 | 52:7549 | 1 | 部分 | `apps/ops/src/components/workbench/tenant-detail.tsx#L98` | JIT 临时只读申请弹窗+待批状态，纯前端 |
| OX09 | OX9 事实冲突并排裁决与原产地高风险证据核验弹窗 | 59:7478 | 1 | 未实现 | — | 无事实冲突并排裁决 |
| OX10 | OX10 长任务费用预估冻结与超 1.5 倍熔断询问弹窗 | 59:7502 | 1 | 未实现 | — | 无费用预估冻结/熔断询问 |
| OX11 | OX11 所有权转让（24h冷静期）、客服代入与站点举报弹窗 | 59:7526 | 1 | 未实现 | — | 无所有权转让/代入/举报 |
| OX12 | OX12 询盘重复会话合并确认与 3/7/14 天跟进草稿弹窗 | 62:7514 | 1 | 未实现 | — | 无会话合并与跟进草稿 |
| OX13 | OX13 钱包未用余额原路退款与单笔消耗账单争议申诉弹窗 | 62:7538 | 1 | 未实现 | — | 无原路退款/消耗争议 |
| OX14 | OX14 绑定域名第 1 步 · NS 域名商识别、TXT 验证与保护 MX 弹窗 | 62:7562 | 1 | 部分 | `apps/admin/src/app/site/domains/page.tsx` | 静态 CNAME/TXT/MX 指引，无识别与验证 |
| OX15 | OX15 Telegram 通知扫码绑定、AI 结果不满意反馈与注销租户弹窗 | 62:7586 | 1 | 未实现 | — | 无 Telegram 绑定/反馈/注销弹窗 |
| PR11 | PR #11 · 弹窗与状态验收 | 160:30116 | 1 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx`<br>`apps/admin/src/components/desktop/ops-wallet-workbench.tsx`<br>`apps/admin/src/components/desktop/ops-marketing-workbench.tsx` | 验收板；多数弹窗为只读预览抽屉 |
| OW09 | OW9 钱包 · 内测对公转账 等 | 160:30163, 161:38854 | 2 | 未实现 | — | 无对公转账提交 |
| OW10 | OW10 钱包 · 待到账核对 等 | 160:30193, 161:38877 | 2 | 未实现 | — | 无待到账核对 |
| FRZ09/misc | FRZ09 · 草稿确认回执（原型演示） 等 | 161:40343, 161:40365 | 2 | 未实现 | — | 无草稿确认/模板授权待审回执 |
| 站点交付 | 站点交付 · deploy · 正在核验 v19 的冒烟结果 等 | 237:50193, 237:50253, 237:50565 …(+4) | 7 | 未实现 | — | 无冒烟核验/自动退回/撤销分享 |
| 站点交付 ⟨· live ·⟩ | 站点交付 · live · v19 已通过冒烟检查 | 237:50227 | 1 | 部分 | `apps/admin/src/app/editor/editor-client.tsx#L964` | 发布成功结果面板 |
| 站点交付 ⟨· tls ·⟩ | 站点交付 · tls · 域名验证与证书 | 237:50527 | 1 | 部分 | `apps/admin/src/app/site/domains/page.tsx` | 静态证书/DNS 说明 |
| 站点交付 ⟨locsum⟩ | 站点交付 · locsum · 译文同步预览 | 237:50787 | 1 | 部分 | `apps/admin/src/app/editor/locale-coverage.tsx` | 译文覆盖查看 |
| 站点交付 ⟨copydns⟩ | 站点交付 · copydns · DNS 记录已展示 | 237:78889 | 1 | 部分 | `apps/admin/src/app/site/domains/page.tsx` | 展示 DNS 步骤，无复制回执 |
| FRZ09/OTAUTH | FRZ09 · OTAUTH · YouTube 连接能力检测 | 254:86121 | 1 | 未实现 | — | 无 YouTube 能力检测 |
| FRZ09/OTOK | FRZ09 · OTOK · YouTube 已连接，尚未授权自动发布 | 254:86274 | 1 | 未实现 | — | 无已连接未授权态 |
| FRZ09/OTERR | FRZ09 · OTERR · 未获得 YouTube 上传权限 | 254:86417 | 1 | 未实现 | — | 无上传权限缺失态 |
| FRZ09/OYREADY | FRZ09 · OYREADY · 两个渠道版本已起草，尚未发布 | 254:86556 | 1 | 未实现 | — | 无双渠道草稿就绪 |
| FRZ09/OTFACT | FRZ09 · OTFACT · DL-12 额定功率已由人工确认 | 254:86703 | 1 | 未实现 | — | 无事实人工确认回执 |
| FRZ09/OTDENY | FRZ09 · OTDENY · 该候选已拒绝 | 254:86846 | 1 | 未实现 | — | 无候选拒绝回执 |
| FRZ09/OXCHOSE | FRZ09 · OXCHOSE · LP-HB150W 已采用来源 B | 254:94076 | 1 | 未实现 | — | 无来源采用回执 |
| FRZ09/OXLATER | FRZ09 · OXLATER · 两个候选均保留待核 | 254:94219 | 1 | 未实现 | — | 无候选保留态 |
| FRZ09/OXCAP | FRZ09 · OXCAP · 是否同意新的消费上限？ | 254:94358 | 1 | 未实现 | — | 无新消费上限确认 |
| FRZ09/OXRES | FRZ09 · OXRES · 原任务已按新上限恢复 | 254:94513 | 1 | 未实现 | — | 无按新上限恢复 |
| FRZ09/OXSTOP | FRZ09 · OXSTOP · 任务已中止，未用冻结额已释放 | 254:94656 | 1 | 未实现 | — | 无中止释放冻结 |
| F03/C8 | F03 / C8 · bind / 绑定前 · 核验身份 等 | 312:139660, 312:139677, 312:139694 …(+7) | 10 | 未实现 | — | 绑定/解绑身份核验、CAA、占用、健康事件均无界面 |
| F03/C8 ⟨· txt /⟩ | F03 / C8 · txt / 所有权记录未匹配 | 312:139762 | 1 | 部分 | `apps/admin/src/app/site/domains/page.tsx` | 仅静态 TXT 说明；后端 site-engine C8 已有 |
| F06W/Wallet ⟨/home⟩ | F06W / Wallet dialogs / ZH/home · 钱包操作 | 1184:180983 | 1 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx` | 钱包概览响应式，非对话框式操作入口 |
| F06W/Wallet | F06W / Wallet dialogs / ZH/transfer · 提交内测转账凭证 等 | 1184:181027, 1184:181048, 1184:181074 …(+16) | 19 | 未实现 | — | 转账凭证/自动充值/超额授权/退款/争议等流程缺失 |
| F06W/Wallet ⟨/invoice ·⟩ | F06W / Wallet dialogs / ZH/invoice · 核对开票申请 | 1184:181346 | 1 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx#L206` | 开票抽屉只读 |
| F06W/Wallet ⟨/rates⟩ | F06W / Wallet dialogs / ZH/rates · 查看版本价目与费用分类 | 1184:181385 | 1 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx`<br>`apps/admin/src/components/desktop/ops-model.ts` | 用量分类与价格规则说明，无版本价目 |
| F06W/Wallet ⟨/budgetform⟩ | F06W / Wallet dialogs / ZH/budgetform · 设置自动化预算 | 1184:181405 | 1 | 部分 | `apps/admin/src/components/desktop/ops-wallet-workbench.tsx#L200` | 预算抽屉只读说明，无表单 |

## 08 买家站点模板库（开源）

帧计数：已实现 40 / 部分 45 / 未实现 13（分组/子组：9 / 19 / 2）

| Figma 编号 | 帧名（示例） | 节点ID | 帧数 | 状态 | 代码证据 | 缺口说明 |
|---|---|---|---|---|---|---|
| 开源基础页型 | 开源基础页型 · 来自 Figma Simple Design System（figma/sds，MIT 许可） | 28:3 | 1 | 部分 | `apps/renderer/src/extended-blocks.ts` | 无 SDS 页型模板，仅可用现有区块拼装 |
| 首页 | 首页 Home | 28:558 | 1 | 部分 | `apps/renderer/src/extended-blocks.ts`<br>`packages/sitespec/src/blocks/index.ts` | 无 SDS 页型模板 |
| SDS | SDS · 首页 Home · Desktop 等 | 28:559, 28:1069, 28:1608 …(+17) | 20 | 部分 | `apps/renderer/src/extended-blocks.ts#L764`<br>`apps/renderer/src/extended-blocks.ts#L471-L505`<br>`apps/renderer/src/extended-blocks.ts#L743` | Pricing/文章/订阅等区块存在，SDS 10 页型桌面/手机模板未落地 |
| 落地页 | 落地页 Landing | 28:1607 | 1 | 部分 | `apps/renderer/src/extended-blocks.ts` | 无 SDS 页型模板 |
| 商城 | 商城 Shop | 28:2709 | 1 | 部分 | `apps/renderer/src/extended-blocks.ts#L843-L975` | 仅 Purchase/Catalog 区块，无商城页型 |
| 产品详情 | 产品详情 Product | 28:4044 | 1 | 部分 | `apps/renderer/src/extended-blocks.ts#L128-L200` | 无 SDS 页型模板 |
| 关于 | 关于 About | 28:5315 | 1 | 部分 | `apps/renderer/src/extended-blocks.ts#L506` | 无 SDS 页型模板 |
| 联系 | 联系 Contact | 28:6318 | 1 | 部分 | `apps/renderer/src/extended-blocks.ts#L350` | 无 SDS 页型模板 |
| 文章 | 文章 Article | 28:6901 | 1 | 部分 | `apps/renderer/src/extended-blocks.ts#L471-L505` | 无 SDS 页型模板 |
| 作品集 | 作品集 Portfolio | 28:7311 | 1 | 部分 | `apps/renderer/src/extended-blocks.ts#L801` | 仅 CaseStudies 区块 |
| 价格 | 价格 Pricing | 28:7975 | 1 | 部分 | `apps/renderer/src/extended-blocks.ts#L764` | 仅 Pricing 区块 |
| 候补 | 候补 Waitlist | 28:9237 | 1 | 部分 | `apps/renderer/src/extended-blocks.ts#L743` | 仅 Subscribe 区块，无候补名单页 |
| T01 | T01 · 灯饰照明 Lighting · 浅色主题 · 基于 SDS Home / Product / Contact 等 | 31:9234, 31:9235 | 2 | 部分 | `apps/renderer/src/builtin-themes.ts#L8` | 仅灯饰主题，BUILTIN_SITE_TEMPLATES 无 T01 |
| T02 | T02 · 小家电 Home Appliances · 深色主题 · 基于 SDS Home / Product / Contact 等 | 31:9926, 31:9927 | 2 | 部分 | `apps/renderer/src/builtin-themes.ts#L125` | 仅家电主题，BUILTIN_SITE_TEMPLATES 无 T02 |
| T03 | T03 · 工业机械 Machinery · 深色主题 · 基于 SDS landing / Product / about 等 | 33:9234, 33:9235 | 2 | 已实现 | `apps/renderer/src/builtin-site-templates.ts`<br>`apps/renderer/src/builtin-themes.ts#L330` | — |
| T04 | T04 · 家具家居 Furniture · 浅色主题 · 基于 SDS home / Product / contact 等 | 33:10080, 33:10081 | 2 | 已实现 | `apps/renderer/src/builtin-site-templates.ts`<br>`apps/renderer/src/builtin-themes.ts#L339` | — |
| T05 | T05 · 纺织服装 Textiles · 浅色主题 · 基于 SDS landing / Product / contact 等 | 33:10772, 33:10773 | 2 | 已实现 | `apps/renderer/src/builtin-site-templates.ts`<br>`apps/renderer/src/builtin-themes.ts#L348` | — |
| T06 | T06 · 汽车配件 Auto Parts · 深色主题 · 基于 SDS home / Product / contact 等 | 34:10964, 34:10965 | 2 | 已实现 | `apps/renderer/src/builtin-site-templates.ts`<br>`apps/renderer/src/builtin-themes.ts#L357` | — |
| T07 | T07 · 包装材料 Packaging · 浅色主题 · 基于 SDS landing / Product / contact 等 | 34:11656, 34:11657 | 2 | 已实现 | `apps/renderer/src/builtin-site-templates.ts`<br>`apps/renderer/src/builtin-themes.ts#L366` | — |
| T08 | T08 · 消费电子 Electronics · 深色主题 · 基于 SDS home / Product / about 等 | 34:12374, 34:12375 | 2 | 已实现 | `apps/renderer/src/builtin-site-templates.ts`<br>`apps/renderer/src/builtin-themes.ts#L375` | — |
| T09 | T09 · 建材五金 Building Materials · 浅色主题 · 基于 SDS home / Product / about 等 | 35:12698, 35:12699 | 2 | 已实现 | `apps/renderer/src/builtin-site-templates.ts`<br>`apps/renderer/src/builtin-themes.ts#L384` | — |
| T10 | T10 · 美妆个护 Beauty & Personal Care · 深色主题 · 基于 SDS landing / Product / contact 等 | 35:13518, 35:13519 | 2 | 已实现 | `apps/renderer/src/builtin-site-templates.ts`<br>`apps/renderer/src/builtin-themes.ts#L393` | — |
| MOBILE ⟨行业模板目录⟩ | MOBILE / 00 · 行业模板目录 · 390 | 165:60290 | 1 | 部分 | `apps/admin/src/app/site/theme/theme-catalog.tsx`<br>`apps/admin/src/app/onboarding/industry-directory.tsx` | 后台为主题目录，非 390 模板目录 |
| MOBILE ⟨询价预览回执⟩ | MOBILE / X · 询价预览回执（不发送） | 165:73525 | 1 | 部分 | `apps/renderer/src/buyer-inquiry-flow.ts` | 三步询盘有预览，但无“不发送”预览回执 |
| MOBILE ⟨T01 ·⟩ | MOBILE / T01 · ACME LIGHTING · Home · 390 等 | 165:75922, 165:75969, 165:76061 | 3 | 部分 | `apps/renderer/src/builtin-themes.ts#L8` | T01 无内置模板 |
| MOBILE ⟨T02 ·⟩ | MOBILE / T02 · HOMEWISE · Home · 390 等 | 165:77943, 165:77990, 165:78082 | 3 | 部分 | `apps/renderer/src/builtin-themes.ts#L125` | T02 无内置模板 |
| MOBILE | MOBILE / T03 · FORGELINE · Home · 390 等 | 165:78134, 165:78181, 165:78273 …(+21) | 24 | 已实现 | `apps/renderer/src/builtin-site-templates.ts`<br>`apps/renderer/src/round2-blocks-render.ts#L755`<br>`apps/renderer/src/buyer-site-themes.ts` | — |
| Industry | Industry / Mobile section nav 等 | 165:73513, 165:73523 | 2 | 部分 | `apps/renderer/src/round2-blocks-render.ts#L755`<br>`apps/renderer/src/buyer-pages-templates.ts#L1253` | 手机分节导航/眉题无专用实现 |
| Industry ⟨Product illustration⟩ | Industry / Product illustration · T01 · 12W LED Downlight DL-12 等 | 165:96747, 165:96773, 165:96801 …(+7) | 10 | 未实现 | — | 10 张行业产品插画未入库 |
| 模板来源 | 模板来源 / 开源基础与审核入口 等 | 1933:183422, 1933:183446, 1933:183467 | 3 | 未实现 | `packages/oss-governance/src/license-policy.ts` | 仅后端许可策略，无来源审核/不可导入界面 |

## 09 报价与买家支付闭环

帧计数：已实现 56 / 部分 369 / 未实现 11（分组/子组：18 / 29 / 4）

| Figma 编号 | 帧名（示例） | 节点ID | 帧数 | 状态 | 代码证据 | 缺口说明 |
|---|---|---|---|---|---|---|
| P01 | P01 买家端 · 在线报价单与形式发票（PI 签名链接） | 45:3 | 1 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1798`<br>`apps/renderer/src/buyer-site-pages.ts#L245` | /quote/{token} 需 buyerPages.quotes，发布链路未接入；修订仅链接 |
| P02 | P02 买家端 · 里程碑收款结账页（托管跳付 & 银行水单上传） | 45:119 | 1 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1868`<br>`apps/renderer/src/buyer-site-pages.ts#L262` | 结账模板存在但未接入真实报价/托管跳付 |
| P03 | P03 买家端 · 收款账户防诈骗扫码核验页 | 45:191 | 1 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1932`<br>`apps/renderer/src/buyer-site-pages.ts#L278` | 核验页模板存在但未接入 |
| P04 | P04 买家端 · 支付结果与收据页（成功 / 水单待核销 / 失败或过期三态） | 45:229 | 1 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1980-L2052` | 三态齐全但发布链路未接入 |
| P05 | P05 手机买家端 · 移动收银台与水单拍照上传 | 45:284 | 1 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1868`<br>`apps/renderer/src/buyer-site-themes.ts` | 响应式结账有，无拍照上传水单交互 |
| P06 | P06 买家端 · 外部白名单付款链接跳付 & 已退款/争议中状态页 | 61:55 | 1 | 未实现 | — | 无外部白名单链接跳付与已退款/争议中状态 |
| BX ⟨/ basket⟩ | BX / M / basket / Your inquiry basket 等 | 237:31069, 237:79136 | 2 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1316` | 询盘车模板有，复核/回执分态缺 |
| BX ⟨/ invalid⟩ | BX / M / invalid / Check your email address 等 | 237:31123, 237:79572 | 2 | 已实现 | `apps/renderer/src/buyer-inquiry-flow.ts#L185` | — |
| BX ⟨/ review /⟩ | BX / M / review / Review your inquiry 等 | 237:31154, 237:79603 | 2 | 已实现 | `apps/renderer/src/buyer-inquiry-flow.ts` | — |
| BX ⟨/ saving⟩ | BX / M / saving / Submitting your inquiry 等 | 237:31196, 237:79645 | 2 | 已实现 | `apps/renderer/src/buyer-inquiry-flow.ts` | — |
| BX ⟨/ savefailed⟩ | BX / M / savefailed / Inquiry not submitted 等 | 237:31220, 237:79669 | 2 | 已实现 | `apps/renderer/src/buyer-inquiry-flow.ts` | — |
| BX ⟨/ sent /⟩ | BX / M / sent / Inquiry received 等 | 237:31251, 237:79824 | 2 | 已实现 | `apps/renderer/src/buyer-inquiry-flow.ts` | — |
| BX ⟨/ mail⟩ | BX / M / mail / Your inquiry receipt 等 | 237:31286, 237:79859 | 2 | 已实现 | `packages/transactional-docs/src/buyer-receipts.ts` | — |
| BX | BX / M / quote / Review your quotation 等 | 237:65866, 237:65913, 237:65960 …(+113) | 116 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1798-L2052`<br>`apps/renderer/src/round2-blocks-render.ts#L252` | 旧报价链路同 ac_；退款/争议/尾款/发货/链接失效态缺失；目录筛选部分 |
| BX ⟨/ none⟩ | BX / M / none / No products found 等 | 237:75881, 237:75905 | 2 | 已实现 | `apps/renderer/src/round2-blocks-render.ts#L252` | — |
| BX ⟨/ product /⟩ | BX / M / product / Industrial UFO high bay 等 | 237:75929, 237:75972 | 2 | 已实现 | `apps/renderer/src/compiler.ts`<br>`apps/renderer/src/extended-blocks.ts#L128` | — |
| BX ⟨/ lang /⟩ | BX / M / lang / Choose your language 等 | 237:76015, 237:76043 | 2 | 已实现 | `apps/renderer/src/buyer-pages-templates.ts#L1223` | — |
| BX ⟨/ zh⟩ | BX / M / zhcn / 工业 UFO 高棚灯 等 | 237:76071, 237:76102, 237:76133 …(+9) | 12 | 已实现 | `apps/renderer/src/buyer-inquiry-flow.ts`<br>`apps/renderer/src/buyer-pages-templates.ts#L1137` | 简繁买家页与询价表单已合入(#1007) |
| BX ⟨/ form /⟩ | BX / M / form / Request a quote 等 | 237:76195, 237:76234 | 2 | 已实现 | `apps/renderer/src/buyer-inquiry-flow.ts` | — |
| BX ⟨/ direct⟩ | BX / M / directreview / Review your request 等 | 237:76273, 237:76304, 237:76335 …(+1) | 4 | 已实现 | `apps/renderer/src/buyer-inquiry-flow.ts` | — |
| BX ⟨/ two⟩ | BX / M / two / Two items selected 等 | 237:79190, 237:79221 | 2 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1316` | 多品询盘车无“两件已选”复核/回执分态 |
| BX ⟨/ attach⟩ | BX / M / attach / Attach a drawing 等 | 237:79356, 237:79388 | 2 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1374` | 附件仅展示，无真实上传 |
| BX ⟨/ reject⟩ | BX / M / rejectfile / File not added 等 | 237:79420, 237:79448, 254:57743 …(+3) | 6 | 未实现 | — | 无文件类型/大小拒收态 |
| BX ⟨/ scan⟩ | BX / M / scan / Checking attachment 等 | 237:79476, 237:79500 | 2 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L66` | 仅 scanning 徽标 |
| BX ⟨/ infected⟩ | BX / M / infected / Attachment blocked 等 | 237:79524, 237:79548 | 2 | 未实现 | — | 无感染拦截态 |
| BX ⟨/ chat⟩ | BX / M / chat / Product assistant 等 | 237:79886, 237:79922, 237:128913 …(+3) | 6 | 已实现 | `apps/renderer/src/buyer-chat-widget.ts` | — |
| BX ⟨/ agent⟩ | BX / M / agent / Connecting to a person 等 | 237:79958, 237:79986 | 2 | 已实现 | `apps/renderer/src/buyer-chat-widget.ts#L270` | — |
| BX ⟨/ human⟩ | BX / M / human / You’re speaking with sales 等 | 237:80014, 237:80042 | 2 | 部分 | `apps/renderer/src/buyer-chat-widget.ts#L270` | 仅转人工提示，无买家侧实时人工会话 |
| BX ⟨/ off⟩ | BX / M / offline / Leave a message 等 | 237:80070, 237:80098, 254:57839 …(+3) | 6 | 已实现 | `apps/renderer/src/buyer-chat-widget.ts#L2` | — |
| BX ⟨/ privacy⟩ | BX / M / privacy / Privacy & choices 等 | 237:80126, 237:80166 | 2 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1701` | 隐私中心未接入发布链路 |
| BX ⟨/ cook⟩ | BX / M / cookie / Your cookie choices 等 | 237:80206, 237:80238, 237:80270 …(+5) | 8 | 部分 | `apps/renderer/src/compiler.ts#L1444`<br>`apps/renderer/src/compiler.ts#L1566` | 横幅接受/拒绝有，无可选追踪偏好面板与状态页 |
| BX ⟨/ dsar⟩ | BX / M / dsar / Send a data request 等 | 237:80366, 237:80394, 237:80422 …(+7) | 10 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1738` | 有类型选择表单，无已记录回执与分类型页 |
| BX ⟨/ report⟩ | BX / M / report / Report this site 等 | 237:81993, 237:82017, 237:82041 …(+1) | 4 | 部分 | `apps/renderer/src/buyer-site-pages.ts#L418` | 仅举报链接，无举报表单与回执 |
| BX ⟨/ quantity⟩ | BX / M / quantity / Edit quantities 等 | 237:82081, 237:82112 | 2 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1361` | 可改数量，无数量复核与回执态 |
| BX ⟨/ qty⟩ | BX / M / qtyreview / Review updated quantity 等 | 237:82143, 237:82174, 237:82205 …(+1) | 4 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1361` | 无数量复核与回执态 |
| BX ⟨/ storeinfo⟩ | BX / M / storeinfo / Supplier information 等 | 237:120217, 237:120261 | 2 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1509` | 无供应商信息页 |
| BX ⟨/ factory⟩ | BX / M / factory / Factory & quality 等 | 237:120305, 237:120337 | 2 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1509` | 模板未接入发布 |
| BX ⟨/ certificate⟩ | BX / M / certificate / Certification record 等 | 237:120369, 237:120397 | 2 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1509` | 模板未接入发布 |
| BX ⟨/ oem⟩ | BX / M / oem / Customise your project 等 | 237:120425, 237:120456, 237:120487 …(+3) | 6 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1573` | 无 OEM 提交/复核/回执 |
| BX ⟨/ resources⟩ | BX / M / resources / Technical resources 等 | 237:120589, 237:120621 | 2 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1636` | 模板未接入发布 |
| BX ⟨/ specpdf⟩ | BX / M / specpdf / LP-HB150W · specification 等 | 237:120653, 237:120684 | 2 | 未实现 | — | 无规格书 PDF |
| BX ⟨/ faq⟩ | BX / M / faq / Technical FAQ 等 | 237:120715, 237:120743 | 2 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1636` | 模板未接入发布 |
| BX ⟨/ whatsapp⟩ | BX / M / whatsapp / Continue to WhatsApp? 等 | 237:120849, 237:120873 | 2 | 部分 | `apps/renderer/src/extended-blocks.ts#L373` | 直跳 wa.me，无离站确认 |
| BX ⟨/ sub⟩ | BX / M / subscribe / Catalogue updates 等 | 237:120897, 237:120925, 237:121129 …(+3) | 6 | 部分 | `apps/renderer/src/round2-blocks-render.ts#L370` | 有订阅表单，无双重确认待定/成功页 |
| BX ⟨/ unavailable⟩ | BX / M / unavailable / Unavailable page examples 等 | 237:121225, 237:121257 | 2 | 已实现 | `apps/renderer/src/buyer-pages-templates.ts#L1760` | — |
| BX ⟨/ notfound⟩ | BX / M / notfound / Page not found 等 | 237:121289, 237:121313 | 2 | 已实现 | `apps/renderer/src/buyer-pages-templates.ts#L1760` | — |
| BX ⟨/ suspended⟩ | BX / M / suspended / Website unavailable 等 | 237:121337, 237:121357 | 2 | 已实现 | `apps/renderer/src/buyer-pages-templates.ts#L1760` | — |
| BX ⟨/ legal⟩ | BX / M / legal / Site policies 等 | 237:121377, 237:121408 | 2 | 部分 | `apps/renderer/src/extended-blocks.ts#L641` | 仅 LegalDocument 区块，无站点政策汇总页 |
| BX ⟨/ ac_⟩ | BX / M / ac_quote / Review your quotation 等 | 237:121693, 237:121740, 237:121787 …(+105) | 108 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1798-L2052`<br>`apps/renderer/src/buyer-site-pages.ts#L245-L300` | 仅报价/结账/核验/结果；缺接受确认、修订表单、撤销/过期、退款、争议、尾款、发货、资料下载 |
| BX ⟨BX PDF⟩ | BX PDF / quote_en / A4 等 | 237:130544, 237:130577, 237:130610 …(+21) | 24 | 部分 | `packages/transactional-docs/src/proforma.ts` | 仅报价/PI 中英打印版，无收据/退款 A4、无繁体 |
| BX ⟨/ src_⟩ | BX / M / src_basket / Your inquiry basket 等 | 254:58175, 254:58229, 254:58283 …(+47) | 50 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1316-L1440`<br>`apps/renderer/src/buyer-inquiry-flow.ts` | 来源链路无删除撤销、附件拒收/感染、数量复核回执 |

## 插画素材 Illustrations

帧计数：已实现 0 / 部分 0 / 未实现 36（分组/子组：0 / 0 / 11）

| Figma 编号 | 帧名（示例） | 节点ID | 帧数 | 状态 | 代码证据 | 缺口说明 |
|---|---|---|---|---|---|---|
| L | L-desklamp 等 | 94:255, 94:256, 94:257 …(+3) | 6 | 未实现 | — | 插画素材未入库 |
| T01 | T01-card 等 | 94:261, 94:262, 94:263 | 3 | 未实现 | — | 插画素材未入库 |
| T02 | T02-card 等 | 94:264, 94:265, 94:266 | 3 | 未实现 | — | 插画素材未入库 |
| T03 | T03-card 等 | 94:267, 94:268, 94:269 | 3 | 未实现 | — | 插画素材未入库 |
| T04 | T04-card 等 | 94:270, 94:271, 94:272 | 3 | 未实现 | — | 插画素材未入库 |
| T05 | T05-card 等 | 94:273, 94:274, 94:275 | 3 | 未实现 | — | 插画素材未入库 |
| T06 | T06-card 等 | 94:276, 94:277, 94:278 | 3 | 未实现 | — | 插画素材未入库 |
| T07 | T07-card 等 | 94:279, 94:280, 94:281 | 3 | 未实现 | — | 插画素材未入库 |
| T08 | T08-card 等 | 94:282, 94:283, 94:284 | 3 | 未实现 | — | 插画素材未入库 |
| T09 | T09-card 等 | 94:285, 94:286, 94:287 | 3 | 未实现 | — | 插画素材未入库 |
| T10 | T10-card 等 | 94:288, 94:289, 94:290 | 3 | 未实现 | — | 插画素材未入库 |

## 网站组件库 Site Blocks

帧计数：已实现 42 / 部分 1 / 未实现 1（分组/子组：3 / 1 / 1）

| Figma 编号 | 帧名（示例） | 节点ID | 帧数 | 状态 | 代码证据 | 缺口说明 |
|---|---|---|---|---|---|---|
| Site | Site/Header 等 | 97:300, 97:359, 100:356 …(+37) | 40 | 已实现 | `apps/renderer/src/extended-blocks.ts#L1117-L1169`<br>`apps/renderer/src/builtin-site-templates.ts#L54-L115`<br>`apps/renderer/src/round2-blocks-render.ts` | Chat 已映射 ChatLauncher(#1073) |
| Site ⟨Trade Details⟩ | Site/Trade Details | 145:1929 | 1 | 未实现 | — | 无贸易条款明细区块 |
| 组件库总览 | 组件库总览 Block Map | 115:17588 | 1 | 已实现 | `apps/renderer/src/builtin-site-templates.ts#L54-L115` | — |
| BQ01 | BQ01 · Buyer quote view · Desktop | 147:1808 | 1 | 部分 | `apps/renderer/src/buyer-pages-templates.ts#L1798` | 报价视图模板未接入发布 |
| RTL | RTL01 · Product page · Arabic (dir=rtl) · Desktop | 147:1895 | 1 | 已实现 | `packages/core/src/locale.ts#L19`<br>`apps/renderer/src/compiler.ts#L1956`<br>`apps/renderer/src/buyer-site-themes.ts` | — |

## 10 模板网站 · 组件拼装

帧计数：已实现 73 / 部分 107 / 未实现 11（分组/子组：9 / 5 / 2）

| Figma 编号 | 帧名（示例） | 节点ID | 帧数 | 状态 | 代码证据 | 缺口说明 |
|---|---|---|---|---|---|---|
| T01 | T01 灯饰照明 Lighting · 主题 Studio · 8 页 · 全部由组件库区块拼装 等 | 112:255, 112:256, 112:581 …(+12) | 15 | 部分 | `apps/renderer/src/builtin-themes.ts#L8`<br>`apps/renderer/src/demo-site.ts` | 无 T01 内置 8 页模板，仅灯饰主题与演示站 |
| T02 | T02 小家电 Home Appliances · 主题 Fresh · 8 页 · 全部由组件库区块拼装 等 | 113:254, 113:255, 113:516 …(+6) | 9 | 部分 | `apps/renderer/src/builtin-themes.ts#L125` | 无 T02 内置 8 页模板，仅家电主题 |
| T02 ⟨Report demo⟩ | T02 / BRIGHTWAY / AF-55 / EN / Report demo / start 等 | 2234:644, 2234:732, 2234:820 | 3 | 部分 | `apps/renderer/src/buyer-site-pages.ts#L418` | 仅举报链接 |
| T02 ⟨terms preview⟩ | T02 / AF-55 / Desktop terms preview | 2247:16880 | 1 | 未实现 | — | 无条款预览页 |
| T03 | T03 工业机械 Machinery · 主题 Midnight · 8 页 · 全部由组件库区块拼装 等 | 113:1917, 113:1918, 113:2140 …(+6) | 9 | 已实现 | `apps/renderer/src/builtin-site-templates.ts` | — |
| T04 | T04 家具家居 Furniture · 主题 Warm · 8 页 · 全部由组件库区块拼装 等 | 113:3681, 113:3682, 113:3996 …(+6) | 9 | 已实现 | `apps/renderer/src/builtin-site-templates.ts` | — |
| T05 | T05 纺织服装 Textiles · 主题 Ruby · 8 页 · 全部由组件库区块拼装 等 | 114:5321, 114:5322, 114:5614 …(+6) | 9 | 已实现 | `apps/renderer/src/builtin-site-templates.ts` | — |
| T06 | T06 汽车配件 Auto Parts · 主题 Studio · 8 页 · 全部由组件库区块拼装 等 | 114:7003, 114:7004, 114:7208 …(+6) | 9 | 已实现 | `apps/renderer/src/builtin-site-templates.ts` | — |
| T07 | T07 包装材料 Packaging · 主题 Forest · 8 页 · 全部由组件库区块拼装 等 | 114:8593, 114:8594, 114:8874 …(+6) | 9 | 已实现 | `apps/renderer/src/builtin-site-templates.ts` | — |
| T08 | T08 消费电子 Electronics · 主题 Midnight · 8 页 · 全部由组件库区块拼装 等 | 115:254, 115:255, 115:541 …(+6) | 9 | 已实现 | `apps/renderer/src/builtin-site-templates.ts` | — |
| T09 | T09 建材五金 Building Materials · 主题 Warm · 8 页 · 全部由组件库区块拼装 等 | 115:2117, 115:2118, 115:2362 …(+6) | 9 | 已实现 | `apps/renderer/src/builtin-site-templates.ts` | — |
| T10 | T10 美妆个护 Beauty & Personal Care · 主题 Ruby · 8 页 · 全部由组件库区块拼装 等 | 115:3749, 115:3750, 115:4061 …(+6) | 9 | 已实现 | `apps/renderer/src/builtin-site-templates.ts` | — |
| 页面结构图 | 页面结构图 Page Structure | 115:18694 | 1 | 已实现 | `apps/renderer/src/builtin-site-templates.ts#L11-L24` | — |
| BD | BD/T04/find \| OAKLINE FURNITURE · OD-180 等 | 415:192257, 415:192282, 415:192334 …(+57) | 60 | 部分 | `apps/renderer/src/round2-blocks-render.ts#L252`<br>`apps/renderer/src/buyer-inquiry-flow.ts` | 查找/无结果/出错/复核/重试/回执有，但型号上下文未带入询盘 |
| BL | BL/T04/privacy \| OAKLINE FURNITURE · OD-180 等 | 524:198302, 524:198354, 524:198488 …(+17) | 20 | 部分 | `apps/renderer/src/compiler.ts#L1566`<br>`apps/renderer/src/buyer-pages-templates.ts#L1701` | 隐私中心未接入发布；关闭可选追踪无状态页 |
| BL ⟨/imprint⟩ | BL/T04/imprint \| OAKLINE FURNITURE · OD-180 等 | 524:198406, 524:198592, 524:198778 …(+7) | 10 | 未实现 | — | 无 Imprint 法定信息页 |

## 11 可视化编辑器 · 拖拽与 AI 修改

帧计数：已实现 20 / 部分 109 / 未实现 0（分组/子组：6 / 6 / 0）

| Figma 编号 | 帧名（示例） | 节点ID | 帧数 | 状态 | 代码证据 | 缺口说明 |
|---|---|---|---|---|---|---|
| E01 | E1 桌面 · 选中区块：换样式、改文字图片 | 116:255 | 1 | 已实现 | `apps/admin/src/app/editor/editor-client.tsx`<br>`apps/admin/src/editor/variant-picker.tsx`<br>`apps/admin/src/editor/fields.tsx` | — |
| E02 | E2 桌面 · AI 一句话修改：先预览差异，再应用 | 116:672 | 1 | 已实现 | `apps/admin/src/app/editor/ai-panel.tsx` | — |
| E03 | E3 桌面 · 区块库：搜索、按类挑选、拖到页面里 | 116:1031 | 1 | 部分 | `apps/admin/src/editor/puck-config.ts#L276`<br>`apps/admin/src/app/editor/editor-client.tsx#L912` | 有分类与拖拽，无区块搜索；仅 coreRegistry 区块 |
| M01 | M1 手机 · 简易模式：区块列表 | 117:254 | 1 | 已实现 | `apps/admin/src/app/editor/simple-mode.tsx` | — |
| M02 | M2 手机 · 编辑区块：换样式、改文字、换图 | 117:527 | 1 | 已实现 | `apps/admin/src/app/editor/simple-mode.tsx`<br>`apps/admin/src/editor/factual-photo-guard.ts` | — |
| M03 | M3 手机 · 一句话让 AI 改：确认后再生效 | 117:648 | 1 | 已实现 | `apps/admin/src/app/editor/ai-panel.tsx`<br>`apps/admin/src/app/editor/editor-client.tsx#L867` | — |
| 站点交付 | 站点交付 · mobSaved · 草稿已保存 等 | 237:52170, 237:52204, 237:52226 …(+12) | 15 | 已实现 | `apps/admin/src/app/editor/simple-mode.tsx`<br>`apps/admin/src/app/editor/edit-conflict-card.tsx`<br>`apps/admin/src/app/editor/editor-client.tsx#L379-L383` | — |
| 站点交付 ⟨· form⟩ | 站点交付 · formBase · 询价表单字段设计器 等 | 237:129338, 237:129414, 237:129498 …(+8) | 11 | 部分 | `apps/admin/src/app/editor/form-inventory.tsx`<br>`packages/sitespec/src/blocks/index.ts#L178-L190` | 仅只读字段清单+extraFields，无字段必填/三语设计器与保存/校验态 |
| F03/C3 | F03/C3-12 • 收件编号提示 / en / 公司隐藏 等 | 312:117757, 312:117791, 312:117807 …(+60) | 63 | 部分 | `apps/admin/src/app/editor/form-inventory.tsx`<br>`packages/sitespec/src/blocks/index.ts#L178` | 公司字段隐藏/选填/必填切换、写入超时、收件编号提示均无 |
| C03 | C3/06-07 · M2 未保存首屏标题 等 | 1361:4045, 1361:4108, 1361:4167 …(+15) | 18 | 部分 | `apps/admin/src/editor/autosave.ts`<br>`apps/admin/src/app/editor/lifecycle-panel.tsx`<br>`apps/admin/src/app/editor/edit-conflict-card.tsx` | 保存/冲突/锁有；离线保值、保留副本、重开在线稿缺 |
| C03 ⟨AI 批次⟩ | C3 / 同一页头与 AI 批次 / 预览手动修改 等 | 2085:131624, 2085:131658, 2085:131693 …(+1) | 4 | 部分 | `apps/admin/src/app/editor/ai-panel.tsx`<br>`apps/admin/src/editor/ai-edit.ts` | AI 撤销栈独立，无“只撤 AI/只撤手改”分离视图 |
| DSN | DSN-AUTO · EN · 数量字段 · 选填 等 | 2309:3908, 2309:3986, 2309:4017 …(+9) | 12 | 部分 | `packages/sitespec/src/blocks/index.ts#L178-L190`<br>`apps/renderer/src/compiler.ts#L649` | 数量可作为附加字段，后台无必填切换与 390 买家预览 |

## 12 交互状态与动效 Interactions & Motion

帧计数：已实现 79 / 部分 3 / 未实现 1（分组/子组：10 / 3 / 1）

| Figma 编号 | 帧名（示例） | 节点ID | 帧数 | 状态 | 代码证据 | 缺口说明 |
|---|---|---|---|---|---|---|
| UI | UI/Button 等 | 127:299, 127:350, 127:387 …(+6) | 9 | 已实现 | `apps/renderer/src/extended-blocks.ts#L424-L470`<br>`apps/renderer/src/round2-blocks-render.ts#L733`<br>`apps/renderer/src/motion-layer.ts#L301` | — |
| UI ⟨UI 补充⟩ | UI 补充 · 表单与选购（12/12） | 2293:566 | 1 | 部分 | `apps/renderer/src/round2-blocks-render.ts`<br>`apps/renderer/src/extended-blocks.ts` | 表单与选购补充态未全覆盖 |
| 动效规范 | 动效规范 Motion Spec | 128:262 | 1 | 已实现 | `apps/renderer/src/motion-layer.ts#L17-L140` | — |
| 动效演示 | 动效演示 Playground | 128:492 | 1 | 未实现 | — | 无动效演示 Playground |
| Site | Site/Motion Preset | 148:541 | 1 | 已实现 | `apps/renderer/src/motion-layer.ts#L7-L186` | — |
| FRZ09/misc | FRZ09 / 01 Fade Up / PLAY 等 | 165:75208, 165:75226, 165:75250 …(+52) | 55 | 已实现 | `apps/renderer/src/motion-layer.ts#L17-L140`<br>`apps/renderer/src/motion-layer.ts#L231-L387` | 8 预设+跑马灯暂停齐全 |
| FRZ09/M | FRZ09 · Motion Library / 动效目录 | 165:75828 | 1 | 已实现 | `apps/renderer/src/motion-layer.ts#L17` | — |
| F12/系统减少动效与键盘 | F12 • Motion handoff / 系统减少动效与键盘 | 237:130517 | 1 | 已实现 | `apps/renderer/src/motion-layer.ts#L231-L345` | — |
| F12/ReceiptBoundary | F12 / ReceiptBoundary | 1925:153930 | 1 | 部分 | `apps/admin/src/components/ui/sheet.tsx`<br>`apps/admin/src/app/globals.css` | 后台保存回执仅 motion-safe 处理，无专门回执边界组件 |
| F12/常规与减少动效对照 | F12 · 保存回执 / 常规与减少动效对照 | 1925:153931 | 1 | 部分 | `apps/admin/src/app/globals.css` | 无保存回执常规/减少动效对照实现 |
| F12/静态浏览 | F12 · 买家轮播 / 静态浏览 等 | 2119:719, 2279:154423 | 2 | 已实现 | `apps/renderer/src/motion-layer.ts#L231-L345` | — |
| F12/播放 | F12 · 轮播播放控制 / 播放 1 等 | 2134:103602, 2134:103622, 2134:103630 | 3 | 已实现 | `apps/renderer/src/motion-layer.ts#L301-L340` | 轮播暂停已合入(#1080) |
| F12/暂停 | F12 · 轮播播放控制 / 暂停 1 等 | 2134:103638, 2134:103646, 2134:103654 | 3 | 已实现 | `apps/renderer/src/motion-layer.ts#L301-L340`<br>`apps/renderer/src/motion-layer.ts#L203` | — |
| F12/悬停暂留 | F12 · 轮播播放控制 / 悬停暂留 1 等 | 2161:801, 2161:830, 2161:859 | 3 | 已实现 | `apps/renderer/src/motion-layer.ts#L337-L339` | — |

## 13 SEO 工作台 · Search & AI Visibility

帧计数：已实现 7 / 部分 64 / 未实现 30（分组/子组：1 / 10 / 5）

| Figma 编号 | 帧名（示例） | 节点ID | 帧数 | 状态 | 代码证据 | 缺口说明 |
|---|---|---|---|---|---|---|
| S01 | S01 SEO 概览 · Overview | 139:10227 | 1 | 部分 | `apps/admin/src/app/seo/seo-workbench.tsx`<br>`apps/admin/src/app/seo/messages/zh-CN.json` | 收录/点击/排名指标“本期未接入” |
| S02 | S02 逐页标题与描述 · Page SEO Editor 等 | 139:10465, 1279:110316, 1279:110345 …(+22) | 25 | 部分 | `apps/admin/src/app/seo/seo-workbench.tsx` | 仅本地草稿态未持久化；缺 led/ufo 产品页槽位 |
| S03 | S03 跳转、站点地图与结构化数据 · Redirects & Schema | 139:10703 | 1 | 部分 | `apps/admin/src/app/seo/seo-workbench.tsx` | 跳转规则仅本地预览不保存；结构化规则只读表 |
| S03 ⟨产品结构化检查⟩ | S03 · 产品结构化检查 / d/product/issue 等 | 524:197076, 524:197120, 524:197162 …(+6) | 9 | 未实现 | — | 无产品结构化数据检查流 |
| S04 | S04 AI 搜索可见性与页面体检 · AI Visibility & Health | 139:10941 | 1 | 部分 | `apps/admin/src/app/seo/seo-workbench.tsx` | AI 可见性/体检全部“待接入”占位 |
| MS01 | MS01 手机 · SEO 概览 | 141:1499 | 1 | 部分 | `apps/admin/src/app/seo/seo-workbench.tsx#L368` | 手机仅摘要卡与跳转入口 |
| 站点交付 | 站点交付 · seoVerify · 站长工具与站点地图 等 | 237:53249, 237:53287, 237:53313 …(+4) | 7 | 已实现 | `apps/admin/src/app/seo/seo-workbench.tsx#L145-L275` | 站长验证/跳转/审核均为示例态，未持久化 |
| F11/C9 | F11 / C9 · similar / 再写两处相似文案 等 | 312:200834, 312:200851, 312:200868 …(+6) | 9 | 未实现 | — | 无相似文案改写、图片说明确认、恢复、主动推送 |
| SEO | SEO · 问题详情 / d/issues/body 等 | 524:201586, 524:201628, 524:201670 …(+20) | 23 | 部分 | `apps/admin/src/app/seo/seo-workbench.tsx#L333` | 概览仅 4 条问题入口，无问题详情/hreflang/保存态 |
| F11/R-01 | F11 · 301 / R-01 / edit 等 | 524:212134, 524:212167, 524:212196 | 3 | 部分 | `apps/admin/src/app/seo/seo-workbench.tsx#L42` | 编辑/错误/添加态有，仅本地不保存 |
| F11/R-02 | F11 · 301 / R-02 / edit 等 | 524:212225, 524:212258, 524:212287 | 3 | 部分 | `apps/admin/src/app/seo/seo-workbench.tsx#L42` | 同上，仅本地 |
| F11/R-03 | F11 · 301 / R-03 / edit 等 | 524:212316, 524:212349, 524:212378 | 3 | 部分 | `apps/admin/src/app/seo/seo-workbench.tsx#L42` | 同上，仅本地 |
| F11/R-04 | F11 · 301 / R-04 / edit 等 | 524:212407, 524:212440, 524:212469 | 3 | 部分 | `apps/admin/src/app/seo/seo-workbench.tsx#L42` | 同上，仅本地 |
| F11/D | F11 alt sources / D / home 等 | 1933:174345, 1933:174392, 1933:174439 …(+3) | 6 | 未实现 | — | 无图片替代文字来源定位 |
| F11/M | F11 alt sources / M / home 等 | 1933:174572, 1933:174619, 1933:174666 …(+2) | 5 | 未实现 | — | 无图片替代文字来源定位（手机） |
| F11/Alt | F11/Alt source row | 2304:2977 | 1 | 未实现 | — | 无替代文字来源行组件 |

## 14 前端开发交接 · 入口与验收

帧计数：已实现 0 / 部分 16 / 未实现 6（分组/子组：0 / 5 / 6）

| Figma 编号 | 帧名（示例） | 节点ID | 帧数 | 状态 | 代码证据 | 缺口说明 |
|---|---|---|---|---|---|---|
| 整套设计 | 整套设计 · 前端交接入口 | 237:120126 | 1 | 未实现 | — | 交接入口页，非产品界面 |
| F04/已收到询盘 | F04 · 商户 1440 / 已收到询盘 · 邮件通知失败 等 | 312:180616, 312:180703 | 2 | 部分 | `apps/admin/src/components/desktop/inquiries-notification-recovery.tsx`<br>`apps/admin/src/components/desktop/inquiries-notification-messages.ts` | 组件存在但未被任何路由引用 |
| F04/站内通知已进入队列 | F04 · 商户 1440 / 站内通知已进入队列 等 | 312:180645, 312:180732 | 2 | 部分 | `apps/admin/src/components/desktop/inquiries-notification-recovery.tsx` | 组件未挂载到询盘页 |
| F04/售前已接手 | F04 · 商户 1440 / 售前已接手 · 待回复 等 | 312:180674, 312:180761 | 2 | 部分 | `apps/admin/src/components/desktop/inquiries-notification-recovery.tsx` | 组件未挂载到询盘页 |
| 跨角色验证 | 跨角色验证 · LumenPro · INQ-2026-0246 | 312:180790 | 1 | 未实现 | — | 无买家→商户跨角色验证视图 |
| F12/返回交接获焦 | F12 · 键盘走查 / 返回交接获焦 | 1925:117030 | 1 | 未实现 | — | 交接文档帧，无对应页面 |
| F12/查看规范获焦 | F12 · 键盘走查 / 查看规范获焦 | 1925:117048 | 1 | 未实现 | — | 交接文档帧，无对应页面 |
| F12/实现验收清单 | F12 · 键盘走查 / 实现验收清单 | 1925:121998 | 1 | 未实现 | — | 交接文档帧，无对应页面 |
| F04/1440 | F04 · 同号通知恢复 / 1440 / 留在队列 等 | 2076:118575, 2076:118604, 2076:118633 …(+2) | 5 | 部分 | `apps/admin/src/components/desktop/inquiries-notification-recovery.tsx` | 5 态已实现但组件未挂载 |
| F04/390 | F04 · 同号通知恢复 / 390 / 留在队列 等 | 2076:118718, 2076:118747, 2076:118776 …(+2) | 5 | 部分 | `apps/admin/src/components/desktop/inquiries-notification-recovery.tsx` | 5 态已实现但组件未挂载 |
| 原型演示（交接用，非产品 | 原型演示（交接用，非产品界面）· F12 移动状态与验收 | 2278:208448 | 1 | 未实现 | — | 非产品界面 |

## 15 行业站 · 三语响应式交付 / Buyer mobile

帧计数：已实现 334 / 部分 96 / 未实现 31（分组/子组：16 / 4 / 11）

| Figma 编号 | 帧名（示例） | 节点ID | 帧数 | 状态 | 代码证据 | 缺口说明 |
|---|---|---|---|---|---|---|
| Site | Site/DataRow | 312:119951 | 1 | 已实现 | `packages/sitespec/src/blocks/index.ts`<br>`apps/renderer/src/compiler.ts` | SpecTable 数据行 |
| BM/T01 | BM/T01/en/00 \| ACME LIGHTING · Home · DL-12 · 112:256 等 | 312:127607, 312:127644, 312:127689 …(+28) | 31 | 部分 | `apps/renderer/src/builtin-themes.ts#L8`<br>`apps/renderer/src/buyer-pages-templates.ts#L1253` | 无 T01 内置模板；型号未带入询盘 |
| BM/T01 ⟨/08 ⟩ | BM/T01/en/08 \| ACME LIGHTING · Explore · DL-12 · 112:1964 等 | 312:127936, 312:131429, 312:131931 | 3 | 未实现 | — | 无站点目录/网站导览页 |
| BM/T01 ⟨/09 ⟩ | BM/T01/en/09 \| ACME LIGHTING · Check your inquiry · DL-12 · 112:1964 等 | 312:127981, 312:131474, 312:131976 …(+2) | 5 | 已实现 | `apps/renderer/src/buyer-inquiry-flow.ts` | — |
| BM/T01 ⟨/10 ⟩ | BM/T01/en/10 \| ACME LIGHTING · Review inquiry · DL-12 · 112:1964 等 | 312:128027, 312:131520, 312:132022 | 3 | 已实现 | `apps/renderer/src/buyer-inquiry-flow.ts` | — |
| BM/T01 ⟨/11 ⟩ | BM/T01/en/11 \| ACME LIGHTING · Inquiry sent · DL-12 · 112:1964 等 | 312:128070, 312:131563, 312:132065 | 3 | 已实现 | `apps/renderer/src/buyer-inquiry-flow.ts` | — |
| Fact | Fact / Efficacy 等 | 312:127686, 312:131179, 312:131681 …(+27) | 30 | 部分 | `packages/industry-packs/src/lighting-pack.ts#L72-L80`<br>`apps/renderer/src/compiler.ts#L1769` | 行业属性仅中/英标签，无繁体单位文案 |
| BM/T02 | BM/T02/en/00 \| BRIGHTWAY APPLIANCES · Home · AF-55 · 113:255 等 | 312:132104, 312:132141, 312:132186 …(+29) | 32 | 部分 | `apps/renderer/src/builtin-themes.ts#L125` | 无 T02 内置模板 |
| BM/T02 ⟨/08 ⟩ | BM/T02/en/08 \| BRIGHTWAY APPLIANCES · Explore · AF-55 · 113:1700 等 | 312:132433, 312:132935, 312:133437 | 3 | 未实现 | — | 无站点目录页 |
| BM/T02 ⟨/09 ⟩ | BM/T02/en/09 \| BRIGHTWAY APPLIANCES · Check your inquiry · AF-55 · 113:1700 等 | 312:132478, 312:132980, 312:133482 | 3 | 已实现 | `apps/renderer/src/buyer-inquiry-flow.ts` | — |
| BM/T02 ⟨/10 ⟩ | BM/T02/en/10 \| BRIGHTWAY APPLIANCES · Review inquiry · AF-55 · 113:1700 等 | 312:132524, 312:133026, 312:133528 | 3 | 已实现 | `apps/renderer/src/buyer-inquiry-flow.ts` | — |
| BM/T02 ⟨/11 ⟩ | BM/T02/en/11 \| BRIGHTWAY APPLIANCES · Inquiry sent · AF-55 · 113:1700 等 | 312:132567, 312:133069, 312:133571 | 3 | 已实现 | `apps/renderer/src/buyer-inquiry-flow.ts` | — |
| BM/T02 ⟨terms-preview⟩ | BM/T02/en/terms-preview \| BRIGHTWAY APPLIANCES · AF-55 | 2213:127891 | 1 | 未实现 | — | 无条款预览 |
| BM/T02 ⟨report-demo⟩ | BM/T02/en/report-demo/start \| BRIGHTWAY APPLIANCES · AF-55 等 | 2258:4279, 2258:4318, 2258:4357 | 3 | 部分 | `apps/renderer/src/buyer-site-pages.ts#L418` | 仅举报链接 |
| BM/T03 | BM/T03/en/00 \| HENGLI MACHINERY · Home · FL-3015 · 113:1918 等 | 312:138154, 312:138191, 312:138236 …(+36) | 39 | 已实现 | `apps/renderer/src/builtin-site-templates.ts`<br>`apps/renderer/src/buyer-inquiry-flow.ts`<br>`apps/renderer/src/round2-blocks-render.ts#L252` | — |
| BM/T03 ⟨/08 ⟩ | BM/T03/en/08 \| HENGLI MACHINERY · Explore · FL-3015 · 113:3501 等 | 312:138483, 312:138985, 312:139487 | 3 | 未实现 | — | 无站点目录页 |
| BM/T04 | BM/T04/en/00 \| OAKLINE FURNITURE · Home · OD-180 · 113:3682 等 | 312:143584, 312:143621, 312:143666 …(+36) | 39 | 已实现 | `apps/renderer/src/builtin-site-templates.ts`<br>`apps/renderer/src/buyer-inquiry-flow.ts` | — |
| BM/T04 ⟨/08 ⟩ | BM/T04/en/08 \| OAKLINE FURNITURE · Explore · OD-180 · 113:5339 等 | 312:143913, 312:144415, 312:144917 | 3 | 未实现 | — | 无站点目录页 |
| BM/T05 | BM/T05/en/00 \| LINEN & LOOM · Home · LN-200 · 114:5322 等 | 312:149879, 312:149916, 312:149961 …(+36) | 39 | 已实现 | `apps/renderer/src/builtin-site-templates.ts`<br>`apps/renderer/src/buyer-inquiry-flow.ts` | — |
| BM/T05 ⟨/08 ⟩ | BM/T05/en/08 \| LINEN & LOOM · Explore · LN-200 · 114:6850 等 | 312:150208, 312:150710, 312:151212 | 3 | 未实现 | — | 无站点目录页 |
| BM/T06 | BM/T06/en/00 \| RUIDA AUTO PARTS · Home · BP-2217 · 114:7004 等 | 312:158071, 312:158108, 312:158153 …(+36) | 39 | 已实现 | `apps/renderer/src/builtin-site-templates.ts`<br>`apps/renderer/src/buyer-inquiry-flow.ts` | — |
| BM/T06 ⟨/08 ⟩ | BM/T06/en/08 \| RUIDA AUTO PARTS · Explore · BP-2217 · 114:8373 等 | 312:158400, 312:158902, 312:159404 | 3 | 未实现 | — | 无站点目录页 |
| BM/T07 | BM/T07/en/00 \| GREENPACK · Home · MB-30 · 114:8594 等 | 312:163785, 312:163822, 312:163867 …(+36) | 39 | 已实现 | `apps/renderer/src/builtin-site-templates.ts`<br>`apps/renderer/src/buyer-inquiry-flow.ts` | — |
| BM/T07 ⟨/08 ⟩ | BM/T07/en/08 \| GREENPACK · Explore · MB-30 · 114:10251 等 | 312:164114, 312:164616, 312:165118 | 3 | 未实现 | — | 无站点目录页 |
| BM/T08 | BM/T08/en/00 \| VOLTIX ELECTRONICS · Home · GC-65 · 115:255 等 | 312:168322, 312:168359, 312:168404 …(+36) | 39 | 已实现 | `apps/renderer/src/builtin-site-templates.ts`<br>`apps/renderer/src/buyer-inquiry-flow.ts` | — |
| BM/T08 ⟨/08 ⟩ | BM/T08/en/08 \| VOLTIX ELECTRONICS · Explore · GC-65 · 115:1875 等 | 312:168651, 312:169153, 312:169655 | 3 | 未实现 | — | 无站点目录页 |
| BM/T09 | BM/T09/en/00 \| STONECRAFT BUILDING · Home · QS-3200 · 115:2118 等 | 312:173370, 312:173407, 312:173452 …(+36) | 39 | 已实现 | `apps/renderer/src/builtin-site-templates.ts`<br>`apps/renderer/src/buyer-inquiry-flow.ts` | — |
| BM/T09 ⟨/08 ⟩ | BM/T09/en/08 \| STONECRAFT BUILDING · Explore · QS-3200 · 115:3591 等 | 312:173699, 312:174201, 312:174703 | 3 | 未实现 | — | 无站点目录页 |
| BM/T10 | BM/T10/en/00 \| LUMIÈRE COSMETICS · Home · VC-30 · 115:3750 等 | 312:175710, 312:175747, 312:175792 …(+36) | 39 | 已实现 | `apps/renderer/src/builtin-site-templates.ts`<br>`apps/renderer/src/buyer-inquiry-flow.ts` | — |
| BM/T10 ⟨/08 ⟩ | BM/T10/en/08 \| LUMIÈRE COSMETICS · Explore · VC-30 · 115:5386 等 | 312:176039, 312:176541, 312:177043 | 3 | 未实现 | — | 无站点目录页 |
| F04/T08 | F04 / T08 EN / GC-65 · Inquiry not saved | 1925:123785 | 1 | 已实现 | `apps/renderer/src/buyer-inquiry-flow.ts` | — |

## 商户内容工作台 · 产品／品牌／素材／草稿

帧计数：已实现 4 / 部分 38 / 未实现 128（分组/子组：2 / 18 / 39）

| Figma 编号 | 帧名（示例） | 节点ID | 帧数 | 状态 | 代码证据 | 缺口说明 |
|---|---|---|---|---|---|---|
| CT ⟨.desk ·⟩ | CT/D.desk · 内容工作台 等 | 312:192033, 312:192099 | 2 | 未实现 | — | 无内容工作台总览 |
| CT ⟨.item ·⟩ | CT/D.item · DL-12 产品资料 等 | 312:192157, 312:192213 | 2 | 部分 | `apps/admin/src/components/desktop/catalog-products.tsx` | D24 只读产品抽屉 |
| CT ⟨.variant ·⟩ | CT/D.variant · 规格按型号分别核对 等 | 312:192261, 312:192312 | 2 | 未实现 | — | 无按型号核对规格 |
| CT ⟨.vsource ·⟩ | CT/D.vsource · 变体仍须来源 等 | 312:192355, 312:192401 | 2 | 部分 | `apps/admin/src/components/desktop/products-content-states.tsx` | 状态组件已写未挂载 |
| CT ⟨.pack ·⟩ | CT/D.pack · 物流与包装字段 等 | 312:192439, 312:192485 | 2 | 部分 | `apps/admin/src/components/desktop/products-content-states.tsx` | 状态组件已写未挂载 |
| CT ⟨.packdone ·⟩ | CT/D.packdone · 包装草稿已保留 等 | 312:192523, 312:192569 | 2 | 部分 | `apps/admin/src/components/desktop/products-content-states.tsx` | 状态组件已写未挂载 |
| CT ⟨.price ·⟩ | CT/D.price · 公开价格的有效期 等 | 312:192607, 312:192658 | 2 | 未实现 | — | 无公开价格有效期编辑 |
| CT ⟨.expired ·⟩ | CT/D.expired · 价格已过期，改为询价 等 | 312:192701, 312:192747 | 2 | 部分 | `apps/admin/src/components/desktop/products-content-states.tsx` | 状态组件已写未挂载 |
| CT ⟨.renew ·⟩ | CT/D.renew · 重新核对公开价格 等 | 312:193705, 312:193751 | 2 | 未实现 | — | 无价格重新核对 |
| CT ⟨.private ·⟩ | CT/D.private · 价格保持不公开 等 | 312:193789, 312:193835 | 2 | 部分 | `apps/admin/src/components/desktop/products-content-states.tsx` | 状态组件已写未挂载 |
| CT ⟨.hist ·⟩ | CT/D.hist · 对比产品版本 等 | 312:193873, 312:193924 | 2 | 部分 | `apps/admin/src/components/desktop/products-content-states.tsx` | 版本对比状态组件未挂载 |
| CT ⟨.restore⟩ | CT/D.restore · 恢复为新的产品草稿 等 | 312:193967, 312:194013, 312:194051 …(+1) | 4 | 未实现 | — | 无产品草稿恢复 |
| CT ⟨.pdf⟩ | CT/D.pdf · 规格书内容预览 等 | 312:194135, 312:194181, 312:194219 …(+1) | 4 | 未实现 | — | 无规格书预览 |
| CT ⟨.batch⟩ | CT/D.batch · 批量操作预检 等 | 312:194303, 312:194354, 312:194397 …(+1) | 4 | 未实现 | — | 无批量预检 |
| CT ⟨.attr ·⟩ | CT/D.attr · 创建自定义产品属性 等 | 312:194481, 312:194527 | 2 | 已实现 | `apps/admin/src/app/products/custom-attributes/new/custom-attribute.tsx` | 自定义属性创建已落库 |
| CT ⟨.brand ·⟩ | CT/D.brand · 企业与品牌档案 等 | 312:194565, 312:194616 | 2 | 部分 | `apps/admin/src/components/desktop/ops-settings-workbench.tsx`<br>`apps/admin/src/app/facts/company-story.tsx` | 品牌分区只读 |
| CT ⟨.visibility ·⟩ | CT/D.visibility · 逐项设置公开范围 等 | 312:194659, 312:194705 | 2 | 未实现 | — | 无逐项公开范围 |
| CT ⟨.publicbrand ·⟩ | CT/D.publicbrand · 公开品牌预览 等 | 312:194743, 312:194789 | 2 | 未实现 | — | 无公开品牌预览 |
| CT ⟨.voice⟩ | CT/D.voice · 语气、术语与品牌故事 等 | 312:196015, 312:196066, 312:196109 …(+1) | 4 | 未实现 | — | 无语气与禁词 |
| CT ⟨.identity ·⟩ | CT/D.identity · 标志版本与图库 等 | 312:196193, 312:196244 | 2 | 部分 | `apps/admin/src/app/settings/logo-preflight.tsx` | 仅 Logo 预检 |
| CT ⟨.term ·⟩ | CT/D.term · 行业术语与禁译词 等 | 312:196287, 312:196338 | 2 | 部分 | `apps/admin/src/app/facts/dnt-inventory.tsx` | 禁译词清单只读 |
| CT ⟨.impact ·⟩ | CT/D.impact · 核对旧译法影响 等 | 312:196381, 312:196427 | 2 | 未实现 | — | 无旧译法影响 |
| CT ⟨.termfail⟩ | CT/D.termfail · 一次重写后仍未命中 等 | 312:196465, 312:196511 | 2 | 未实现 | — | 无术语重写 |
| CT ⟨.termdone⟩ | CT/D.termdone · 术语更新已存为建议 等 | 312:196549, 312:196595 | 2 | 未实现 | — | 无术语建议回执 |
| CT ⟨.asset ·⟩ | CT/D.asset · 素材来源与授权 等 | 312:196633, 312:196689 | 2 | 部分 | `apps/admin/src/components/desktop/catalog-assets.tsx` | 素材详情抽屉占位 |
| CT ⟨.rights ·⟩ | CT/D.rights · 第三方标志 · 待核对 等 | 312:196737, 312:196783 | 2 | 未实现 | — | 无第三方标志核对 |
| CT ⟨.hold ·⟩ | CT/D.hold · 素材仅保存在内部 等 | 312:196821, 312:196867 | 2 | 未实现 | — | 无内部保存态 |
| CT ⟨.crop⟩ | CT/D.crop · 裁切与多语言 Alt 等 | 312:196905, 312:196951, 312:196989 …(+1) | 4 | 未实现 | — | 无裁切与多语言 Alt |
| CT ⟨.scene⟩ | CT/D.scene · AI 编辑场景验收 等 | 312:197073, 312:197124, 312:197761 …(+3) | 6 | 未实现 | — | 无 AI 场景验收 |
| CT ⟨.used ·⟩ | CT/D.used · 素材仍被引用 等 | 312:197929, 312:197975 | 2 | 未实现 | — | 无引用检查 |
| CT ⟨.replaced ·⟩ | CT/D.replaced · 仅草稿引用已替换 等 | 312:198013, 312:198059 | 2 | 未实现 | — | 无草稿引用替换 |
| CT ⟨.gen ·⟩ | CT/D.gen · 生成站点草稿前核对 等 | 312:198097, 312:198148 | 2 | 部分 | `apps/admin/src/app/onboarding/onboarding-wizard.tsx` | 向导 L05 草稿生成为本地态 |
| CT ⟨.plan ·⟩ | CT/D.plan · 默认页面与条件区块 等 | 312:198191, 312:198237 | 2 | 未实现 | — | 无默认页面规划 |
| CT ⟨.genqa ·⟩ | CT/D.genqa · 草稿生成后自检 等 | 312:198275, 312:198326 | 2 | 未实现 | — | 无草稿自检 |
| CT ⟨.fallback ·⟩ | CT/D.fallback · 预算或超时：改用模板 等 | 312:198369, 312:198415 | 2 | 未实现 | — | 无预算超时回退 |
| CT ⟨.locked ·⟩ | CT/D.locked · 局部重生成保留人工锁 等 | 312:198453, 312:198499 | 2 | 未实现 | — | 无局部重生成人工锁 |
| CT ⟨.patch ·⟩ | CT/D.patch · 审阅 AI 草稿差异 等 | 312:198537, 312:198588 | 2 | 部分 | `apps/admin/src/app/editor/ai-panel.tsx` | AI 改站有提议审查，无逐页补丁 |
| CT ⟨.diff ·⟩ | CT/D.diff · 逐页选择补丁 等 | 312:198631, 312:198682 | 2 | 未实现 | — | 无逐页选择补丁 |
| CT ⟨.patchfail ·⟩ | CT/D.patchfail · 校验拒绝写入 等 | 312:198725, 312:198776 | 2 | 未实现 | — | 无补丁校验拒绝态 |
| CT ⟨.cand⟩ | CT/D.candidate · 进入候选事实，不改页面 等 | 312:198819, 312:198865, 312:198903 …(+1) | 4 | 未实现 | — | 无候选事实分流 |
| CT ⟨.applied ·⟩ | CT/D.applied · 仅创建草稿 v14 等 | 312:198987, 312:199033 | 2 | 未实现 | — | 无仅建草稿回执 |
| CT ⟨.undone ·⟩ | CT/D.undone · 已撤回本次补丁 等 | 312:199071, 312:199117 | 2 | 部分 | `apps/admin/src/app/editor/ai-panel.tsx` | AI 面板多步撤销 |
| CT ⟨.cancel ·⟩ | CT/D.cancel · 未应用，继续保留 v13 等 | 312:199155, 312:199201 | 2 | 未实现 | — | 无取消回执 |
| CT ⟨.new⟩ | CT/D.newsku · 新建产品 等 | 312:202263, 312:202309, 312:202347 …(+1) | 4 | 未实现 | — | 无新建产品与上架门禁 |
| CT ⟨.upload ·⟩ | CT/D.upload · 上传资料到素材库 等 | 312:202431, 312:202477 | 2 | 部分 | `apps/admin/src/components/desktop/catalog-assets.tsx` | 上传仅本地选择未入库 |
| CT ⟨.upload⟩ | CT/D.uploaddup · 已有相同素材 等 | 312:202515, 312:202561, 312:202599 …(+3) | 6 | 未实现 | — | 无重复/失败/复用态 |
| CT ⟨.folder⟩ | CT/D.folder · 新增素材分组 等 | 312:202767, 312:202813, 312:202851 …(+1) | 4 | 未实现 | — | 无素材分组 |
| CT ⟨.video⟩ | CT/D.video · 视频字幕确认 等 | 312:202935, 312:202981, 312:203019 …(+1) | 4 | 未实现 | — | 无视频字幕确认 |
| CT ⟨.mark ·⟩ | CT/D.mark · 核对品牌标识派生 等 | 312:203103, 312:203149 | 2 | 未实现 | — | 无品牌标识派生 |
| CT | CT/D.t3 · 智能台灯 T3 · 目录资料 等 | 312:203187, 312:203233, 312:203271 …(+13) | 16 | 未实现 | — | 商户内容工作台多数子流程未实现 |
| CT ⟨.cataloglist ·⟩ | CT/D.cataloglist · 产品目录 等 | 312:215127, 312:215193 | 2 | 部分 | `apps/admin/src/components/desktop/catalog-products.tsx` | D09 产品目录空表 |
| CT ⟨.lang ·⟩ | CT/D.lang · DL-12 多语言文案 等 | 312:215251, 312:215297 | 2 | 未实现 | `apps/admin/src/app/api/merchant/products/[productId]/copy/[locale]/route.ts` | 多语言文案仅 API |
| CT ⟨.media-acme ·⟩ | CT/D.media-acme · DL-12 产品文件 等 | 312:215335, 312:215386 | 2 | 未实现 | — | 无产品文件页 |
| CT ⟨.assets-acme ·⟩ | CT/D.assets-acme · Acme 素材库 等 | 415:180718, 415:180895 | 2 | 部分 | `apps/admin/src/components/desktop/catalog-assets.tsx` | 素材库空态 |
| CT ⟨.brand-⟩ | CT/D.brand-acme · 复核品牌变更 等 | 415:180943, 415:181119, 415:181166 …(+3) | 6 | 未实现 | — | 品牌变更复核/保存/拒绝未实现 |
| CT ⟨.seo-⟩ | CT/D.seo-acme · DL-12 搜索摘要 等 | 415:181777, 415:181961, 415:182016 …(+1) | 4 | 部分 | `apps/admin/src/app/seo/seo-workbench.tsx` | SEO 工作台逐页标题摘要与预览 |
| CT ⟨.seo-guard ·⟩ | CT/D.seo-guard · 未核声明不进入摘要 等 | 415:182231, 415:182403 | 2 | 未实现 | — | 无未核声明拦截 |
| CT ⟨.lp-⟩ | CT/D.lp-batch · 两项产品批量预检 等 | 415:182704, 415:182881, 415:182929 …(+5) | 8 | 未实现 | — | 产品批量预检/上架/文案未实现 |
| CT ⟨.lp-attr ·⟩ | CT/D.lp-attr · 定义商户产品属性 等 | 415:183359, 415:183535 | 2 | 已实现 | `apps/admin/src/app/products/custom-attributes/new/custom-attribute.tsx` | 自定义属性创建已落库 |
