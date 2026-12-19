# 交叉评审报告：XR-ADM-BUTTON-SM-TOUCH-TARGET · 商户后台共享按钮与交互控件全面补齐 `>= 44px` 无障碍触控目标

- 评审任务：`XR-ADM-BUTTON-SM-TOUCH-TARGET`
- 任务编号：`ADM-BUTTON-SM-TOUCH-TARGET`（Wave 4 Track-2 P1 / `DISPATCH-2026-12-15.md` §1.3，PR #1457，合并提交 `e363c48079475872504eea7dd79653e8efed0437`，实现分支 `agent/agy2-adm-button-sm-touch-target`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy6`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy2` 异体工位（`gemini:agy6`，工作分支 `agent/xr-adm-button-sm-touch-target`）执行，先按前端独立审查规程查阅 `modern-web-guidance`（`form-factor-adaptation`、`accessibility`），再逐行核查 PR #1457 合并提交 `e363c480` 的全部 10 个文件：

1. `apps/admin/src/components/ui/{button,date-picker,dropdown-menu,multi-select,segmented-control,sortable-header,tooltip}.tsx`：将 `Button`（`sm`/`default`/`icon`）、`SegmentedControlItem`、`DropdownMenuItem`/`RadioItem`、`SortableHeader`、`DatePicker`（触发器、翻月按钮、日期格及浮层宽度适配 `w-[336px] max-w-[calc(100vw-1.5rem)]`）、`MultiSelect`（容器、触发器、搜索框、列表项与标签移除按钮 `after:-inset-3` 伪元素热区扩展）及 `InfoPopover` 全面升级至 `>= 44px`（`min-h-11` / `size-11`）；
2. `apps/admin/tests/adm-button-sm-touch-target.test.ts`（`+212` 行，7 组 happy-dom 无障碍触控尺寸验收测试）及 `.eng/test-locks/adm-button-sm-touch-target-tests.json`（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：纯共享无状态 UI 交互原语组件改动，不读写数据库、不持有全局可变业务状态，零多租户数据耦合。
- [x] **权限矩阵**：未触碰任何受保护路径、鉴权逻辑或对外契约签名；各原语组件的 `disabled`、`aria-label`、键盘焦点与事件转发语义 100% 保持不变。
- [x] **幂等性**：纯声明式 Tailwind CSS 样式类与 `cva` 变体定义，渲染输出对同一 props 严格幂等一致。
- [x] **错误处理**：`DatePicker` 日历面板在将 7 列日期格从 `size-8` 升级至 `size-11`（`44px`）的同时，同步将浮层宽度升级为 `w-[336px] max-w-[calc(100vw-1.5rem)]`，防止 320px/390px 窄屏水平溢出；`MultiSelect` 标签移除小图标采用 `relative size-5 ... after:absolute after:-inset-3` 伪元素热区扩展（总点击热区 `20 + 24 = 44px`）并增大标签间距 `gap-2`，符合 `mwg: form-factor-adaptation`“保持紧凑图标视觉同时扩展热区且不重叠”准则。
- [x] **敏感数据**：仅含通用 UI 组件样式与无障碍属性，零凭据、零 PII（符合 J2-08，`secret-scan` 0 命中）。
- [x] **规格逐条对照**：完整对齐 `DISPATCH-2026-12-15.md` §1.3 `ADM-BUTTON-SM-TOUCH-TARGET`、Tokens v2 触控标准（WCAG 2.5.5 `>= 44×44` CSS 像素）及 `modern-web-guidance`（`form-factor-adaptation`、`accessibility`）；锁单 `.eng/test-locks/adm-button-sm-touch-target-tests.json` 指纹核验通过。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 1 项低危观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `apps/admin/src/components/ui/multi-select.tsx:88` | `MultiSelect` 标签移除按钮通过 `after:-inset-3` 将 `20×20` 按钮热区扩展至 `44×44`，外层容器已设 `gap-2`（`8px`）防止相邻标签热区重叠；后续若业务侧自定义紧凑 `gap-0` 覆盖类时需注意保留间距。 | 实测（`adm-button-sm-touch-target.test.ts` 7/7 通过） | 非阻塞（默认 `gap-2` 无热区碰撞） |

## 四、核验命令记录

- 现代 Web 指南检索与审阅：`node tools/dev/mwg.mjs search "touch target size accessibility"`、`node tools/dev/mwg.mjs retrieve "form-factor-adaptation"`
- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-button-sm-touch-target-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 类型检查与锁定测试实测：
  - `pnpm --filter @platform/admin run typecheck` → 0 errors
  - `pnpm --filter @platform/admin exec vitest run tests/adm-button-sm-touch-target.test.ts` → `1 passed (1)`，`7 passed (7)`
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-BUTTON-SM-TOUCH-TARGET-cross-review.md` → `ok: true`
- 统一门禁与密钥扫描：`pnpm lint`、`node tools/accept/secret-scan.mjs` → 全部通过
