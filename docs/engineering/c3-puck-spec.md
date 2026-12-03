# C3-PUCK 规格：商户后台编辑器接入 Puck（第一刀）

来源：`docs/spec/modules/C3-可视化编辑器.md`（C3-01、C3-02、C3-03、C3-05、C3-09 的前端部分，C3-14 的键名约束），C1-VAR 预审备注（行内 AI 不许改 `_` 开头键与 `id`，样式只经样式网格改）。
依赖：`@puckeditor/core@0.24.0`（MIT，发布满 14 天，精确版本；更新的 0.24.1+ 运行时依赖 `@puckeditor/cli@latest`，不采用）。

本任务只做编辑器外壳与数据契约；自动保存与版本（C3-06/08）、编辑锁（C3-07）、页面管理（C3-10）、AI 一句话改站接 `ai-gateway`、整站主题变量面板（C3-11）、素材库选图（C3-04）另立任务，不在本 PR。页面数据暂由本机演示页提供，不入库。

## A. Puck 配置（`apps/admin/src/editor/puck-config.ts`，纯函数，不依赖浏览器）

`buildPuckConfig(registry: BlockRegistry, opts: { locale: 'zh-CN' | 'en'; requiredBlockIds?: readonly string[]; factValues?: Readonly<Record<string, string>> }): Config`

1. `components` 的键与 `registry.types()` 完全一致，每个组件的 `label` 取 `def.label[locale]`，`defaultProps` 等于 `def.defaults`（深拷贝，改返回值不影响注册表）。
2. `categories`：按 `def.group` 分组，每个分组的 `components` 列出该组的类型；组标题按 locale 给中文或英文。
3. 字段由区块的 Zod 结构推出（`fieldsForBlock(def, locale)` 单独导出）：
   - 字符串：长度上限 ≤ 160 用 `text`，否则 `textarea`；
   - 数字用 `number`；布尔用 `radio`（是/否）；枚举用 `select`，选项即枚举值；
   - 在 `def.slots` 里的属性用 `slot`；
   - 事实引用（`factRef`，或 `textOrFact` 当前值是事实引用时）用 `custom` 字段，类型标记 `fact`（见 C）。类型标记写在字段对象的 `platformKind` 属性上；
   - 其余（对象、数组、图片、链接、富文本）用 `custom` 字段，类型标记 `readonly-json`，编辑器里只读展示，第一刀不提供直接编辑；
   - 字段里**永远不出现** `id`、`_v`、`hidden`（隐藏只经手机简易模式或大纲切换）；`_variant` 只在 `def.variants` 非空时出现，为 `select`，选项是 `def.variants`（这就是“样式网格”的数据来源）。
4. 根字段：`title`（text）、`description`（textarea）。
5. 权限（C3-05）：`requiredBlockIds` 里的区块，`resolvePermissions` 返回 `delete: false`、`duplicate: false`；其他区块不收紧。全局 `permissions` 不允许 `insert` 未注册类型（Puck 本身只允许注册组件，配置里不得出现注册表之外的键）。

## B. 数据进出（`apps/admin/src/editor/puck-data.ts`）

1. `toPuckData(page: PageData): Data`：结构同构，返回深拷贝；`root.props` 照搬；不产生 Puck 旧式 `zones`。
2. `fromPuckData(data: unknown, registry: BlockRegistry): { ok: true; page: PageData } | { ok: false; issues: string[] }`：
   - 去掉 Puck 自己加的空 `zones`（`{}` 或缺省）；`zones` 非空时拒绝（只用插槽）；
   - 过 `pageDataSchema`；每个区块（含插槽里的子区块）类型必须在注册表里，属性必须过该区块的 Zod 结构（排除 `id`、`_v`、`_variant`、`hidden` 后；`hidden` 若存在必须是布尔值，与 `editor-engine` 一致）；`_variant` 必须是该区块声明的变体之一；
   - 区块 `id` 全页唯一；任何一条不满足就 `ok: false` 并列出问题（每条带区块 id 或路径），不抛错。
3. `assertFactBindingsUnchanged(before: PageData, after: PageData, bindings: readonly { blockId: string; propKey: string; factId: string }[])`：绑定字段的值在 `after` 里与 `before` 不同（含被删掉、被改成普通文字）时抛 `AppError('validation_failed')`，信息含 blockId 与 propKey。绑定的区块整个被删除不算改值（是否允许删由权限决定）。
4. `assertRequiredBlocksKept(before, after, requiredBlockIds)`：必需区块在 `after` 里不见了时抛 `AppError('validation_failed')`（接口层兜底 C3-05，防止绕过界面）。

## C. 事实绑定字段（C3-03，`apps/admin/src/editor/fields.tsx`）

1. 事实字段渲染为只读：显示 `factValues[factId]`（缺省时显示事实 id 与“未找到事实”），旁边一个链接“去事实账本修改”/“Edit in fact ledger”，指向 `/facts?focus=<factId>`。
2. 不提供输入框，`onChange` 永不被调用。
3. `readonly-json` 字段只读展示摘要（如“3 项”“图片：<alt>”），不提供输入。

## D. 行内修改的键名约束（`apps/admin/src/editor/inline-edit.ts`）

`applyInlineTextEdit(page: PageData, blockId: string, propKey: string, value: string): PageData`

1. `propKey` 为 `id`、`hidden`、或以 `_` 开头时抛 `AppError('validation_failed')`（样式只经样式网格改）；
2. 找不到区块抛 `AppError('not_found')`；目标属性当前不是字符串（包括事实引用对象）时抛 `AppError('validation_failed')`；
3. 返回新对象，不改入参；插槽里的子区块同样能定位。

## E. 手机简易模式（C3-02，`apps/admin/src/editor/mobile-simple.ts` + 界面）

纯函数（对 `content` 顶层区块操作）：

1. `listBlocks(page, registry, locale, requiredBlockIds?)` → `{ id, type, label, hidden, required }[]`，`hidden` 读 `props.hidden === true`，`required` 按第 4 个参数判断；只列顶层区块；
2. `moveBlock(page, blockId, 'up' | 'down')`：到头时原样返回（不抛错）；
3. `toggleHidden(page, blockId, requiredBlockIds)`：必需区块不能隐藏，抛 `AppError('validation_failed')`；
4. 都返回新对象，不改入参；找不到区块抛 `AppError('not_found')`。

界面：区块列表，每行有上移、下移、隐藏按钮和“改文字”（展开该区块的字符串字段表单），不提供拖拽。

## F. 编辑器页面（`apps/admin/src/app/editor/`）

1. 路由 `/editor`，需登录（复用现有会话守卫，未登录跳 `/login`）；导航里加“编辑器/Editor”入口。
2. 桌面（宽度 ≥ 1024px）用 Puck 三栏：左组件与大纲、中画布、右属性；画布视口可切手机 360、平板 768、桌面 1280。
3. 窄屏（< 1024px）默认进入手机简易模式（E），可手动切换。
4. “预览”调用服务端动作，用发布用的同一个渲染器（`@platform/renderer` 的 `compileSinglePageForLocale` 或等价导出）渲染当前数据，在 `iframe sandbox` 里展示（不加 `allow-scripts` 之外的权限，也不加 `allow-same-origin`）。
5. “发布”第一刀只做服务端校验（B.2、B.3、B.4），返回问题列表或“校验通过”，不入库。
6. 文案中英文齐全（`packages/i18n` 或 admin 现有文案机制）；键盘可操作（按钮都是 `button`，有可见焦点）。

## 测试约束

- 由非实现方编写并锁定（`.eng/test-locks/locks-c3-puck-tests.json`），新文件，不改已有锁定测试。
- 文件：`apps/admin/tests/c3-puck-config.test.ts`（A）、`apps/admin/tests/c3-puck-data.test.ts`（B、D）、`apps/admin/tests/c3-mobile-simple.test.ts`（E）。用 `@platform/sitespec` 的 `coreRegistry` 与区块默认值构造页面。
- C、F 是界面，以浏览器截图与人工核对记录在任务备注里，不写锁定单测。

## G. 预审补充（发布兜底加固，补测试见 `apps/admin/tests/c3-puck-hardening.test.ts`）

1. `assertRequiredBlocksKept(before, after, requiredBlockIds)` 另外要求：必需区块在 `after` 里的 `type` 与 `before` 相同（换类型保留 id 视为删除），且 `props.hidden !== true`（必需区块不能经接口隐藏）。违反都抛 `AppError('validation_failed')`，信息含 blockId。
2. `fromPuckData` 入口先做结构上限，超限返回 `ok: false` 与问题列表，**不抛错**：
   - 区块嵌套深度（顶层区块算第 1 层，插槽里的子区块算第 2 层……）不超过 4 层，与渲染器一致；
   - 全页区块总数（含插槽）不超过 500；
   - 任意层级的对象出现自有键 `__proto__`、`constructor`、`prototype` 时拒绝；
   - 输入即使嵌套到 10000 层也不能抛 `RangeError`（先迭代式量深度，不递归）。
