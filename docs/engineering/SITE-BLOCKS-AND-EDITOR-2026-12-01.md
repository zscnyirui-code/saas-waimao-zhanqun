# 买家站组件库、模板拼装与可视化编辑器（2026-12-01）

所有者要求（12/01）：参考主流建站器的完整区块清单；组件模块化；连 Figma 重新出模板效果图和模块图；极简操作、稳定开源优先、接受开源商用条款；模块支持用户指挥 AI 修改（如导航删减）。

Figma 文件：`7mr9fvY1SlHWP3QUu2ndvK`。工程任务：DSN-BLK（设计）、C1-VAR（单区块样式）、C1-BLK2（补区块类型）、C3-PUCK（Puck 编辑器界面）。

## 1. Figma 交付

| 页面 | 节点 | 内容 |
|---|---|---|
| 网站组件库 Site Blocks | 96:266 | 33 个组件集、120 个样式变体，全部绑定 `Site Theme` 变量 |
| 组件库总览 Block Map | 115:17588 | 6 组模块图，名称后面是样式数量 |
| 10 模板网站 · 组件拼装 | 112:254 | T01–T10 × 8 页 = 80 页，全部由组件实例拼装 |
| 页面结构图 Page Structure | 115:18694 | 每个模板每页用了哪些区块 |
| 11 可视化编辑器 · 拖拽与 AI 修改 | E1 116:255 · E2 116:672 · E3 116:1031 · M1 117:254 · M2 117:527 · M3 117:648 | 桌面三栏与手机简易模式 |

主题变量集 `VariableCollectionId:96:254`，6 套模式：Studio、Warm、Midnight、Fresh、Forest、Ruby。变量：primary、on-primary、accent、bg、surface、text、text-muted、border、inverse-bg、inverse-text、radius。

### 1.1 区块清单（组件集 `Site/<分类>`，变体属性 `style`）

| 分组 | 组件集（节点）：样式 |
|---|---|
| 导航与页脚 | Header 97:300：Classic / Centered / Split / Mega Menu / Transparent / With Search；Footer 97:359：Columns / Compact / Centered；Announcement 109:396（3） |
| 首屏与页头 | Hero 100:356（Split / Full-bleed / Centered / Boxed / Stats / Form）；Page Header 105:279（3） |
| 产品 | Products 101:485（6）；Categories 105:407（4）；Product Overview 105:561（3）；Specs 105:687：Table / Grouped / Tabs；Compare 106:412（2）；Downloads 106:333（3）；Pricing 106:475：Price Ladder / Service Tiers / Sample Offer；Inquiry Cart 110:418：Drawer / Page |
| 信任与公司 | Features 101:540（3）；Trust 102:388：Certificates / Stats Band / Logos / Testimonials / Quote / Timeline；Stats 107:304（3）；Process 106:625（4）；Team 107:449（3）；Cases 108:416（3）；Events 108:478（2）；Gallery 107:370（4）；Location 108:537（2） |
| 获客与互动 | Inquiry 102:518：CTA Banner / Split Form / Bar / WhatsApp / RFQ Steps / Contact Cards；Video 103:378：Feature / Split / Shorts / Gallery；Social 103:489：Feed / Follow Bar / Share Bar；Subscribe 103:542：Band / Card / Inline；Chat 103:626：Open / Lead Capture / Launchers |
| 内容、布局与合规 | FAQ 107:545（3）；Blog 108:353（4）；Content 109:345（6）；Layout 109:380（5）；Compliance 110:286：Cookie Banner / AI Label / Legal Page；Utility 110:336：Not Found / Search Results / Thank You |

### 1.2 行业模板

| 模板 | 行业 | 主题 | 首页节点 |
|---|---|---|---|
| T01 | 照明 | Studio | 112:256 |
| T02 | 家电 | Fresh | |
| T03 | 机械 | Midnight | 113:1918 |
| T04 | 家具 | Warm | |
| T05 | 纺织 | Ruby | 114:5322 |
| T06 | 汽配 | Studio | |
| T07 | 包装 | Forest | |
| T08 | 电子 | Midnight | |
| T09 | 建材 | Warm | |
| T10 | 美妆 | Ruby | |

每个模板 8 页：首页、产品列表、产品详情、工厂与关于、OEM、认证、FAQ 与资料、联系。其余节点以 Figma 页 112:254 为准。

### 1.6 第二轮补齐（12/01 晚）：购买、咨询、外贸专属、浮层、交互状态、动效、手机版

所有者指出“缺购买模块、咨询模块等很多细节，动态效果也没有”，并要求对照主流建站器、B2B 站和外贸型网站自查。盘点后一次补齐：

| 组件集（页 96:266 第二排） | 节点 | 样式 |
|---|---|---|
| Site/Purchase | 121:1382 | Buy Box、Sample Checkout、Sticky Bar、Quick View、Order Tracking、Trade Terms |
| Site/Consult | 122:1406 | Modal、Book a Call、RFQ Wizard、Contact Dock、Callback、Regional Sales、Sample Request |
| Site/Catalog | 123:1484 | Filter Sidebar、List View、Pagination、No Results、Buyer Reviews、Compare Tray |
| Site/Global Trade | 124:1439 | Export Map、Distributor Program、OEM Configurator、Quality Control、Packaging & Shipping、Factory Tour、Warranty & Support、Certificate Verify |
| Site/Overlays | 125:1264 | Mobile Menu、Search、Lightbox、Video Modal、Subscribe Popup、Language & Currency、Toasts |
| Site/Showcase | 126:1214 | Logo Marquee、Before After、Event Countdown、Press & Awards、Tabs、Video Testimonial |
| Site/Mobile | 129:1273 | 390 宽：Header、Hero、Product Grid、Buy Box（底部固定栏）、Filter Sheet、Contact Bar、Footer、Stats、Categories、Inquiry Form、FAQ、Certificates |

合计 39 类区块 + 手机样式、172 种样式；模块图 115:17588 已加 4 组（购买与询价、外贸专属、浮层与展示、手机版）。

**规格边界**：购买类只做样品费与定金，经支付服务商托管的结账链接付款，平台不碰卡号（E3-11，原则 4）；不做零售购物车。买家评价只能来自已核实订单（事实账本）。模板里的价格、MOQ 是示例值。视频点击后才加载（C1-07），不引第三方脚本（C1-05），营销订阅单独同意（C10-03），AI 客服必须标明是 AI（D5）。

**交互状态与动效（页 127:254“12 交互状态与动效”）**：UI/Button 127:299（主次 × 默认/悬停/按下/聚焦/禁用/加载/完成）、Nav Link 127:560、Input 127:387（默认/聚焦/已填/出错/成功/禁用）、Product Card 127:350、Accordion 127:402、Tabs 127:445、Carousel 127:483（3 秒轮播）、Drawer 127:532、Toast 127:545，全部带 Figma 原型交互（悬停、按下、点击、定时）。动效规范 128:262：浮点变量集 `Site Motion`（`VariableCollectionId:128:254`：press 80、hover 120、state 200、overlay 320、slide 480 ms，reveal 位移 16、弹窗起始缩放 0.96），缓动 `cubic-bezier(0.2,0,0,1)`，16 种动效模式各带“减少动态效果”降级。演示画板 128:492 已设为原型起点“动效演示”，在 Figma 里点 ▶ 即可看。网页版实时演示另发 Artifact（私有链接，在线程里）。

**模板接入**：10 个行业的 8 页都插入了新区块（首页：Logo Marquee、Event Countdown、Export Map；列表：Filter Sidebar + Pagination；详情：Buy Box、Trade Terms、Buyer Reviews；工厂：Factory Tour、Quality Control；OEM：OEM Configurator、Packaging、Sample Request；认证：Certificate Verify、Warranty；资料：Distributor Program；联系：Book a Call、Regional Sales、Callback），文字、图片、价格按行业替换，正则扫描 T02–T10 无照明残留。T01 另有 5 个手机页：首页 130:16817、列表 130:16997、筛选弹层 130:17073、详情 130:17126、联系 130:17226。

**仍未做（代码）**：以上都是设计稿；渲染器区块和编辑器分别归 C1-BLK2、C3-PUCK。动效 CSS 应按 `Site Motion` 变量落到 `packages/ui`，与 C1-BLK2 一起做。

## 2. 与代码的对应和缺口

渲染器现有约 46 种区块（`apps/renderer`，定义在 `packages/sitespec/src/blocks`）。设计组件与代码的关系：

- **已有代码对应**：Header、Footer、Hero、ProductGrid / CategoryGrid / ProductGallery / SpecTable / ComparisonTable / DownloadList / RelatedProducts / VariantSelector、CertificateWall / CustomerLogos / Testimonials / CompanyTimeline / FactoryStats / FactoryGallery / OemProcess / TeamGrid / TradeShows、InquiryForm / InquiryBar / CtaBanner / WhatsAppButton / ContactForm / InquiryCart、Video、Faq、ArticleList / ArticleBody / RichText / Accordion / Tabs、Section / Columns / Grid / Spacer / Divider、StaticMap、CookieNotice / AiDisclosureBadge / LegalDocument、Breadcrumb。
- **缺代码的区块类型（C1-BLK2）**：Social（Feed / Follow Bar / Share Bar）、Subscribe（营销订阅，需按 C10-03 单独同意）、Announcement、Pricing、Cases、Utility（404、搜索结果、感谢页）、Page Header。
- **Chat（站内 AI 客服）**：按 D5 规格走 R2，必须标明是 AI 并能留资，人工接管经 Chatwoot 适配器；本轮只出设计。
- **单区块样式**：今天样式只能按主题统一设（`theme.blockVariants` / `theme.layout`），C1-VAR 增加保留属性 `_variant`，让同一页里每个区块单独换样式，AI 补丁也能改。

### 外链和视频的规则

- 不加载第三方脚本（C1-05）。TikTok、X、Instagram、Facebook、LinkedIn 一律做成“封面加链接”卡片，不嵌入官方脚本。
- 只有 YouTube、Vimeo 在白名单里（C1-07），点击后才加载播放器（lite-youtube-embed 的做法），首屏不拉第三方资源。
- 分享条用纯链接（mailto、各平台分享 URL），不用分享 SDK。

## 3. 开源选型与许可（npm registry 实查，12/01）

| 用途 | 包 | 版本 | 许可 |
|---|---|---|---|
| 可视化编辑器 | @puckeditor/core（原 @measured/puck） | 0.24.2 | MIT |
| 拖拽 | @dnd-kit/core | 6.3.1 | MIT |
| 轮播 | embla-carousel | 8.6.0 | MIT |
| 灯箱 | yet-another-react-lightbox | 3.33.1 | MIT |
| 视频点击加载 | lite-youtube-embed | 0.4.0 | Apache-2.0 |
| AI 补丁 | fast-json-patch | 3.1.2 | MIT |
| 富文本 | @tiptap/core | 3.35.1 | MIT |
| 校验 | zod | 4.6.7 | MIT |
| 不可变状态 | immer | 11.2.14 | MIT |
| 人工客服接管 | Chatwoot（自托管，经适配器） | — | MIT（社区版） |

全部是宽松许可，可商用、可闭源分发；接入时仍要过 `pnpm gate:license`。

## 4. 极简操作与 AI 修改

- **桌面（E1–E3）**：左侧区块库（搜索、分类、缩略图拖入），中间画布（拖动排序、落点指示），右侧当前区块的样式网格和字段。事实字段（证书、参数、数字）锁定，只能从事实账本选。
- **手机（M1–M3）**：不拖拽，用 ↑↓ 排序、眼睛图标隐藏、点开底部弹层编辑；必需区块（页头、页脚、询盘、合规）锁定不可删。
- **AI 一句话修改（E2、M3）**：用户说“导航去掉 Solutions，加一个短视频区块”，模型只输出 JSON Patch，`applyGuardedPatch`（`packages/sitespec/src/patch.ts`）限定只能改 `/content` 与 `/root/props`、重新校验整页、检查锁定区块；界面先给差异预览（删除划线、新增区块虚影、校验结果），用户点“应用”才生效，一键撤销。C1-VAR 让补丁也能改 `/content/N/props/_variant`。

## 5. 后续任务

| 任务 | 内容 | 依赖 |
|---|---|---|
| C1-VAR | 区块实例保留属性 `_variant`：校验、迁移、JSON Schema、AI 补丁、渲染器 Hero | — |
| C1-BLK2 | 补 Social、Subscribe、Announcement、Pricing、Cases、Utility、Page Header 区块类型与各样式渲染；第二轮新增的 Purchase、Consult、Catalog、Global Trade、Overlays、Showcase、手机样式，以及按 `Site Motion` 变量的动效 CSS | C1-VAR |
| C3-PUCK | 后台接 Puck：区块库、样式网格、手机简易模式、AI 预览与撤销 | C1-VAR |
