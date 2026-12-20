# 交叉评审报告：XR-ADM-CRM-IMPORT-PREVIEW · 客户 CSV 导入前 20 行预览、列映射与失败行单独重试工作台

- 评审任务：`XR-ADM-CRM-IMPORT-PREVIEW`
- 任务编号：`ADM-CRM-IMPORT-PREVIEW`（P1，PR #1361，合并提交 `6318b15c`，实现作者 `gemini-agy2`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-20`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-crm-import-preview`）执行，逐行核查 PR #1361（`6318b15c`）交付的独占路径文件、双语资源与锁定测试，并在本地实测门禁：

1. `apps/admin/src/app/customers/import/preview/page.tsx`（60 行）：RSC 路由入口、`requireSession()` 会话守卫、`isUnprovisionedLocalDemoSession` 本地未开通演示态隔离、`AppShell` 挂载、`formatWorkspaceRef` 工作区编号脱敏与 `randomBytes` 渲染实例键注入；
2. `apps/admin/src/app/customers/import/preview/loading.tsx`（5 行）与 `error.tsx`（7 行）：复用共享 `<RouteSkeleton section="settings" layout="table" />` 加载骨架与 `'use client'` `<RouteError section="settings" homeHref="/customers/import" />` 错误边界；
3. `apps/admin/src/app/customers/import/preview/import-preview-model.ts`（1078 行）：纯同构领域模型（零 `'use client'`），封装 36 位 UUID 全链路脱敏、不可见控制字符/双向覆盖符拦截、RFC-4180 + UTF-8 BOM CSV 解析（上限 64 KiB / 100 行）、列映射自动推断与必填 `email`/冲突校验、前 20 行截断预览、规范化 CSV 序列化、仅包含失败行的重试负载构建（锁定 `imported` 与 `skipped_duplicate` 邮箱防重复/撞号）、响应状态解析与逐行结果对账；
4. `apps/admin/src/app/customers/import/preview/import-preview-table.tsx`（610 行）：`PreviewStructuredTable`（前 20 行预览桌面语义化 `<table>` + 390px 移动卡片双形态、`?dryRun=1` 预检回执横幅）与 `ImportResultsTable`（逐行导入结果清单、脱敏回执、仅 `validation_failed` 行开放行内修正与单独重试）；
5. `apps/admin/src/app/customers/import/preview/import-preview-workbench.tsx`（750 行）：四步工作台状态机容器（上传/粘贴 CSV → 列映射与数据来源 → 前 20 行预览与预检 → 逐行结果与失败重试）、`AbortController` 并发防重入锁、401/403/404/501/503 诚实态与草稿保留；
6. `apps/admin/src/app/customers/import/preview/messages.zh-CN.json` 与 `messages.en.json`（各 150 行）：中英双语字典键集递归对称；
7. `.eng/test-locks/adm-crm-import-preview-tests.json` 与锁定测试 `apps/admin/tests/adm-crm-import-preview.test.ts`（876 行，10 项用例）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`page.tsx` 通过 `requireSession()` 鉴权并将 `session.tenantId` 经 `formatWorkspaceRef` 脱敏为 `WSP-XXXXXXXX` 展示，同时为 `<ImportPreviewWorkbench>` 注入基于 `randomBytes(6)` 的实例 `key`；未开通本地演示会话由 `isUnprovisionedLocalDemoSession` 拦截并渲染 `LocalDemoNotice`（零网络请求、无上传区）；客户端 `fetch` 均使用 `mode: 'same-origin'`、`cache: 'no-store'` 且不透传自定义 `tenantId`，严格依赖服务端会话隔离。
- [x] **权限矩阵**：当预检、正式导入或失败重试收到 HTTP `403` 时，立即置位 `permissionBlocked = true`，渲染 `data-slot="forbidden-readonly-banner"`（`role="alert"`），并锁定文件清空、拖拽上传、粘贴文本、列映射 `<select>`、数据来源输入、预检/提交/重试按钮及全部行内修正输入框，严禁继续发出写请求。
- [x] **幂等性**：所有变更与请求入口均受 `pendingControllerRef` 与 `busyAction` 并发锁保护，组件卸载时自动 `abort()` 在途请求；`buildFailedRowsRetryPayload` 严格过滤仅 `row.status === 'validation_failed'` 的行进入重试请求体，将已成功（`imported`）与跳过重复（`skipped_duplicate`）行邮箱加入 `lockedEmails` 严禁重复提交或撞号。
- [x] **错误处理**：`loading.tsx` 与 `error.tsx` 正确接入共享路由状态边界（`aria-busy="true"`、`motion-reduce:animate-none`、`role="alert"`、零 UUID 与敏感错误消息泄漏）；`parseImportApiResponse` 明确区分 `401`（会话过期保留草稿并给出登录链接）、`403`（只读阻断）、`404`/`501`/`503`（诚实降级横幅且绝不伪造成功回执，完整保留列映射与行内修正草稿）、`413`/`400`/`415`（请求体校验提示）；网络异常统一降级为 `503` 提示并提醒用户先核实客户列表再重试。
- [x] **敏感数据**：`containsRawUuid`、`scrubUuidText`、`formatWorkspaceRef`、`formatImportBatchRef` 对工作区 ID、批次 ID、文件名、表头、字段值及服务端原因文本全链路脱敏 36 位原始 UUID；`UNSAFE_TEXT_RE` 拦截控制字符、孤立代理项与 BiDi 双向文本覆盖符；源码零 `dangerouslySetInnerHTML`；密钥扫描 0 命中。
- [x] **规格逐条对照**：完整覆盖 UTF-8 BOM + RFC-4180 CSV 解析（上限 100 行 / 64 KiB）、列映射自动推断与必填 `email`/重复目标列冲突阻断（`aria-invalid` + `aria-describedby`）、超 20 行严格截断前 20 行结构化预览、`POST /api/crm/contacts/import?dryRun=1` 预检、逐行导入结果与失败行单独重试；Tokens v2 零硬编码色值、零原始 Tailwind 调色板类、零 `100vw`；桌面语义化 `<table>`（含 `<caption>`、`scope="col"`、`scope="row"`）与 390px 移动卡片双形态齐全；全交互控件满足 `min-h-11`（>=44px）触控目标；中英双语字典键集 100% 递归对称，英文零中文残留且零内部任务代号泄漏。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或阻塞性缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 / 建议 | `apps/admin/src/app/customers/import/preview/import-preview-model.ts:527-535` | `buildCanonicalImportCsv` 仅序列化 `email,name` 两列提交至 `POST /api/crm/contacts/import`（与当前后端接口契约及锁测断言一致），但界面预览与行内修正同时开放了 `company`/`country`/`phone`/`sourceNote` 字段编辑。建议后续后端扩展导入字段契约时同步透传这些列，或在界面提示说明当前仅持久化邮箱与姓名。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/customers/import/preview/import-preview-model.ts:933,1030` | 当服务端逐行返回 `validation_failed` 时，`reconcileInitialImportResults` 与 `reconcileRetryImportResults` 默认写入 `fieldErrors: { email: 'INVALID_EMAIL' }`，未区分服务端实际 `reasonCode`。若未来服务端因非邮箱字段返回失败，可能造成高亮字段不精确；建议按 `reasonCode` 映射具体字段错误码。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/customers/import/preview/page.tsx:55`、`apps/admin/src/app/customers/import/preview/import-preview-workbench.tsx:77` | `page.tsx` 未从会话向工作台下发初始读写权限标识，只读成员需等到首次触发写请求收到 `403` 后才进入 `permissionBlocked` 只读阻断态。虽服务端 `403` 已兜底拦截越权，但建议后续对接权限字段后首屏即锁定写入入口。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/customers/import/preview/import-preview-workbench.tsx:222-229` | `POST /api/crm/contacts/import` 与 `?dryRun=1` 已做前端并发锁防重入，但未附带显式 `Idempotency-Key` 请求头；建议后端接入持久化幂等校验时配套客户端重试键复用。 | 读代码推断 | 无需阻塞（留作后续强化建议） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-crm-import-preview-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定单元测试实测：`./apps/admin/node_modules/.bin/vitest run --root apps/admin tests/adm-crm-import-preview.test.ts`（在同提交 `6063a4962df99c10736206af69ae5d1ad9d558be` 主仓库复用已安装依赖执行；工作树直接执行 `pnpm --filter @platform/admin ...` 因 `/dev/vdb` 磁盘剩余 560M 触发 `ERR_PNPM_ENOSPC` 无法新装依赖）→ `Test Files 1 passed (1)`，`Tests 10 passed (10)`（Duration 3.74s）
- 类型检查：`./apps/admin/node_modules/.bin/tsc -p apps/admin/tsconfig.json --noEmit`（同上复用同提交 `6063a496` 主仓库依赖）→ 退出码 0，零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-CRM-IMPORT-PREVIEW-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy2", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": [] }`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6127 个文件，0 处疑似密钥`
