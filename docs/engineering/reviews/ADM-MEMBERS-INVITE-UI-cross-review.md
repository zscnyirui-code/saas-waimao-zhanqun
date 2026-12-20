# 交叉评审报告：XR-ADM-MEMBERS-INVITE-UI · 商户成员名录、角色邀请弹窗与邀请接受五态工作台（UI-AU-07）

- 评审任务：`XR-ADM-MEMBERS-INVITE-UI`
- 任务编号：`ADM-MEMBERS-INVITE-UI`（PR #1348，合并提交 `8c655ebcbe3e5d3b2e2dab7158395c9de80ac516`，实现分支 `agent/agy2-adm-members-invite-ui`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-20`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy2` 异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-members-invite-ui`，基线 `2df1e32b`）执行，逐文件复核 PR #1348（合并提交 `8c655ebc`）涉及的全部 17 个源码/文案文件、1 个锁定测试与 1 个锁单清单：

1. `apps/admin/src/app/settings/members/`：`page.tsx`、`members-invite-model.ts`、`members-workbench.tsx`、`members-directory-panel.tsx`、`pending-invites-panel.tsx`、`invite-member-dialog.tsx`、`loading.tsx`、`error.tsx`、`messages.zh-CN.json`、`messages.en.json`（双语 92 键 100% 对齐）；
2. `apps/admin/src/app/invite/[token]/`：`page.tsx`、`invite-accept-model.ts`、`invite-accept-workbench.tsx`、`loading.tsx`、`error.tsx`、`messages.zh-CN.json`、`messages.en.json`（双语 64 键 100% 对齐）；
3. 锁单与测试：`.eng/test-locks/adm-members-invite-ui-tests.json` 与 `apps/admin/tests/adm-members-invite-ui.test.ts`（11 条用例，SHA-256 指纹校验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`/settings/members/page.tsx` 服务端强制执行 `await requireSession()` 与 `isUnprovisionedLocalDemoSession(session)`，仅向客户端下发经 `makeShortCode` 脱敏的 `workspaceRef`（`WSP-*`）与 `accountRef`（`ACT-*`），绝不透传原始 36 位 `tenantId` / `userId`；`/invite/[token]/page.tsx` 对 URL 参数执行 `isSafeInviteToken` 校验，拦截非法字符及原始 36 位 UUID；所有前端请求均走同源 `/api/members*` 与 `/api/invites/*`（由服务端会话与令牌边界鉴权）并附带 `cache: 'no-store'` 及写操作同源 `Origin` 头。
- [x] **权限矩阵**：`members-invite-model.ts` 直接复用 `@platform/core` 的 `can({ role }, 'member.manage', 'write')` 与 `canAssignRole({ role }, null, candidate)`；普通邀请角色集合 `ASSIGNABLE_INVITE_ROLES` 严格剔除 `OWNER`，若服务端返回 `assignableRoles` 子集则取交集过滤；只读或无管理权限角色（含 `403`）隐藏邀请/重发/撤销入口并展示 `permission-boundary-banner` 诚实边界提示。
- [x] **幂等性**：`InviteMemberDialog`（`inFlightRef` + `submitting`）与 `InviteAcceptWorkbench`（`acceptInFlightRef` + `accepting`）均做并发防重与提交期间 `preventDismiss` / `disabled` 锁；目录加载与邀请校验分别使用 `reqSeqRef` / `inspectSeqRef` 递增序号防竞态旧响应覆盖；`upsertPendingInvite` 按 `code` 与小写邮箱去重，`POST /api/members/invites` 重复邀请（`409`）、满员（`412`）与邀请接受 `already_member` / `seat_full` 均有确定性状态收敛。
- [x] **错误处理**：默认诚实态与失败关闭。`/api/members` 返回 `404`/`501` 时呈现 `members-backend-pending` 诚实待接入态（零假数据），`403` 切权限边界态，其他异常切 `members-load-error` 并提供重试按钮；`invite-accept-model.ts` 完整覆盖 `loading`、`valid`、`memberok`、`expired`、`email_mismatch`、`already_member`、`seat_full`、`backend_pending`、`invalid_token`、`load_error` 状态机；未传或非 `true` 的 `mailSent` 一律按未发信展示手动复制链接（严守诚实反馈红线）；写操作失败保留对话框/原状态并展示 `role="alert"` 明确错误。
- [x] **敏感数据**：全目录 `.ts`/`.tsx` 静态扫描零硬编码原始 UUID 与色值。`redactRawUuid` / `containsRawUuid` 对成员名、邮箱、工作区名与时间戳做 UUID 脱敏拦截；`isSafeInviteToken` 拒绝将原始 UUID 当作明文邀请令牌放行；`buildInviteLoginRedirectHref` 仅在令牌通过安全正则校验后拼接 `/login?next=...` 防止开放重定向。
- [x] **规格逐条对照**：完整覆盖 `UI-AU-07`（成员名录、席位用量与满员横幅且保留既有待处理邀请 `A2-INVITE-SEAT-RETRY-DOT5`、角色邀请弹窗、重发/撤销二次确认、邀请接受五态工作台）。Tokens v2 规范核验通过（全目录零 `#hex`/`rgb()`/`hsl()` 硬编码，全部复用 `bg-surface`、`bg-canvas`、`text-ink`、`text-ink-muted`、`border-line`、`var(--radius-*)`、`var(--shadow-card)`）；无障碍与双语核验通过（交互按钮 `min-h-11`、`aria-invalid`/`aria-describedby`/`aria-busy`、`role="status"`/`role="alert"`、`<fieldset>`/`<legend>`、表格 `<caption className="sr-only">` 与 `<th scope="col|row">`、`formatMemberTimestamp`/`formatInviteExpiry` 固定 `UTC` 防 SSR/CSR 水合差异、双语键 92/92 与 64/64 完整对齐）。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 2 项低危防御性观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `apps/admin/src/app/settings/members/members-invite-model.ts:212`、`apps/admin/src/app/invite/[token]/invite-accept-model.ts:127-128` | `normalizeMembersDirectoryPayload` 与 `normalizeInviteInspectionResponse` 默认使用客户端 `Date.now()` 判定过期状态；当前 SSR `page.tsx` 仅构造待接入/加载中快照，无水合不一致风险。若后续改为服务端直传列表，应显式传入服务端 `nowMs`。 | 读代码核对 | 非阻塞（当前无水合风险） |
| 低（观察 O-02） | `apps/admin/src/app/settings/members/members-workbench.tsx:187,249,301` | 写操作（create/resend/revoke）直接调用全局 `fetch`，且 `handleRevokeInvite` 对 `404`/`501` 统一走 `actionFailedError` 而非待接入提示；按钮仅在 `backendConnected === true` 时可交互，常规路径无影响。 | 读代码核对 | 非阻塞（按钮受 `backendConnected` 守卫） |

## 四、核验命令实测记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-members-invite-ui-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定测试实测（复用主仓依赖）：`(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-members-invite-ui.test.ts)` → `Test Files 1 passed (1)`、`Tests 11 passed (11)`
- 类型检查（复用主仓依赖）：`(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)` → 零错误退出（code `0`）
- 双语文案键与静态色值/UUID 扫描：Python 校验 `settings/members`（92/92 键对齐）与 `invite/[token]`（64/64 键对齐），硬编码色值与原始 UUID 命中 `0`
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-MEMBERS-INVITE-UI-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy2", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": [] }`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6150 个文件，0 处疑似密钥`
