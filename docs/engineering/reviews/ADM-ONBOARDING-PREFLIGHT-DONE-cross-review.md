# 独立交叉评审报告：ADM-ONBOARDING-PREFLIGHT-DONE

- 评审任务 ID：`XR-ADM-ONBOARDING-PREFLIGHT-DONE`
- 被评审任务 ID：`ADM-ONBOARDING-PREFLIGHT-DONE`（P1 / PR #1341 / 合并提交 `a7616546`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审日期：`2026-12-20`
- 评审结论：`APPROVED`
- 基线提交：`7da8196d`
- 锁单文件：`.eng/test-locks/adm-onboarding-preflight-done-tests.json`
- 锁定测试：`apps/admin/tests/adm-onboarding-preflight-done.test.ts`
- 审查范围：`apps/admin/src/app/onboarding/preflight/` 全部 10 个文件（`page.tsx`、`loading.tsx`、`error.tsx`、`preflight-done-model.ts`、`preflight-done-workbench.tsx`、`inquiry-channel-selector.tsx`、`preflight-checklist-panel.tsx`、`post-publish-done-panel.tsx`、`messages.zh-CN.json`、`messages.en.json`）

## J2-04 六维清单

| 维度 | 状态 | 核查证据 |
|---|---|---|
| 租户隔离 | 通过 | `page.tsx` 通过 `requireSession()` 执行 SSR 会话守卫（未登录重定向 `/login` 零 fetch）并通过 `isUnprovisionedLocalDemoSession(session)` 隔离未初始化演示工作区；客户端所有 `fetch` 均使用 `mode: 'same-origin'` 与 `cache: 'no-store'`，请求体不携带客户端可控的 `tenantId`/`siteId`；`normalizeRemediationHref()` 以严格白名单限制修复跳转路径（`/facts`、`/editor`、`/site/domains`、`/settings/ai/consent`、`/settings`、`/seo`）。 |
| 权限矩阵 | 通过 | 未登录访问直接重定向 `/login`；`GET /api/merchant/kyb/status` 返回 403 时诚实标为 `kybState.phase = 'error'` 并映射为待办状态 `unknown`，绝不伪造 `completed`。 |
| 幂等性 | 通过 | `loadChannels`、`loadChecklist`、`loadPostPublishTodos` 均配备 `AbortController` 与单调递增序号（`channelSeqRef`、`checklistSeqRef`、`todosSeqRef`），并在卸载时中止在途请求防止竞态；确认保存与发布动作均设有进行中禁用守卫（`disabled={confirmState === 'saving'}`、`if (!checklistEvaluation.canPublish \|\| isPublishing) return`）；重新核验前清空 `serverPublishBlockers` 与 `publishError`。 |
| 错误处理 | 通过 | `error.tsx` 声明 `'use client'`，渲染 `role="alert"` 并仅输出符合 `/^[A-Za-z0-9_-]{4,40}$/` 的 `digest`；发布前任一必检数据接口（质检、域名、询盘设置）失败均严格失败关闭（`overallState = 'error'`、`canPublish = false`）；`POST /api/notifications/inquiry-escalation` 失败置 `unconfirmed` + `role="alert"`；`POST /api/releases` 503/异常保持当前态 + `role="alert"`，422 `validation_failed` 切入 `qahold` 并列出修复链接；仅 HTTP 2xx 且 `ok: true` 才切入 `done`。 |
| 敏感数据 | 通过 | `redactUuidText()` 将文本中内嵌的 36 位 UUID 脱敏为 `#XXXXXX` 短码（覆盖 `pointer`、`message`、`hostname`、`label`）；`toShortRef()` 将发布 ID 格式化为 `REL-XXXXXX`；`error.tsx` 不回显 `error.message`、`stack` 或连接串；源码与双语资源未包含凭据或内部代号泄漏。 |
| 规格逐条对照 | 通过 | 覆盖 `/onboarding/preflight` 会话守卫与 AppShell 挂载、`loading.tsx`（`aria-busy`、`motion-reduce:animate-none`）、`'use client' error.tsx`、w9 询盘渠道选择（站内基线常驻、邮件即时/摘要、Web Push、外部网关沙箱/未接通诚实告知、超时阈值校验）、w10 四柱必检（`qa_report`、`legal_agreement`、`domain`、`contact_info`）、`qahold` 阻断与修复直达链接、受控发布与 `done`（发布回执与 4 项真实待办派生）；Tokens v2 零硬编码色值与任意字号；全部交互控件满足 `min-h-11`（>=44px）；`zh-CN`/`en` 键集对齐且 `en` 零中文与全角标点。 |

## 发现清单表

| 编号 | 级别 | 位置 | 发现描述 | 处置建议 |
|---|---|---|---|---|
| F-01 | 建议（非阻断） | `apps/admin/src/app/onboarding/preflight/preflight-done-workbench.tsx:366-380` | 点击「确认询盘接收设置」时仅将 `{ remindMinutes, escalateMinutes }` 提交至 `POST /api/notifications/inquiry-escalation`，邮件/Web Push 开关与摘要模式仅更新组件本地状态（与锁定测试契约一致）。 | 后续若需将通知偏好开关持久化，可补充联动 `POST/PUT /api/notifications/preferences` 并配套更新契约与测试。 |
| F-02 | 建议（非阻断） | `apps/admin/src/app/onboarding/preflight/preflight-done-workbench.tsx:495` | `buildPostPublishTodos` 中 `channelsConfirmed` 判定为 `confirmState === 'confirmed' \|\| channelPhase === 'ready'`，当用户修改渠道开关使 `confirmState` 重置为 `'idle'` 且未重新保存时，只要初始加载为 `'ready'` 仍可能显示为已完成。 | 可在后续迭代中增加 `hasDirtyChannelEdits` 标志位，使未保存变更期间诚实显示为 `pending`。 |

无 P0 / P1 / P2 阻断性缺陷。

## 核验命令实测记录

1. 测试锁校验：
   ```bash
   node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-onboarding-preflight-done-tests.json
   ```
   结果：`{"ok": true, "checked": 1, "mismatches": []}`（exit 0）。

2. 单元测试与类型检查（复用主仓同提交 `7da8196d` 依赖）：
   ```bash
   (cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-onboarding-preflight-done.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)
   ```
   结果：Vitest `1 passed (1)`, `12 passed (12)`（耗时 4.59s）；`tsc -p tsconfig.json --noEmit` 零错误通过（exit 0）。
