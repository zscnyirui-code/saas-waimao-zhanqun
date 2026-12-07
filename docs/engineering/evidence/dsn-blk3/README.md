# DSN-BLK3 证据：外贸特有区块、报价查看页、阿拉伯语版式、动效预设

Figma 文件 `7mr9fvY1SlHWP3QUu2ndvK`（yi shao's team），2026-12-03 用官方 Figma MCP 写入并截图自查。全部绑定 `Site Theme` 变量（96:254），字体 Inter / Noto Sans Arabic。

| 内容 | 节点 | 截图 |
|---|---|---|
| 组件集 `Site/Trade Details`（16 个样式） | 页 96:266 · `145:1929` | [figma-trade-details.png](figma-trade-details.png) |
| 智能询盘表单（国际区号、买家类型、询盘车） | `144:1902` | [figma-smart-inquiry-form.png](figma-smart-inquiry-form.png) |
| 各国常用聊天工具 | `144:1849` | [figma-regional-chat.png](figma-regional-chat.png) |
| BQ01 买家报价查看页（桌面） | `147:1808` | [figma-BQ01-quote-view.png](figma-BQ01-quote-view.png) |
| RTL01 阿拉伯语产品页（dir=rtl，桌面） | `147:1895` | [figma-RTL01-product-ar.png](figma-RTL01-product-ar.png) |
| 组件集 `Site/Motion Preset`（8 个预设） | 页 127:254 · `148:541` | [figma-motion-presets.png](figma-motion-presets.png) |

16 个样式：Company Facts 143:1808、Certificate Detail 143:1861、Container Calculator 143:1896、Spec Units 143:1940、Lead Time & Capacity 143:1979、Payment Safety 144:1808、Factory Time & Holiday 144:1840、Regional Chat 144:1849、Smart Inquiry Form 144:1902、Applications 144:1975、Glossary 144:2005、Author Card 145:1808、HTML Sitemap 145:1819、Language Suggest 145:1854、3D Viewer 145:1862、Gated Downloads 145:1888。

动效预设：Fade Up、Stagger、Count Up、Marquee、Parallax、Reveal Mask、Page Transition、Hover Lift；`Site Motion` 新增变量 duration/reveal、stagger/step、duration/count、duration/marquee-loop、distance/parallax、duration/page。每个预设写明时长、实现方式、减少动态效果时的替代。脚本预算按 C7-08（所有者 2026-12-03 同意放宽）：首屏 ≤70 KB，动效层首屏后延迟加载 ≤120 KB。

自查中修正：付款防诈文案引用了不存在的电话号、报价单条目描述被截断、阿拉伯语标题被截断、空占位框撑高行高（4 处）、新组件强调色文字对比度不足（改用 primary）。

未做（留在 DSN-BLK3 之外）：经销商审核页、邮件模板、手机版报价页与 RTL 手机版；代码实现见 C1-BLK2、C1-MOTION。
