# 交叉评审报告：XR-ADM-INQ-RULES · 询盘隔离箱、自动分配规则与退信抑制工作台

- 评审任务：`XR-ADM-INQ-RULES`
- 任务编号：`ADM-INQ-RULES`（P1，PR #1374，合并提交 `154be7f3`，实现作者 `gemini-agy2`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-inq-rules`）执行，逐行核查 PR #1374（`154be7f3`）交付的独占路径文件、双语资源与锁定测试，并在本地实测门禁：

1. `apps/admin/src/app/inquiries/rules/page.tsx`（56 行）：RSC 路由入口、会话守卫 `requireSession()`、`isUnprovisionedLocalDemoSession` 本地未开通演示会话隔离、`AppShell` 挂载与 `buildScopeHashKey` 作用域键注入；
2. `apps/admin/src/app/inquiries/rules/loading.tsx`（44 行）与 `error.tsx`（58 行）：骨架屏加载边界（`aria-busy="true"`、`motion-reduce:animate-none`）与客户端错误边界（`digest` 白名单与 UUID 过滤脱敏、零错误堆栈/租户信息泄露、提供重试与返回主收件箱链接）；
3. `apps/admin/src/app/inquiries/rules/inquiry-rules-model.ts`（680 行）：纯同构领域模型（零 `'use client'`），封装 36 位 UUID 确定性脱敏、买家邮箱 PII 打码、隔离箱来源校验防混入正常收件箱数据、R-057 退信抑制零明文 SHA-256 指纹规范化、自动分配规则优先级重排/边界保护、重复路由条件校验与 PUT 序列化；
4. `apps/admin/src/app/inquiries/rules/inquiry-rules-dialog.tsx`（177 行）：原生 `<dialog>` 桌面居中模态 + 移动底部弹层双形态容器（`showModal()`、`aria-labelledby`/`aria-describedby`、零冗余 `role="dialog"`/`aria-modal`、`closedby` 锁定、Escape 关闭与焦点精准回退、`safe-area-inset-bottom`）；
5. `apps/admin/src/app/inquiries/rules/inquiry-rules-workbench.tsx`（308 行）：工作台容器、KPI 概览卡、`aria-live="polite"` 播报器、三组资源独立 `AbortController` 加载与状态协调；
6. `apps/admin/src/app/inquiries/rules/quarantine-box-panel.tsx`（501 行）：隔离箱四态、放行回到主收件箱（`POST .../release` + 回执 + `/inquiries` 跳转入口）、确认垃圾原生 `<dialog>` 二次确认（支持可选同步加入抑制名单 `POST .../spam`）；
7. `apps/admin/src/app/inquiries/rules/assignment-rules-panel.tsx`（793 行）：默认兜底负责人、新增/编辑/删除规则表单与重复条件拦截、指针拖拽排序 + 无障碍键盘“上移/下移”按钮（`ArrowUp`/`ArrowDown`、`min-h-11`）、`PUT /api/merchant/inquiry-rules` 保存与回读顺序一致性；
8. `apps/admin/src/app/inquiries/rules/suppression-list-panel.tsx`（402 行）：退信与投诉抑制名单四态、R-057 零明文哈希指纹展示、`<search>` 关键词筛选、原生 `<dialog>` 风险二次确认移除（`DELETE /api/merchant/suppressions`）；
9. `apps/admin/src/app/inquiries/rules/messages.zh-CN.json` 与 `messages.en.json`：中英双语字典键集递归对称；
10. `.eng/test-locks/adm-inq-rules-tests.json` 与锁定测试 `apps/admin/tests/adm-inq-rules.test.ts`（1222 行，9 项用例）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`page.tsx` 通过 `requireSession()` 鉴权并由 `buildScopeHashKey(session.tenantId, session.userId, locale)` 生成作用域 `key` 挂载 `<InquiryRulesWorkbench key={scopeKey} locale={locale} />`，确保切换租户/用户/语言时完整卸载重建并清空内存状态；未开通本地演示会话由 `isUnprovisionedLocalDemoSession` 拦截渲染 `LocalDemoNotice`；客户端请求不透传自定义 `tenantId`，依赖服务端会话隔离；`parseQuarantineListPayload` 额外校验隔离箱来源标识防止普通收件箱数据误混入。
- [x] **权限矩阵**：只读角色（`userRole === 'viewer'`、服务端 `canWrite === false` 或 `role === 'viewer'` 或响应 `401`/`403`）统一触发 `isReadOnly` 状态，展示 `data-readonly-banner="true"` 权限说明并禁用隔离箱放行/确认垃圾、规则新增/编辑/删除/拖拽/上下移/保存及抑制名单移除按钮。
- [x] **幂等性**：`busyKey`、`submittingSpam`、`saving`、`removing` 并发防重入锁在写请求提交期间禁用相关按钮，并对原生 `<dialog>` 设置 `preventDismiss`（`closedby="none"` + `cancel` 事件 `preventDefault()`），避免重复提交或中途关闭造成状态不一致；取消/Escape 关闭二次确认弹窗时 0 次写请求。
- [x] **错误处理**：三组面板完整区分 `loading` 骨架态、`ready` 数据态、真实 200 空列表 `empty` 态、`404`/`501` `not_connected` 接口未接入诚实态（绝不伪装成空列表）、`401`/`403` `forbidden` 受限态、`500`/网络异常 `error` 可重试态（`role="alert"`）；`error.tsx` 通过 `SAFE_DIGEST_RE` 与 `EMBEDDED_UUID_RE` 严格脱敏 `digest` 并绝不输出 `error.message` 或堆栈。
- [x] **敏感数据**：`redactRawUuids`、`toShortEntityRef`、`toDomSafeKey` 全链路脱敏 36 位原始 UUID；`maskEmailForDisplay` 与 `redactPlaintextEmails` 对买家姓名、公司、摘要及命中原因详情中的明文邮箱打码；`normalizeSuppressionRecord` 严格落实 R-057 零明文防线（即使原始输入含明文 `email` 或 `@` 形态 `id`，输出对象也仅保留掩码提示与 64 位 SHA-256 哈希指纹显示）；密钥扫描 0 命中。
- [x] **规格逐条对照**：完整覆盖询盘隔离箱放行/确认垃圾（可选同步抑制）、地区/品类自动分配规则增删改与优先级重排（指针拖拽 + 键盘 `ArrowUp`/`ArrowDown` + 上下移按钮）、默认兜底负责人、退信抑制名单 `<search>` 筛选与移除二次确认；Tokens v2 零硬编码 hex/rgb/hsl、零非语义 Tailwind 色板、零 `100vw`；原生 `<dialog>` 零冗余 `role="dialog"`/`aria-modal`；1440 桌面 `<table>` + 390 移动卡片双形态、`min-h-11`（>=44px）触控目标；双语字典递归对称且零英文中文残留与内部编号泄露。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或阻塞性缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 / 建议 | `apps/admin/src/app/inquiries/rules/inquiry-rules-model.ts:464-465`、`apps/admin/src/app/inquiries/rules/inquiry-rules-workbench.tsx:32` | `parseInquiryRulesPayload` 在服务端未显式下发 `role`/`canWrite` 时缺省回退为 `'admin'` / `true`，且 `InquiryRulesWorkbench` 的 `userRole` 默认值也为 `'admin'`。虽服务端写接口 `401`/`403` 可拦截越权并触发 `onForceReadOnly()`，但建议后续对接真实后端时确保响应显式下发字段，并将客户端缺省值收紧为最小权限 `'viewer'` / `false`。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/inquiries/rules/quarantine-box-panel.tsx:85-89,122-130`、`apps/admin/src/app/inquiries/rules/assignment-rules-panel.tsx:268-272`、`apps/admin/src/app/inquiries/rules/suppression-list-panel.tsx:70-77` | 写请求（`POST .../release`、`POST .../spam`、`PUT /api/merchant/inquiry-rules`、`DELETE /api/merchant/suppressions`）已做前端并发锁防重入，但未附带显式 `Idempotency-Key` 请求头；建议后端接入真实持久化写接口时配套幂等键校验与客户端重试复用。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/inquiries/rules/quarantine-box-panel.tsx:182-184`、`apps/admin/src/app/inquiries/rules/suppression-list-panel.tsx:93-95` | 确认垃圾/移除抑制提交发生网络异常（`catch` 分支）时，弹窗保持打开，但错误提示仅渲染在弹窗背后的主面板区域，用户在顶层 `<dialog>` 关闭前可能无法即时看到告警。建议后续在弹窗内同步渲染提交失败告警。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/inquiries/rules/assignment-rules-panel.tsx:452,478,504` | 三个 `<select>` 控件静态携带 `data-error="rule-form-error"` 属性（无障碍语义上 `aria-invalid` 与 `aria-describedby` 已正确按条件动态切换）。建议后续改为仅在对应字段校验失败时附着该 `data-error` 属性。 | 读代码推断 | 无需阻塞（留作后续强化建议） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-inq-rules-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定单元测试实测：`pnpm --filter @platform/admin exec vitest run tests/adm-inq-rules.test.ts` → `Test Files 1 passed (1)`，`Tests 9 passed (9)`
- 类型检查：`pnpm --filter @platform/admin typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-INQ-RULES-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy2", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": [] }`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6122 个文件，0 处疑似密钥`
