# 独立交叉评审报告：CT-NEW-SKU-BATCH-GATE

- **评审任务 ID**：`XR-CT-NEW-SKU-BATCH-GATE`
- **原任务 ID**：`CT-NEW-SKU-BATCH-GATE`（P1，PR #1358，合并提交 `93b2e111`，锁测清单 `.eng/test-locks/ct-new-sku-batch-gate-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实测记录

已完整审阅 `apps/admin/src/app/products/new-sku/` 下全部源码、双语字典与锁定验收测试：

- `apps/admin/src/app/products/new-sku/page.tsx`
- `apps/admin/src/app/products/new-sku/loading.tsx`
- `apps/admin/src/app/products/new-sku/error.tsx`
- `apps/admin/src/app/products/new-sku/new-sku-model.ts`
- `apps/admin/src/app/products/new-sku/new-sku-workbench.tsx`
- `apps/admin/src/app/products/new-sku/batch-preflight-panel.tsx`
- `apps/admin/src/app/products/new-sku/trilingual-copy-panel.tsx`
- `apps/admin/src/app/products/new-sku/messages.en.json`
- `apps/admin/src/app/products/new-sku/messages.zh-CN.json`
- `apps/admin/tests/ct-new-sku-batch-gate.test.ts`
- `.eng/test-locks/ct-new-sku-batch-gate-tests.json`

核验命令实测记录：

| 命令 | 结果 |
| --- | --- |
| `node tools/eng/collab.mjs verify-tests .eng/test-locks/ct-new-sku-batch-gate-tests.json` | `ok: true, checked: 1, mismatches: []` |
| `./node_modules/.bin/vitest run tests/ct-new-sku-batch-gate.test.ts`（复用主仓依赖） | `Test Files 1 passed (1)`，`Tests 10 passed (10)`（2.41s） |
| `./node_modules/.bin/tsc -p tsconfig.json --noEmit`（复用主仓依赖） | 退出码 `0`（零类型错误） |
| 静态扫描硬编码色值 / 原始调色板类名 / 危险 API | 均零命中 |

## 2. J2-04 六维必查项核验

### 租户隔离
`page.tsx` 声明 `export const dynamic = 'force-dynamic'` 并首先执行 `await requireSession()` 与 `isUnprovisionedLocalDemoSession(session)`；未开通本地演示工作区仅渲染 `LocalDemoNotice`，绝不渲染工作台。原始 `session.tenantId` 与 `session.userId` 经 `buildNewSkuWorkspaceContext`（`redactUuidRef`）脱敏为 `WSP-*` / `ACT-*` 后才传入客户端组件。全部请求均指向租户隔离的 `/api/merchant/*` 端点，动态路径参数统一使用 `encodeURIComponent` 并设置 `cache: 'no-store'`。

### 权限矩阵
未认证访问由 `requireSession()` 拦截；未开通工作区由 `isUnprovisionedLocalDemoSession(session)` 阻断；前端不绕过后端授权，不伪造保存或上架成功状态。服务端 RBAC 与跨租户校验由对应 `/api/merchant/*` 路由承担。

### 幂等性
- 单品提交（`new-sku-workbench.tsx`）：`handleSaveDraft` 与 `handlePublishActive` 均通过 `submittingAction !== null` 防止双击重入；首次 `POST /api/merchant/products` 返回 `createdRawProductId` 后，后续草稿保存与上架均复用 `PATCH /api/merchant/products/{id}/basic`。
- 批量预检提交（`batch-preflight-panel.tsx`）：`handleSubmitQualifiedBatch` 通过 `submitting` 防重入，且仅提交 `summary.publishPayload`（仅包含 `QUALIFIED` 条目，严禁混入 `BELOW_THRESHOLD` 或 `FIELD_ANOMALY`）。
- 三语文案保存（`trilingual-copy-panel.tsx`）：`handleSaveCurrentLocale` 提交 `{ expected, next }` 乐观并发载荷并显式处理 `409 Conflict`；AI 草稿请求通过 `checkingAi` 防重入。

### 错误处理
`error.tsx` 使用 `role="alert"` 提供恢复重试（`reset`）与返回产品列表入口，严禁向 DOM 输出原始 `error.message`、`stack` 或 36 位 UUID `digest`。遵循 B-005 诚实降级铁律：单品保存/上架、批量发布、三语文案保存与 AI 文案生成接口返回 `404` / `501`（及 AI 的 `503`）时，仅展示降级/手填提示并保留用户已填内容，绝不伪造成功或自动翻译结果。各 `useEffect` 数据拉取均配备 `AbortController` 取消清理。

### 敏感数据
`new-sku-model.ts` 提供 `redactUuidRef`（前缀 `WSP` / `ACT` / `PRD` / `AST` / `CAT` / `VAR` / `BAT`）与 `sanitizeDisplayText`（内联 36 位 UUID 替换为 `REF-*`），确保 DOM 与客户端状态不暴露原始 UUID。静态扫描未发现 `dangerouslySetInnerHTML`、`innerHTML`、`eval`、`new Function`、`window.alert`、`window.confirm` 或 `console.log`。

### 规格逐条对照
对照 UI-CT-03 / B4-08 / B-005 及 Tokens v2 / 无障碍规范逐项核验：
1. 行业包差异化门槛（`lighting` 80、`appliance` 85 等）与四维整数完整度评分（0..100）计算准确；低于门槛严格锁定上架并列出缺项，同时允许先存草稿。
2. 批量导入（TSV / JSON 行）预检精准分流 `QUALIFIED` / `BELOW_THRESHOLD` / `FIELD_ANOMALY`，发布载荷严禁混入不合格项。
3. 三语（`en` / `zh-CN` / `zh-TW`）标签页独立读取与 PUT 保存，支持 `ArrowRight` / `ArrowLeft` / `Home` / `End` 键盘导航，产品文件资产复用且资产 ID 脱敏。
4. Tokens v2 零硬编码色值、零原始调色板类名；`loading.tsx` 使用 `aria-busy="true"` 与 `motion-reduce:animate-none`；交互控件均满足 `min-h-11` 触控目标；双语字典对称且英文界面零中文残留。

## 3. 发现清单表

| 编号 | 严重度 | 位置 | 描述 | 处理状态 |
| --- | --- | --- | --- | --- |
| — | 无阻断缺陷 | — | 未发现安全、隔离、权限、幂等、诚实降级或无障碍阻断缺陷。 | — |
| N-1 | 信息（非阻断） | `apps/admin/tests/ct-new-sku-batch-gate.test.ts` | vitest 运行期间 stderr 打印若干 React `act(...)` 环境未配置告警，不影响断言与业务行为。 | 建议后续单测维护时补齐测试环境配置 |

结论：`APPROVED`。
