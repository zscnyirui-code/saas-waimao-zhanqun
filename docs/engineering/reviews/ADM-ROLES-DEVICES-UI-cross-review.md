# 独立交叉评审报告：ADM-ROLES-DEVICES-UI

- **评审任务 ID**：`XR-ADM-ROLES-DEVICES-UI`
- **原任务 ID**：`ADM-ROLES-DEVICES-UI`（PR #1353，合并提交 `0be7bcc9`，锁测清单 `.eng/test-locks/adm-roles-devices-ui-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与核验命令实测记录

已完整审阅 `apps/admin/src/app/settings/security/` 目录下全部实现文件与锁定测试：
- `page.tsx`、`loading.tsx`、`error.tsx`
- `roles-devices-model.ts`、`roles-devices-workbench.tsx`
- `permissions-matrix-panel.tsx`、`forbidden-state.tsx`、`member-revocation-panel.tsx`、`account-sessions-events-panel.tsx`
- `messages.zh-CN.json`、`messages.en.json`
- `apps/admin/tests/adm-roles-devices-ui.test.ts` 与 `.eng/test-locks/adm-roles-devices-ui-tests.json`

本地门禁实测证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-roles-devices-ui-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- `(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-roles-devices-ui.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)` → `Test Files 1 passed (1)`、`Tests 10 passed (10)`（`5.50s`），`tsc --noEmit` 退出码 `0`
- 静态模式检查：`apps/admin/src/app/settings/security/` 内零硬编码色值（`#hex`）、零 `dangerouslySetInnerHTML`、零 `window.confirm` / `window.alert`、零 `console.log`；`messages.en.json` 零中文字符。

## 2. J2-04 六维清单核验

| 维度 | 核查结论 | 关键证据与说明 |
| --- | --- | --- |
| **租户隔离** | PASS | `page.tsx` 强制执行 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session)`；仅将 `session.tenantId` / `session.userId` 哈希为短码（`WSP-XXXXXX` / `ACT-XXXXXX`），不向客户端透传原始 36 位 UUID。`normalizeAccountSessionsPayload` 会显式剔除 `isOwn`/`isSelf`/`isSelfOwned === false` 及 `userId !== actorUserId` 的他人会话。 |
| **权限矩阵** | PASS | 权威来源直接复用 `@platform/core`（`PERMISSIONS`、`PERMISSION_MATRIX`、`ROLES`、`grantablePermissions`）。`resolveRequiredApproverTarget` 依据 `ADMIN === 'W'` 区分 `OWNER_OR_ADMIN` 与 `OWNER_ONLY`；`canActorManageMembers` / `canActorRemoveTargetMember` 校验 `member.manage` 写权限并禁止移除自己或 `OWNER`；`canRevokeAccountSession` 保护当前设备与非本人会话。 |
| **幂等性** | PASS | `roles-devices-workbench.tsx` 使用单调递增序列 ref（`matrixSeqRef`、`membersSeqRef`、`sessionsSeqRef`）防御并发响应覆盖。高危操作（移除成员、单台/全部其他设备下线）均经原生 `<dialog>`（`ConfirmDialog`）二次确认；`handleRevokeAllOtherSessions` 按 `revokedCodes` 集合精确更新已成功项，部分失败时如实报错且不伪造全量成功。登录事件按时间倒序去重短码并严格截断为 20 条。 |
| **错误处理** | PASS | 路由层提供 `loading.tsx`（`RouteSkeleton`）与 `error.tsx`（`RouteError`）。三块面板故障相互隔离：404/501 回退至诚实待接入/静态基线态（零虚构数据），403 渲染 `ForbiddenStateCard`，5xx/网络异常/非法 JSON 展示局部 `role="alert"` 与一键重试按钮。`DELETE /api/members/[id]` 失败时保留原成员行并就地抛出本地化错误；`sanitizeInternalBackHref` 阻断开放重定向。 |
| **敏感数据** | PASS | `containsRawUuid` / `redactRawUuid` 覆盖名称、邮箱、失败原因、地区、时间戳、UA 与返回链接；`maskIpAddress` 对 IPv4、带端口 IPv4、CIDR、IPv4 映射 IPv6 及标准/缩写 IPv6 执行尾段脱敏；`stripControlChars` 过滤控制字符；零敏感密钥或内网信息硬编码。 |
| **规格逐条对照** | PASS | 覆盖角色权限矩阵（W/R/G/- 标识、来源徽章、条件说明、R2 审批配置只读区）、全局可复用无权说明卡（`ForbiddenStateCard` 支持 `page`/`action` 双作用域）、移除成员会话吊销工作台及本人设备会话与最近 20 条登录事件面板。10/10 锁定测试全部通过且锁单零篡改。 |

## 3. Tokens v2 与无障碍规范核查

- **Tokens v2**：全部卡片、边框、语义色与圆角均使用 `bg-surface`、`bg-canvas`、`border-line`、`text-ink`、`text-ink-muted`、`ok/warn/danger/info/brand` 语义色阶及 `var(--radius-card)` / `var(--radius-control)` / `var(--radius-pill)` / `var(--shadow-card)`，无硬编码十六进制色值。
- **无障碍与触控**：全部交互按钮与返回链接均使用 `min-h-11`（`>= 44px`）；数据表格具备 `sr-only` 的 `<caption>`、`<th scope="col">` 与 `<th scope="row">`，移动端采用 `@container` + `block md:table` 响应式卡片布局；状态装饰符均标注 `aria-hidden="true"`；`ConfirmDialog` 绑定 `returnFocusRef` 实现关闭后焦点回归。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 说明 | 是否阻塞 |
| --- | --- | --- | --- | --- |
| F-01 | P3（观察） | `apps/admin/src/app/settings/security/roles-devices-workbench.tsx:176` | `loadAccountSessions()` 调用 `normalizeAccountSessionsPayload(data, { fallbackCurrent })` 时未传入 `actorUserId`，因服务端 `page.tsx` 有意不向客户端透传原始用户 UUID；会话归属强隔离需继续由后端 `GET /api/account/sessions` 保证（前端仍过滤显式 `isOwn/isSelf/isSelfOwned === false` 记录）。 | 否（设计权衡） |
| F-02 | P3（建议） | `apps/admin/src/app/settings/security/permissions-matrix-panel.tsx:146,167` | 权限条件说明拼接使用全角标点 `：` 与 `；`，在英文界面（`en`）下建议后续随文案微调按 locale 切换为 `: ` 与 `; `。 | 否 |

## 5. 评审结论

未发现阻塞性缺陷（P0/P1/P2 为 0），锁定测试哈希校验通过，Vitest 10/10 与 TypeScript 类型检查全部通过。结论：**`APPROVED`**。
