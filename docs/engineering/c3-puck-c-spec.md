# C3-PUCK-C 规格：编辑器第三刀（整站样式、AI 一句话修改、Puck 界面本地化）

来源：`docs/spec/modules/C3-可视化编辑器.md` 的 C3-11（全局样式）、C3-14（行内 AI，本任务做“一句话改页面”的预览与撤销），C1-VAR 预审备注（AI 不许改 `_` 开头键与 `id`）。前置：C3-PUCK、C3-PUCK-B。
不在本任务：主题覆盖项入库（站点设置表）、真实模型接入（缺凭据，经 `ai-gateway` 的真实调用另立任务）、成本计量入账。本任务的 AI 提议器在本机档位是**沙盒实现**（确定性规则），不得写成真实集成。

## A. 整站样式（`apps/admin/src/editor/theme-edit.ts`，纯函数）

1. `applyThemeEdit(current: ThemeOverrides, edit: unknown): { ok: true; overrides: ThemeOverrides } | { ok: false; issues: string[] }`：`edit` 形如 `{ color?: {...}, font?: { heading?, body? } }`，与 `current` 深合并后必须过 `@platform/sitespec` 的 `themeOverridesSchema`；颜色必须是 `#rrggbb`（按 schema），字体必须在 `FONT_FAMILIES` 里；某一项传 `null` 表示恢复主题默认（从结果里删掉该项）。不改入参。
2. `themePreview(base: ThemeTokens, overrides: ThemeOverrides): { tokens: ThemeTokens; contrast: ContrastProblem[] }`：用 `applyOverrides` 与 `checkContrast`。
3. 界面：编辑器加“整站样式”面板（品牌色等颜色输入、标题与正文字体选择、“恢复默认”），每次改动用 2 更新对比度提示；预览动作带上当前覆盖项，渲染结果反映新颜色与字体。覆盖项只存在当前会话（不入库），面板上写明。

## B. AI 一句话修改（`apps/admin/src/editor/ai-edit.ts`）

1. 接口 `AiEditProposer { propose(input: { page: PageData; instruction: string; locale }): Promise<{ ops: unknown; summary: string }> }`——模型只给 JSON Patch 提案（受约束 JSON），由程序决定是否采用。
2. `reviewAiProposal(page, proposal, registry, opts: { requiredBlockIds; factBindings; lockedBlockIds? }): { ok: true; preview: PageData; summary: string; changedBlockIds: string[] } | { ok: false; issues: string[] }`：
   - `ops` 先过 `patchSchema`；任何 op 的 `path` 指向某区块 `props` 下以 `_` 开头的键或 `id`，或指向 `/root` 以外的非 `/content` 路径，拒绝；
   - 用 `applyGuardedPatch` 应用（含 `lockedBlockIds`）；结果再过 C3-PUCK 的 `fromPuckData`、`assertRequiredBlocksKept`、`assertFactBindingsUnchanged`；任何一步失败返回 `ok: false`，不抛错；
   - 区块 `props.hidden`（布尔）与 `editor-engine` 一致视为编辑器状态：`applyGuardedPatch` 的结构校验在去掉 `hidden` 后的数据上做，校验通过后把 `hidden` 放回；`hidden` 非布尔仍由 `fromPuckData` 拒绝。因此“隐藏某区块”的补丁可以通过审查（必需区块除外）。
   - `changedBlockIds` 是内容有变化的区块 id；不改入参。
   - 另导出 `validateInstruction(instruction: unknown)`：返回 `{ ok: true; instruction }`（去首尾空白）或 `{ ok: false; issues }`，实现 B.3。
3. `instruction` 去首尾空白后为空或超过 500 字符，拒绝（`ok: false`）。
4. 沙盒提议器 `createSandboxProposer()`（本机档位用）：确定性规则，至少支持“把标题改成 X”/“change the headline to X”（改第一个 Hero 的 `headline`）和“隐藏 <区块名>”；不认识的指令返回空 ops 与“沙盒提议器不认识这条指令”的说明。面板与汇报里标明“沙盒”。
5. 界面：编辑器加“AI 一句话修改”输入框；提交后服务端动作调用提议器并 `reviewAiProposal`，前端显示摘要与变化的区块，“应用”后替换编辑器数据（Puck `setData` 或等价），“撤销”回到应用前的数据；“放弃”不改。服务端动作需登录，提议与校验都在服务端做。

## C. Puck 界面本地化

zh-CN 下，凡 Puck 0.24.0 的 `overrides` 或配置能覆盖的界面文字（组件抽屉项、字段标签、页头按钮等）都用中文；覆盖不到的（若有）列在任务备注里，不算失败。

## 测试约束

- 由非实现方编写并锁定（`.eng/test-locks/locks-c3-puck-c-tests.json`），新文件，不改已有锁定测试。
- 文件：`apps/admin/tests/c3-puck-c-theme.test.ts`（A.1、A.2）、`apps/admin/tests/c3-puck-c-ai.test.ts`（B.1–B.4，提议器用测试里的假实现与沙盒实现）。
- 界面（A.3、B.5、C）以浏览器截图核对，记在任务备注。

## D. 预审补充（补测试见 `apps/admin/tests/c3-puck-c-hardening.test.ts`）

`reviewAiProposal` 另外要求（违反一律 `ok: false`，不抛错）：

1. 不许整块替换：`replace` 的目标是 `/content`、`/content/N`、或某插槽数组本身及其元素（即目标值是区块或区块数组）时拒绝；改区块只能落到 `/content/N/props/<键>`（含插槽内的同类路径）。`add` 新增区块允许，但新区块的 id 不得与补丁前已有区块的 id 相同。
2. 不许 `copy`（AI 改站不需要复制，且可被用来指数膨胀）。
3. 规模上限：逐条应用时，每条之后全页区块总数不超过 500、整页 JSON 序列化长度不超过 1,000,000 字符，超限立即停止并拒绝。
4. 事实绑定的区块（`factBindings` 里出现的 blockId）在补丁后消失，拒绝（AI 不得删除或替换带事实的区块）。
5. 返回值增加 `removedBlockIds: string[]`（补丁前有、补丁后没有的区块 id）与 `rootChanged: boolean`（`root.props` 有变化），界面在“会变化的区块”旁列出删除项与根属性变化；只要补丁非空且通过审查，“应用”可点。
