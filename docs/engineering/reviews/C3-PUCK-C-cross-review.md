# 交叉评审报告：C3-PUCK-C · 编辑器第三刀（整站样式、AI 一句话修改、Puck 界面本地化）

- 任务编号：`C3-PUCK-C`
- 交叉评审任务：`XR-C3-PUCK-C`
- 实现作者（actor）：`claude`（实现分支 `claude/project-thread-du7ewm-d`，PR `#54`，merge commit `f924d21`）
- 评审作者（actor）：`gemini`（评审分支 `agent/gemini-xr-c3-puck-c-1209`）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：整站样式覆盖项仅保存在当前会话（不入库）；`aiProposeAction` 经 `requireSession()` 与 `loadHomeDraft` 按会话租户读取库中页面与事实绑定作为审查基线，不信任前端传入的绑定与必需区块列表；`themeEditAction` 与 `previewAction` 均调用 `requireSession()`。
- [x] **权限矩阵**：`reviewAiProposal`（`apps/admin/src/editor/ai-edit.ts`）逐层落实路径白名单（仅允许 `/content` 与 `/root/props`，拒绝 `__proto__`/`constructor`/`prototype`、任何区块的 `id`/`_*` 及整块 `props` 替换）、禁止 `copy` 与整块/插槽 `replace`、禁止新增与现有区块重名 `id`、经 `applyGuardedPatch` 校验 `lockedBlockIds`、经 `fromPuckData` 与 `assertRequiredBlocksKept`、`assertFactBindingsUnchanged` 兜底，并显式禁止删除带事实绑定的区块及修改锁定区块 `hidden` 状态。（注：`aiProposeAction:220` 调用的 `requiredBlockIdsOf` 漏扫插槽子区块属于 `C3-PUCK` 第一刀缺陷，已由 `XR-C3-PUCK` F1 登记 `FIX-C3-PUCK` 统一修复。）
- [x] **幂等性**：`applyThemeEdit`、`themePreview`、`reviewAiProposal`、`createSandboxProposer` 均为纯函数且返回深拷贝新对象，不修改入参；`ThemePanel` 使用串行 Promise 队列 + 200ms 防抖避免连续快速改动丢更新；`AiPanel` 支持“应用 / 撤销 / 放弃”，不直接落库。
- [x] **错误处理**：`validateInstruction` 拒绝非字符串、去空白后为空及超过 500 字符的指令；`applyThemeEdit` 拒绝非 `color`/`font` 键与原型污染键并整体过 `themeOverridesSchema`；`reviewAiProposal` 逐条模拟 `applyPatch` 并实时校验区块总数 ≤ 500、整页 JSON 序列化长度 ≤ 1,000,000，任意步骤异常统一捕获返回 `{ ok: false, issues }` 不抛错。
- [x] **敏感数据**：沙盒提议器（`createSandboxProposer`）在代码、面板标签与摘要中均诚实标明“沙盒（确定性规则，非真实模型）”，未伪装真实模型集成；日志与测试无真实商户数据（J2-08）及明文密钥。
- [x] **规格逐条对照**：对照 `docs/engineering/c3-puck-c-spec.md` §A、§B、§C、§D 逐条核验全部落实；`PUCK_DICTIONARY_ZH` 覆盖 74 项 Puck 0.24.0 内置文案；两份锁定测试清单（`locks-c3-puck-c-tests.json` 2/2、`locks-c3-puck-c-hardening-tests.json` 1/1）SHA-256 指纹 100% 一致，115 条专项测试（`theme` 31 + `ai` 53 + `hardening` 31）全绿。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| Low | `apps/admin/src/app/editor/ai-panel.tsx:36-42, 141-148` | **C-F1（观察项）**：用户提交 AI 指令等待返回或预览方案期间，若在画布中继续手动修改了页面，随后点击“应用”会直接 `onReplace(proposal.data)` 覆盖期间的手动编辑（虽可通过“撤销”找回点击应用时的 `data`，但未对基准变化给出提示或自动失效旧提案）。 | 读代码推断 | 低级观察，不阻塞通过 |
| Low | `apps/admin/src/editor/ai-edit.ts:175, 206-209` | **C-F2（观察项）**：逐条模拟在 `applyPatch(work, [op])` 之后检查 `JSON.stringify(work).length > MAX_PAGE_JSON_LENGTH`；单条恶意超大 `op.value` 的前置输入上限仍依赖 `patchSchema`（已登记在 `FU-SITESPEC-PATCH-SIZE` 统一收口）。 | 读代码推断 | 已有后续任务 `FU-SITESPEC-PATCH-SIZE` 追踪，不阻塞通过 |

## 核验命令记录

- 测试文件指纹核验：
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c3-puck-c-tests.json` → `{"ok": true, "checked": 2, "mismatches": []}`
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c3-puck-c-hardening-tests.json` → `{"ok": true, "checked": 1, "mismatches": []}`
- 单元测试与模块验收：
  - `pnpm --filter @platform/admin test` → `20 passed (20)`，`485 passed (485)`（其中 `c3-puck-c-theme.test.ts` 31/31、`c3-puck-c-ai.test.ts` 53/53、`c3-puck-c-hardening.test.ts` 31/31）
- 评审报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/C3-PUCK-C-cross-review.md`
