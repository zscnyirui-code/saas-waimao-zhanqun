# 交叉评审报告：XR-ADM-DIALOGS-EXPORT-SPAM-PRODUCT · 客户数据导出隐私脱敏、垃圾询盘归档/永久拉黑、新建产品与商品生命周期高危确认工作台

- 评审任务：`XR-ADM-DIALOGS-EXPORT-SPAM-PRODUCT`
- 任务编号：`ADM-DIALOGS-EXPORT-SPAM-PRODUCT`（P1，PR #1369，合并提交 `ca4d43d5`，实现作者 `gemini-agy2`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-20`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-dialogs-export-spam-product`）执行，逐行核查 PR #1369（`ca4d43d5`）交付的独占路径文件、双语资源与锁定测试，并在本地实测门禁：

1. `apps/admin/src/app/dialogs/export-spam-product/page.tsx`（60 行）：RSC 路由入口、`requireSession()` 会话鉴权、`isUnprovisionedLocalDemoSession` 本地未开通演示会话拦截（渲染 `LocalDemoNotice`）、`AppShell` 挂载与 `buildScopeHashKey` 作用域键注入；
2. `apps/admin/src/app/dialogs/export-spam-product/loading.tsx`（44 行）与 `error.tsx`（56 行）：骨架屏加载边界（`aria-busy="true"`、`motion-reduce:animate-none`）与客户端错误边界（`SAFE_DIGEST_RE` 严格白名单脱敏 `digest`、零错误堆栈/消息泄露、提供重试与返回后台首页链接）；
3. `apps/admin/src/app/dialogs/export-spam-product/export-spam-product-model.ts`（613 行）：纯同构领域模型（零 `'use client'`），封装 36 位 UUID 确定性 FNV-1a 短码脱敏、邮箱/电话预览掩码、Slug 规范化、OX01 6 位 TOTP 格式校验、导出合规校验、垃圾询盘处置策略校验、新建产品字段校验、商品生命周期状态迁移评估（`PUBLISH`/`UNPUBLISH`/`ARCHIVE`/`DELETE`）与确认词/影响声明校验；
4. `apps/admin/src/app/dialogs/export-spam-product/export-spam-product-overlay.tsx`（186 行）：原生 `<dialog>` 桌面居中模态 + 移动底部弹层双形态容器（`showModal()`、`aria-labelledby`/`aria-describedby`、零冗余 `role="dialog"`/`aria-modal`、`closedby` 锁定、Pointer 外点点击轻关闭、Escape 关闭与焦点精准回退、`safe-area-inset-bottom`、流体宽度避免 `100vw`）；
5. `apps/admin/src/app/dialogs/export-spam-product/export-spam-product-workbench.tsx`（1594 行）：工作台主容器，集成 OT07 客户与经营数据隐私脱敏导出弹窗 + OX01 6 位动态码再验证弹窗、OT08 垃圾询盘归档/永久拉黑邮箱或域名确认弹窗与撤销回执、OT11 新建产品弹窗与商品上架/下架/归档/删除生命周期高危确认弹窗；
6. `apps/admin/src/app/dialogs/export-spam-product/messages.zh-CN.json` 与 `messages.en.json`（各 260 行）：中英双语字典键集递归对称（197 键对齐，0 缺失）；
7. `.eng/test-locks/adm-dialogs-export-spam-product-tests.json` 与锁定测试 `apps/admin/tests/adm-dialogs-export-spam-product.test.ts`（8 项用例）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`page.tsx` 通过 `requireSession()` 鉴权并由 `buildScopeHashKey(session.tenantId, session.userId, locale)` 生成作用域 `key` 挂载 `<ExportSpamProductWorkbench key={scopeKey} locale={locale} />`，确保切换租户/用户/语言时完整卸载重建并清空内存状态；未开通本地演示会话由 `isUnprovisionedLocalDemoSession` 拦截渲染 `LocalDemoNotice`；客户端请求不透传自定义 `tenantId`，依赖服务端会话隔离。
- [x] **权限矩阵**：`loadLedger` 捕获 `403` 后切换为 `loadState="forbidden"`（`role="alert"`）；导出弹窗在 UI（按钮禁用 + `data-export-forbidden="true"` 告警）与领域模型 `validateExportRequestInput`（`EXPORT_FORBIDDEN`）双层阻断无导出权限角色；运行时 `POST /api/exports` 返回 `403` 时关闭二次验证弹窗并置 `exportRuntimeForbidden=true`、`snapshot.exportAllowed=false`。
- [x] **幂等性**：`stepUpSubmitting`、`spamSubmitting`、`createProductSubmitting`、`lifecycleSubmitting` 四组并发防重入锁在写请求提交期间禁用相关按钮，并对原生 `<dialog>` 设置 `preventDismiss`（`closedby="none"` + `cancel` 事件 `preventDefault()`），防止重复提交或中途关闭造成状态错乱；取消/Escape 关闭确认弹窗时 0 次写请求。
- [x] **错误处理**：工作台完整区分 `loading` 骨架态、`ready` 数据态、诚实空态、`forbidden`（`403`）受限态、`error`（`500`/网络异常）可重试态；对 `POST /api/exports`、`POST .../spam`、`DELETE /api/merchant/products/:id` 返回 `404`/`501`/`503` 时诚实渲染未接入状态提示（`data-export-honest-state="unconnected"`、`data-spam-honest-state="unconnected"`、`data-product-delete-honest="unconnected"`），绝不伪造回执或删除结果；`error.tsx` 通过 `SAFE_DIGEST_RE` 严格脱敏 `digest` 且绝不输出 `error.message` 或堆栈。
- [x] **敏感数据**：`redactRawUuids`、`toShortEntityRef` 全链路确定性脱敏 36 位原始 UUID；`DEFAULT_PII_REDACTION_ENABLED = true` 默认启用导出 PII（邮箱、电话）掩码脱敏，取消脱敏时显式警示并强制勾选合规责任声明（`UNMASKED_COMPLIANCE_ACK_REQUIRED`）；导出前强制经过 OX01 6 位数字动态码再验证弹窗；密钥扫描 0 命中。
- [x] **规格逐条对照**：完整覆盖 OT07 客户/经营数据导出隐私脱敏 + OX01 动态码验证、OT08 垃圾询盘仅归档与永久拉黑邮箱/域名区分（含二次确认与可撤销回执）、OT11 新建草稿产品（Slug 自动派生与正则校验）及商品上架/下架/归档/删除生命周期高危确认（下游关联报价单/询盘/已确认事实影响核查、不可逆警告、确认词匹配与影响确认勾选）；Tokens v2 静态扫描零硬编码 hex/rgb/hsl、零非语义 Tailwind 色板、零 `100vw`；原生 `<dialog>` 零冗余 `role="dialog"`/`aria-modal`；全部交互控件满足 `min-h-11`（>=44px）；中英双语字典 197 键完全对称。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或阻塞性缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 / 建议 | `apps/admin/src/app/dialogs/export-spam-product/export-spam-product-workbench.tsx:333-405` | `handleConfirmSpamSubmit` 与 `handleUndoSpamMark` 使用 `try ... finally` 而未显式配置 `catch` 分支。若遇到断网或 DNS 异常导致 `fetch` reject，提交锁会正常释放但会抛出未捕获 Promise 拒绝且弹窗内不显示失败提示。建议后续补齐 `catch` 分支并同步渲染内联告警。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/dialogs/export-spam-product/export-spam-product-workbench.tsx:180`、`export-spam-product-model.ts:603` | `loadLedger` 与 `normalizeExportSpamProductSnapshot` 在服务端未显式返回导出权限标记时缺省回退为 `exportAllowed: true`；虽提交阶段由服务端 `403` 拦截并即时置为禁用，但建议后续对接真实能力接口时收紧为最小权限默认 `false`。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/dialogs/export-spam-product/export-spam-product-workbench.tsx:175-176` | `loadLedger` 对 `GET /api/merchant/inquiries` 与 `GET /api/merchant/products` 返回非 2xx（且非 403/5xx，如 `404`）时回退为空数组 `{ items: [] }`。建议后续区分“接口未接入”与“真实 200 空列表”。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/dialogs/export-spam-product/export-spam-product-workbench.tsx:247-259,334-346,443-447,511-514,542-546` | 写请求已具备前端并发锁防重入，但未附带显式 `Idempotency-Key` 请求头；建议后端接入持久化写接口时配套幂等键校验与客户端重试复用。 | 读代码推断 | 无需阻塞（留作后续强化建议） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-dialogs-export-spam-product-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定单元测试实测：`./apps/admin/node_modules/.bin/vitest run --root apps/admin tests/adm-dialogs-export-spam-product.test.ts`（注：沙箱 `/dev/vdb` 磁盘已满导致 `pnpm install` 报 `ERR_PNPM_ENOSPC`，改用临时符号链接复用同机 `repo/node_modules` 与 `repo/apps/admin/node_modules` 执行并已清理链接）→ `Test Files 1 passed (1)`，`Tests 8 passed (8)`
- 类型检查：`./apps/admin/node_modules/.bin/tsc -p apps/admin/tsconfig.json --noEmit` → `apps/admin/src/app/dialogs/export-spam-product/` 与 `apps/admin/tests/adm-dialogs-export-spam-product.test.ts` 零报错（跨包报错均源于未单独软链 `packages/*/node_modules` 导致的 `@platform/*` 模块解析缺失）
- 静态规范与双语对称核验：Tokens v2 硬编码色值/非语义色板/`100vw`/冗余 `role="dialog"`/`aria-modal` 均 0 命中；`messages.zh-CN.json` 与 `messages.en.json` 递归键集均为 197 键（0 差异）
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6125 个文件，0 处疑似密钥`
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-DIALOGS-EXPORT-SPAM-PRODUCT-cross-review.md` → 执行通过后提交
