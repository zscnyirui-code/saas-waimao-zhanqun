# 交叉评审报告：XR-ADM-AUDIT-LOG-UI · 商户后台 /settings/audit 审计日志与二次验证导出工作台（UI-MB-08 / P1）

- 评审任务：`XR-ADM-AUDIT-LOG-UI`
- 任务编号：`ADM-AUDIT-LOG-UI`（P1，PR #1349，合并提交 `0f427d25`，实现分支 `agent/agy2-adm-audit-log-ui`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-20`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-audit-log-ui`）执行，逐行核查 PR #1349（`0f427d25`）在 `apps/admin/src/app/settings/audit/` 目录下的全部实现文件与锁定测试套件，并在本地实测回归：

1. `apps/admin/src/app/settings/audit/page.tsx`（52 行）：强制 `dynamic = 'force-dynamic'`、`requireSession()` 鉴权、`isUnprovisionedLocalDemoSession` 未开通守卫与 `buildWorkspaceRef(session.tenantId)` 服务端短码脱敏；
2. `apps/admin/src/app/settings/audit/audit-log-model.ts`（381 行）：RSC-safe 纯领域模型（无 `'use client'`），覆盖 UUID 脱敏/拦截、IP 控制字符清洗、动作归类、日期范围校验、查询 URL 构建、客户端筛选、响应体归一化与 UTC 时间格式化；
3. `apps/admin/src/app/settings/audit/audit-log-workbench.tsx`（566 行）：交互工作台，覆盖 `loading` / `ready` / `forbidden` / `backend_pending` / `error` 五态、`reqSeqRef` 竞态防覆盖、多维筛选表单与倒挂日期拦截、`StepUpDialog` 6 位动态码二次验证门禁导出及脱敏回执展示；
4. `apps/admin/src/app/settings/audit/audit-events-view.tsx`（145 行）：语义化表格（桌面端 `md:table`）与 390px 移动端卡片化视图，严格使用 Tokens v2 语义变量；
5. `apps/admin/src/app/settings/audit/error.tsx`（7 行）与 `loading.tsx`（5 行）：复用统一 `RouteError` / `RouteSkeleton` 路由边界；
6. `apps/admin/src/app/settings/audit/messages.zh-CN.json` 与 `messages.en.json`（各 96 行，80 键 100% 对称）；
7. `apps/admin/tests/adm-audit-log-ui.test.ts`（828 行，9 项锁定测试）；
8. `.eng/test-locks/adm-audit-log-ui-tests.json`：独立测试锁清单（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`page.tsx` 第 18–24 行强制执行 `requireSession()` 并调用 `buildWorkspaceRef(session.tenantId)`，仅将不可逆短码 `WSP-XXXXXX` 传入客户端，绝不透传原始 36 位 `tenantId`；所有查询与导出请求（`/api/audit/events`、`/api/audit/exports`）均走 `cache: 'no-store'` 同源会话接口，无跨租户参数拼接或硬编码租户标识。
- [x] **权限矩阵**：未开通演示态由 `isUnprovisionedLocalDemoSession(session)` 拦截并渲染 `<LocalDemoNotice />`；接口返回 `401` / `403` 时工作台立即清空 `events`、关闭 `stepUpOpen`、切换至 `forbidden` 状态，隐藏刷新/导出按钮与筛选表单，仅展示 `role="alert"` 无权提示及返回 `/settings` 入口；导出接口返回 `401` / `403` 时展示权限拒绝错误并弹窗提醒。
- [x] **幂等性**：`loadEvents` 通过递增序号 `reqSeqRef.current` 丢弃过期异步响应，防止高频刷新或切换筛选条件时的乱序覆盖；导出提交期间置 `exporting = true` 并禁用触发按钮，防止重复提交；`AuditEventsView` 对重复 `rawId` 通过 `usedCodes` 加序号后缀去重；`StepUpDialog` 关闭后再触发会重置状态。
- [x] **错误处理**：`404` / `501` 分别在列表查询与导出流程中诚实进入 `backend_pending` / `exportPendingNotice` 提示态，绝不伪造任何本地审计流水或导出文件；非 2xx 与网络异常或畸形载荷统一落入 `error` 态并提供一键重试按钮（`data-action="retry-events"`）；`error.tsx` 复用 `RouteError` 兜底；筛选表单内置起止日期倒挂校验（`aria-invalid="true"` + `role="alert"`）。
- [x] **敏感数据**：`audit-log-model.ts` 全链路执行 UUID 脱敏与拦截——`buildWorkspaceRef` 生成 `WSP-XXXXXX`，`normalizeAuditEventsPayload` 对 `actorName`、`actionKey`、`actionSummary`、`targetType`、`targetLabel`、`ipDisplay` 调用 `redactRawUuid`，并对 `actorRole`、`occurredAt` 调用 `containsRawUuid` 拦截；`formatAuditIpDisplay` 清洗 ASCII 控制字符（`code <= 31 || code === 127`）；导出回执 `normalizeAuditExportReceipt` 对 `exportCode` 与筛选回显执行短码化/脱敏，绝不向 DOM 渲染原始 UUID。
- [x] **规格逐条对照**：完整落实 UI-MB-08 审计日志与二次验证导出工作台规格；Tokens v2 零硬编码十六进制色值、零 `100vw`；全工作台交互控件具备 `min-h-11`（`>=44px`）触控热区；语义化 `<table>`（含 `<caption className="sr-only">`、`scope="col"` / `scope="row"`、`<time dateTime>`）、`role="alert"` / `role="status"`、`aria-busy="true"` 与 `motion-reduce:animate-none` 完备；`zh-CN` / `en` 各 80 个键 100% 对称，英文无中文残留。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或低危阻塞性缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 信息（非阻塞） | `apps/admin/src/app/settings/audit/audit-log-workbench.tsx:351-356, 376-381` | 在 `setDraftFilters((prev) => ...)` 函数式状态更新器内部调用了 `setDateRangeError(false)`，虽在当前单次渲染中功能正常，但建议后续维护时移至事件处理函数外层以保持 updater 纯净。 | 读代码推断 | 无需阻塞合并 |
| 信息（非阻塞） | `apps/admin/src/app/settings/audit/audit-log-workbench.tsx:282` | 使用合法 HTML5 `<search>` 地标元素，jsdom/React 在 Vitest stderr 中输出 `The tag <search> is unrecognized in this browser.` 提示，不影响测试通过与现代浏览器语义渲染。 | 本地测试实测 | 无需阻塞合并 |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-audit-log-ui-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定测试实测：`(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-audit-log-ui.test.ts)` → `Test Files 1 passed (1)`，`Tests 9 passed (9)`（3.68s）
- 类型检查：`(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)` → 退出码 `0`（零错误）
- 硬编码色值与 `100vw` 扫描：`grep -rnE '#[0-9a-fA-F]{3,8}\b|100vw' apps/admin/src/app/settings/audit/` → `NONE`
- 双语键对称校验：`messages.zh-CN.json` vs `messages.en.json` → 各 80 键，`onlyZh: []`，`onlyEn: []`
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-AUDIT-LOG-UI-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy2", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": [] }`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6150 个文件，0 处疑似密钥`
