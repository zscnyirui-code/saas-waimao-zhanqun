# 交叉评审报告：XR-ADM-UI-MOUNT-CLOSEOUT · 未挂载 UI 组件收口（编辑器属性面板 / OG10 底部弹层 / 内容工作台入口）

- 评审任务：`XR-ADM-UI-MOUNT-CLOSEOUT`
- 任务编号：`ADM-UI-MOUNT-CLOSEOUT`（P1，PR #1282，合并提交 `67ac649d`，实现分支 `agent/agy2-adm-ui-mount-closeout`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-ui-mount-closeout`）执行，逐行核查 PR #1282（`67ac649d`，merge base `2f72b294..67ac649d`）全部改动文件与锁定测试并在本地实测回归：

1. `apps/admin/src/app/editor/editor-client.tsx`（`+70` 行）：以默认折叠开关（`aria-expanded`、`data-editor-props-toggle="true"`、`min-h-11`）挂载 `#1269 EditorBlockPropsWorkbench`，从 `data.content[0]` 与 `factValues` 构造预览 schema 与多语初始值；
2. `apps/admin/src/components/app-shell.tsx`（`+10/-1` 行）：顶栏新增 `/content` 内容工作台入口（`data-nav-content-entry="true"`、`aria-current`、`min-h-11`），不修改受 `FRZ-09` 锁定的 14 项 `DESKTOP_NAV`，并同步将 `/editor` 入口最小高度从 `min-h-10` 提升至 `min-h-11`；
3. `apps/admin/src/components/mobile/mobile-inquiry-detail.tsx`（`+61/-9` 行）：保留既有 OS04 操作弹层零破坏，新增 `data-action="open-inquiry-more-sheet"`（`min-h-11`）并挂载 `#1256 MobileInquiryMoreSheet`（OG10），接入认领接单、剪贴板复制链接及对未接入后端动作的诚实降级提示；
4. `apps/admin/tests/adm-ui-mount-closeout.test.ts`（`+163` 行）与 `.eng/test-locks/adm-ui-mount-closeout-tests.json`（SHA-256 指纹锁单）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：纯前端 UI 挂载收口，不新增任何跨租户 API 或数据读取路径；`onAssign` 复用既有租户作用域 `handleAssignSelf()`（`POST /api/merchant/inquiries/[id]/assign`）；`/editor` 与 `/content` 路由延续原有服务端鉴权边界。
- [x] **权限矩阵**：未绕过或放宽任何角色校验；`/content` 与 `/editor` 仅提供导航入口，实际访问控制仍由目标路由服务端守卫承担；编辑器锁定只读态（`isReadOnlyByLock`）逻辑未被破坏。
- [x] **幂等性**：`propsWorkbenchOpen`、`moreSheetOpen` 默认均为 `false`，展开/收起均为纯本地状态切换零写入副作用；`onExport` 与 `onMarkSpam` 在后端接口未接入前仅输出状态提示，不伪造写入或生成空文件。
- [x] **错误处理**：`onCopyLink` 显式校验 `navigator.clipboard?.writeText` 可用性，并在 Promise reject 时通过 `setReplyError` 给出明确中文/英文失败反馈；`onExport` / `onMarkSpam` 明确标注待接入接口（如 `PATCH /api/merchant/inquiries/[id]`）。
- [x] **敏感数据**：复制链接时使用 `encodeURIComponent(detail.inquiry.id)` 防止路径注入；测试全量使用合成 `.example` 数据（`elena@nordic-lighting.example`、`+46 8 555 0100`）；密钥扫描 0 命中。
- [x] **规格逐条对照**：完整覆盖三处已合入未挂载 UI 组件收口；严格遵守 Tokens v2 语义令牌（`--radius-card`、`--radius-control`、`--shadow-card`、`bg-surface`、`border-line`、`text-ink`、`text-ink-muted`、`border-brand`、`text-brand`）；全部新增/调整交互控件满足 `min-h-11`（≥44px）触控尺寸与 `aria-expanded` / `aria-label` / `aria-current` 无障碍语义；锁单指纹、3/3 单测与 `@platform/admin` 类型检查全绿。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或低危缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | — | 三处未挂载组件收口边界清晰、默认折叠零侵入、Tokens v2 与 ≥44px 无障碍语义完备、未接入后端接口均诚实降级，无缺陷。 | 读代码（`git diff 2f72b294..67ac649d`）与本地实测 | — |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-ui-mount-closeout-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定测试实测：`pnpm --filter @platform/admin exec vitest run tests/adm-ui-mount-closeout.test.ts` → `1 passed (1)`，`3 passed (3)`（230ms）
- 类型检查：`pnpm --filter @platform/admin typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-UI-MOUNT-CLOSEOUT-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy2", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": [] }`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `扫了 6113 个文件，0 处疑似密钥`
