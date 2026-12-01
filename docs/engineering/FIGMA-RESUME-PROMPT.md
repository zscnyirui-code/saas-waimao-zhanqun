# Figma 200 页多主题换肤、矢量图标与动效升级 · 断点续跑指令与状态台账

- **暂停时间**：`2026-12-01T06:59-08:00`（因模型 Token 额度耗尽按所有者指示安全保存断点）
- **关联任务**：`FRZ-09`（`gemini` 持有进行中）、`ENG-10`
- **Figma 文件**：`fileKey = "7mr9fvY1SlHWP3QUu2ndvK"`（URL: `https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK`）
- **设计方案主文档**：[FIGMA-THEME-AND-MOTION-UPGRADE.md](FIGMA-THEME-AND-MOTION-UPGRADE.md)

---

## 1. 下次额度恢复后的一键继续指令（直接复制发给 Agent 即可）

```text
继续完成 FRZ-09 的 Figma 视觉、图标与动效收尾：请读取 docs/engineering/FIGMA-RESUME-PROMPT.md，创建新 Figma MCP session，依次完成剩余最后 3 步：
1) 为最后一个分组 45:2（09 报价与买家支付闭环 P01-P06）装配语义 Lucide 图标；
2) 在 Figma 中搭建《00 多主题实时换肤与动态交互总控台》（4 种极性 × 4 种外贸行业色同屏对比 + SET_VARIABLE_MODE 原型切换 + CUSTOM_SPRING 悬停微交互 + 关键帧动效）；
3) 调用 get_screenshot 逐像素核验多主题对比、带图标后台工作台与买家收银台，登记 .eng 账本，通过门禁并推送上 Git。
```

---

## 2. 已在真实 Figma 文件落地的进度（85% 已完成并生效）

1. **双集合 16 套正交主题变量引擎（100% 已写入 Figma + `apps/admin/src/app/globals.css`）**：
   - 集合 A `Brand Accent · 外贸行业品牌色`：`VariableCollectionId:64:2`
     - Modes：`Indigo Electric` (`"64:0"`), `Emerald Global` (`"64:1"`), `Amber Luminaire` (`"64:2"`), `Cyan Appliance` (`"64:3"`)
   - 集合 B `Tokens v2 · Surface & Polarity`：`VariableCollectionId:2:8`（原位升级，200 页 100% 自动继承）
     - Modes：`01 Slate Daylight` (`"2:0"`), `02 Zinc Dark` (`"64:4"`), `03 Stone Editorial` (`"64:5"`), `04 Obsidian Night` (`"64:6"`)
     - 已建立 `VARIABLE_ALIAS` 正交解耦与 Radix Alpha 半透明混合色阶（`line`、`*-soft`、`effect/inner-gleam`、`effect/shadow-ambient`）。
2. **静谧拟物三层光影样式（100% 已写入 Figma）**：
   - `Elevation/Card` (`"S:516eaf3b823a089b9ca0974963f9e7485efbe0ed,"`)
   - `Elevation/TactilePrimary` (`"S:cdda3a9b005d0d44062a488e5a56a7f56652e699,"`)
   - `Elevation/Floating` (`"S:9c1b68770c947ea38f5259fded7106791982050d,"`)
3. **36 枚正版 `Lucide` 矢量图标主组件库与 7 大根主组件升级（100% 已写入 `0:1` 并经截图核验）**：
   - 图标展示框：`iconRackId = "65:2"`（单层 `"Vector"` 命名，切换图标 100% 保留主/次/幽灵/危险/侧栏颜色绑定）
   - 36 枚图标组件 ID 字典：
     ```json
     {"Home":"65:8","Inbox":"65:16","MessageSquare":"65:24","Users":"65:31","FileText":"65:41","Globe":"65:52","Package":"65:62","ShieldCheck":"65:72","Image":"65:80","Megaphone":"65:89","Workflow":"65:97","BarChart3":"65:106","Wallet":"65:117","Settings":"65:125","Plus":"65:133","Send":"65:141","Sparkles":"65:149","UploadCloud":"65:158","Download":"65:168","ArrowUpRight":"65:177","RefreshCw":"65:185","RotateCcw":"65:195","Check":"65:203","CheckCircle2":"65:210","AlertTriangle":"65:219","XCircle":"65:228","Clock":"65:237","Search":"65:245","Eye":"65:253","Edit3":"65:261","Lock":"65:270","Trash2":"65:278","OctagonPause":"65:289","Copy":"65:298","CreditCard":"65:306","ChevronRight":"65:314"}
     ```
   - 7 大根主组件新增属性键：
     - `Button` (`3:20`)：`"showIcon#65:0"`, `"icon#65:9"`, `"label#3:0"`
     - `Badge` (`3:36`)：`"icon#65:18"`, `"label#3:9"`
     - `NavItem` (`3:47`)：`"icon#65:24"`, `"label#3:15"`
     - `TabBarItem` (`4:30`)：`"icon#65:27"`, `"label#4:15"`
     - `TextField` (`4:17`)：`"showIcon#65:30"`, `"icon#65:34"`, `"label#4:0"`
     - `StatCard` (`4:18`)：`"icon#65:38"`, `"label#4:12"`
     - `TodoRow` (`4:31`)：`"icon#65:39"`, `"title#4:18"`
4. **全站业务页面语义图标精准装配进度（已完成 8/9 个业务分组，共更新 1,400+ 个组件实例）**：
   - [x] `2:2` `01 商户后台 · 桌面`（53 页，964 个实例已装配）
   - [x] `2:3` `02 商户后台 · 移动`（9 页，68 个实例已装配）
   - [x] `2:4` `03 登录与开通`（12 页，40 个实例已装配）
   - [x] `2:5` `04 平台官网`（8 页，20 个实例已装配）
   - [x] `2:6` `05 平台运营台`（10 页，116 个实例已装配）
   - [x] `2:7` `06 买家站点模板`（18 页，104 个实例已装配）
   - [x] `21:2` `07 弹窗 · 抽屉 · 状态`（60 页，已全部装配）
   - [x] `28:2` `08 买家站点模板库（开源）`（30 页，已巡检完毕）
   - [ ] `45:2` `09 报价与买家支付闭环`（仅剩最后 6 页 `P01–P06` 待跑一次语义图标装配脚本）

---

## 3. 剩余待收尾事项（预计恢复后 5 分钟内全部闭环）

1. **执行 `45:2`（`09 报价与买家支付闭环`）图标装配**：调用一次单页 `use_figma` 为 `P01–P06` 按钮（复制电汇账号→`Copy`、上传水单→`UploadCloud`、下载 PI PDF→`Download`、卡支付→`CreditCard`、防电诈核验→`ShieldCheck`）与输入框装配图标。
2. **搭建《00 多主题实时换肤与动态交互总控台》并注入动效**：
   - 在 `0:1` 右侧或独立置顶展示画板并列放置 **4 套代表性正交主题完整界面对照**（`frame.setExplicitVariableModeForCollection` 分别绑定：① `Slate Daylight × Indigo Electric`、② `Zinc Dark × Indigo Electric`、③ `Stone Editorial × Amber Luminaire`、④ `Obsidian Night × Emerald Global`）；
   - 配置 `SET_VARIABLE_MODE` 交互切换反应、主按钮悬停 `WHILE_HOVERING` + `CUSTOM_SPRING` 微交互反应，以及关键元素 `figma.motion` 时间轴动效（若账户未开启 `figma.motion` 则按规范快速回退为 `SMART_ANIMATE` 原型脉冲）。
3. **截图验收、文档与 Git 交付闭环**：
   - `get_screenshot` 核验四主题对比图、`D01/D34` 后台工作台与 `P02` 买家收银台；
   - 完善 [FIGMA-THEME-AND-MOTION-UPGRADE.md](FIGMA-THEME-AND-MOTION-UPGRADE.md)、登记 `.eng` `figma upsert`、跑通 `pnpm accept` 门禁并提交推送上云。
