# 独立交叉评审报告：ADM-OWNERSHIP-SUPPORT-GRANT

- **评审任务 ID**：`XR-ADM-OWNERSHIP-SUPPORT-GRANT`
- **原任务 ID**：`ADM-OWNERSHIP-SUPPORT-GRANT`（P1，PR #1347，合并提交 `3230f763`，锁测清单 `.eng/test-locks/adm-ownership-support-grant-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围

已完整审阅 `apps/admin/src/app/settings/ownership/` 目录下的全部 9 个文件与锁定验收测试：
- `apps/admin/src/app/settings/ownership/page.tsx`
- `apps/admin/src/app/settings/ownership/loading.tsx`
- `apps/admin/src/app/settings/ownership/error.tsx`
- `apps/admin/src/app/settings/ownership/ownership-support-model.ts`
- `apps/admin/src/app/settings/ownership/ownership-support-workbench.tsx`
- `apps/admin/src/app/settings/ownership/ownership-transfer-panel.tsx`
- `apps/admin/src/app/settings/ownership/support-grant-panel.tsx`
- `apps/admin/src/app/settings/ownership/messages.zh-CN.json`
- `apps/admin/src/app/settings/ownership/messages.en.json`
- `apps/admin/tests/adm-ownership-support-grant.test.ts` 与 `.eng/test-locks/adm-ownership-support-grant-tests.json`

## 2. J2-04 六维清单与规范核验

### 1) 租户隔离
- `page.tsx` 设置 `export const dynamic = 'force-dynamic'`，首行调用 `requireSession()`，未开通本地演示会话由 `isUnprovisionedLocalDemoSession(session)` 拦截并渲染 `LocalDemoNotice`。
- 传递给客户端组件 `OwnershipSupportWorkbench` 的初始快照仅包含脱敏后的确定性短码（`ACT-*` / `WSP-*`），不透传原始 `session.tenantId` / `session.userId`。
- 客户端挂载时通过同源相对路径 `/api/members`、`/api/ownership-transfers`、`/api/support-grants`（`cache: 'no-store'`）拉取当前会话作用域数据，并使用 `key={randomUUID()}` 避免跨请求复用客户端实例。

### 2) 权限矩阵
- 所有权转让严格限制为 `OWNER`：`canManageOwnershipTransfer(actorRole)` 仅在 `actorRole === 'OWNER'` 时返回 `true`，`validateTransferInitiation` 对非 `OWNER` 返回 `NOT_OWNER`，且禁止选择自身（`isSelf`）或另一 `OWNER` 作为接收人。
- 发起转让前强制经过 `<StepUpDialog>` 二次校验（TOTP），并要求显式勾选风险确认。
- 当 `GET` 或 `POST /api/ownership-transfers` 返回 `403`，或后端返回 `canTransfer: false` 时，前端立即将 `actorRole` 降级为 `ADMIN`、清空 `activeTransfer` 并切换至 `ownership-forbidden` 状态。
- 客服临时授权固定锁定 `accessMode: 'READ_ONLY'`（`SUPPORT_ACCESS_SCOPE`），`validateSupportGrantInitiation` 与 `normalizeSupportGrantsPayload` 均拒绝非 `READ_ONLY` 模式。

### 3) 幂等性
- 数据拉取使用单调递增请求序列号（`ownershipReqSeqRef`、`membersReqSeqRef`、`supportReqSeqRef`）丢弃过期并发响应，避免状态回滚或竞态覆盖。
- 表单与按钮操作具备本地防重入状态（`submitting`、`cancelling`、`revokingInline`、`revokingTopBanner`），且撤销/取消均携带明确资源 ID（`transferId` / `grantId`）并通过 `disabled` 与 `aria-busy` 阻止重复点击。
- 到期处理 `expireSupportGrantIfNeeded` 为纯函数，可安全在初始化与每秒定时器中重复执行。

### 4) 错误处理
- 路由级具备 `error.tsx`（复用 `RouteError section="settings"`）与 `loading.tsx`（复用 `RouteSkeleton section="settings" layout="split"`）。
- `404`/`501` 诚实呈现待接入状态（`backend-pending` / `action-pending`），不伪造成功态；`403` 切换无权限态；其余非 2xx、网络异常或结构非法响应（`parsed.ok === false`）均失败关闭并呈现 `role="alert"` 与重试按钮。
- `loadMembersCandidates` 失败时静默保留现有候选快照，不误报转让主链路故障。

### 5) 敏感数据
- `ownership-support-model.ts` 中的 `containsRawUuid`、`redactRawUuid` 与 `makeShortCode` 将所有 36 位 UUID 替换为短码（`ACT-`、`WSP-`、`MBR-`、`EML-`、`TRF-`、`SUP-`、`TKT-`、`STF-`）。
- 客服工单引用在提交前经过 `redactRawUuid(..., 'TKT')` 清洗；时间戳字段若异常包含 UUID 也会被回退为安全 ISO 字符串。
- 全部写请求仅通过 `Origin: window.location.origin` 与必要业务字段交互，无硬编码密钥、令牌或凭据。

### 6) 规格逐条对照（含 Tokens v2 与无障碍规范）
- 24h 所有权转让冷静期（`OWNERSHIP_COOLING_OFF_HOURS = 24`）、双向确认状态展示、冷静期倒计时及随时取消能力均完整实现。
- 客服临时只读授权支持 30 / 60 / 120 分钟预设与自定义正整数分钟（上限 `MAX_SUPPORT_GRANT_MINUTES = 120`）、顶部 `LIVE` 常驻横幅实时倒计时、一键立即撤销、到期自动转 `NO_ACCESS` 与 OX-11 滥用举报引导入口（`/settings/tickets`、`/report`）。
- 中英文案键完全一致：`messages.zh-CN.json` 与 `messages.en.json` 均为 `100` 个叶子键，零缺失零冗余。
- Tokens v2 与无障碍：`apps/admin/src/app/settings/ownership/` 全目录零硬编码 hex 色值，全部使用语义 Token（`bg-surface`、`bg-canvas`、`text-ink`、`text-ink-muted`、`border-line`、`bg-warn-soft`、`bg-danger-soft`、`bg-info-soft`、`bg-ok-soft`、`rounded-[var(--radius-card)]`、`rounded-[var(--radius-control)]`）；交互控件均满足 `min-h-11` 点击热区；具备 `useId` 标签关联、`fieldset`/`legend`、`role="status"`、`role="alert"`、`aria-live="polite"`、`aria-atomic="true"`、`aria-invalid` 与 `aria-busy`。

## 3. 发现清单表

| 编号 | 级别 | 文件位置 | 问题描述 | 是否阻塞 | 建议 |
| --- | --- | --- | --- | --- | --- |
| F-01 | Info | `ownership-support-model.ts:202` | `buildDefaultOwnershipSupportSnapshot` 在后端响应前默认 `actorRole: 'OWNER'`；实际权限仍由服务端 API 与 `403` / `canTransfer: false` 兜底降级为 `ADMIN`。 | 否 | 后续可由 SSR 会话角色直接注入真实 `actorRole`，减少首帧角色闪烁。 |
| F-02 | Info | `ownership-transfer-panel.tsx:110-113` | `handleStepUpVerified` 调用 `onInitiateTransfer` 后无条件清空 `selectedCandidateCode` 与 `riskAccepted`，即使接口返回 `404`/`500` 未成功发起。 | 否 | 可在 `onInitiateTransfer` 返回 boolean 或成功回调后再重置表单，改善重试体验。 |
| F-03 | Info | `ownership-support-workbench.tsx:418-426` | `handleTopBannerRevoke` 与取消转让 `DELETE` 请求未显式附带 `Idempotency-Key` 头，目前依赖按钮防重入与资源 ID 语义幂等。 | 否 | 后端契约统一支持后可补充幂等键请求头。 |

## 4. 核验命令实测记录

1. **锁测校验**：
   - 命令：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-ownership-support-grant-tests.json`
   - 结果：exit 0，`{"ok": true, "checked": 1, "mismatches": []}`
2. **单元测试与类型检查**（复用主仓同提交 `2df1e32b` 依赖）：
   - 命令：`(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-ownership-support-grant.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - 结果：exit 0，`Test Files 1 passed (1)`、`Tests 10 passed (10)`，Duration `4.31s`；`tsc --noEmit` 零报错。
3. **文案键一致性与色值静态检查**：
   - 中英文案叶子键核对：`zhCount: 100, enCount: 100, onlyZh: [], onlyEn: []`
   - 硬编码 hex 色值扫描：`NO_HEX_COLORS`
4. **评审报告与密钥扫描门禁**：
   - 将在提交前执行 `node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-OWNERSHIP-SUPPORT-GRANT-cross-review.md` 与 `node tools/accept/secret-scan.mjs`。

## 5. 结论

未发现阻塞性缺陷或规范违规，3 项 Info 级别改进建议不影响功能正确性、安全性与验收门禁。交叉评审结论：**`APPROVED`**。
