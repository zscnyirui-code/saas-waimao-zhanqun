# 交叉评审报告：XR-ADM-MOBILE-LISTS-WIRE · 商户移动端客户/产品/素材三列网格接真、原生客户交接弹窗与到期跟进工作台

- 评审任务：`XR-ADM-MOBILE-LISTS-WIRE`
- 任务编号：`ADM-MOBILE-LISTS-WIRE`（P1，PR #1366，合并提交 `409b933b`，实现作者 `gemini-agy2`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-20`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-mobile-lists-wire`）执行，逐行核查 PR #1366（`409b933b`）交付的 `apps/admin/src/app/mobile/lists/` 目录全部文件、双语字典与锁定验收测试，并在本地实测门禁：

1. `apps/admin/src/app/mobile/lists/page.tsx`（73 行）：RSC 路由入口、`requireSession()` 会话守卫、`isUnprovisionedLocalDemoSession` 未开通本地演示会话隔离、`AppShell` 挂载及 `?tab=` / `?throughOn=` 查询参数归一化初始化；
2. `apps/admin/src/app/mobile/lists/loading.tsx`（29 行）与 `error.tsx`（51 行）：骨架屏加载边界（`aria-busy="true"`、`<progress>`、`motion-safe:animate-pulse motion-reduce:animate-none`）与客户端错误边界（`SAFE_DIGEST_RE` 严格白名单脱敏 `digest`、零错误原文/堆栈泄露、提供 `min-h-11` 重试与返回 `/mobile` 链接）；
3. `apps/admin/src/app/mobile/lists/mobile-lists-model.ts`（429 行）：纯同构 RSC-safe 领域模型（零 `'use client'`），实现四态严格分类（`loading` / `empty` / `ready` / `unconnected` / `error`）、36 位原始 UUID 全链路确定性脱敏（`formatShortRefCode` / `scrubUuidText`）、非 `0000` 年份日历日期校验（`isValidThroughOnDate` / `normalizeThroughOnDate`）、四组接口严格载荷解析（畸形对象返回 `null` 拒绝降级为 `0`）与 `paginateSlice` 分页工具；
4. `apps/admin/src/app/mobile/lists/customer-handover-dialog.tsx`（363 行）：RM08 原生 `<dialog>` + `showModal()` 客户交接底部弹层（零冗余 `role="dialog"` / `aria-modal`、`aria-labelledby` / `aria-describedby`、不透明 `optionKey` 防泄露成员原始 UUID、字段校验、同步 `submittingRef` 防连点幂等锁、Escape 原生 `cancel` 关闭与触发元素焦点归还、点按遮罩关闭、`200`/`403`/`500`/`404-501` 诚实反馈并保留输入）；
5. `apps/admin/src/app/mobile/lists/mobile-lists-workbench.tsx`（923 行）：三 Tab 移动端列表（M10 联系人 `/api/crm/contacts`、M11 商品 `/api/merchant/products`、M12 素材库 `grid-cols-3` 三列网格 `/api/merchant/assets`）独立 `AbortController` 与 `reloadKey` 懒加载/单模块重试、键盘 `ArrowRight`/`ArrowLeft`/`Home`/`End` roving tabIndex 切换、RM08 交接成功回执横幅与状态同步、RM09 到期跟进列表（`/api/crm/deals/due-followups?throughOn=YYYY-MM-DD` 单参数契约与四态诚实区分）；
6. `apps/admin/src/app/mobile/lists/messages.zh-CN.json` 与 `messages.en.json`（各 149 行）：中英双语字典键集递归对称；
7. `.eng/test-locks/adm-mobile-lists-wire-tests.json` 与锁定测试 `apps/admin/tests/adm-mobile-lists-wire.test.ts`（811 行，8 项用例）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`page.tsx` 通过 `requireSession()` 强制鉴权，未登录重定向 `/login` 且零 `fetch`；未开通本地演示会话由 `isUnprovisionedLocalDemoSession` 拦截渲染 `LocalDemoNotice`；客户端请求统一 `mode: 'same-origin'`、`cache: 'no-store'`、`redirect: 'error'`，不透传自定义 `tenantId`，完全依赖服务端会话隔离。
- [x] **权限矩阵**：`classifyNon200Status` 明确区分 `401`（`unauthenticated`，附带 `/login` 登录入口）、`403`（`forbidden`，清晰权限提示）、`404`/`501`（`unconnected`，诚实未接入态）及 `500`/其他非 200（`error` 可重试态）；`CustomerHandoverDialog` 单独处理 `403` 返回 `copy.handover.forbiddenError` 并保留用户已填内容。
- [x] **幂等性**：`CustomerHandoverDialog` 通过同步 `submittingRef.current` 锁与按钮 `disabled={submitting}` 拦截快速双击重复提交，且提交飞行中 `requestClose()` 阻断 Escape（`cancel`）及遮罩关闭；各 Tab 与 RM09 模块拥有独立 `AbortController` 与 `reloadKey`，单模块重试绝不连带重发其他接口。
- [x] **错误处理**：完整区分 `loading`（骨架 + `<progress>`）、`empty`（仅 HTTP 200 空数组展示真实 `0`）、`error`（HTTP `500`/`401`/`403` 或畸形 JSON -> `role="alert"` + 单模块重试）、`unconnected`（HTTP `404`/`501` -> 诚实未接入态，绝不伪装为空数据 `0`）；`error.tsx` 仅输出通过 `SAFE_DIGEST_RE` 校验的 `digest` 参考码，绝不暴露内部错误原文或堆栈；`parseDueFollowUpsPayload` 拦截超过截止日的记录与重复 ID。
- [x] **敏感数据**：`formatShortRefCode` 与 `scrubUuidText` 对联系人/商品/素材/商机 ID、名称、公司、存储路径及报错文本中的 36 位原始 UUID 全量脱敏；`CustomerHandoverDialog` `<select>` 使用不透明 `optionKey` 作为 DOM `value`，保证 `textContent` 与 `innerHTML` 零原始 UUID；密钥扫描 0 命中。
- [x] **规格逐条对照**：完整交付 M10 联系人、M11 商品（含分页 `MOBILE_LIST_PAGE_SIZE = 12`）、M12 素材三列网格（`grid-cols-3`）、RM08 原生 `<dialog>` 客户交接流程、RM09 `?throughOn=YYYY-MM-DD` 单参数到期跟进清单；Tokens v2 零硬编码色值与任意像素字号；全量交互控件 `min-h-11`（>=44px）；`min-w-0` + `[overflow-wrap:anywhere]` 保障 `390x844` 视口防横向溢出；双语字典递归对称且零英文中文残留与内部代号泄露。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或阻塞性缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 / 建议 | `apps/admin/src/app/mobile/lists/page.tsx:61` | `<MobileListsWorkbench key={locale} ... />` 当前仅以 `locale` 作为 React 作用域键。在 RSC 导航下已足够，但建议后续对齐 `ADM-INQ-RULES` 使用包含 `tenantId`、`userId` 与 `locale` 的复合作用域键，防止未来引入无刷新切换租户/会话时残留内存态。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/mobile/lists/customer-handover-dialog.tsx:169-178` | `POST /api/crm/contacts/:id/handover` 已具备前端 `submittingRef` 并发锁防连点，但未附带显式 `Idempotency-Key` 请求头；建议后端接入真实持久化写接口时配套幂等键校验与客户端重试复用。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/mobile/lists/mobile-lists-model.ts:249-259`、`apps/admin/src/app/mobile/lists/mobile-lists-workbench.tsx:191-194` | 当 `/api/crm/contacts` 响应未携带 `members` 数组时，`buildFallbackHandoverMembers` 会注入 `role:sales-lead` 等预设选项兜底，避免交接弹窗下拉为空。后续对接真实后端写接口时，建议明确契约返回真实成员列表或对无可选成员给出显式不可提交提示。 | 读代码推断 | 无需阻塞（留作后续强化建议） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-mobile-lists-wire-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定单元测试实测：`(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-mobile-lists-wire.test.ts)` → `Test Files 1 passed (1)`，`Tests 8 passed (8)`
- 类型检查：`(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)` → 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-MOBILE-LISTS-WIRE-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy2", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": [] }`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6132 个文件，0 处疑似密钥`
