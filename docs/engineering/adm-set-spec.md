# ADM-SET 商户后台设置页面 · 实现规格

来源：`docs/spec/modules/A2-组织-成员与权限.md`（A2-01 角色、A2-02 矩阵、A2-03 邀请、A2-04 移除与转让、A2-06 询盘可见范围、A2-07 审批人、A2-08 支持人员代入）、`A6-通知中心.md`（A6-04 个人偏好、A6-05 询盘升级）、`D2-询盘收件箱.md`（D2-04 分配、D2-05 首次响应目标、D2-11 保留期）、`A5` 的 A5-15（成员数免费上限）。Figma：D18「设置·成员与权限」`10:1580`、D28「设置·通知」`27:2080`；D27「设置·公司资料」`26:2329` 不在本任务（公司资料走事实账本，另有任务），设置导航里只列出、标“即将开放”。

数据表（已存在，不改迁移）：`membership`（0001、0110）、`role_grant`、`member_invite`、`support_access_grant`、`ownership_transfer`（0110）、`tenant.sales_sees_own_inquiries_only`（0100）、`inquiry_setting`、`inquiry_assignment_rule`（0510）、`notification_pref`（0154）、`user_account.time_zone`（0105）、`audit_log`。

不在本任务：邀请邮件的发送（工作流 + 邮件适配器）与受邀人接受邀请的页面（A1 认证流程）；两步验证状态与最近登录（`auth_factor`、`session` 不对应用角色开放）；公司资料（D27）；企业验证、审计日志、数据导出页。

## A. 仓库 `apps/admin/src/server/settings.ts`

通则：

- 全部经 `asMember(db, session, fn)`；租户号、用户号只取会话；SQL 参数化，PGlite 要显式 `::type`。
- 权限（`packages/core` 的 `accessOf`）：成员、角色、单独授权、邀请、转让、支持代入、询盘设置、询盘可见范围、租户级通知默认 = `member.manage`（所有者、管理员可写；其余角色读写都 `forbidden`）。个人通知偏好与本人时区：任何在任成员可读写**本人**的。非成员、停用成员一律 `forbidden`。
- 管理员不能动所有者（改角色、停用、移除、撤销所有者的授权都 `forbidden`），也不能把别人设成所有者；任何人不能改自己的角色、停用或移除自己（`invalid_input`）。所有者身份只能经转让流程变更。
- 错误映射同其他模块：42501 → `forbidden`；23505 → `conflict`；23514 带 “violates check constraint” → `invalid_input`，否则 `precondition_failed`；P0001 → `precondition_failed`；23503/22P02/23502/22007/22008 → `invalid_input`。id 不是 UUID → `invalid_input`；找不到或属于别的租户 → `not_found`。
- 不返回：`member_invite.token_hash`；邀请令牌明文只在 `inviteMember` 的返回值里出现一次。
- 审计（`audit_log`，`actor_type = 'USER'`）：`member.invite`、`member.invite_revoke`、`member.role`、`member.suspend`、`member.reactivate`、`member.remove`、`member.grant`、`member.grant_revoke`、`ownership.transfer_start`、`ownership.transfer_accept`、`ownership.transfer_complete`、`ownership.transfer_cancel`、`support_access.approve`、`support_access.deny`、`support_access.revoke`、`inquiry_settings.update`、`inquiry_visibility.update`、`inquiry_rule.create`、`inquiry_rule.update`、`inquiry_rule.delete`、`notification_defaults.update`。metadata 只放 id、角色、权限名、字段名，不放邮箱、令牌、姓名。个人通知偏好和时区不写审计。
- 成员数免费上限 `MEMBER_LIMIT = 10`：在任成员（ACTIVE 与 SUSPENDED 都算）加待接受且未过期的邀请。

| # | 函数 | 要点 |
|---|---|---|
| 0 | `settingsCapabilities(db, s)` | `{ canManageMembers, isOwner, role }`。在任成员都能调；非成员 `forbidden` |
| 1 | `listMembers(db, s)` | 读 `member.manage`。`{ items: [{ membershipId, userId, name, email, role, status, joinedAt, isSelf, grants: Permission[] }], limit: MEMBER_LIMIT, used }`；按角色顺序（`ROLES`）、加入时间。`name` 取 `display_name`，没有时取邮箱 @ 前 |
| 2 | `listInvites(db, s)` | 读 `member.manage`。PENDING 的邀请 `{ id, email, role, invitedBy: { id, name }, createdAt, expiresAt, expired }`，按 `created_at` 倒序；`expired` = `expires_at <= now()`（还没被标为 EXPIRED 的） |
| 3 | `inviteMember(db, s, { email, role })` | 写 `member.manage`。邮箱去空格转小写，格式不对或超过 254 字 → `invalid_input`；`role` 只能是 ADMIN/EDITOR/SALES/FINANCE/VIEWER（OWNER 或其他 → `invalid_input`）；管理员只能邀请 EDITOR/SALES/VIEWER（邀请 ADMIN 或 FINANCE → `forbidden`；FINANCE 只能由所有者指派，所有者 2026-12-04 裁定）。已是本租户在任成员 → `conflict`；同邮箱已有 PENDING 未过期邀请 → `conflict`（已过期的先标 EXPIRED 再建新的）；达到上限 → `precondition_failed`。令牌 32 字节随机数，`base64url` 明文只返回一次，库里存 SHA-256。返回 `{ id, token, expiresAt }` |
| 4 | `revokeInvite(db, s, id)` | 写 `member.manage`。不是 PENDING → `invalid_transition` |
| 5 | `changeRole(db, s, membershipId, role)` | 写 `member.manage`。`role` 不能是 OWNER（`invalid_input`）；目标是所有者 → `forbidden`；管理员不能把人设成 ADMIN 或 FINANCE、不能改另一位管理员（`forbidden`；FINANCE 只能由所有者指派，所有者 2026-12-04 裁定）；改自己 → `invalid_input`；与现值相同 → `invalid_transition`。换角色时撤销该成员已不可授权的单独授权（`grantablePermissions(新角色)` 之外的），审计 metadata 带 `from`、`to`、`revokedGrants` |
| 6 | `setMemberStatus(db, s, membershipId, 'SUSPENDED' \| 'ACTIVE')` | 写 `member.manage`。所有者、自己同 #5 的限制；管理员不能停用另一位管理员（`forbidden`）；相同 → `invalid_transition`。停用写 `suspended_at = now()`，恢复清空。停用后该成员下一次请求即被 `loadMember` 拒绝 |
| 7 | `removeMember(db, s, membershipId)` | 写 `member.manage`。限制同 #6。删除 membership（单独授权、分配规则随之级联）；该成员名下未结束的询盘分配清空（`inquiry.assignee_id = null`），审计 metadata 带 `unassignedInquiries`。有进行中的所有权转让且此人是接手方 → `precondition_failed` |
| 8 | `grantPermission(db, s, membershipId, permission)` | 写 `member.manage`。`permission` 必须在 `grantablePermissions(目标角色)` 里，否则 `invalid_input`；停用成员 → `precondition_failed`；已有未撤销的 → `invalid_transition`。`granted_by` 本人 |
| 9 | `revokePermission(db, s, membershipId, permission)` | 写 `member.manage`。没有未撤销的 → `invalid_transition`。`revoked_at = now()`、`revoked_by` 本人 |
| 10 | `permissionMatrix()` | 纯函数，从 `PERMISSION_MATRIX` 生成 `{ permission, label, marks: Record<Role, 'W'\|'R'\|'G'\|'-'> }[]`，界面的角色权限一览只读它 |
| 11 | `getOwnershipTransfer(db, s)` | 在任成员可读（接手方要能看到并确认）。没有 PENDING/COOLING_OFF 的返回 `null`；否则 `{ id, kind, from: {id,name}, to: {id,name}, status, fromConfirmedAt, toConfirmedAt, coolingOffUntil, canAccept, canComplete, canCancel, createdAt }`：`canAccept` = 本人是接手方且未确认；`canComplete` = COOLING_OFF 且冷静期已过且本人是双方之一；`canCancel` = 本人是双方之一 |
| 12 | `startOwnershipTransfer(db, s, toMembershipId)` | 只有所有者本人（否则 `forbidden`）。接手方必须是本租户 ACTIVE 成员且不是自己（`invalid_input`）；已有进行中的 → `conflict`。返回 id |
| 13 | `acceptOwnershipTransfer(db, s, id)` | 只有接手方本人（否则 `forbidden`）；不是 PENDING → `invalid_transition`。写 `to_confirmed_at` 并转入 COOLING_OFF（24 小时，数据库计时） |
| 14 | `completeOwnershipTransfer(db, s, id)` | 双方之一。不是 COOLING_OFF → `invalid_transition`；冷静期未过 → `precondition_failed`；接手方已不是 ACTIVE 成员 → `precondition_failed`。同一事务：原所有者改为 ADMIN、接手方改为 OWNER、转让 COMPLETED。审计带双方 user id |
| 15 | `cancelOwnershipTransfer(db, s, id)` | 双方之一（或有 `member.manage` 的管理员）；已结束 → `invalid_transition`。`cancelled_by` 本人 |
| 16 | `listSupportAccess(db, s)` | 读 `member.manage`。最近 20 条 `{ id, staffName, reason, accessMode, status, requestedAt, decidedAt, expiresAt, endedAt, active }`；`active` = APPROVED 且 `expires_at > now()`。员工只给显示名，不给邮箱 |
| 17 | `decideSupportAccess(db, s, id, 'APPROVE' \| 'DENY', { minutes? })` | 写 `member.manage`。不是 REQUESTED → `invalid_transition`；同意时 `consent_via = 'ADMIN_CONSOLE'`、`minutes` 1～120（默认 120，越界 `invalid_input`）；`decided_by` 本人 |
| 18 | `revokeSupportAccess(db, s, id)` | 写 `member.manage`。只有 REQUESTED 或 APPROVED 未到期的能撤（否则 `invalid_transition`）；`ended_by` 本人 |
| 19 | `getInquirySettings(db, s)` | 读 `member.manage`。`{ firstResponseTargetMinutes, assignmentMode, retentionMonths, chatRetentionDays, replyToEmail, salesSeesOwnOnly, sendingPaused: { at, reason } \| null, dailySendLimit }`；没有 `inquiry_setting` 行时给库默认值（120、MANUAL、12、90、null） |
| 20 | `updateInquirySettings(db, s, patch)` | 写 `member.manage`。可改 `firstResponseTargetMinutes`（5～10080 整数）、`assignmentMode`（MANUAL/RULES/ROUND_ROBIN）、`retentionMonths`（1～60）、`chatRetentionDays`（1～90）、`replyToEmail`（邮箱或 null）。都没给或越界 → `invalid_input`；与现值完全相同 → `invalid_transition`。没有行时插入。审计 `metadata.fields` |
| 21 | `setInquiryVisibility(db, s, salesSeesOwnOnly: boolean)` | 写 `member.manage`。非布尔 → `invalid_input`；相同 → `invalid_transition`。改 `tenant.sales_sees_own_inquiries_only` |
| 22 | `listAssignmentRules(db, s)` | 读 `member.manage`。按 `position`、`created_at`：`{ id, position, matchCountry, matchCategory: {id,name} \| null, member: { membershipId, name, role }, enabled, lastAssignedAt }` |
| 23 | `createAssignmentRule(db, s, { membershipId, matchCountry?, matchCategoryId?, position? })` | 写 `member.manage`。成员必须是本租户 ACTIVE 且角色能回复询盘（`inquiry.reply` 可写：所有者、管理员、业务），否则 `invalid_input`；国家两位大写字母；品类必须是本租户的；同条件同成员已存在 → `conflict`；最多 100 条（`precondition_failed`）。`position` 默认排最后（当前最大 + 10，上限 999）。返回 id |
| 24 | `updateAssignmentRule(db, s, id, { enabled?, position? })` | 写 `member.manage`。都没给或越界 → `invalid_input`；相同 → `invalid_transition` |
| 25 | `deleteAssignmentRule(db, s, id)` | 写 `member.manage` |
| 26 | `notificationEvents()` | 纯函数：`NOTIFIABLE_EVENTS`（`packages/core`）及其说明，分组 `inquiry / payment / social / site / wallet / account` |
| 27 | `getMyNotificationPrefs(db, s)` | 任何在任成员。`{ timeZone, defaults: { channels, digest, quiet: { start, end } \| null }, events: [{ eventType, channels \| null, digest \| null }]（覆盖全部可通知事件，没设的为 null 表示沿用默认）, tenant: { channels, inquiryRemindMinutes, inquiryEscalateMinutes } }`。`timeZone` 取 `user_account.time_zone`，为空时取租户 `tenant.time_zone`。默认渠道：本人 `*` 行；没有时取租户级 `*` 行；都没有时 `['WEB_PUSH','EMAIL']`。只读本人和租户级的行，看不到别人的 |
| 28 | `saveMyNotificationPrefs(db, s, { defaults?, events?, timeZone? })` | 任何在任成员，只写 `user_id = 本人` 的行。`channels` 只能取 R1 开放的 `WEB_PUSH`、`EMAIL`（其余或重复 → `invalid_input`；空数组 = 不往站外推）；`quiet.start/end` 为 `HH:MM`，相同 → `invalid_input`，`null` 清除；`events[].eventType` 必须是可通知事件，`channels` 与 `digest` 都为 null 时删除这一行（回到沿用默认）；`timeZone` 必须是 `Intl.supportedValuesOf('timeZone')` 里的。一次最多 50 个事件。整体一个事务 |
| 29 | `saveNotificationDefaults(db, s, { channels?, inquiryRemindMinutes?, inquiryEscalateMinutes? })` | 写 `member.manage`，写租户级 `*` 行（`user_id` 为空）。提醒 1～1440、升级 1～10080，且升级 ≥ 提醒（否则 `invalid_input`）；`null` 回到系统默认（5、30） |

## B. 页面

导航已有 `/settings`。左侧二级导航（手机端改为横向标签）：成员与权限、询盘、通知；公司资料、品牌、企业验证、审计日志、数据导出、安全列为“即将开放”（不可点）。没有 `member.manage` 的成员进 `/settings` 跳到 `/settings/notifications`，进成员与询盘页显示“需要所有者或管理员”。

| 路径 | Figma | 内容 |
|---|---|---|
| `/settings/members` | D18 `10:1580` | 成员表（成员、邮箱、角色、状态、加入时间、操作：改角色、停用 / 恢复、移除、单独授权）和“成员（n / 10）”，“邀请成员”抽屉（邮箱、角色，成功后显示一次性邀请链接可复制）；待接受邀请列表（撤销）；所有权转让卡片（发起、接手方确认、冷静期倒计时、完成、取消）；支持人员代入申请（同意 1～120 分钟、拒绝、撤销）；角色权限一览（读 `permissionMatrix()`，✓ 可操作、○ 只读、“可授权”）。**与 Figma 的差异**：“两步验证”“最近登录”两列在本任务不显示（数据不对应用角色开放），换成状态与加入时间 |
| `/settings/inquiries` | D18 衍生 | 首次响应目标、分配方式、保留期、聊天记录保留天数、回信邮箱；“业务只看分配给自己的询盘”开关；分配规则表（国家、品类、成员、启用、顺序、删除）与新增规则表单；代发暂停时显示原因（只读） |
| `/settings/notifications` | D28 `27:2080` | 事件与渠道表（按组；站内一列恒为 ✓ 不可改，网页推送、邮件可勾选，“每日摘要”可勾选；WhatsApp、Telegram、微信列标“即将开放”）；免打扰开始、结束、时区；有 `member.manage` 的额外看到“租户默认”卡片（默认渠道、询盘多少分钟未读再推、多少分钟未处理通知管理员） |

前端：沿用 `components/ui`（shadcn + Radix），表单用 server action + `useActionState`，结果 `aria-live` 播报；危险操作（移除、停用、转让、同意代入）二次确认；手机 390 宽不横向滚动；键盘可达。

## C. 安全审查结果（2026-12-03，独立预审）

已在应用层修复，回归测试 `apps/admin/tests/adm-set-review.test.ts`（非实现方编写并锁定）：

| 编号 | 级别 | 问题 | 处理 |
|---|---|---|---|
| C1 | 高 | 管理员能邀请或改出“财务”，财务有管理员没有的钱包、收款服务、退款、对账写权限，构成提权 | 新增 `assignableRoles`：新角色有 W 的每一格执行人也必须是 W，财务只能由所有者指派。所有者 2026-12-04 裁定采纳，#3、#5 已修订 |
| C2 | 中 | 管理员被移除、停用、降级后，他发出的待接受邀请仍有效 | 同一事务内作废此人发出的 PENDING 邀请并逐张审计 |
| C3 | 低 | 管理员能撤销所有者发出的 ADMIN 邀请 | ADMIN 邀请只有所有者能撤销 |
| C4 | 低 | 任何成员都能从转让双方的名字里看到邮箱前缀 | 非当事方且无成员管理权的人，姓名为空时显示“—” |
| P1 | 低 | 执行人自身权限检查与使用之间的竞态 | 写操作和发起转让先对本人成员行 `FOR SHARE` |

未修、记录待办（并入 FIX-A2-MEMBER-RLS 或后续任务）：
- P2：移除、停用成员时未吊销其会话。现靠每次请求校验 ACTIVE 兜住；接入真实会话存储时在同一工作流里吊销。
- P3：管理员可批准 READ_WRITE 支持代入（目前无代码使用 READ_WRITE）；启用前规定只能由所有者同意。
- P4：降级或停用后分配规则仍启用；`inquiry.assignee_id` 无到 membership 的组合外键。分配引擎落地时须在分配时复核 ACTIVE 与 `inquiry.reply`。
- P5：管理员能取消平台发起的 RECOVERY 转让（与 #15 一致），待所有者确认是否预期。
- 数据库层纵深防御缺口（FIX-A2-MEMBER-RLS）：`membership`、`role_grant`、`member_invite` 写入策略应加 `app_member_can(app_tenant_id(),'member.manage')`；0110 代入触发器应要求同意人有成员管理权；转让完成或取消应要求执行人是当事方；0154 `notification_pref` 删除策略对 `user_id IS NULL` 的行应要求成员管理权。本次范围内应用层的每处写入都已过权限守卫。
- 以上均只在 PGlite 上验证，未在真实 PostgreSQL 上验证。
