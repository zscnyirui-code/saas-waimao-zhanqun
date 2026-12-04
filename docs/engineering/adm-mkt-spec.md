# ADM-MKT 商户后台营销页面 · 实现规格

来源：`docs/spec/modules/F1-社媒账号连接.md`（F1-03 查看、F1-04 要求说明、F1-05 健康查看、F1-06 断开）、`F2-内容计划.md`（F2-02 日历查看、F2-04 构成、F2-08 商户设定）、`F3-自动发布与闸门.md`（F3-01 常设授权、F3-09 TikTok 方式、F3-10 移除或改、F3-12 解除暂停、F3-13 一键停止、F3-15 留痕查看、F3-16 前 N 条确认）、H6 自主度；Figma D12「营销·账号」（8:1398）、D13「营销·内容计划」（9:1035）、D14「营销·帖子」（9:1255）、D15「营销·自动化授权」（9:1468）。
数据表（已存在，不改迁移）：`0700` 的 `social_connection`（只读）、`social_account`（商户只能改 `tiktok_post_mode`、断开、解除暂停，令牌列读不到）；`0720` 的 `content_plan_setting`、`content_plan`（只读）、`social_post`（守卫：成员只能改计划中、已生成的内容，确认排期，取消）、`social_post_media`（只读）；`0730` 的 `gate_result`、`post_attempt`（只读）与发布规则；`0204` 的 `autopilot_grant`、`autonomy_setting`、`automation_switch`；`0965` 的发帖许可、前 N 条确认、授权的信任等级与条款要求；`legal_acceptance`、`legal_document_version`；`fact_usage`（只读）；`asset`、`product`（只读，名称）。
不在本任务：连接新账号的第三方授权流程（OAuth，要所有者批准，按钮只给说明）；计划生成、闸门检查、发布与重试、健康巡检（都是工作流）；平台上删帖（F3-14，工作流）；素材制作（F4）。

## A. 服务端仓库（`apps/admin/src/server/marketing.ts`，入参带 `Db`）

所有读写经 `asMember`；租户号、用户号只取会话；SQL 参数化。错误码同 ADM-QUOTE。数据库拒绝：`42501` → `forbidden`（`signGrant` 除外，见 12），`23514` 中 CHECK 约束 → `invalid_input`、触发器拒绝 → `precondition_failed`，`P0001`（普通 RAISE）→ `precondition_failed`，`23505` → `conflict`，`23503`、`22P02`、`23502` → `invalid_input`。

0. 权限（`packages/core` 的 `PERMISSION_MATRIX`）：
   - 读营销页面：`content_plan.manage`、`social.connect`、`autopilot.grant` 任一有读权限即可（所有者、管理员、编辑）；业务、财务、只读都没有（`forbidden`）。
   - 帖子与计划设定的写：`content_plan.manage`（所有者、管理员、编辑）。
   - 账号的写（TikTok 方式、断开、解除暂停）：`social.connect`（所有者、管理员）。
   - 授权、自主度、接受社媒自动化条款、改“前 N 条要确认”、恢复自动化：`autopilot.grant`（所有者、管理员）。
   - 暂停自动化（一键停止）：`content_plan.manage` 即可（停是安全方向，原则 3“随时可一键停”）。
1. `listSocialAccounts(db, session, { includeDisconnected? })` → `{ id, platform, displayName, avatarUrl, status, lastError, authExpiresAt, expiresInDays (整数或 null，向下取整), tiktokPostMode, paused: { at, reason } | null, connectedAt, verifiedAt, lastCheckedAt, openPosts, publishedPosts }[]`。默认不含已断开的；按平台（`PLATFORMS` 顺序：FACEBOOK、INSTAGRAM、LINKEDIN、PINTEREST、YOUTUBE、TIKTOK、X、THREADS）、`connected_at`。`openPosts` 是 `PLANNED`、`GENERATED`、`GATE_PASSED`、`SCHEDULED` 的帖子数。不返回任何令牌列。
2. `setTiktokMode(db, session, accountId, mode)`：`CONSENT_PREVIEW | DRAFT_INBOX`；账号必须是 TikTok（否则 `invalid_input`）；已断开的 `invalid_transition`；相同 `invalid_transition`。写 `audit_log`（`social.tiktok_mode`）。
3. `disconnectAccount(db, session, accountId)` → `{ cancelledPosts }`：已断开的 `invalid_transition`。状态改为 `DISCONNECTED`（数据库同时抹令牌、记断开人、取消待发帖子）。返回被取消的帖子数。写 `audit_log`（`social.disconnect`，`metadata` 含 `platform`、`cancelledPosts`）。
4. `resumeAccount(db, session, accountId)`：没被暂停的 `invalid_transition`；把 `paused_at`、`pause_reason` 清空。写 `audit_log`（`social.resume`）。
5. `getPlanSettings(db, session)` → `{ weeklyFrequency (平台 → 0～21), defaults (平台 → 默认每周条数：FACEBOOK 3、INSTAGRAM 3、LINKEDIN 2、PINTEREST 5、YOUTUBE 1、TIKTOK 3、X 3、THREADS 3), focusProductIds, avoidTopics, blackoutDates (YYYY-MM-DD[]), initialConfirmCount (0 | 10), updatedAt | null }`。没有设定行时给默认值（空、`initialConfirmCount = 10`）。
6. `savePlanSettings(db, session, patch)`：可改 `weeklyFrequency`（键必须是平台，值 0～21 的整数）、`focusProductIds`（本租户的产品，最多 50 个，去重）、`avoidTopics`（每个 1～100 字，最多 100 个，按小写去重）、`blackoutDates`（真实日期，最多 366 个，去重排序）、`initialConfirmCount`（0 或 10；改它要 `autopilot.grant`，否则 `forbidden`）。没有行就插入。至少一项，否则 `invalid_input`。写 `audit_log`（`content_plan.settings`，`metadata.fields`）。
7. `planCalendar(db, session, { weekStart?, platform? })` → `{ weekStart, days: { date, posts: PostCard[] }[] (28 天), plans: { id, weekStart, status, generatedAt, failureReason }[], promotionalShare (0～1 小数或 null，四周内非取消帖子里促销类占比) }`。`weekStart` 必须是周一（否则 `invalid_input`），默认是当前 UTC 日期所在周的周一；日期按 UTC 归到天。`PostCard`：`{ id, platform, accountName, topic, status, publishAt, mediaType, isPromotional, productName }`。不含 `CANCELLED`。
8. `listPosts(db, session, { tab?, platform?, page?, pageSize? })` → `{ items, total, page, pageSize, counts }`。
   - `tab`：`confirm`（`GATE_PASSED`，默认）、`scheduled`（`SCHEDULED`）、`published`、`blocked`、`failed`、`drafts`（`PLANNED`、`GENERATED`）、`cancelled`。`counts` 是各标签数量（受 `platform` 约束）。
   - 排序：`confirm`、`scheduled`、`drafts` 按 `publish_at` 升序；其余按 `updated_at` 倒序；再按 `id`。`pageSize` 默认 12，最大 50。
   - `items[i]`：`PostCard` 加 `caption`、`hashtags`、`linkUrl`、`language`、`contentRevision`、`aiLabel`、`mediaCount`、`gates: { gate, passed, reasonCode }[]`（当前内容版本上最近一轮，按七道闸门顺序；没有则空）、`needsConsent`（TikTok 账号且方式为 `CONSENT_PREVIEW`）、`publishedUrl`、`failureReason`、`blockedGate`、`cancelReason`。
9. `getPost(db, session, id)` → 详情或 `null`：列表项字段，加 `media: { position, assetId, fileName, aiGenerated, fromVideoJob }[]`、`gateRuns`（当前版本上的各轮，最近的在前，最多 5 轮）、`attempts: { attemptNo, status, errorCode, startedAt, finishedAt }[]`、`facts: { factId, attributeKey }[]`（`fact_usage` 里引用本帖的）、`grant: { id, validUntil, status } | null`、`generationModel`、`promptVersion`、`replacesPostId`、`replacedById`、`confirmedBy: { id, name } | null`、`confirmedAt`、`caps: { canEdit (计划中、已生成且有写权限), canConfirm (闸门通过且有写权限), canCancel (未发布的四个状态且有写权限), canRevise (闸门通过、已排期且有写权限) }`。
10. `updatePost(db, session, id, patch)`：只改 `PLANNED`、`GENERATED`（否则 `invalid_transition`）；可改 `caption`（≤ 5000）、`hashtags`（每个 1～100 字，去掉开头的 `#`，最多 30 个，按小写去重）、`linkUrl`（`https://` 开头，≤ 2000，或 `null`；X、Instagram 不许带，`invalid_input`）、`topic`（1～300 或 `null`）、`publishAt`（ISO 时间，必须晚于现在）、`isPromotional`（布尔）。内容版本由数据库加一。至少一项。写 `audit_log`（`social_post.update`，`metadata.fields`）。
11. `confirmPost(db, session, id, { consent? })`：只确认 `GATE_PASSED`（否则 `invalid_transition`）。TikTok 且方式为 `CONSENT_PREVIEW` 的必须 `consent === true`（F3-09 看过预览并勾选同意），否则 `invalid_input`。帖子还没有所依据的授权（`autopilot_grant_id` 为空）时 `precondition_failed`。数据库再核对授权有效、账号可用、闸门通过；拒绝映射为 `precondition_failed`。确认人由数据库记为本人。写 `audit_log`（`social_post.confirm`，`metadata` 含 `platform`、`consent`）。
12. `cancelPost(db, session, id)`：只取消 `PLANNED`、`GENERATED`、`GATE_PASSED`、`SCHEDULED`（否则 `invalid_transition`）；`cancel_reason='MERCHANT'`。写 `audit_log`（`social_post.cancel`）。
13. `revisePost(db, session, id, patch)` → 新帖子 id（F3-10 的“改”）：只对 `GATE_PASSED`、`SCHEDULED`（否则 `invalid_transition`）；同一事务里原帖取消（`cancel_reason='REPLACED'`），另建一条 `PLANNED`：同计划、同账号、同平台，复制类型、支柱、促销、主题、产品、语言、市场、文案、标签、链接、发布时间、AI 标签，再套用 `patch`（规则同 10），`replaces_post_id` 指向原帖。原帖已被替代过的 `conflict`。写 `audit_log`（`social_post.revise`，`metadata` 含原帖与新帖）。
14. 常设授权：
    - `listGrants(db, session)` → `{ id, action, scopeKey, scope, limits, validFrom, validUntil, signedBy: { id, name }, signedAt, status (存的是 ACTIVE 但已过 valid_until 的给 EXPIRED), revokedAt, revokedBy: { id, name } | null, revokeReason, daysLeft (生效中的剩余整天数，向下取整；其余 null), queuedPosts (所依据的排队帖子数：GATE_PASSED、SCHEDULED) }[]`，生效的在前，再按签署时间倒序。
    - `grantPrereqs(db, session)` → `{ trustLevel, trustOk (T1 及以上), termsVersion (当前生效的 SOCIAL_AUTOMATION 版本或 null), termsAccepted }`。
    - `acceptSocialTerms(db, session)`：接受当前版本的 SOCIAL_AUTOMATION（`accepted_by` 本人）；没有生效版本 `precondition_failed`；已接受过 `invalid_transition`。写 `audit_log`（`legal.accept`）。
    - `signGrant(db, session, input)` → id：`input`：`{ platform (PLATFORMS 之一), days (1～90 的整数，不超过 core 的 GRANT_MAX_DAYS['social.post']), weeklyMax? (1～21), promoShareMax? (0～0.5，两位小数), mediaTypes? (SINGLE_IMAGE、MULTI_IMAGE、SHORT_VIDEO、TEXT_ONLY 的非空子集), languages? (每个匹配语言标签，最多 15 个), allowAiImages (布尔，默认 false) }`。`action='social.post'`、`scope_key=platform`、`scope={ mediaTypes, languages, allowAiImages }`、`limits={ weeklyMax, promoShareMax }`（没给的不写键），`valid_until = now + days`，签署人本人。信任等级不够或没接受条款时数据库以 `42501` 拒绝，这里映射为 `precondition_failed`（角色已在应用层核对过）。同平台已有区间重叠的生效授权 `conflict`。写 `audit_log`（`autopilot.grant`，`metadata` 含平台、天数）。
    - `revokeGrant(db, session, id, reason?)` → `{ cancelledPosts }`：只撤销生效中的（否则 `invalid_transition`）；`reason` ≤ 500。同一事务里把依据这份授权、还在 `GATE_PASSED`、`SCHEDULED` 的帖子取消（`cancel_reason='GRANT_ENDED'`，F3-01“撤销立即生效”）。写 `audit_log`（`autopilot.revoke`）。
15. 自主度：`getAutonomy(db, session)` → `{ action, level, default, max }[]`（`social.post`、`social.post_tiktok`，取 core 的 `ACTION_AUTONOMY`；没有设定行的给默认）；`setAutonomy(db, session, action, level)`：`action` 只能是上面两个；`level` 由 core 的 `autonomyAllowed` 判定，不允许的 `invalid_input`；与当前相同 `invalid_transition`；有行就改，没有就插（`updated_by` 本人）。写 `audit_log`（`autonomy.set`）。
16. 一键停止：`automationStatus(db, session)` → `{ pausedBy: 'PLATFORM' | 'TENANT' | null (social.post 现在被谁停了), pauses: { id, scope, pausedAt, pausedBy: { id, name } | null, reason }[] (本租户、商户自己按的、未恢复的) }`；`pauseAutomation(db, session, { scope ('ALL' | 'social.post'), reason? (≤ 500) })` → id：同一范围已在暂停中 `conflict`；`resumeAutomation(db, session, pauseId)`：只能恢复商户自己按的、未恢复的（否则 `invalid_transition`；平台按的 `forbidden`）。写 `audit_log`（`automation.pause`、`automation.resume`）。
17. `marketingCapabilities(db, session)` → `{ canRead, canEditPosts, canManageAccounts, canGrant }`；`postsToConfirmCount(db, session)` → 数字（首页待办用）。

## B. 页面（`apps/admin/src/app/marketing/`）

1. `/marketing` 重定向到 `/marketing/posts`。四个子页共用顶部子导航（账号、计划、帖子、授权）和一键停止状态条（停了的显示由谁停、何时，可恢复的给“恢复”）。
2. `/marketing/accounts`（D12）：账号卡片（平台、名称、状态徽标、授权到期、暂停原因、待发与已发数量；TikTok 方式选择；断开对话框写明会取消几条待发帖子；解除暂停）；八个平台里没连的显示“未连接”和该平台的连接要求（F1-04）；“连接新账号”说明需由所有者完成第三方授权、目前未接入。
3. `/marketing/plans`（D13）：四周日历（周一到周日七列，按周分组；手机按天列表），平台筛选，促销占比；商户设定表单（各平台每周条数、重点产品、避开话题、禁发日期、前 N 条确认）。
4. `/marketing/posts`（D14）：状态标签（带数量）、平台筛选；帖子卡片（平台与类型、素材位、主题、文案、闸门结果、确认发布、修改、取消）；`?post=<id>` 打开详情抽屉（文案、标签、链接、素材、闸门各轮、发布尝试、引用的事实、授权与留痕；计划中可编辑；闸门通过后“修改”另建替代帖；TikTok 预览同意勾选）。
5. `/marketing/grants`（D15）：自主度（L0、L1、L2 三档，L3 不提供并说明；超过上限的不可选）；已签署的授权表（范围、渠道、限制、签署人、有效期、状态、撤销）；签署新授权对话框（先显示信任等级与条款状态，可在此接受条款）；一键停止按钮。
6. 文案中英文成对（`marketing.*`）；键盘可走完全部操作；手机 390 宽下无横向滚动。

## 测试约束

- 由非实现方编写并锁定，新文件 `apps/admin/tests/adm-mkt-marketing.test.ts`，用 `@platform/db/testing` 的 `createTestDb`。账号、计划、帖子、闸门结果、授权用平台角色或超级用户造数据（这些在产品里由工作流写）。覆盖 A 节全部条目，含跨租户、角色（编辑能改帖子但不能断开账号、签授权；业务、财务、只读无权），令牌列不出现在任何返回值里，断开后待发帖子被取消，确认排期的各种拒绝（无授权、TikTok 未勾同意、账号暂停），修改后另建替代帖，撤销授权后排队帖子被取消，授权前置条件不满足映射为 `precondition_failed`，自主度上限，暂停与恢复，审计记录。
- 只在 PGlite 上跑，未在真实 PostgreSQL 上验证。

## C. 安全预审结果（2026-12-03）

应用层已修：
- C1 取消、修改帖子前查有没有发送中的 `post_attempt`，有就 `conflict`；撤销授权跳过发送中的帖子，审计记 `sendingPosts`。
- C3 促销占比上限的浮点判断（0.07、0.14、0.28、0.29 原先被误拒）。
- P2 修改帖子时带上 `confirmation_required`；原发布时间已过去时必须给新的 `publishAt`。
- P3 确认发布时读账号发布方式加 `FOR SHARE`。P4 签授权前按租户加平台取 advisory 锁。
- P5 商户自己没按“全部停止”时就显示停止按钮（平台暂停期间也能按）；生成式短视频不在卡片上一键确认，要进抽屉看。
- C2 缓解：L0 在页面上标“暂不生效”、不开放切换。
- 预览库固定用 PGlite（`createTestDb({ engine: 'pglite' })`）。

需要迁移，记为后续任务 FIX-F3-AUTONOMY-GATES：
- C2 `f_post_requires_confirmation` 让 L0 与 L1 都要求确认；TikTok 读 `social.post_tiktok`。
- P1 `trg_post_attempt_grant` 对所有角色检查 `f_post_send_allowed`；到期任务把过期授权下的排队帖子以 GRANT_ENDED 取消；平台角色排期也检查“前 N 条确认”。
- C1 库内兜底：`trg_post_attempt_guard` 读帖子加 `FOR SHARE`；有 SENDING 尝试时禁止转 CANCELLED。
- P4 授权区间改用 `EXCLUDE USING gist`。
- 纵深防御：`initial_confirm_count`、`autonomy_setting`、`automation_switch` 恢复、`autopilot_grant` 插入在触发器里用 `app_member_can(tenant, 'autopilot.grant')` 补角色检查。
- TikTok 预览同意前展示真实素材预览（需要素材预览地址，依赖素材渲染服务）。
