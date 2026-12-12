# C1-BLK2 第一批：补齐缺代码的区块类型与样式（2026-12-03）

依据：`docs/engineering/SITE-BLOCKS-AND-EDITOR-2026-12-01.md` §2“缺代码的区块类型”与 §1.6 动效规范；模块规格 C1（C1-02 一份 Zod 结构、C1-05 不加载第三方脚本、C1-06 询盘入口、C1-07 视频点击加载）、C10-03（营销订阅单独同意）、B2（数字只能引用事实）。

本批范围（其余见文末“转后续”）：

## 1. 新区块类型（定义在 `apps/renderer/src/extended-blocks.ts`，进 `EXTENDED_BLOCKS` 与 `FULL_BLOCK_REGISTRY`）

全部 `version: 1`，`defaults` 通过自身结构校验，中英文标签全局唯一。外链一律只用 `safeUrl`（https、mailto、tel）。

| type | group | 属性要点 | variants |
|---|---|---|---|
| `Announcement` 公告条 | navigation | `text` plainText(140,1)；`link` linkSchema 可选；`linkLabel` plainText(30) 可选；`tone` enum `info`/`promo`/`notice` | `bar`、`centered`、`split` |
| `PageHeader` 页面标题区 | hero | `title` plainText(90,1)；`intro` plainText(240) 可选；`image` imageSchema 可选；`showBreadcrumb` boolean | `simple`、`banded`、`image` |
| `SocialFollow` 社媒关注条 | conversion | `title` plainText(80) 可选；`profiles` 1–10 个 `{ network, url }`，`network` enum `linkedin`/`facebook`/`instagram`/`x`/`youtube`/`tiktok`/`pinterest`，`url` 为 safeUrl 且必须是 https | `bar`、`icons`、`cards` |
| `SocialFeed` 社媒内容卡片 | content | `title` plainText(80) 可选；`posts` 1–12 个 `{ network, url, caption plainText(200,1), cover imageSchema 可选 }`（同上 network 与 https 约束） | `grid`、`carousel` |
| `ShareBar` 分享条 | content | `label` plainText(40) 可选；`networks` 1–5 个，enum `linkedin`/`facebook`/`x`/`whatsapp`/`email`，不得重复 | — |
| `Subscribe` 营销订阅 | conversion | `title` plainText(80,1)；`intro` plainText(240) 可选；`buttonLabel` plainText(30,1)；`consentText` plainText(400,1)（必填，营销同意说明）；`successMessage` plainText(200,1) | `band`、`card`、`inline` |
| `Pricing` 价格与合作 | product | `title` plainText(80) 可选；`note` plainText(200) 可选（如“以正式报价单为准”）；`plan` 判别联合：`{ kind:'ladder', rows: 1–8 个 { quantityLabel plainText(40,1), price factOnly } }`、`{ kind:'tiers', tiers: 1–4 个 { name plainText(40,1), features 0–8 个 plainText(80,1), price factOnly 可选, action button 可选 } }`、`{ kind:'sample', description plainText(200,1), price factOnly, action button }` | `cards`、`table` |
| `CaseStudies` 客户案例 | trust | `title` plainText(80) 可选；`items` 1–12 个 `{ title plainText(90,1), customer plainText(80) 可选, summary plainText(300,1), image imageSchema 可选, results 0–4 个 { label plainText(40,1), value factOnly }, link linkSchema 可选 }`；`requires: ['testimonial_evidence']` | `cards`、`alternating`、`featured` |
| `UtilityMessage` 功能页提示 | content | `kind` enum `not-found`/`search-results`/`thank-you`；`title` plainText(90,1)；`text` plainText(300) 可选；`actions` 0–3 个 button | — |

## 2. 渲染（`apps/renderer/src/compiler.ts` 的 `renderBlock`）

通用：根元素带 `id`（同其他区块的 `idAttr`）和 `block-<kebab>` 类；有 variants 的区块再带 `<kebab>-<variant>` 类，变体取值顺序同 Hero：实例 `_variant` → `theme.blockVariants[type]` → 定义里的第一个变体。所有文字经转义。任何新区块都不得输出 `<script`、`<iframe`、`<embed`、`<object`、外部样式表或第三方域名的资源（图片只走素材库路径）。

- `Announcement`：`<aside … class="block-announcement announcement-<variant> tone-<tone>" aria-label="Announcement">`，有 link 时输出链接（文字为 `linkLabel`，缺省为 `Learn more`）。
- `PageHeader`：`<header class="block-page-header page-header-<variant>">`，内含唯一 `<h1>`；`showBreadcrumb` 为 true 时输出 `<nav aria-label="Breadcrumb">`，含首页链接与当前页标题（`aria-current="page"`）；`image` 变体且有图时输出图片。
- `SocialFollow` / `SocialFeed`：只输出 `<a href="<url>" target="_blank" rel="noopener noreferrer">` 普通链接（卡片为封面图加链接，不嵌官方脚本）；每个链接有可读名称（含 network 名）。`SocialFeed` 每个帖子一个 `<article>`。
- `ShareBar`：纯分享链接，`href` 是对应平台的分享 URL 并带上当前页的规范地址（URL 编码）：linkedin `https://www.linkedin.com/sharing/share-offsite/?url=`、facebook `https://www.facebook.com/sharer/sharer.php?u=`、x `https://x.com/intent/post?url=`、whatsapp `https://wa.me/?text=`、email `mailto:?body=`。不加载任何分享 SDK。
- `Subscribe`：`<form method="post" action="/_api/subscribe" data-subscribe-form="true">`，邮箱输入 `type="email" name="email" required autocomplete="email"` 且有关联 `<label>`；营销同意是**单独的、默认不勾选**的必填复选框 `name="marketing_consent"`（不得带 `checked`），旁边是 `consentText`；表单不得复用询盘的 `/_api/inquiry`，也不带 `data-inquiry-form`。`Subscribe` 不是询盘入口（不设 `inquiryEntry`）。
- `Pricing`：`ladder` 输出带 `<th scope="col">` 表头的表格；`tiers` 每档一个 `<article>`；`sample` 输出描述、价格与按钮。价格文字是事实解析后的值。`note` 原样转义输出。
- `CaseStudies`：每个案例一个 `<article>`，`results` 输出为 `<dl>`。
- `UtilityMessage`：`<section class="block-utility utility-<kind>">`，`<h1>` 为标题；`search-results` 额外输出 `role="search"` 的 GET 表单和带 label 的 `type="search" name="q"` 输入框。表单提交到当前页面语言对应的搜索路由：站点配置的默认语言使用 `/search`，其他语言使用 `/<locale>/search`（例如 `/zh-CN/search`）。即使页面文案回退到默认语言，也不改变当前语言路由。站点需自行发布 `/search` 页面；该区块不会创建搜索页或查询服务。

## 3. 已有区块读变体

`ProductGrid`、`CategoryGrid`、`RelatedProducts` 的根元素按同一取值顺序加 `product-grid-<variant>` 类（`ProductGrid` 的变体 `image-top`/`side-by-side`/`overlay`；另两个没有声明变体时不加该类）。

## 4. 样式与动效（`buildThemeCss`）

- Hero 三个变体有实际 CSS 差异：`.hero-split` 两栏（窄屏堆叠），`.hero-full-bleed` 媒体铺满背景、文字叠加，`.hero-boxed` 圆角卡片容器。
- 新区块与变体都有对应 CSS 规则（选择器出现在生成的 CSS 中）。
- `Site Motion` 变量写进 `:root`：`--motion-press: 80ms`、`--motion-hover: 120ms`、`--motion-state: 200ms`、`--motion-overlay: 320ms`、`--motion-slide: 480ms`、`--motion-reveal-distance: 16px`、`--motion-ease: cubic-bezier(0.2, 0, 0, 1)`。
- 位移、缩放类动效只写在 `@media (prefers-reduced-motion: no-preference)` 里；颜色类过渡不受限。不得全局设 `animation-duration: 0.01ms` 之类的做法。

## 5. 转后续（不在本批）

Hero 的 Stats、Form、Centered 三个设计变体（需改 C1-VAR 锁定测试里 Hero 变体为三种的断言）；第二轮的 Purchase、Consult、Catalog、Global Trade、Overlays、Showcase、手机样式；Header、Footer 等其余区块扩到设计稿样式数量。
