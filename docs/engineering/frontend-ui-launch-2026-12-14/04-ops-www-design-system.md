> 本文件是《[前端 UI 上线全量需求报告](README.md)》的第 4 分段。通用完成定义、波次排期、去重裁定见 README；与 README 冲突时以 README 为准。

> **2026-12-15 进度同步（`main @ 4c6566eb`，避免重复核查）**：本分段 **P0 `UI-WW-03`**（#1245 `1ed9ed16`）、**`UI-OP-17`**（#1252 `066b4438`）、**`UI-WW-02`**（#1259 `0bb553bb`）、**`UI-HD-01`**（#1249 `bebc351e`）、**`UI-DS-02`**（#1255 `fbe92f13`）及全站视觉/三态/无障碍打磨（`apps/www` **#1235**、`apps/ops` **#1236**）均已合入 `main`，无需重复核查。

## 平台运营台 · 平台官网 · 设计系统与交接（Figma 页：05 平台运营台 / 04 平台官网 / 14 前端开发交接 / 00 设计令牌与组件 / 插画素材 / 网站组件库 Site Blocks / 12 交互状态与动效；共 547 帧：已实现 192 / 部分 182 / 未实现 173，按 main @ 3c8fc54 复核后）

> 分页（帧数 · 已实现/部分/未实现）：05 运营台 244 · 0/119/125；04 官网 100 · 62/34/4；12 动效 83 · 79/3/1；Site Blocks 44 · 43/0/1；插画 36 · 0/0/36；14 交接 22 · 0/16/6；00 令牌与组件 18 · 8/10/0。与审计基线相比只上调了 BQ01（部分→已实现，#1200 起 `merchant-site-compile.ts` L893–953 把 `buyerPages` 传进编译）。#1195、#1201、#1174 修的是"能打开、能拦住"，没有改变任何一组的完成度。

### 复核结论
- **运营台目前还是"能登录的空壳"**。`apps/ops/src/app/[section]/page.tsx` 只按 slug 分发到 `components/ops-workbench.tsx` 里 12 个 `'use client'` 工作台；`apps/ops/package.json` 没有依赖 `@platform/db`，全仓 `rg "fetch\(|@platform/db" apps/ops/src` 没有结果。所有指标都显示"—/待接入"，这一点符合"不伪造数字"的铁律，但**一个真实读写都没有**。
- **#1201 的鉴权只在本机档位可用，生产环境登录不了**。`app/login/actions.ts` 在 `!isOpsLocalProfile()` 时直接返回 `unavailable`。TOTP 只和环境变量 `OPS_LOCAL_DEV_TOTP_CODE` 比对；`staffId` 是 `staff-<sha256(email)[0:12]>`，角色写死为 `OPS_SUPER_ADMIN`。这和数据库对不上：`db.asPlatform()`（`packages/db/src/client.ts` L215）要求 `staffId` 是 UUID，`staff_action.staff_id` 引用 `user_account(id)`，角色取值是 `packages/core/src/authz.ts` 的 `STAFF_ROLES`（PLATFORM_ADMIN/OPERATIONS/SUPPORT/FINANCE_OPS/REVIEWER），会话里却是 OPS_READONLY/SUPPORT/RISK/SUPER_ADMIN。**结果是：现在任何一次 asPlatform 调用都会抛"不是合法的 UUID"，所以接数据前必须先换成真实员工身份。**
- **数据库已经准备好，缺的是仓储和服务层**。迁移 0920 已有 `ops_queue_item`（五队列）、`staff_action`（必须填原因、幂等键、`risk_level`/`review_mode` = SECOND_PERSON|DELAYED，并由 CHECK 约束强制高危动作必须复核）、`feature_flag(_tenant)`、`announcement`；0925 有 `enforcement_action`（含一次申诉字段、复核人≠处置人）；0930 有 `retention_policy`/`deletion_record`/`data_subject_request`/`subprocessor`/`breach_incident`/`breach_notification`；另有 0900 `audit_log`、0910 `abuse_report`/`official_request`、0630 `dispute`/`refund`/`ledger_entry`、0130 `kyb_case`。但 `packages/db-repositories/src` 里**没有** staff_action / ops_queue_item / enforcement_action / DSR 的仓储，只有 `tenant-and-audit-repo.ts` 能写 audit_log。**没有表的**：TOTP 密钥存储（`packages/tenancy/src/totp-and-recovery.ts` 只有算法）、O30 数据地图（处理活动）、O32 拒付专案的证据清单、KYB 复核的版本号（F07/O06 要做乐观锁）。
- **导航编号和 Figma 对不上**。`components/ops-nav.ts` 里 kyb=O04、audit=O05、model-gateway=O29、compliance=O41（内容其实是 DSAR）、feature-flags=O40、staff=O39；Figma 是 O03 信任安全、O04 模型网关、O05 租户 360、O06 KYB。审计表已经指出过，至今没改。
- **用户点名的分组：完全没有的** O31（9 帧）、O32（12）、O34（7）、O35（7）、O17（3）、O30（1）、F07/O06（5），代码里查不到任何对应字样。**只有零散一部分的** O46（18 帧里只有 O46.SUB 在 `platform-ops.tsx` 有一个说明抽屉）、O36（14 帧里只有 DSAR 队列的空态）、O06（`moderation-audit.tsx` 只有 KYB 队列和条件抽屉，没有复核动作）。
- **官网**：页面基本齐全（中英文）。仍是演示的有三处：① W08 `/action/[token]` 失效与否按令牌前缀模拟（`action-link-state.ts` L23），而后端 `packages/crm-inquiries/src/notifications-hub-impl.ts` L471–520 其实已有 HMAC 一次性令牌的 `createOneTimeQuickActionLink`/`consumeOneTimeQuickActionLink`，只是没接上；② `/status` 状态源待接入，也没有事件详情页；③ `/join` 只有前端校验，没有注册后端（任务 `I7-WWW-SIGNUP-HANDOFF` 已登记）。另外工程灯饰、小家电模板没有详情页，帮助文档也没有独立的文档页。
- **设计系统**：三端 `globals.css` 各有 37 个令牌，且完全相同（diff 为空），但没有共享来源。`components/ui/` 只有 15 个件，Input/Select/Checkbox/Switch/Tabs/Modal/Progress 都没有；Toast 和二次验证弹窗在 #1216（开放中）。三端都没有装 lucide。插画 36 帧一张都没有入库。Site Blocks 只缺 `Site/Trade Details`（145:1929）。F04 通知恢复组件 `inquiries-notification-recovery.tsx` 仍然**没有被任何路由引用**。
- **运营台接真实接口的顺序（硬依赖，不能颠倒）**：① 真实员工身份 + TOTP + 角色映射（UI-OP-00）→ ② 每个写操作统一走 `staff_action` + `audit_log` 写入，并有 O12 审计页（UI-OP-01）→ ③ 双人复核 / 延时生效 / 事后复查的通用闸门（UI-OP-02a）和逐次申请的临时只读 O39/O15（UI-OP-02b）→ 之后才能接数据：先只读（租户 360、队列 UI-OP-04/05），再做处置（冻结、申诉、拒付、恢复自动化、来函、DSAR、删除 UI-OP-06…11），最后是配置类（开关、模型、合规登记 UI-OP-12…16）。**没有 ② ③ 的写操作一律不准上线**，因为 I1 的验收是"每个写操作都能在审计里查到操作人与原因"，而 CHECK 约束要求高危动作必须带 review_mode。

### 工作包

#### UI-OP-00 运营台真实员工身份、TOTP 与角色映射
- **优先级 / 波次**：P0 · 第一波
- **建议任务 ID**：`OPS-STAFF-IDENTITY-PG`（新任务；前置任务 `OPS-STAFF-AUTH-2FA` 已登记并已合入 #1201）
- **Figma**：O14、O14.1、O39.MFA、O45.LOCK、O45.DEN*；共 9 帧；代表节点 237:31527、237:31634、415:139273、1184:153138、1184:153534
- **现状**：`apps/ops/src/server/staff-session.ts`（HMAC 会话，8 小时）、`proxy.ts`（未登录时页面 307、API 401）、`app/login/*`（只在本机档位可用，TOTP 来自环境变量）。
- **需求明细**：1）登录时按邮箱查 `staff_account JOIN user_account`，会话里的 `staffId` 改为 `user_account.id`（UUID），`role` 改为 `STAFF_ROLES`，删掉 OPS_* 枚举，或给一张显式映射表。2）TOTP 用 `packages/tenancy` 的校验算法和员工本人的密钥核验；连续 5 次失败锁定 15 分钟，登录页显示"已锁定，几点后再试"。3）生产档位允许登录，但没有配置 `OPS_SESSION_SECRET` 时继续返回 unavailable。4）新增 `/staff`（O14）员工目录：只读列表，显示角色和最近登录时间。5）通用无权限组件：O14.1"没有读取权限"、O45.LOCK"队列访问受限"、O45.DEN"无访问权限"，三种状态都要有说明和"申请权限/返回"操作。6）登出、会话过期后要回到原路径（next 参数已经过 sanitize）。7）中英文；1440 / 390 两种宽度。
- **接口与数据**：需 swarm 新增迁移 `staff_totp_secret`（用信封加密，参照 I6-05），并在 `packages/db-repositories` 增加 `staff-account-repo.ts`（`findStaffByEmail`、`verifyStaffTotp`、`recordStaffLogin`）。登录本身要写一条 audit_log（action=`staff.login`）。
- **验收标准**：锁定测试断言——会话里的 staffId 符合 UUID 正则；角色 ∈ STAFF_ROLES；非本机档位且配置齐全时可以登录；TOTP 错 5 次后锁定；REVIEWER 访问写操作 API 返回 403，页面渲染 O14.1。Playwright：用 390 宽度登录，axe 无 serious 问题。
- **涉及路径 / 工位**：`apps/ops/src/server/**`、`app/login/**`、`app/[section]`（agy2）；仓储和迁移（swarm）。
- **依赖**：#1201（已合入）

#### UI-OP-01 运营写操作统一落 staff_action + 审计日志页 O12
- **优先级 / 波次**：P0 · 第一波
- **建议任务 ID**：`OPS-STAFF-ACTION-AUDIT-PG`
- **Figma**：O12 ×4；代表节点 237:30542、237:30647、237:30748
- **现状**：`workbench/moderation-audit.tsx` 的 `AuditWorkbench` 只有筛选和一个"导出说明"抽屉，没有任何记录。
- **需求明细**：1）服务端只暴露一个提交函数 `submitStaffAction({actionType, tenantId, target, params, reason, idempotencyKey})`：原因 4–2000 字必填；幂等键由表单生成；高危动作自动带上 risk_level=HIGH。2）O12 审计列表按操作者、租户、动作、时间、请求编号筛选，分页用游标；字段对齐 I3-02，不显示正文（I3-06）。3）导出 CSV 本身也算一次操作（`DATA_EXPORT`），需要填原因。4）状态：加载 / 空（"该时间段没有操作"）/ 出错后按原筛选重试（沿用 `OPS-UI-RETRY-STATE`）/ 无权限（复用 UI-OP-00 的组件）。5）中英文；时间按马来西亚时区（决策 76）。
- **接口与数据**：需 swarm 提供 `staff-action-repo.ts`（insert、getById、listPendingReview）以及 `audit_log` 的平台跨租户查询函数（只读，走 asPlatform）。
- **验收标准**：没有原因时提交报 `reason_required`；同一个幂等键提交两次只落一行；每次提交后能在 O12 查到操作人、原因、请求编号；axe 检查表格有 caption 和 th scope。
- **涉及路径 / 工位**：`apps/ops/src/server/staff-actions.ts`、`components/workbench/moderation-audit.tsx`（agy2）；仓储（swarm）。
- **依赖**：UI-OP-00

#### UI-OP-02a 双人复核 / 延时生效 / 事后复查通用闸门
- **优先级 / 波次**：P0 · 第一波
- **建议任务 ID**：`OPS-DUAL-REVIEW-GATE`
- **Figma**：O16、O16.2 已排程、O16.3 回执、O34.4–O34.6 延时与事后复查、O31.1 不能复核自己的处置；共 8 帧；代表节点 237:32137、237:32347、237:32446、312:136920、312:110892
- **现状**：`tenant-detail.tsx` 有冻结二次确认弹窗，但不接任何接口，也没有排程和回执。
- **需求明细**：1）通用 `<ReviewGate>`：高危动作提交后进入"待第二人复核"；如果当班只有一人值守，则改为 DELAYED，必须选生效时刻（必须晚于现在），页面倒计时，到点生效后进入"待事后复查"。2）"待我复核"队列：发起人看不到自己发起的复核按钮（自审拦截）；复核要再输一次 TOTP（step-up，参照 #1216 的 OX01 交互）。3）可以撤销排程（REVOKED，需要原因）。4）回执卡片：显示动作、生效时刻、复核人、审计编号。5）站点仍在线的提示（O16.2）。
- **接口与数据**：使用 UI-OP-01 的仓储，另外需要 `reviewStaffAction`、`revokeStaffAction`；到点生效由调度器执行（由 swarm 在 `packages/scheduler` 注册任务）。
- **验收标准**：发起人去复核时返回 `self_review_forbidden`；DELAYED 时 effective_at ≤ now 会被拒绝；撤销后不生效；数据库层面 risk_level=HIGH 且 review_mode=NONE 时插入被拒，加一条测试锁住。
- **涉及路径 / 工位**：`apps/ops/src/components/review-gate/*`、`server/staff-actions.ts`（agy2）；调度任务（swarm）。
- **依赖**：UI-OP-01；#1216（step-up 交互参考，ops 侧单独实现）

#### UI-OP-02b 逐次申请的临时只读访问 O39 / O15（I1-09）
- **优先级 / 波次**：P0 · 第一波
- **建议任务 ID**：`OPS-JIT-TENANT-ACCESS`
- **Figma**：O39 ×16、O15 ×4；共 20 帧；代表节点 415:139187、415:139230、415:139316、415:139488、415:174575、237:31733
- **现状**：`tenant-detail.tsx` 有 JIT 申请 / 审批中 / 已授权倒计时的界面（`detail-state.ts`），状态来自 URL，没接接口。
- **需求明细**：1）申请时必须选范围（询盘 / 资料 / 验证文件 / 申诉证据 / 风控资料）、填理由和时长，然后进入 ReviewGate。2）覆盖全部状态：SELF（不能批自己的申请）、MFA 失败、WAIT（单人值守时延时内不可读）、ACT（限时只读生效）、REV（事后复查）、CANCEL、SCOPE（授权不能挪用到另一个范围）、STALE（工单关闭后授权失效）、STOP。3）只读摘要页加水印，显示"本次读取已留痕 #审计号"。4）倒计时结束后自动收回访问权，页面刷新到 STALE。
- **接口与数据**：`staff_action` 的 TENANT_DATA_ACCESS / KYB_DOCUMENT_VIEW（`confidential` 只对前者生效）。读取数据时把 `staffActionId` 带进 `asPlatform`（client.ts L221 已支持），由 swarm 补 RLS 校验。
- **验收标准**：没有已生效的 staff_action 就读商户数据，返回 403；范围不一致返回 `scope_mismatch`；每次读取都追加 audit_log。Playwright 走通申请 → 第二人批准 → 读取 → 到期失效。
- **涉及路径 / 工位**：`apps/ops/src/components/workbench/tenant-detail.tsx`、`app/tenants/[tenantId]`（agy2）；RLS（swarm）。
- **依赖**：UI-OP-02a

#### UI-OP-03 KYB 例外复核与并发版本复核 O06 / O20 / O45 / F07
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`OPS-KYB-REVIEW-VERSIONED`（另外两个已登记的 DOT5 核对任务：`I1-KYB-QUEUE-ROLLBACK-DOT5`、`FRZ09-UI-OPS-QUEUE-RETRY`）
- **Figma**：O06 ×1、O20 ×5、O45 ×12、F07/O06 ×5；共 23 帧；代表节点 50:343、237:131801、1184:153279、1933:183488、1933:183606、1933:183724
- **现状**：`moderation-audit.tsx` 的 `KybWorkbench` 只有队列空态和条件抽屉；`ops-tristate.tsx` 是通用三态。没有任何并发控制。
- **需求明细**：1）列表 O45.LISTKYB（待处理 / 补件中 / 已结），筛选条件要保留。2）详情页显示主体、受益人、筛查结果（只显示摘要；看文件走 UI-OP-02b）。3）决定分三种：放行 / 要求补件（O20.2，不放行）/ 拒绝，都要写 `KYB_DECISION`。4）F07 并发：提交时带上读取时的 `version`；版本不一致时显示"这次复核没有写入"（conflict），提供比较两版依据（compare）和"按 v3 重新复核"，草稿只存在本地（draft）。5）O45.DEN / LOCK 的无权限态。
- **接口与数据**：需 swarm 给 `kyb_case` 增加 `version` 列（新迁移）和 `decideKybCase(expectedVersion)`。制裁筛查结果依赖 **B-011**；没有凭据时筛查区显示"服务商未接入，不可放行高风险项"，放行按钮禁用并说明原因。
- **验收标准**：用旧版本提交返回 409，界面显示 conflict 帧的文案；补件决定之后商户端 A4 状态能读回；B-011 缺失时高风险案件不能被放行。
- **涉及路径 / 工位**：`components/workbench/moderation-audit.tsx`，新路由 `app/kyb/[caseId]`（agy2）；迁移和仓储（swarm）。
- **依赖**：UI-OP-02a、UI-OP-02b；阻塞 B-011

#### UI-OP-04 租户目录与租户 360 接真实只读数据 O01 / O02 / O05 / O27
- **优先级 / 波次**：P0 · 第二波
- **建议任务 ID**：`OPS-TENANT-360-READ-PG`（界面任务 `OPS-O05-O43-DETAILS` 已登记并完成）
- **Figma**：O01、O02、O05、O27 ×5；共 8 帧；代表节点 16:2、16:184、50:278、237:125722
- **现状**：`overview-tenants.tsx` 的 KPI 全是"—"；`app/tenants/[tenantId]/page.tsx` 在 #1195 之后能渲染，但数据全是待接入。
- **需求明细**：1）O02 列表支持按名称、域名、编号搜索，显示状态、信任等级、钱包余额（整数分 → 格式化）、风险标记。2）O05/O27 五维卡（状态、钱包、信任、模型资格、最近工作流失败），只显示元数据；正文需要 UI-OP-02b 授权后才能看。3）O01 总览 KPI 只放能算出来的项：租户数、待处理队列数、今日失败工作流数；其余项继续显示"待接入"。4）每次打开租户 360 都要带理由（asPlatform 要求理由 ≥4 字，可以默认"租户巡检"，由员工选择）。
- **接口与数据**：需 swarm 提供 `listTenantsForOps`、`getTenant360Summary`（跨租户只读，不返回个人数据）。
- **验收标准**：列表不出现 email、phone 字段；未知租户返回 404；每次打开详情都会追加 audit_log。
- **涉及路径 / 工位**：`overview-tenants.tsx`、`tenant-detail.tsx`（agy2）；仓储（swarm）。
- **依赖**：UI-OP-01

#### UI-OP-05 五队列与商户支持工单 O11 / O43
- **优先级 / 波次**：P0 · 第二波
- **建议任务 ID**：`OPS-QUEUES-TICKETS-PG`（另有已登记任务 `I1-TICKET-QUEUE-HANDOFF-DOT5`、`I1-TICKET-REPLY-READBACK-DOT5`）
- **Figma**：O11 ×5、O43 ×5、O43.CLAIM；共 11 帧；代表节点 237:30025、415:185080、415:185123
- **现状**：`overview-tenants.tsx` 能切换五队列，但只有空态；`ticket-detail.tsx` 有状态流和通知失败态的界面，没接接口。
- **需求明细**：1）五个队列 Tab 显示计数；处理期限按马来西亚工作时间算，并显示剩余时长。2）领取工单：两人同时领取时，后提交的一方看到 O43.CLAIM"已由某某领取，保留原处理人"。3）回复、转交、等对方、结案（结案必须写处理结果，结案后不能重开）。4）给商户的通知发送失败时显示失败态并提供重试。
- **接口与数据**：需 swarm 提供 `ops-queue-repo.ts`（list、claim 带乐观锁、resolve），并对接 A7 `ticket`。通知依赖 **B-008**；没有凭据时只写站内通知，并标注"邮件未发出"。
- **验收标准**：并发领取只有一人成功；结案缺处理结果时被拒；商户端能读回首次回复（与 DOT5 任务一致）。
- **涉及路径 / 工位**：`ticket-detail.tsx`、`overview-tenants.tsx`（agy2）；仓储（swarm）。
- **依赖**：UI-OP-01；阻塞 B-008（可降级）

#### UI-OP-06 处置动作与举报处理 O03 / O16 / O21 / O26
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`OPS-ENFORCEMENT-ACTIONS`
- **Figma**：O03、O21 ×6、O26；共 8 帧（O16 已计入 02a）；代表节点 16:391、237:32551、237:126237、237:54816
- **现状**：`TrustSafetyWorkbench` 只有举报队列和说明卡；`tenant-detail.tsx` 只有冻结/解冻弹窗。
- **需求明细**：1）举报详情：分拣到租户 → 选处置（警告 / 下线页面 / 冻结站点 / 终止服务），policy_code 必选，给商户的说明至少 10 字。2）高危处置自动进入 ReviewGate。3）结案（O26）要关联 enforcement_action 和队列条目。4）回执里显示商户可以申诉一次。
- **接口与数据**：需 swarm 提供 `enforcement-repo.ts`（create、lift）；页脚举报入库任务 `I2-FOOTER-REPORT-INTAKE-PG` 已登记。
- **验收标准**：说明少于 10 字被拒；SITE_FREEZE 未经复核不生效；商户 A6 能收到处置通知。
- **涉及路径 / 工位**：`moderation-audit.tsx`、`tenant-detail.tsx`（agy2）；仓储（swarm）。
- **依赖**：UI-OP-02a

#### UI-OP-07 申诉复核工作台 O31（I2-06）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`OPS-APPEAL-REVIEW-WORKBENCH`
- **Figma**：O31 ×9；代表节点 312:110783、312:110892、312:111001、312:111219、312:111655
- **现状**：未实现（全仓查不到 appeal 相关的界面）。
- **需求明细**：1）申诉队列：申诉文本、原处置、证据索引（看证据需走 UI-OP-02b 的"申诉证据"范围）。2）原处置人进入时显示 O31.1"不能复核自己作出的处置"。3）维持（O31.3 → O31.5）或撤销并发起恢复（O31.4 → O31.6）。4）恢复站点后显示回执 O31.7；恢复失败显示 O31.8，提供重试并列出失败子项。
- **接口与数据**：`enforcement_action.appeal_*` 字段已存在（0925），需 swarm 提供 `decideAppeal`（复核人 ≠ decided_by，由数据库约束保证）。恢复站点调用发布回滚接口（swarm `release-writer`）。
- **验收标准**：同一处置的第二次申诉被拒；复核人等于处置人返回 403；撤销后站点恢复，失败时状态停在 O31.8 且不会被误标为已恢复。
- **涉及路径 / 工位**：新建 `components/workbench/appeals.tsx` 和路由 `app/appeals/[id]`（agy2）。
- **依赖**：UI-OP-06、UI-OP-02b

#### UI-OP-08 拒付专案：证据与收款限制 O32（E4-04、I1-02 账单争议）
- **优先级 / 波次**：P1 · 第三波
- **建议任务 ID**：`OPS-CHARGEBACK-CASE`
- **Figma**：O32 ×12；代表节点 312:119956、312:120065、312:120392、312:120719、312:121155
- **现状**：未实现。
- **需求明细**：1）专案页：举证清单（形式发票 / 沟通记录 / 物流签收），每项显示齐 / 缺，例如 O32.1"还差物流签收"。2）状态：证据已齐 → 机构已接收 → 裁定（支持商户 / 不利，O32.4A/B）；超过截止时间后不能再提交（O32.5）；重复回调归入原专案（O32.3R）。3）收款限制复核：维持 / 限定恢复（O32.6–O32.8），需二人复核。4）审计角色无权处理（O32.9）。
- **接口与数据**：`dispute` 表已有（0630）。需 swarm 新增 `dispute_evidence` 迁移和 `payment_restriction` 动作类型（staff_action 的 CHECK 约束不能改，要新增迁移扩展枚举，由所有者确认）。依赖 **B-007** 支付沙箱；没有凭据时用 `payment-sandbox-evidence.ts` 的本机证据回放演示，所有回执上标"沙箱"。
- **验收标准**：超过截止时间提交返回 `deadline_passed`；同一个 dispute 回调重复到达不会新建专案；REVIEWER 角色界面渲染 O32.9。
- **涉及路径 / 工位**：新建 `components/workbench/chargebacks.tsx`（agy2）；迁移（swarm）；回调（agy1）。
- **依赖**：UI-OP-02a、UI-OP-05；阻塞 B-007

#### UI-OP-09 全平台暂停与恢复自动化 O28 / O34
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`OPS-AUTOMATION-PAUSE-RESUME`（已登记 `I1-PAUSE-REMAINING-SLOTS-DOT5`）
- **Figma**：O28、O28.1、O34 ×7；共 9 帧；代表节点 237:132306、237:132409、312:136593、312:136811、312:137247
- **现状**：`platform-ops.tsx` 只有社媒暂停总闸的说明抽屉。
- **需求明细**：1）暂停可以选范围（全平台 / 行业 / 租户），回执写明"恢复前需复核"。2）恢复时先核对授权范围（O34），只提交合格租户（O34.1），不合格的显示 O34.2"此租户不得恢复"。3）恢复走 DELAYED 流程：延时中（O34.4）→ 可取消（O34.5）→ 到期执行后等待事后复查（O34.6）。4）恢复只解除排期余量，不恢复旧回执。
- **接口与数据**：`AUTOMATION_PAUSE`/`RESUME` 动作；需 agy1 提供 F3 闸门的暂停读回接口。
- **验收标准**：取消排程后不执行；恢复后已撤单的排期不会复活（与 DOT5 一致）。
- **涉及路径 / 工位**：`platform-ops.tsx` 拆出 `automation.tsx`（agy2）。
- **依赖**：UI-OP-02a

#### UI-OP-10 侵权通知与官方来函受限证据流 O35（I2-04 / I2-08）
- **优先级 / 波次**：P1 · 第三波
- **建议任务 ID**：`OPS-NOTICE-AUTHORITY-FLOW`
- **Figma**：O35 ×7；代表节点 312:137356、312:137465、312:137574、312:137792、312:137901
- **现状**：未实现。
- **需求明细**：1）侵权通知：待核取证 → 下线 → 受理同一案件的反通知 → 登记决定。2）监管来函：先核验来源和范围（O35.4），核验不通过显示 O35.5；合法请求按许可范围记录（O35.6）。3）披露动作 `AUTHORITY_DISCLOSURE` 属于高危，可设为 confidential，对商户审计不可见。4）对外文本线下处理，界面只登记编号和摘要。
- **接口与数据**：`official_request`（0910）已存在，需 swarm 提供仓储；需要法律模板，依赖 **B-010**，没有模板时只开放登记，"对外回复"按钮禁用。
- **验收标准**：confidential 的动作不会出现在商户的审计导出里；反通知必须关联原通知编号。
- **涉及路径 / 工位**：新建 `components/workbench/notices.tsx`（agy2）。
- **依赖**：UI-OP-02a、UI-OP-02b；阻塞 B-010（可降级）

#### UI-OP-11a 数据主体请求 O36（I5-04）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`OPS-DSAR-WORKFLOW`（已登记 `I5-DSR-CLOCK-AUDIT-DOT5`）
- **Figma**：O36 ×14；代表节点 312:177216、312:177325、312:177543、312:177870、312:178306
- **现状**：`ComplianceWorkbench` 只有 DSAR 队列空态，而且挂在导航的 O41 下。
- **需求明细**：1）先辨明责任角色：平台是控制者（商户账号数据）还是处理者（买家数据，O36.P 协助商户办理）。2）身份或租户范围未核时不能继续（O36.1）。3）四类请求：查阅/可携带（O36.3 → O36.6 副本就绪，等待受限交付 / O36.7 生成失败）、更正单一字段（O36.4 → O36.8）、删除（O36.5 核对范围与例外 → O36.9 部分失败 / O36.10 回执）。4）倒计时显示法定期限。
- **接口与数据**：`data_subject_request` 已存在（0930）；需 swarm 提供导出和删除任务（`DATA_EXPORT`/`DATA_ERASURE` 是高危动作）。副本交付走限时下载链接（复用 storage-and-media 的签名 URL）。
- **验收标准**：未核身份时提交返回 `identity_unverified`；部分失败时不标完成，并列出失败系统；到期时间与 DOT5 锁定口径一致。
- **涉及路径 / 工位**：拆出 `components/workbench/dsar.tsx`（agy2）。
- **依赖**：UI-OP-02a

#### UI-OP-11b 停用租户与跨系统删除 O17 + 数据保留 O41
- **优先级 / 波次**：P1 · 第三波
- **建议任务 ID**：`OPS-TENANT-OFFBOARD-RETENTION`
- **Figma**：O17 ×3、O41 ×9；共 12 帧；代表节点 237:32751、237:32854、237:32963、415:164982
- **现状**：O17 未实现；O41 只在 `ops-nav.ts` 有编号，内容是 DSAR。
- **需求明细**：1）停用租户之后进入跨系统删除联动：数据库、对象存储、CDN、社媒授权、邮件，每个子系统显示进度；部分失败时显示 O17.1 和可重试项；完成后给 O17.2 回执（活跃数据已处理，备份按保留期滚动清除）。2）O41 保留策略列表、到期任务、删除记录（只读）。3）和法律保全（#1206 `/legal-hold`）互斥：处于保全的租户禁止删除，并显示原因。
- **接口与数据**：`retention_policy`/`deletion_record` 已存在；需 swarm 提供删除编排（packages/workflows）。CDN 依赖 **B-006**；没有凭据时该子项显示"待外部执行"，不能标为完成。
- **验收标准**：处于法律保全的租户删除请求被拒；任一子系统失败时整体不得为"完成"。
- **涉及路径 / 工位**：新建 `components/workbench/offboarding.tsx`；修正 nav（agy2）。
- **依赖**：UI-OP-02a、#1206；阻塞 B-006（可降级）

#### UI-OP-12a 合规数据地图与配置登记 O30 / O46（MAP/JUR/SUB/TAX/POLICY/CONSENT/CONTACT）
- **优先级 / 波次**：P1 · 第三波
- **建议任务 ID**：`OPS-COMPLIANCE-REGISTRY`
- **Figma**：O30、O46.MAP、JUR、SUB、SUBHOLD、TAX、TAXHOLD、POLICY、CONSENT、CONTACT；共 10 帧；代表节点 254:74244、1184:179321、1184:179588、1184:179843、1184:180095
- **现状**：只有 O46.SUB 的说明抽屉（`platform-ops.tsx`）。
- **需求明细**：1）数据地图：逐类核对用途、依据、存放地、接收方、保留期（I5-02）。2）子处理方变更要提前 30 天公告；未满足时显示 SUBHOLD"公告尚不能发送"。3）税务开票配置需财务核定后才能启用（TAXHOLD）。4）条款与同意版本对照（I5-09 / I5-15）。5）公开联系方式要区分接收角色（DPO / 安全 / 法务）。所有修改写 `COMPLIANCE_CONFIG_CHANGE`。
- **接口与数据**：需 swarm 新增 `processing_activity`（数据地图）迁移；`subprocessor` 已存在，修改后同步官网 `/status` 的子处理方清单（UI-WW-02）。条款依赖 **B-010**。
- **验收标准**：子处理方变更不足 30 天时，公告发送被拒；TAX 配置未经 FINANCE_OPS 核定不能启用。
- **涉及路径 / 工位**：新建 `components/workbench/compliance-registry.tsx`（agy2）；迁移（swarm）。
- **依赖**：UI-OP-01；阻塞 B-010（可降级）

#### UI-OP-12b 信任与服务目标指标、泄露演练与事件计时 O46.TRUST/PREPUB/SCREEN/RATES/SLO/DRILL + O23 / O33
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`OPS-TRUST-SLO-BREACH-TIMERS`
- **Figma**：O46 其余 8 帧、O23 ×2、O33 ×11；共 21 帧；代表节点 1184:178676、1184:179069、1184:180728、237:54307、312:126281
- **现状**：`platform-ops.tsx` 只有辖区计时概览。
- **需求明细**：1）合规事件：先选适用责任和辖区，然后分辖区计时（马来西亚 72 小时 / 新加坡 3 个日历日 / 越南 72 小时，I5-05），显示"未提交外部通知"（O23.1）。2）滥用比例四项、渠道限流、拒付率（I2-07）：没有数据的项显示"—"。3）SLO 采样与阈值（I6-02）。4）半年期泄露演练和整改复查。**体量超过一个 PR，实施时拆成 12b-1（事件计时）和 12b-2（指标与演练）。**
- **接口与数据**：`breach_incident`/`breach_notification` 已存在；指标需要 agy1 提供 I6 巡检汇总接口（`packages/growth-ops/src/i6-security-observability.ts`）。
- **验收标准**：同一事件选三个辖区时生成三个独立计时，期限计算有锁定测试。
- **涉及路径 / 工位**：`platform-ops.tsx` 拆分（agy2）。
- **依赖**：UI-OP-01

#### UI-OP-13 钱包人工调整与计量对账 O13 / O22 / O37 / O38
- **优先级 / 波次**：P1 · 第二波（O22/O37）· 第三波（O13/O38）
- **建议任务 ID**：`OPS-WALLET-ADJUST-METERING`
- **Figma**：O13 ×2、O22 ×3、O37 ×9、O38 ×6；共 20 帧；代表节点 237:53899、237:54004、312:185134、237:31422、312:186224
- **现状**：`tenant-detail.tsx` 有补账/冲正弹窗，未接接口；`MeteringWorkbench` 只有空表。
- **需求明细**：13a（第二波）：人工入账、冲正、补偿额度、调整免费上限；重复流水不再入账（O22.1）；显示回执；金额用整数最小单位。13b（第三波）：计量对账差异 >1% 告警，可以选"有差异，暂不调账"（O13.1）；第三方费用垫付与回收月表（O38.FEES，I4-08）；限速与校准。
- **接口与数据**：A5 `ledger_entry` 由 agy1 的钱包服务写入；`cost_daily`/`provider_usage_daily`（0153）。供应商用量依赖 **B-005**；没有凭据时差异列显示"供应商报告未接入"。
- **验收标准**：同一外部流水号第二次入账被拒；冲正必须关联原流水。
- **涉及路径 / 工位**：`tenant-detail.tsx`、`platform-ops.tsx`（agy2）；钱包接口（agy1）。
- **依赖**：UI-OP-02a；#1191（钱包未连接区分）

#### UI-OP-14 功能开关、灰度、行业包与公告 O08 / O19 / O24 / O29 / O40 / O42
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`OPS-FLAGS-PACKS-ANNOUNCE`（已登记 `I1-PACK-RETIRE-CUTBACK-DOT5`）
- **Figma**：O08、O19 ×5、O24 ×3、O29 ×5、O40 ×5、O42 ×3（不含知识库）；共 22 帧；代表节点 50:484、237:33474、254:73545、415:143823、415:166181
- **现状**：`FeatureFlagsWorkbench` 只有表格和说明抽屉；知识库 O42（2294:1855）已有本地校验（`OPS-KNOWLEDGE-VALIDATION`）。
- **需求明细**：按作用范围（租户 / 比例 / 行业）启用功能，单租户变更要确认；灰度未生效时保留原值（O40.FAIL）；行业包校验失败时原版本保持（O19.1）；公告先预览再发送，全体商户公告需要单独确认（O42）。拆成 14a（开关+灰度）和 14b（行业包+公告）。
- **接口与数据**：`feature_flag(_tenant)`、`announcement`、`pack_version` 表都已存在；需要 swarm 提供仓储。
- **验收标准**：全体公告缺少第二次确认时被拒；灰度失败后读回仍是旧值。
- **涉及路径 / 工位**：`platform-ops.tsx`（agy2）。
- **依赖**：UI-OP-02a

#### UI-OP-15 模型网关、端点准入与评估 O04 / O09 / O25
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`OPS-MODEL-GATEWAY-ADMIN`
- **Figma**：O04、O09、O25 ×4；共 6 帧；代表节点 16:532、58:425、254:73941
- **现状**：路由表和准入抽屉都是静态的。
- **需求明细**：端点启停、路由、预算复核、资格判定（被拒 / 回执）；评估跑分只读展示。
- **接口与数据**：`model_endpoint`（0001）已存在；跑分依赖 **B-005**，没有凭据时显示"未跑分，不得准入"。
- **验收标准**：没有跑分记录的端点不能启用。
- **涉及路径 / 工位**：`platform-ops.tsx`（agy2）。
- **依赖**：UI-OP-02a；阻塞 B-005

#### UI-OP-16 SRE 告警、恢复演练与值守手册 O10 / O18 / O44
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`OPS-SRE-RUNBOOKS`（已登记 `I6-DRILL-HISTORY-AUDIT-DOT5`）
- **Figma**：O10、O18 ×3、O44 ×8；共 12 帧；代表节点 58:484、237:33167、415:185877
- **现状**：`ObservabilityWorkbench` 有告警分级和 Runbook 挂载清单，都是静态的。
- **需求明细**：四类夜间告警（I6-03）；恢复演练只在隔离环境进行，并记录用时；值守手册按事件进入，手册内容以 markdown 入库（I6-11 的五份）。
- **接口与数据**：只读巡检汇总（agy1）；告警渠道依赖 **B-008**。
- **验收标准**：演练记录可以补录，按顺序留痕（与 DOT5 一致）。
- **涉及路径 / 工位**：`platform-ops.tsx`（agy2）。
- **依赖**：UI-OP-01

#### UI-OP-17 运营台导航编号对齐、44px 点击区与 O00 研发验收页
- **2026-12-15 进度**：✅ 已合入 #1252 (`066b4438`)（已在 `main @ 4c6566eb` 验收合入，后续无需重复核查）
- **优先级 / 波次**：P1 · 第一波
- **建议任务 ID**：`OPS-NAV-FIGMA-ALIGN`
- **Figma**：OpsSidebar 88:2037、OpsTopbar 88:2045、O00 237:29910；共 3 帧
- **现状**：`ops-nav.ts` 的编号错位（见复核结论）；窄屏点击区 40px。
- **需求明细**：1）`code` 改按 Figma 编号，并新增 appeals / chargebacks / dsar / offboarding / notices 等 slug（先占位，内容空态即可）。2）点击区不小于 44px。3）O00 研发验收页：只在本机档位显示，列出每个 slug 当前已接真实接口还是演示。
- **接口与数据**：无。
- **验收标准**：锁定测试断言 OPS_NAV 的 code 与 Figma 映射表一致；390 宽度下导航项高度 ≥44px。
- **涉及路径 / 工位**：`components/ops-nav.ts`、`ops-shell.tsx`、`ops-nav-strip.tsx`（agy2）。
- **依赖**：无（可以和 UI-OP-00 并行）

#### UI-WW-01 W08 签名短链接上真实令牌校验与执行
- **优先级 / 波次**：P0 · 第一波
- **建议任务 ID**：`WWW-W08-TOKEN-CONSUME`（界面任务 `WWW-W08-ACTION-LEGAL`、`WWW-W08-ACTION-ROUTE-RENDER` 已登记并完成）
- **Figma**：W08、Web/link、receipt、expired；共 13 帧；代表节点 54:150、237:139198、237:139248、237:139288
- **现状**：`app/action/[token]/action-link-state.ts` 按前缀模拟；回执是前端模拟的；后端 `notifications-hub-impl.ts` L471–520 已有 HMAC 一次性令牌。
- **需求明细**：1）GET 时只校验、不消费，展示"确认这次快捷操作"（防止邮件扫描器预取后令牌被用掉）。2）POST 确认后再消费，展示真实回执（撤下待发内容等）。3）过期、已用、签名错误统一显示 expired 帧，并提供"登录后台处理"链接。4）去掉 `?state=` 覆盖参数在生产环境的作用。5）中英文；390 宽度。
- **接口与数据**：需 agy1 提供 `POST /api/quick-actions/consume`（放在 admin api 或 www 的 server action 直连 package）。nonce 一次性需要持久化（目前是内存，需 swarm 落表）。
- **验收标准**：伪造签名返回 expired；同一令牌第二次 POST 返回 already_used；GET 不改变状态。
- **涉及路径 / 工位**：`apps/www/src/app/action/[token]/**`（agy2）；接口（agy1）。
- **依赖**：无

#### UI-WW-02 公开状态页与历史事件详情 W07 / status / incident
- **2026-12-15 进度**：✅ 已合入 #1259 (`0bb553bb`)（已在 `main @ 4c6566eb` 验收合入，后续无需重复核查）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`WWW-STATUS-INCIDENTS`
- **Figma**：W07、Web/status ×4、Web/incident ×4；共 9 帧；代表节点 54:128、237:73839、237:73891
- **现状**：`www-status-page.tsx` 的组件状态全是"待接入"，没有事件列表和事件详情路由。
- **需求明细**：新增 `/status/incidents/[id]` 页面；事件按时间线展示（发现 / 定位 / 恢复）；组件状态读取巡检汇总；子处理方清单读 UI-OP-12a 的数据。
- **接口与数据**：无凭据时可以先交付：事件以 `apps/www/content/incidents/*.md` 入库（静态），组件状态继续显示"待接入"。实时数据依赖 **B-006**。
- **验收标准**：不存在的事件返回 404；页面上不出现任何百分比可用性数字，除非数据源已接入。
- **涉及路径 / 工位**：`apps/www/src/app/status/**`（agy2）。
- **依赖**：UI-OP-12a（可选）；阻塞 B-006（可降级）

#### UI-WW-03 官网开户漏斗交接到真实注册
- **2026-12-15 进度**：✅ 已合入 #1245 (`1ed9ed16`)（已在 `main @ 4c6566eb` 验收合入，后续无需重复核查）
- **优先级 / 波次**：P0 · 第一波
- **建议任务 ID**：`I7-WWW-SIGNUP-HANDOFF`（已登记）
- **Figma**：Web/join ×4；代表节点 237:73937、237:73964
- **现状**：`join-funnel.tsx` 只有前端校验，没有提交。
- **需求明细**：凭邀请码开户或登录；提交后跳转到 admin `/signup` 并带上邀请码（采用交接方案，不在 www 建账号）；按 I7-04 记录来源参数；窄屏点击区 ≥44px（当前 38×36）。
- **接口与数据**：使用 admin 的 A1 注册接口（agy1 已有，或补邀请码校验 API）。
- **验收标准**：邀请码无效时留在原表单，并显示字段级错误；提交成功后 302 到 admin，utm 参数被保留。
- **涉及路径 / 工位**：`apps/www/src/components/join-funnel.tsx`（agy2）。
- **依赖**：无

#### UI-WW-04 模板详情页与独立帮助文档页
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`WWW-TEMPLATE-DOC-DETAIL`
- **Figma**：Web/light ×4、Web/app ×4、Web/doc ×4；共 12 帧；代表节点 237:73645、237:73691、237:73787
- **现状**：只有模板卡片；域名和邮箱内容并在帮助页里。
- **需求明细**：`/templates/[slug]`（工程灯饰、小家电）用插画（UI-DS-04）和 renderer 预览图；`/help/[doc]` 新增"连接网站不影响企业邮箱"独立页；页面继续保留演示免责声明。
- **接口与数据**：静态内容。
- **验收标准**：未知 slug 返回 404；每页 H1 唯一；中英文都有。
- **涉及路径 / 工位**：`apps/www/src/app/templates/**`、`help/**`（agy2）。
- **依赖**：UI-DS-04

#### UI-HD-01 F04 同号通知恢复组件挂到询盘页
- **2026-12-15 进度**：✅ 已合入 #1249 (`bebc351e`)（已在 `main @ 4c6566eb` 验收合入，后续无需重复核查）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-F04-NOTIFY-RECOVERY-MOUNT`
- **Figma**：F04 已收到询盘 / 站内通知已入队 / 售前已接手（各 2 帧）、F04/1440 ×5、F04/390 ×5；共 16 帧；代表节点 312:180616、2076:118575、2076:118718
- **现状**：`apps/admin/src/components/desktop/inquiries-notification-recovery.tsx`（5 态）和 `inquiries-notification-messages.ts` 都已写好，但没有任何路由引用。
- **需求明细**：在询盘详情（#1213 的 `sales-*.tsx`）里，按通知投递状态挂载这个组件：邮件失败 / 留在队列 / 售前已接手 / 待回复；1440 和 390 两种宽度。
- **接口与数据**：`notification-delivery-reader.ts`（db-repositories）已存在；需 agy1 在询盘详情接口里返回 deliveryState。邮件依赖 **B-008**，没有凭据时停在"站内通知已进入队列"态。
- **验收标准**：询盘详情页存在 `data-f04-state`；五种状态都有快照断言；手机 390 宽度 axe 通过。
- **涉及路径 / 工位**：`apps/admin/src/components/desktop/sales-*.tsx`（agy2）。
- **依赖**：#1213；阻塞 B-008（可降级）

#### UI-HD-02 跨角色验收脚本（买家→商户）与 F12 键盘走查
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`E2E-CROSS-ROLE-INQ-HANDOFF`
- **Figma**：整套设计入口、跨角色验证 INQ-2026-0246、F12 返回交接获焦 / 查看规范获焦 / 实现验收清单、原型演示；共 6 帧；代表节点 237:120126、312:180790、1925:121998
- **现状**：这些是交接帧，不属于产品界面；`ops-f12-keyboard-focus.test.ts` 已覆盖运营台 F12。
- **需求明细**：**不做页面**。写一条 Playwright 端到端：买家站提交询盘 → 商户收件箱出现 → F04 状态变化；再写一条键盘走查脚本（Tab 顺序、返回后焦点回到原位）。
- **接口与数据**：本机演示租户。
- **验收标准**：端到端测试在 `pnpm accept` 的本机档位里通过。
- **涉及路径 / 工位**：`tests/e2e/**`（agy2）。
- **依赖**：UI-HD-01

#### UI-DS-01 三端设计令牌单一来源
- **优先级 / 波次**：P1 · 第一波
- **建议任务 ID**：`ADM-UI-TOKENS-SYNC`（已登记，状态 pending）
- **Figma**：组件库 3:2、组件库 v2 78:61；共 2 帧
- **现状**：admin / ops / www 三个 `globals.css` 各 37 个令牌，内容相同，但各自复制了一份。
- **需求明细**：抽出一份 `tokens.css`（建议放在 `packages/i18n` 之外新建的 `packages/design-tokens`，需所有者确认是否允许新建包；不允许的话改为加一条一致性测试）；统一 7 档字号和浮层动效时长；三端都 `@import`。
- **验收标准**：锁定测试断言三端解析出的令牌集合完全相等；视觉回归截图无差异。
- **涉及路径 / 工位**：三端 `globals.css`（agy2）。
- **依赖**：无

#### UI-DS-02 通用组件补齐：表单控件、Modal、Progress
- **2026-12-15 进度**：✅ 已合入 #1255 (`fbe92f13`)（已在 `main @ 4c6566eb` 验收合入，后续无需重复核查）
- **优先级 / 波次**：P1 · 第一波
- **建议任务 ID**：`ADM-UI-PRIMITIVES`（已登记）
- **Figma**：组件库 v2 79:69、2274:16431、2286:261；FRZ09/Loading/Progress ×4；共 7 帧；代表节点 2286:261、165:75449、165:75453
- **现状**：`components/ui/` 共 15 个件，没有 Input/Select/Checkbox/Switch/Tabs/Modal/Progress；`radix-ui` 1.8.1 已安装；Toast 由 #1216 提供。
- **需求明细**：基于 radix-ui 实现以上 7 个件；Progress 包含 Active / Complete / Unavailable / Indicator 四态；Modal 和 Sheet 共用 OverlayShell；支持 `prefers-reduced-motion`。查 mwg 的 dialog / forms 指南。**运营台使用原生 `<dialog>`，本 WP 不改 ops。**
- **验收标准**：每个件都有键盘与 aria 测试；axe 无 serious 问题。
- **涉及路径 / 工位**：`apps/admin/src/components/ui/**`（agy2）。
- **依赖**：#1216（合入后再开）

#### UI-DS-03 Lucide 36 图标集
- **优先级 / 波次**：P2 · 第二波
- **建议任务 ID**：`ADM-UI-ICON-SET`
- **Figma**：Icons 65:2；共 1 帧
- **现状**：`components/icons.tsx` 约 8 个、`nav-icons.tsx` 若干；三端都没有装 lucide。
- **需求明细**：引入 `lucide-react`，按 Figma 列出的 36 个名字做白名单导出；尺寸 16/20/24；装饰性图标加 aria-hidden。
- **验收标准**：导出数量 = 36；包体积增长 ≤15KB（只按需引入）。
- **涉及路径 / 工位**：`apps/admin/src/components/icons.tsx`（agy2）。
- **依赖**：无

#### UI-DS-04 插画素材入库（L 灯饰 6 + 模板 T01–T10 各 3）
- **优先级 / 波次**：P2 · 第二波
- **建议任务 ID**：`DS-ILLUSTRATIONS-IMPORT`
- **Figma**：插画素材 36 帧；代表节点 94:255、94:258、94:261、94:288
- **现状**：未入库；T01、T02 也不在 `BUILTIN_SITE_TEMPLATES` 里（`apps/renderer/src/builtin-site-templates.ts`）。
- **需求明细**：通过 Figma images API 导出 SVG（不在日志里回显令牌），优化后放到 `apps/renderer/assets/illustrations/`；模板卡片、hero、product 三种用途分别给出尺寸；补上 T01/T02 的模板注册；提供 alt 文案（中英文）。
- **验收标准**：36 个文件都存在且每个 ≤40KB；模板库 T01–T10 都能编译。
- **涉及路径 / 工位**：`apps/renderer/**` 模板样式（agy2）。
- **依赖**：无

#### UI-DS-05 Site/Trade Details 贸易条款区块
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`RENDER-TRADE-DETAILS-BLOCK`
- **Figma**：Site/Trade Details 145:1929；共 1 帧（BQ01 147:1808 已因 #1200 上调为已实现，只需回归）
- **现状**：renderer 里没有该区块；#1204 已有 incoterms 空档案 CTA。
- **需求明细**：展示 MOQ、交期、付款方式、incoterms、样品政策（读 company-incoterms 和 sample-policy）；空档案时整块不渲染；支持 RTL。
- **接口与数据**：数据由 agy1 在编译输入里提供（`merchant-site-compile.ts`）。
- **验收标准**：字段齐全时输出语义 `<dl>`；空档案时不输出该块；`dir=rtl` 快照断言。
- **涉及路径 / 工位**：`apps/renderer/src/extended-blocks.ts`（agy2）；编译输入（agy1）。
- **依赖**：#1204

#### UI-DS-06 保存回执边界、减少动效对照与表单选购补充态
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`DS-RECEIPT-BOUNDARY-MOTION`（相关任务 `F12-MOTION-OPS-KEYBOARD` 已登记）
- **Figma**：F12/ReceiptBoundary 1925:153930、常规与减少动效对照 1925:153931、UI 补充 2293:566、动效演示 Playground 128:492；共 4 帧
- **现状**：后台保存回执只有 motion-safe 处理；renderer 的动效 8 个预设已经齐全（`motion-layer.ts`）。
- **需求明细**：做一个 `<ReceiptBoundary>`，统一表现保存中 / 已保存 / 失败三态，减少动效时不用位移只淡入；补齐表单与选购的 12 个补充态；Playground 只做 Storybook 式的本机开发页，不上线。
- **验收标准**：模拟 `prefers-reduced-motion: reduce` 时，transform 动画时长为 0。
- **涉及路径 / 工位**：`apps/admin/src/components/ui/**`、`apps/renderer/src/round2-blocks-render.ts`（agy2）。
- **依赖**：UI-DS-02

### 汇总表

| WP-ID | 标题 | 优先级 | 波次 | Figma 帧数 | 依赖 | 阻塞 |
|---|---|---|---|---|---|---|
| UI-OP-00 | 真实员工身份、TOTP 与角色映射 | P0 | 一 | 9 | #1201 | — |
| UI-OP-01 | staff_action + 审计页 O12 | P0 | 一 | 4 | OP-00 | — |
| UI-OP-02a | 双人复核 / 延时生效闸门 | P0 | 一 | 8 | OP-01、#1216 | — |
| UI-OP-02b | 逐次申请临时只读 O39/O15 | P0 | 一 | 20 | OP-02a | — |
| UI-OP-17 | 导航编号对齐与 O00 | P1 | 一 | 3 | — | — |
| UI-OP-04 | 租户目录与租户 360 只读 | P0 | 二 | 8 | OP-01 | — |
| UI-OP-05 | 五队列与支持工单 | P0 | 二 | 11 | OP-01 | B-008（可降级） |
| UI-OP-03 | KYB 例外与 F07 并发复核 | P1 | 二 | 23 | OP-02a/02b | B-011 |
| UI-OP-06 | 处置动作与举报 | P1 | 二 | 8 | OP-02a | — |
| UI-OP-07 | 申诉复核 O31 | P1 | 二 | 9 | OP-06、OP-02b | — |
| UI-OP-09 | 暂停 / 恢复自动化 O28/O34 | P1 | 二 | 9 | OP-02a | — |
| UI-OP-11a | 数据主体请求 O36 | P1 | 二 | 14 | OP-02a | — |
| UI-OP-13 | 钱包调整与计量 | P1 | 二/三 | 20 | OP-02a、#1191 | B-005（可降级） |
| UI-OP-08 | 拒付专案 O32 | P1 | 三 | 12 | OP-02a、OP-05 | B-007 |
| UI-OP-10 | 侵权通知与官方来函 O35 | P1 | 三 | 7 | OP-02a/02b | B-010（可降级） |
| UI-OP-11b | 停用删除 O17 与保留 O41 | P1 | 三 | 12 | OP-02a、#1206 | B-006（可降级） |
| UI-OP-12a | 数据地图与合规登记 O30/O46 | P1 | 三 | 10 | OP-01 | B-010（可降级） |
| UI-OP-12b | 信任 / SLO 指标与事件计时 | P2 | 三 | 21 | OP-01 | — |
| UI-OP-14 | 开关、灰度、行业包、公告 | P2 | 三 | 22 | OP-02a | — |
| UI-OP-15 | 模型网关与准入 | P2 | 三 | 6 | OP-02a | B-005 |
| UI-OP-16 | SRE 告警与值守手册 | P2 | 三 | 12 | OP-01 | B-008 |
| UI-WW-01 | W08 真实令牌校验与执行 | P0 | 一 | 13 | — | — |
| UI-WW-03 | 开户漏斗交接真实注册 | P0 | 一 | 4 | — | — |
| UI-WW-02 | 状态页与事件详情 | P1 | 二 | 9 | OP-12a（可选） | B-006（可降级） |
| UI-WW-04 | 模板详情与文档页 | P2 | 三 | 12 | DS-04 | — |
| UI-HD-01 | F04 通知恢复组件挂载 | P1 | 二 | 16 | #1213 | B-008（可降级） |
| UI-HD-02 | 跨角色端到端与键盘走查 | P2 | 三 | 6 | HD-01 | — |
| UI-DS-01 | 三端令牌单一来源 | P1 | 一 | 2 | — | — |
| UI-DS-02 | 通用组件补齐 | P1 | 一 | 7 | #1216 | — |
| UI-DS-03 | Lucide 36 图标 | P2 | 二 | 1 | — | — |
| UI-DS-04 | 插画素材入库 | P2 | 二 | 36 | — | — |
| UI-DS-05 | Trade Details 区块 | P1 | 二 | 1 | #1204 | — |
| UI-DS-06 | 回执边界与减少动效 | P2 | 三 | 4 | DS-02 | — |

> 未单列 WP、已经满足的分组（只需回归）：官网 W01–W06、F01 法律文档 24 帧、Web/home、features、price、rates、templates、help、legal；12 动效 FRZ09 / F12 轮播共 79 帧；Site Blocks 42 帧；App/Ops Sidebar 与 Topbar。O42 知识库的数据源随 UI-OP-14b 一起接入。
