# DSN-SEO 后台 SEO 工作台设计稿（2026-12-03）

- Figma 文件：https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK （yi shao's team），新页面 `139:10226`「13 SEO 工作台 · Search & AI Visibility」
- 外壳复用 D07 的 `AppSidebar`、`AppTopbar`；控件全部用文件里的组件实例（Button、Badge、Tab、TextField、Switch、FilterChip）；颜色、圆角绑定 `Tokens v2 · Surface & Polarity` 变量，文字用本地文字样式（Noto Sans SC）。
- 截图：官方 Figma MCP `get_screenshot`，逐屏自查过文字裁切、重叠、占位文字。

| Frame | 节点 | 覆盖规格 | 截图 |
|---|---|---|---|
| S01 SEO 概览 | [139:10227](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=139-10227) | C9-01、C9-07、C9-08、C9-09 | figma-S01-overview-1440.png |
| S02 逐页标题与描述 | [139:10465](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=139-10465) | C9-01、C9-03、C5-04；事实引用（原则 1） | figma-S02-page-seo-1440.png |
| S03 跳转、站点地图与结构化数据 | [139:10703](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=139-10703) | C9-01、C9-02、C7-03 | figma-S03-redirects-schema-1440.png |
| S04 AI 搜索可见性与页面体检 | [139:10941](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=139-10941) | C9-04、C9-05、C9-06、C7-07、C7-08 | figma-S04-ai-visibility-1440.png |
| MS01 手机 · SEO 概览 | [141:1499](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=141-1499) | 手机只看问题与一键修复 | figma-MS01-mobile-390.png |

设计约束（写进稿里的说明文字）：结构化数据只写已确认事实，不公开价格的产品不输出报价字段，没有真实评价不输出评分；不做隐藏文字、不按“关键词 × 城市”批量造页；robots 与站点地图由平台按规则生成，商户只读。

未做：代码实现（属后续任务）；左侧导航没有单独的 SEO 入口，放在“网站”下的二级标签里。
