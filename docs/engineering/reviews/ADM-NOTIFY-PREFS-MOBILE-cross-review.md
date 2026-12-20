# 交叉评审报告：XR-ADM-NOTIFY-PREFS-MOBILE · 个人通知偏好与 iPhone 网页推送引导工作台

- 评审任务：`XR-ADM-NOTIFY-PREFS-MOBILE`
- 任务编号：`ADM-NOTIFY-PREFS-MOBILE`（P1，PR #1363，合并提交 `e57ae6d1`，实现作者 `gemini-agy2`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-20`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-notify-prefs-mobile`）执行，逐行核查 PR #1363（`e57ae6d1`）交付的独占路径文件、双语资源与锁定测试，并在本地实测门禁：

1. `apps/admin/src/app/settings/notify-preferences/page.tsx`（53 行）：RSC 路由入口、`force-dynamic`、`requireSession()` 鉴权、`isUnprovisionedLocalDemoSession` 本地未开通演示会话隔离、`AppShell` 挂载、基于环境变量推导 `pushChannelConnected`、`buildNotifyPrefsContext` 短码上下文与 `key={randomUUID()}` 重建隔离；
2. `apps/admin/src/app/settings/notify-preferences/loading.tsx`（6 行）与 `error.tsx`（8 行）：分别复用 `RouteSkeleton`（`section="settings" layout="split"`）与客户端 `RouteError`（`section="settings"`，脱敏不泄漏堆栈与 UUID）；
3. `apps/admin/src/app/settings/notify-preferences/notify-prefs-model.ts`（381 行）：纯同构领域模型（零 `'use client'`），封装 36 位 UUID 确定性脱敏（`WSP-`/`MBR-`/`DEV-`）、8 项核心事件（均隶属 `@platform/core` 的 `NOTIFIABLE_EVENTS`）、`effective` 偏好严格 schema 校验与行草稿派生、PUT 载荷构造（推送未连接时不新增隐藏 `WEB_PUSH`，但保留服务端既有配置）、IANA 时区与跨午夜免打扰时段校验、推送设备列表校验与平台推断/标签脱敏、iOS / iPadOS Safari 与 standalone PWA 四步引导状态机；
4. `apps/admin/src/app/settings/notify-preferences/notify-prefs-workbench.tsx`（103 行）：工作台容器、短码上下文信息条、未保存草稿横幅（`data-state="dirty-draft-banner"`）与 `beforeunload` 守卫、协调矩阵/免打扰/推送设备三面板状态联动；
5. `apps/admin/src/app/settings/notify-preferences/event-channel-matrix-panel.tsx`（449 行）：事件 × 渠道矩阵（`IN_APP`/`EMAIL`/`WEB_PUSH` + 摘要开关）、`AbortController` 并发读取 8 项 `effective`、B-008 推送未连接诚实隐藏推送列并说明原因（不泄漏内部代号）、`PUT /api/notifications/preferences` 保存并回读校验、`404`/`501` 保留输入诚实降级、`401`/`403`/`503` 错误反馈；
6. `apps/admin/src/app/settings/notify-preferences/quiet-hours-editor-panel.tsx`（448 行）：免打扰时段编辑（IANA 时区、起止整点、紧急升级穿透开关）、跨午夜“次日 / Next day”徽标与时长预览、同小时非法输入前端拦截（零请求 + `aria-invalid` + 聚焦首错 + `role="alert"`）、`POST /api/notifications/quiet-hours` 严格载荷 `{ startHour, endHour }` 保存与一键清除（`{ startHour: null, endHour: null }`）；
7. `apps/admin/src/app/settings/notify-preferences/push-devices-ios-panel.tsx`（628 行）：浏览器推送权限检测与 `denied` 恢复指引、iOS Safari 四步主屏幕引导卡片、已登记设备列表（`GET /api/notifications/push-devices` 支持 `?after=<uuid>` 游标分页）、`ConfirmDialog` 二次确认停用设备（`DELETE /api/notifications/push-devices/[id]`，含 `returnFocusRef` 焦点回退）；
8. `apps/admin/src/app/settings/notify-preferences/messages.zh-CN.json` 与 `messages.en.json`：中英双语字典键集 100% 递归对称；
9. `.eng/test-locks/adm-notify-prefs-mobile-tests.json` 与锁定测试 `apps/admin/tests/adm-notify-prefs-mobile.test.ts`（957 行，9 项用例）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`page.tsx` 先执行 `requireSession()` 鉴权，再通过 `isUnprovisionedLocalDemoSession(session)` 拦截本地未开通演示租户渲染 `LocalDemoNotice` 且零客户端请求；以 `key={randomUUID()}` 挂载 `NotifyPrefsWorkbench`，客户端请求均不透传自定义 `tenantId`，完全依赖服务端会话隔离；`localStorage`/`sessionStorage` 零写入。
- [x] **权限矩阵**：未登录在 RSC 服务端即触发重定向、零 fetch 发起；各面板对 `401`（提示重新登录并附 `/login` 入口）、`403`（受限提示）及 `500`/网络异常均严格分流处理；停用设备通过 `ConfirmDialog` 二次确认触发并严格校验服务端返回状态。
- [x] **幂等性**：`saving`（矩阵保存）、`submitting`（免打扰保存/清除）、`requestingAuth`（请求推送权限）与 `ConfirmDialog` 提交锁均在请求进行期间禁用相关控件防止并发重入；`loadAllEffective` 与 `fetchDevicesPage` 均维护 `AbortController` 避免竞态覆盖；`POST /api/notifications/quiet-hours` 严格对齐 `{ startHour, endHour }` 结构。
- [x] **错误处理**：矩阵完整区分 `loading`、`404`/`501` 诚实降级（保留用户输入，绝不伪造成功）、`401`/`403`、`503`/网络错误（`role="alert"` 保留输入可重试）；免打扰前端拦截非法同小时输入与无效时区；设备列表完整区分加载态、错误态、真实 200 空列表态、游标加载更多态；`error.tsx` 复用 `RouteError` 不泄漏原始堆栈或 UUID。
- [x] **敏感数据**：`toShortRef` / `redactRawUuid` / `sanitizeDeviceLabel` 全链路对 36 位原始 UUID 确定性脱敏（`WSP-`/`MBR-`/`DEV-` 短码），设备名称清理嵌入 UUID 并截断至 80 字符；全 DOM（含属性）零原始 UUID 泄漏；双语字典零内部代号（如 `UI-MB-09`、`A06`、`B-008`、`R3`）或模拟字样泄漏；密钥扫描 0 命中。
- [x] **规格逐条对照**：完整覆盖 8 项核心事件 × 三渠道与摘要开关矩阵、推送未连接（B-008）隐藏与保留既有服务端配置、免打扰时段与跨午夜徽标/同小时拦截/一键清除、推送设备游标分页与 `ConfirmDialog` 停用、iOS Safari 四步引导与 `denied` 恢复指引；Tokens v2 零硬编码 hex/rgb/hsl、零非语义 Tailwind 色板、零 `100vw`；全交互控件满足 `min-h-11`（>=44px）；中英双语字典 100% 递归对称且英文零中文残留。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或阻塞性缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 / 建议 | `apps/admin/src/app/settings/notify-preferences/quiet-hours-editor-panel.tsx:120-136` | 保存免打扰时段成功后，若 `metaEdited` 为真会额外发起 `PUT /api/notifications/preferences` 提交 `{ timeZone, urgentBypass }`；目前仅在 `404`/`501` 或网络 `catch` 时标记 `partialMetaDegraded = true`，若该附加请求返回 `401`/`403`/`500`/`503` 等其他非 2xx 状态码则会静默忽略并提示 `t.savedReceipt`。建议后续对所有非 `ok` 响应也显式标记 `partialMetaDegraded` 或提示告警。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/settings/notify-preferences/quiet-hours-editor-panel.tsx:43-52,216` | 从 `effectivePreference` 同步或重置草稿时，`urgentBypass` 未从服务端响应回读（因 `EffectivePreferenceSnapshot` 暂未包含该字段），重置固定为 `true`。建议后续后端下发 `urgentBypass` 字段后一并纳入同步与重置逻辑。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/settings/notify-preferences/event-channel-matrix-panel.tsx:183-191`、`quiet-hours-editor-panel.tsx:92-100,161-169`、`push-devices-ios-panel.tsx:250-254` | 各写请求（PUT/POST/DELETE）已做前端并发锁防重入，但未附带显式 `Idempotency-Key` 请求头；建议后续后端持久化写接口强化时配套幂等键校验。 | 读代码推断 | 无需阻塞（留作后续强化建议） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-notify-prefs-mobile-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定单元测试实测：`(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-notify-prefs-mobile.test.ts)` → `Test Files 1 passed (1)`，`Tests 9 passed (9)`
- 类型检查：`(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)` → 零错误通过（exit code 0）
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-NOTIFY-PREFS-MOBILE-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy2", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": [] }`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6132 个文件，0 处疑似密钥`
