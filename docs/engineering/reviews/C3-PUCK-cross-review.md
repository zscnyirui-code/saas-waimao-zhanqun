# 交叉评审报告：C3-PUCK · 商户后台编辑器接入 Puck（第一刀）

- 任务编号：`C3-PUCK`
- 交叉评审任务：`XR-C3-PUCK`
- 实现作者（actor）：`claude`（实现分支 `claude/project-thread-du7ewm`，PR `#49`，随 PR `#54` `f924d21` 合入 `main`）
- 评审作者（actor）：`gemini`（评审分支 `agent/gemini-xr-c3-puck-1209`）
- 评审结论：`CHANGES_REQUESTED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：本任务（第一刀）不新增数据库表、不入库（页面数据取自本机演示页，入库与 RLS 属 `C3-PUCK-B` 范围）；前端 `/editor` 与服务端动作均调用 `requireSession()` 守卫。
- [ ] **权限矩阵**：未通过（见 F1）。`apps/admin/src/app/editor/demo-page.ts:19-29` 的 `requiredBlockIdsOf(page)` 仅扫描顶层 `page.content`，未遍历插槽（`slots`）内的子区块；由于 `page.tsx`、`publishAction`、`saveDraftAction` 与 `aiProposeAction` 均直接依赖该函数计算必需询盘区块集合，嵌套在 `Section`/`Columns` 等容器插槽里的 `InquiryForm` 等 `inquiryEntry: true` 区块会绕过 C3-05 保护，允许被删除、换类型或隐藏。另：当前 `apps/admin` 会话模型仅含 `{ tenantId, userId }`（FRZ-09 第一刀尚未引入细粒度角色 RBAC）。
- [x] **幂等性**：`C3-PUCK` 第一刀不涉及入库、计费或对外副作用；纯函数 `toPuckData`、`fromPuckData`、`applyInlineTextEdit`、`moveBlock`、`toggleHidden` 均返回深拷贝新对象，不修改入参。
- [x] **错误处理**：`fromPuckData` 先以显式栈迭代式做结构上限检查（区块深度 ≤ 4、总数 ≤ 500、原始深度 ≤ 100、循环引用与 `__proto__`/`constructor`/`prototype` 拒绝），再做 `pageDataSchema` 与逐块 Zod 校验，返回 `{ ok: false, issues }` 不抛 `RangeError`；`assertRequiredBlocksKept` 与 `assertFactBindingsUnchanged` 抛出确定性 `AppError('validation_failed')`。
- [x] **敏感数据**：预览 `iframe` 仅设置 `sandbox="allow-scripts"` 且不加 `allow-same-origin`，隔离后台 Cookie 与存储；日志与测试均使用 `buildDemoSiteSpec()` 与 `coreRegistry` 默认值，无真实商户数据（J2-08）及明文密钥；依赖 `@puckeditor/core` 精确锁定 `0.24.0`（MIT）。但 `inlineAssets` 内联 `<style>` 未转义 `</style`（见 F3）。
- [ ] **规格逐条对照**：锁定测试指纹 100% 核验通过（`locks-c3-puck-tests.json` 3/3、`locks-c3-puck-hardening-tests.json` 1/1），`@platform/admin` 全量 20/20 测试文件（485/485）通过；但逐条对照 `docs/engineering/c3-puck-spec.md` 发现 §A.3（`textOrFact` 实例级事实绑定，见 F2）与 §F.5/G.1（插槽内必需区块收集，见 F1）存在实现缺口，以及 `SimpleMode` 外部数据更新失步（见 F4）。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| High | `apps/admin/src/app/editor/demo-page.ts:19-29`（影响 `page.tsx:32,47`、`actions.ts:118,145,220`） | **F1：插槽内必需询盘区块逃逸 C3-05 保护**。`requiredBlockIdsOf(page)` 内部虽定义了 `walk(list)`，但只遍历了 `page.content` 顶层数组而未递归遍历各区块插槽（未复用 `editor/tree.ts` 的 `walkAll`）。当 `InquiryForm` 等 `inquiryEntry: true` 区块位于 `Section` 等容器插槽内时，`requiredBlockIdsOf` 返回 `[]`，导致编辑器前端删除保护、`publishAction`、`saveDraftAction`、`aiProposeAction` 四道防线全部失守，允许删除/换类型/隐藏必需询盘入口。 | 实测：构造 `Section.props.children` 内嵌 `InquiryForm`（id `inq-nested`）的页面，调用 `requiredBlockIdsOf(before)` 返回 `[]`，删除该插槽子块后调用 `assertRequiredBlocksKept(before, afterDeleted, reqIds)` 未抛错（`assertRequiredBlocksKeptThrew: false`）。 | 待修复（已登记 `FIX-C3-PUCK`） |
| Medium | `apps/admin/src/editor/puck-config.ts:54-60, 89-95` | **F2：`textOrFact` 字段未按区块实例当前值动态切换为只读事实字段**。规格 `c3-puck-spec.md` §A.3 要求“`factRef`，或 `textOrFact` 当前值是事实引用时用 `custom` 字段（`platformKind: 'fact'`）”。当前 `fieldsForBlock` 仅在组件定义级检查 `def.defaults[key]`，未在组件配置中提供 Puck `resolveFields(data, { fields })` 按实例 `data.props[key]` 动态切换。当区块声明 `textOrFact` 且默认值为普通字符串、实际页面数据绑定 `{ $fact: '...' }` 时，编辑器仍渲染为可编辑 `text`/`textarea` 输入框而非只读事实卡片。 | 实测：使用 `defineBlock` 构造含 `headline: textOrFact(120)`、`defaults: { headline: 'plain default' }` 的区块并调用 `buildPuckConfig`，返回结果 `fieldType: "text"`、`platformKind: null`、`hasResolveFields: false`。 | 待修复（已登记 `FIX-C3-PUCK`） |
| Medium | `apps/admin/src/app/editor/actions.ts:40-50` | **F3：预览内联样式未转义 `</style` 标签**。`inlineAssets` 第 48 行对内联 `<script>` 做了 `.replace(/<\/script/gi, '<\\/script')`，但第 44 行直接返回 `` `<style>${f.content}</style>` `` 未对 `</style` 做安全转义（如 `<\/style`）。虽有 `themeOverridesSchema` 约束且预览 `iframe` 无 `allow-same-origin`，仍存在防御深度缺口。 | 读代码推断（对照 `actions.ts:44` 与 `actions.ts:48`）。 | 待修复（已登记 `FIX-C3-PUCK`） |
| Low | `apps/admin/src/app/editor/simple-mode.tsx:93-112` | **F4：手机简易模式行内编辑框非受控 `defaultValue` 与外部更新失步**。行内 `<input>`/`<textarea>` 使用 `defaultValue={value}` 且 `key={key}` 仅绑定属性名，通过 `onBlur` 触发 `applyInlineTextEdit`。若在展开“改文字”时由外部更新了页面数据（例如通过 `AiPanel` 应用/撤销修改），输入框 DOM 仍保留旧文本；用户失焦后会以旧值静默覆盖新内容；此外未失焦前直接点击“保存/预览/发布”也会漏掉未提交输入。 | 读代码推断（对照 `simple-mode.tsx:96-103` 与 `editor-client.tsx:75-78, 159`）。 | 待修复（已登记 `FIX-C3-PUCK`） |

## 核验命令记录

- 测试文件指纹核验：
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c3-puck-tests.json` → `{"ok": true, "checked": 3, "mismatches": []}`
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c3-puck-hardening-tests.json` → `{"ok": true, "checked": 1, "mismatches": []}`
- 单元测试与模块验收：
  - `pnpm --filter @platform/admin test` → `20 passed (20)`，`485 passed (485)`（含 `c3-puck-config.test.ts`、`c3-puck-data.test.ts`、`c3-mobile-simple.test.ts`、`c3-puck-hardening.test.ts`）
- 独立复现证据（纯内存）：
  - F1：`requiredBlockIdsOf(before)` 对 `Section.props.children` 内嵌 `InquiryForm` 返回 `[]`，`assertRequiredBlocksKept` 返回不抛错（`assertRequiredBlocksKeptThrew: false`）；
  - F2：`buildPuckConfig` 对 `textOrFact(120)` 默认纯文本区块生成 `fieldType: "text"`、`platformKind: null`、`hasResolveFields: false`。
- 前端最佳实践核对：已通过 `node tools/dev/mwg.mjs search "iframe sandbox security accessibility responsive"` 核对 `security`、`accessibility`、`responsive-design` 指南。
- 评审报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/C3-PUCK-cross-review.md`
