# 独立交叉评审报告：ADM-MODEL-ROUTING-TASK-EDIT-UI

- **评审任务 ID**：`XR-ADM-MODEL-ROUTING-TASK-EDIT-UI`
- **原任务 ID**：`ADM-MODEL-ROUTING-TASK-EDIT-UI`（PR #1336，合并提交 `db596ecf082b1fc7a5c559267b3c87de56a280cf`，锁测清单 `.eng/test-locks/adm-model-routing-task-edit-ui-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/admin/src/app/settings/model/routing/page.tsx`
- `apps/admin/src/app/settings/model/routing/loading.tsx`
- `apps/admin/src/app/settings/model/routing/error.tsx`
- `apps/admin/src/app/settings/model/routing/task-routing-matrix-model.ts`
- `apps/admin/src/app/settings/model/routing/task-route-card.tsx`
- `apps/admin/src/app/settings/model/routing/task-routing-matrix-workbench.tsx`
- `apps/admin/src/app/settings/model/routing/messages.zh-CN.json`
- `apps/admin/src/app/settings/model/routing/messages.en.json`
- `apps/admin/tests/adm-model-routing-task-edit-ui.test.ts`
- `.eng/test-locks/adm-model-routing-task-edit-ui-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-model-routing-task-edit-ui-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-model-routing-task-edit-ui.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`1 passed (1)`，`39 passed (39)`（5.04s，退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
3. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-MODEL-ROUTING-TASK-EDIT-UI-cross-review.md`
   - 结果：通过（`APPROVED`）
4. `node tools/accept/secret-scan.mjs`
   - 结果：零命中通过
5. 源码逐行审阅与静态扫描（`apps/admin/src/app/settings/model/routing/` 全量 8 个文件 + 测试文件 538 行）
   - 十六进制硬编码色值、`rgb/hsl`、任意像素字号与非语义 Tailwind 色板：零命中
   - 危险 DOM/脚本调用（`dangerouslySetInnerHTML`、`innerHTML`、`eval(`、`new Function`）：零命中
   - 双语消息对称性：`messages.zh-CN.json` 与 `messages.en.json` 均为 133 行、键集 100% 对称、英文无中文残留、无内部任务代号泄露

## 3. J2-04 六维清单

### 租户隔离
- `page.tsx` 通过 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session)` 进行服务端会话校验，且绝不向客户端透传原始 36 位 `tenantId` / `userId` UUID，仅传递 12 位 SHA-256 哈希前缀 `scopeKey` 并作为 `<TaskRoutingMatrixWorkbench key={`${scopeKey}:${locale}`} />` 的 React key，确保切换租户或账号时彻底重置客户端草稿状态。
- `sanitizeReceiptDisplayValue` 使用全局正则对任意 UUID 形态字符串统一脱敏为 `REDACTED-REF`。
- `PUT /api/model-routing/tasks/${encodeURIComponent(task)}` 请求体不携带客户端可控的 `tenantId`，租户归属由服务端会话权威决定。

### 权限矩阵
- 未开通本地演示租户会话被 `isUnprovisionedLocalDemoSession(session)` 分流至 `LocalDemoNotice`，不挂载可交互路由编辑矩阵。
- `BLOCK` 态依托 `@platform/core` 的 `requiresCnConsent(spec.dataLevel)` 与任务级评测门槛（`minEvalScore: 90`）、受限供应商资格标记（`restrictedVendorEligible`）执行准入拦截（`EVAL_THRESHOLD_UNMET` / `CONSENT_REQUIRED` / `ELIGIBILITY_REQUIRED`）。
- `R`、`OK`、`BUDGET` 与 `BLOCK` 态均不渲染保存/提交按钮（无 `button[type="submit"]` 与 `data-route-card-action="save"`）；`handleSave` 内部二次守卫 `if (entryBeforeSave.saving || entryBeforeSave.state !== 'EDIT') return`。
- `site`（`PUBLIC`）显式不支持 `BLOCK` 态：`isTaskStateSupported('site', 'BLOCK')` 返回 `false`，`assertSupportedTaskState` 与 `buildTaskRouteCardViewModel` 对非法组合立即抛出 `RangeError`。

### 幂等性
- `handleSave` 采用幂等 `PUT` 方法提交 `{ task, primaryEndpointKey, previousEndpointKey, scheduleVersion }`，并在请求期间设置 `saving: true` 禁用重复提交及下拉框修改。
- 全部金额与差额计算（`formatUnitPriceMicros4`、`formatSignedUnitDeltaMicros4`、`formatUsdCents2`、`formatSignedUsdCentsDelta2`、`estimateMonthlyCostCents`）均基于整数微美元（`unitMicrosUsd`）与整数美分（`cents`），无浮点精度漂移。
- `detectBlockReasonForEndpoint`、`evaluateCandidateState`、`buildTaskRouteCardViewModel` 与 `validateTaskRoutePutResponse` 均为纯函数，输出确定可复现。

### 错误处理
- `loading.tsx` 与 `error.tsx` 分别复用 `<RouteSkeleton section="settings" layout="cards" />` 与 `<RouteError section="settings" error={error} reset={reset} />`，不泄露堆栈、连接串或内部路径。
- `handleSave` 严格要求 `response.ok` 且 `validateTaskRoutePutResponse(task, payload)` 校验通过（`record.task === task`、端点存在于目录且模态匹配 `spec.modality`、且包含非空 `receiptRef` 与 `confirmedAt`）方才进入 `OK` 态。
- 非 2xx（`GATEWAY_UNAVAILABLE`）、网络异常（`NETWORK_ERROR`）或残缺响应（`UNCONFIRMED_PAYLOAD`）均停留在 `EDIT` 态、完整保留草稿选型 `candidateEndpointKey`，并以 `role="alert"` 的 `unconfirmed-save-alert` 诚实提示。
- 网关尚未连接时的顶部说明横幅采用温和的 `role="note"`，无虚假报错干扰。

### 敏感数据
- 页面 DOM 与回执展示零原始 UUID 泄露；`reply` 与 `chat`（`dataLevel: 'PERSONAL'`）正确展示由 `requiresRedaction(spec.dataLevel)` 驱动的双向脱敏标识。
- 源码与双语消息文件无任何密钥、口令、Token 或真实个人信息；`secret-scan.mjs` 扫描通过。

### 规格逐条对照（含 Tokens v2 / 无障碍 / 34 组合契约）
- **34 组合精确契约**：`site`（4 态：`R/EDIT/OK/BUDGET`）+ 其余 6 类任务（`assistant/reply/chat/image/video/check` × 5 态）= 34 个组合，参数化锁测全覆盖。
- **Tokens v2**：全目录使用语义令牌（`bg-surface`、`bg-surface-muted`、`border-line`、`text-ink`、`text-ink-muted`、`bg-info-soft`、`bg-ok-soft`、`bg-warn-soft`、`bg-danger-soft`、`bg-brand-soft`、`border-brand`、`text-brand`），零硬编码色值与任意字号。
- **无障碍与触控**：全部 `button`、`select` 与 `a[data-action-link="true"]` 均具备 `min-h-11`（>=44px）；容器配置 `min-w-0` 与 `[overflow-wrap:anywhere]` 防窄屏溢出；表单控件绑定 `label htmlFor` 与 `aria-labelledby`；语义角色区分 `role="note"`、`role="status"` 与 `role="alert"`。
- **双语对称**：`messages.zh-CN.json` 与 `messages.en.json` 键集完全对称，英文无中文残留，无内部代号泄露。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| OBS-1 | Info（非阻塞） | `apps/admin/src/app/settings/model/routing/task-routing-matrix-model.ts` (L595–601) | `OK` 态下 `activeDisplayedEndpoint` 已切换为 `confirmedEndpoint`，但 `unitPriceDeltaMicrosUsd`/`monthlyCostDeltaCents` 仍以 `baseCurrentEndpoint` 计算；当前 `OK` 态不渲染差额面板，不影响 UI 行为，后续如需复用建议显式对齐基线语义。 | 后续演进建议 |
| OBS-2 | Info（非阻塞） | `apps/admin/src/app/settings/model/routing/task-routing-matrix-model.ts` (L585–592) | `buildTaskRouteCardViewModel({ state: 'OK' })` 在未传 `savedReceipt` 时生成默认示例回执号（`RCPT-20261216-*`）供纯展示/锁测使用；工作台交互路径已严格保证仅经服务端校验回执才进入 `OK` 态，建议补充注释标明仅限无交互预览。 | 后续演进建议 |
| OBS-3 | Info（非阻塞） | `apps/admin/src/app/settings/model/routing/task-route-card.tsx` (L220) | `<form action=... method="post">` 在 JS 接管时经 `onSubmit` 改用 `fetch(..., { method: 'PUT' })`，常规路径行为正确；可按语义补充说明或保持渐进增强。 | 后续演进建议 |

## 5. 结论

经逐行源码审阅与本地门禁实测，任务 `ADM-MODEL-ROUTING-TASK-EDIT-UI` 满足 PR #1336 全部交付契约、J2-04 六维要求以及 Tokens v2 / 无障碍 / 34 组合门禁规范，未发现阻塞性或功能性缺陷（仅记录 3 项非阻塞 Info 建议），评审结论为 `APPROVED`。
