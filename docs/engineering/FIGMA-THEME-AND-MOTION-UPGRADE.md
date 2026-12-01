# Figma 全站 200 页低成本高杠杆视觉焕新、多配色切换与动态交互实操方案（基于 GitHub 高星设计系统）

- **关联任务**：`FRZ-09`、`ENG-10`
- **目标文件**：`https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK`（全站 10 个分组、200 个可编辑页面节点）
- **开源高星基准（遵循“有高星开源就用”原则）**：
  1. **`shadcn-ui/ui`（85k+ ★）**：OKLCH 感知均匀色彩空间、`Slate / Zinc / Stone` 中性基底与暗黑模式 `10%–15%` 白色 Alpha 透明边框融合技巧；
  2. **`radix-ui/colors`（12-Step 职能色阶 + Alpha 混合色）**：Step 1–2 背景、Step 3 Alpha 柔底、Step 6–8 边框与焦点环、Step 9–10 实心主色、Step 11–12 APCA 无障碍对比文字；
  3. **`primer/primitives` & `figma/sds`（Figma 官方开源参考架构）**：`_Primitives`（隐藏不发布）→ `Brand Accent` → `Semantic Surface` 三层别名解耦、严格 `Variable Scopes` 过滤与 `WEB var(--...)` 代码语法绑定；
  4. **`Untitled UI` & `Linear` 静谧拟物光影（Quiet Skeuomorphism）**：通过 `0px 1px 0px` 顶部微高光 `INNER_SHADOW` + 变量驱动的彩色环境 `DROP_SHADOW`，消除扁平线框的廉价塑料感。

---

## 1. 为什么能用“1% 的改动成本”让全部 200 个页面脱胎换骨？

此前生成的全部 200 个页面 **100% 绑定了本地 `VariableCollectionId:2:8` 语义变量并复用了 `00 设计令牌与组件` 的 7 个根主组件（零写死 Hex）**。因此无需重画任何一页，只需升级**四个全局杠杆点**即可级联刷新全站 200 页：

| 杠杆支点 | Figma 实操动作（仅改一处） | 全站 200 页自动级联效果 |
|---|---|---|
| **1. Radix Alpha 透明混合色阶** | 将 `line`、`-soft` 柔底色升级为带 Alpha 通道的混合变量（如暗色描边 `#FFFFFF 10%`、品牌柔底 `Brand 12%`） | 彻底解决传统固定灰线在深色/暖色卡片上发脏生硬的问题，卡片与徽章在任意底色上自动通透融合 |
| **2. Shadcn × Radix 正交双集合模式** | 原位升级 `Tokens v2` 为 4 种中性基底模式，新建 `Brand Accent` 4 种行业品牌色模式并建立 `VARIABLE_ALIAS` | 4 种明暗质感 × 4 种外贸行业色 = **16 套高分主流配色**，选中任意页面一键切换、零组件复制 |
| **3. 静谧拟物三层复合光影（Effect Variables）** | 给 `Elevation/Card` 与 `Button` 叠加顶部 `1px` 内高光棱线（`INNER_SHADOW`）+ 绑定品牌色变量的微光散射投影 | 全站上千个按钮与卡片瞬间从“扁平线框”升级为 Linear / Stripe 级的立体触感，且按钮光晕随主题自动变色 |
| **4. 根组件弹簧悬停 + 原生换肤/时间轴动效** | 为 7 个主组件配置 `WHILE_HOVERING` `CUSTOM_SPRING` 反应，在核心页注入 `SET_VARIABLE_MODE` 换肤台与 `figma.motion` 关键帧 | 全站按钮/导航/指标卡具备物理弹性悬停反馈，支持 Figma Present 预览模式下实时点击换肤与首屏动态呼吸 |

---

## 2. 实操调色板矩阵（源自 `shadcn/ui` + `radix-ui/colors` 精确校准值）

### 2.1 集合 A：`Brand Accent · 外贸行业品牌色`（4 Modes，遵循 Radix Step 3 / 9 / 10 / 11）

| 变量名 | `Indigo`（现代极光靛 · 默认旗舰） | `Emerald`（跨境金融翡翠 · 收银/合规） | `Amber`（光学暖琥珀 · 灯饰照明旗舰） | `Cyan`（精密工业青 · 小家电/机械） |
|---|---|---|---|---|
| `accent/solid` (Step 9) | `#4F46E5` | `#059669` | `#D97706` | `#0284C7` |
| `accent/solid-hover` (Step 10) | `#4338CA` | `#047857` | `#B45309` | `#0369A1` |
| `accent/dark-solid`（暗夜降饱和防炫目） | `#818CF8` | `#34D399` | `#FBBF24` | `#38BDF8` |
| `accent/soft-alpha` (Step 3 Alpha) | `rgba(79, 70, 229, 0.10)` | `rgba(5, 150, 105, 0.11)` | `rgba(217, 119, 6, 0.12)` | `rgba(2, 132, 199, 0.11)` |
| `accent/glow-alpha`（按钮光晕阴影） | `rgba(79, 70, 229, 0.24)` | `rgba(5, 150, 105, 0.24)` | `rgba(217, 119, 6, 0.24)` | `rgba(2, 132, 199, 0.24)` |

### 2.2 集合 B：原位升级 `VariableCollectionId:2:8` 为 `Tokens v2 · Surface Polarity`（4 Modes，源自 Shadcn Base Neutrals）

| 既有绑定变量 ID 与名称 | Mode 1: `Slate Daylight`（清透冷石板日间） | Mode 2: `Zinc Dark`（Linear 锌黑暗夜 + Alpha 描边） | Mode 3: `Stone Editorial`（Attio 暖砂纸本） | Mode 4: `Obsidian Night`（深海配光审图暗调） |
|---|---|---|---|---|
| `color/canvas` (`2:9`) | `#F8FAFC` (Slate 50) | `#09090B` (Zinc 950) | `#FAF9F6` (Stone 50) | `#0B1120` (Midnight 950) |
| `color/surface` (`2:10`) | `#FFFFFF` | `#121216` (Stepped +1) | `#FFFFFF` | `#131C31` (Stepped +1) |
| `color/line` (`2:11`) | `rgba(15, 23, 42, 0.09)` | `rgba(255, 255, 255, 0.10)` | `rgba(28, 25, 23, 0.10)` | `rgba(148, 163, 184, 0.14)` |
| `color/ink` (`2:12`) | `#0F172A` (Slate 900) | `#FAFAFA` (Zinc 50) | `#1C1917` (Stone 900) | `#F1F5F9` (Slate 100) |
| `color/ink-muted` (`2:13`) | `#475569` (Slate 600) | `#A1A1AA` (Zinc 400) | `#57534E` (Stone 600) | `#94A3B8` (Slate 400) |
| `color/sidebar` (`2:24`) | `#090D16` | `#050507` | `#171412` | `#060A14` |
| `color/sidebar-ink` (`2:25`) | `#CBD5E1` | `#A1A1AA` | `#D6D3D1` | `#94A3B8` |
| `color/brand` (`2:14`) | `ALIAS → accent/solid` | `ALIAS → accent/dark-solid` | `ALIAS → accent/solid` | `ALIAS → accent/dark-solid` |
| `color/brand-soft` (`2:17`) | `ALIAS → accent/soft-alpha` | `rgba(129, 140, 248, 0.15)` | `ALIAS → accent/soft-alpha` | `rgba(56, 189, 248, 0.15)` |
| `effect/inner-gleam`（新增） | `rgba(255, 255, 255, 0.65)` | `rgba(255, 255, 255, 0.07)` | `rgba(255, 255, 255, 0.70)` | `rgba(255, 255, 255, 0.08)` |
| `effect/shadow-ambient`（新增） | `rgba(15, 23, 42, 0.06)` | `rgba(0, 0, 0, 0.48)` | `rgba(28, 25, 23, 0.06)` | `rgba(0, 0, 0, 0.52)` |

---

## 3. GitHub 高分 Figma 实操技巧落地清单

1. **Untitled UI 1px 顶部微高光棱线（Top Inner Gleam）**：
   - 在 `Elevation/Card` 中写入：`INNER_SHADOW (0, 1, blur 0, spread 0, color = Var(effect/inner-gleam))` + 两层 `DROP_SHADOW`。在 `Zinc Dark` 暗夜模式下，卡片上沿会自动浮现一道 `7%` 亮度的精致玻璃反光边，彻底告别暗色块糊成一片的问题。
2. **主按钮触感三层复合样式（`Elevation/TactilePrimary`）**：
   - 为 `Button (kind=primary)` 叠加顶部 `22%` 白色高光内阴影 + 底部 `1px` 深色收边内阴影 + 绑定 `accent/glow-alpha` 的柔和彩色投影，切换品牌色时按钮光晕同步切换。
3. **非破坏性模式级联预览（Frame-level `setExplicitVariableModeForCollection`）**：
   - 新建 `00 多主题实时切换与动态交互预览台`，同屏放置 4 张完整业务大屏（后台首页、实时聊天坐席、买家托管收银台、灯饰独立站），分别显式绑定 4 套不同 `Polarity × Brand` 组合，并配置 `SET_VARIABLE_MODE` + `SMART_ANIMATE`（`CUSTOM_SPRING`, `bounce: 0.18`）可交互主题切换器。
4. **Figma 原生时间轴微动效（`figma.motion` Keyframes）**：
   - 遵循 `mwg: motion` 只动画化合成器属性（`OPACITY`、`TRANSLATION_Y`、`SCALE_XY`）：为看板指标卡配置错峰入场，为实时客服 AI 在线指示灯与防电诈安全核验盾牌配置柔和呼吸脉冲关键帧。

---

## 4. `Lucide` 开源矢量图标体系与全站智能语义装配（`lucide-icons/lucide`，ISC 协议）

- **单层 `Vector` 色彩绑定继承架构**：在 `00 设计令牌与组件` 创建 **36 枚正版 `Lucide` 可编辑矢量图标主组件**（展示框 `65:2`），每枚图标经 `figma.flatten` 合并为唯一同名子节点 `"Vector"`，确保在 `Button`、`NavItem`、`TabBarItem`、`Badge` 中通过 `INSTANCE_SWAP` 切换任意图标时，**100% 保留主按钮 `on-brand`、次按钮 `ink`、幽灵按钮 `brand`、侧栏 `sidebar-ink` 的语义颜色绑定**。
- **7 大根主组件原位无损升级**：
  - `Button` (`3:20`)：暴露 `showIcon#65:0` 与 `icon#65:9`，主/次/幽灵/危险 8 个变体均配备前置矢量图标槽位；
  - `Badge` (`3:36`)：5 种状态替换为对应语义矢量图标（`Clock` / `Sparkles` / `CheckCircle2` / `AlertTriangle` / `XCircle`）；
  - `NavItem` (`3:47`) & `TabBarItem` (`4:30`)：替换旧几何占位符为模块矢量图标槽位；
  - `StatCard` (`4:18`)、`TodoRow` (`4:31`)、`TextField` (`4:17`)：原位保留原 `TEXT` 节点（零文案丢失）并注入右上角品牌柔底徽标、增长箭头、列表右箭头与输入框前置图标。
- **断点与一键续跑状态**：详见 [FIGMA-RESUME-PROMPT.md](FIGMA-RESUME-PROMPT.md)。
