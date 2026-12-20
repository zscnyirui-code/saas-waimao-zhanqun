# 独立交叉评审报告：REFERRAL-ADMIN-UI

- **评审任务 ID**：`XR-REFERRAL-ADMIN-UI`
- **原任务 ID**：`REFERRAL-ADMIN-UI`（合入 PR `#1441`，合入提交 `e568bad0`，实现提交 `f81b1857`，锁测提交 `e147465f`）
- **实现作者**：`gemini-swarm`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-19`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅商户后台推荐返利页的实现与锁定测试：
- `apps/admin/src/app/settings/referral/page.tsx`
- `apps/admin/src/app/settings/referral/referral-view.tsx`
- `apps/admin/src/app/settings/referral/referral-model.ts`
- `apps/admin/src/app/settings/referral/messages.zh-CN.json`、`apps/admin/src/app/settings/referral/messages.en.json`
- `apps/admin/tests/referral-settings-ui.test.ts` 与 `.eng/test-locks/referral-admin-ui-tests.json`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/referral-admin-ui-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/admin exec vitest run tests/referral-settings-ui.test.ts` → `1 passed (1)`、`14 passed (14)`（454ms）

## 2. 六维必查项核验

### 租户隔离
`SettingsReferralPage` 声明 `export const dynamic = 'force-dynamic'` 并通过 `requireSession()` 提取当前登录商户的 `session.tenantId` 与 `session.userId`，仅传入 `getMyReferralSummaryInDb` 读取本租户推荐摘要，无任何客户端可篡改租户参数。

### 权限矩阵
页面严格复用后端 `wallet.manage` 读权限门禁：当仓储抛出 `AppError('forbidden')` 时渲染 `role="note"` 权限提示，非权限故障则渲染 `role="alert"` 不可用提示，不会泄漏其他租户或内部异常信息。

### 幂等性
本路由为纯服务端只读视图（无 `'use client'` 与写操作），重复刷新与中英文语言切换均具天然幂等性；分享链接由 `buildReferralShareUrl` 确定性拼接，仅允许 `http:`/`https:` 来源与单斜杠站内相对路径（拒绝 `//` 协议相对开放重定向）。

### 错误处理
`page.tsx` 显式区分 `forbidden` 与 `unavailable` 状态；`referral-model.ts` 中 `microsToCents` 对非法数值兜底为 `0n` 并全程采用 `BigInt` 向下取整到分，避免浮点精度漂移；无推荐码、无被推荐记录与无发放记录均有清晰空态文案。

### 敏感数据
被推荐商户列表仅展示后端打码字段 `r.maskedName`，未渲染真实公司全称、邮箱或联系人；分享链接使用只读输入框保留选中复制能力而不暴露内部密钥。

### 规格逐条对照
视图全面遵循 Tokens v2 语义类（`border-line`、`bg-surface`、`bg-canvas`、`text-ink`、`text-ink-muted`、`rounded-[var(--radius-card)]`、`shadow-[var(--shadow-card)]`），返回按钮与只读输入框均满足 `min-h-11`（≥44px）触控目标，数据表遵循 MWG `responsive-table` 规范（`tabIndex={0}` 可聚焦横向滚动容器、`sr-only` `caption`、`th scope="col"` 及 `tabular-nums` 金额对齐）。未发现高危、中级或低级阻塞缺陷，结论 `APPROVED`。
