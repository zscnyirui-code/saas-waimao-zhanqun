> 本文件是《[前端 UI 上线全量需求报告](README.md)》的第 3 分段。通用完成定义、波次排期、去重裁定见 README；与 README 冲突时以 README 为准。

> **2026-12-15 进度同步（`main @ 4c6566eb`，避免重复核查）**：本分段 **P0 `UI-MB-01`**（#1244 `1c0e1513`）、**P0 `UI-MB-02`**（#1243 `8b055ecb`）、**`UI-OV-02` + `UI-OV-04`**（#1250 `2ee6b0ab`）、**`UI-OV-05`**（#1256 `c60c4cc6`）已完整合入；**P0 `UI-OV-01`** 共用原语与编辑器离开守卫已合入（#1242 `7771c630` + #1260 `fbbc972d`），余 3 处主按钮改二步确认待所有者裁定更新 4 份旧锁测（见主报告 §6 #6）。

## 商户移动端 · 登录开通与账号安全 · 全局弹层（Figma 页：02 商户后台 · 移动 / 03 登录与开通 / 07 弹窗 · 抽屉 · 状态；帧：已实现 45 / 部分 306 / 未实现 347，按当前 main 复核后）

> 分页：02 页 320 帧 = 11 / 149 / 160（不变）；03 页 250 帧 = 33 / 107 / 110（审计时 31 / 88 / 131）；07 页 128 帧 = 1 / 50 / 77（审计时 1 / 40 / 87）。#1216 合并后 07 页 OG05、OX01 转为已实现（+2）。复核基线 main @ 3c8fc54。凡涉及 HTML/CSS/浏览器端 JS 的工作包，开写前先跑 `node tools/dev/mwg.mjs search <dialog|bottom-sheet|combobox|toast|form-validation>`，并在任务备注里记下查到的条目。

### 复核结论
- **账号体系的根本问题（03 页全部依赖它）**：`apps/admin/src/server/auth.ts` L56–63 的 `isLoginAvailable()` 只在 `APP_PROFILE=local` 时返回 true。所有会话都写死在 `LOCAL_DEV_TENANT_ID`（L19），状态放在进程内存 Map，不是真实身份服务（A1-13 Logto / 任务 `M-A1` 仍为 pending）。库表已经有了：`0105_a1_auth.sql` 里的 session / auth_factor / login_event / legal_document_version，`0110_a2_members.sql` 里的 member_invite / support_access_grant / ownership_transfer。但 `packages/db-repositories` 里只有 `member-invite.ts`、`member-tenant-state.ts`，其余都没有仓储。`packages/tenancy/src/totp-and-recovery.ts`、`auth-and-org.ts` 也只有内存版处理器。所以 03 页每个工作包都要单列“需 agy1/swarm 先提供的接口”。纯 UI 部分可以先按契约做，接口未就绪时显示“未接入”的诚实状态。
- **03 页状态上调**：①企业验证 kybwait / kybpending / kybmore / kybdeny（8 帧）由“未实现”改为“部分”：a74e101 / ed66099 `[ADM-SETTINGS-KYB-STATUS]` 让设置页 `VerificationPanel`（`ops-settings-workbench.tsx` L701 起）真实读取 `/api/merchant/kyb/status`，能区分 401/403/空/五个阶段，但还没有对应的专页、材料提交和申诉。②重签 legal / legalhold / L08 / F01-A1-09（13 帧）由“未实现”改为“部分”：#1206 交付了 `/legal-hold` 页，但接受记录只写进 Cookie `admin_legal_reconsent_v`（`legal-hold/actions.ts`），版本号硬编码在 `legal-hold-model.ts`，没有任何路由闸门把人导到该页，也没有落库回执。所以规格 A1“未接受最新条款不能发布网站”目前不成立。③向导 w2 市场与语言（2 帧）由“部分”改为“已实现”：#1213 的 `onboarding-markets-confirm.tsx` 已接 `GET/POST /api/onboarding/markets`。
- **07 页状态上调**：F03/C8（10 帧）由“未实现”改为“部分”，OX14 仍为“部分”。#1205 的 `site/domains/domains-workbench.tsx` 覆盖了 pending_txt / caa_blocked / conflict_occupied / ssl_active 和健康事件，但域名列表放在组件本地状态（L92 `useState<CustomDomainItem[]>([])`），没有接口，刷新就丢。OG05 Toast、OX01 Step-up 在 #1216（未合并），`StepUpDialog` 只校验格式，`onVerified(code)` 要由调用方交给服务端核验，下面的工作包都把它当依赖引用。
- **02 页没有实质变化**：`apps/admin/src/app/mobile/**` 和 `components/mobile/mobile-list-shell.tsx` 里一个 `fetch` 都没有，M02/M10–M13 仍是静态外壳加三态。但 #1213 已经让桌面询盘、报价、商品、事实接上真实 PG（`/api/merchant/inquiries|quotes|products|facts`），手机端可以直接复用这些接口，M02/M03/M09/M11 的阻碍从“没接口”变成“没 UI”。M01 首页数字仍是“待接入”（`app/page.tsx` L29–34）。
- **高风险缺口**：两个不可逆操作执行前没有确认：`site/releases/site-releases-console.tsx` L193 `handleRollback`、`sales-quotes.tsx` L331 `handleApproveSendQuote`，点一下就直接请求。这对应 OY06 / OS02，列为 P0。另外 admin 顶栏按钮 `min-h-10`（40px，`app-shell.tsx` L58/L64），低于 Figma 规定的 44px。
- **全局入口全部缺失**：没有顶栏铃铛、⌘K、帮助抽屉、用户/组织菜单（`app-shell.tsx` 只有编辑器入口、语言切换和退出）。基础件已经具备：`ui/sheet.tsx` L28 支持 `side='bottom'`，`ui/dropdown-menu.tsx`，编辑器 L933 有原生 `<dialog>` 写法。还没有共用的 Dialog/ConfirmDialog 原语，#1216 只带来 StepUpDialog。
- **外部阻塞分布**：钱包、收款、退款、沙箱（07 OW/F06W/OX13，02 XM/F、RM27–28、RM45–47）依赖 B-007；短信、入站邮件、推送、Telegram（Access/sms、XM/M、A06 iPhone、OX15）依赖 B-008；企业验证服务商依赖 B-011；协议正文依赖 B-010；第三方登录要的 Google/Apple OAuth 客户端凭据目前没有登记阻塞项（建议所有者新登记）。

### 工作包

#### UI-OV-01 共用确认对话框与发布/回滚/删除/离开确认
- **2026-12-15 进度**：🟡 原语与离开守卫已合入 #1242/#1260；3 处主按钮改二步待旧锁测裁定（已在 `main @ 4c6566eb` 验收合入，后续无需重复核查）
- **优先级 / 波次**：P0 · 第一波
- **建议任务 ID**：`ADM-OVERLAY-CONFIRM-DIALOG`
- **Figma**：OY05、OY06、OY07、OG07、PR11；5 帧；22:2252、22:2452、22:2633、25:3700、160:30116
- **现状**：`site-releases-console.tsx` L193 回滚直接 POST；`editor-client.tsx` L453 发布直接执行；`ops-settings-workbench.tsx` 的删除账户抽屉只读；编辑器有未保存提示，但没有离开拦截弹窗；`ui/` 里没有 Dialog。
- **需求明细**：1）新建 `ui/dialog.tsx`（radix Dialog，焦点圈定、Esc、返回焦点、`motion-safe` 动效令牌）和 `ui/confirm-dialog.tsx`（tone=default|danger，可选“输入确认词”，可选挂 `StepUpDialog`）。2）回滚：弹窗列出目标版本号、当前线上版本、“回滚后买家立即看到旧版”，确认后才调 `/api/releases/[id]/rollback`。3）编辑器发布：确认弹窗汇总质检阻断数和语言数。4）删除租户（OY07）：输入工作区 slug 后按钮才可用，提交前走 OX01；接口未就绪时按钮禁用并显示“未接入”。5）OG07：编辑器离开未保存时用 `beforeunload` 加站内路由拦截弹窗；会话 401 时弹“登录已过期”，原地保存草稿后跳 `/login?next=`。6）中英文案成对；1440 居中，390 改为底部全宽。
- **接口与数据**：已有 `/api/releases/[id]/rollback`、编辑器发布 action；删除租户需 agy1 提供 `POST /api/tenant/deletion-requests`（A1-07 再验证）。无外部阻塞。
- **验收标准**：锁定测试断言“未确认不发请求”（拦截 fetch，计数为 0）、输入词不匹配时按钮 `disabled`、Esc 后焦点回到触发按钮；Playwright：回滚→取消→版本列表不变；axe：`role=dialog` 有 `aria-labelledby`，无违规。
- **涉及路径 / 工位**：`apps/admin/src/components/ui/{dialog,confirm-dialog}.tsx`、`site/releases/site-releases-console.tsx`、`editor/editor-client.tsx`、`ops-settings-workbench.tsx` / agy2
- **依赖**：#1216（StepUpDialog）；改 `site-releases-console.tsx` 前先合 #1217，或叠加在 #1217 之上

#### UI-AU-02 设置页两步验证真实绑定与恢复码（L03）
- **优先级 / 波次**：P0 · 第一波
- **建议任务 ID**：`ADM-FACTS-COPY-2FA-UI`（已登记，pending；本包只承接其中 2FA 部分）
- **Figma**：L03、Access/setup、F01/EN setup、F01/EN Recovery demo、OT12（07 页）；9 帧；13:79、237:63379、2164:3190、2217:3236、23:3922
- **现状**：`ops-settings-workbench.tsx` L860–990：开启抽屉有三步 Stepper、6 位格式校验，提交后只显示“待接入”（`totpPendingResult`）；恢复码按钮固定 `disabled`。
- **需求明细**：1）状态卡读取真实状态：未开启 / 已开启（显示绑定时间）/ 读取失败 / 无权。2）开启流程：取 otpauth URI，在本地生成二维码并提供可复制的密钥，输入 6 位码确认；错误码行内报错，连错 5 次提示稍后再试；成功后 Toast 提示，状态卡刷新。3）开启成功后立即生成 10 个恢复码，只显示这一次：提供复制和下载 .txt，必须勾选“我已保存”才能关闭；关闭后不可再查看。4）重新生成恢复码、关闭 2FA 都要先走 OX01 再验证。5）接口未就绪时保留现有“未接入”说明，严禁伪造“已开启”或假恢复码。6）1440 抽屉 / 390 全屏 Sheet；中英文案。
- **接口与数据**：需 agy1 提供 `GET /api/account/2fa`、`POST /api/account/2fa/totp/enroll`（返回 otpauthUri，不落库）、`POST /api/account/2fa/totp/confirm`、`POST /api/account/2fa/recovery-codes`、`DELETE /api/account/2fa`；需 swarm 提供 `auth_factor` PG 仓储（0105 L216，只存恢复码哈希）。逻辑复用 `packages/tenancy/src/totp-and-recovery.ts` L138。
- **验收标准**：二维码不经过第三方域名（CSP 不新增放行）；恢复码 DOM 关闭后被清除；接口返回 501/未配置时界面出现“未接入”且不出现“已开启”；axe 无违规；390 截图无横向溢出。
- **涉及路径 / 工位**：`components/desktop/ops-settings-workbench.tsx`（建议把安全分区拆成 `settings/security-panel.tsx`）/ agy2；接口 / agy1；仓储 / swarm
- **依赖**：#1216、UI-OV-01；M-A1 身份服务

#### UI-AU-03 登录第二因素、恢复码登录与 72 小时申诉（L07）
- **优先级 / 波次**：P0 · 第一波（factor / recover）；P1 · 第二波（L07 / recoverhold）
- **建议任务 ID**：`ADM-LOGIN-FACTOR-RECOVERY`
- **Figma**：Access/factor、F01/EN factor、Access/recover、F01/EN recover、L07、Access/recoverhold、F01/EN recoverhold；10 帧；237:63339、2139:3161、237:63421、2147:3224、53:65、237:64536
- **现状**：`login/actions.ts` 只有两步 `requestCode` → `verifyCode`，没有 factor 步骤；`login/state.ts` 的 step 只有 email/code；没有恢复页和申诉页。
- **需求明细**：1）`LoginState.step` 增加 `factor`：账号已开 2FA 时，邮箱码通过后进入 6 位动态码页；同页可切换“使用恢复码”（格式 xxxx-xxxx），每个恢复码只能用一次，用后提示剩余数量。2）新增 `/login/recover`（公开路由）：已有恢复码时走自助恢复；恢复码也丢了时进入申诉表单（工作区、注册邮箱、企业验证文件编号、联系方式），提交后进入 recoverhold 页，显示 72 小时倒计时、“已通知全部管理员”和工单号。3）中英文案；390 单栏。
- **接口与数据**：需 agy1 让 `completeEmailLogin` 返回 `{ needFactor: true, factorChallengeId }`，并提供 `verifyLoginFactor` 和 `POST /api/account/recovery/appeals`（公开，加 Turnstile，A1-08 冷静期 72 小时）；需 swarm 提供 login_event 写入。无外部阻塞（通知管理员走站内信，邮件依赖 B-008，未接通时只写站内信）。
- **验收标准**：已开 2FA 的账号只过邮箱码时拿不到 `admin_session` Cookie；恢复码重复使用返回错误；申诉页不泄露邮箱是否存在（统一回执）；Playwright 走完 email→code→factor→首页。
- **涉及路径 / 工位**：`apps/admin/src/app/login/{actions.ts,state.ts,login-form.tsx}`、新建 `app/login/recover/**` / agy2；`server/auth.ts` / agy1
- **依赖**：UI-AU-02

#### UI-AU-06 协议重签拦截闭环（L08 / A1-09）
- **优先级 / 波次**：P0 · 第一波
- **建议任务 ID**：`LEGAL-RESIGN-GATE`（已登记，#1206 已交付页面）；收尾部分新登 `LEGAL-RESIGN-GATE-ENFORCE`
- **Figma**：Access/legalhold、L08、F01/A1-09（returning/desk/review 等 8 帧）；11 帧；237:63303、53:98、312:201122
- **现状**：`/legal-hold` 页和接受动作已有，但只写 Cookie；版本号写死；没有闸门。
- **需求明细**：1）在 `requireSession()` 之后加闸门：查询当前账号未接受的必签版本，有就 307 到 `/legal-hold?next=`（仅白名单站内路径）。2）页面读服务端版本台账（标题、版本、摘要、变更说明链接），逐份勾选后提交，落库记录接受人、时间和来源 IP，Cookie 只作缓存。3）A1-09 的 returning / desk / review 三种变体：回访登录、桌面复核、只读预览（无权签署的成员看到“请所有者签署”）。4）发布按钮遇到未签状态时禁用并显示原因（与 UI-AU-17b 共用）。
- **接口与数据**：需 agy1 提供 `GET /api/legal/pending`、`POST /api/legal/acceptances`；需 swarm 提供 legal_document_version 和接受记录仓储（`extended-sql-repos.ts` L59 已有台账，可复用）。正文依赖 B-010，无正文时显示版本号加“正文待法务定稿”，不放占位条款。
- **验收标准**：未签账号访问 `/inquiries` 被 307 到 `/legal-hold`；签署后回到 next；`next=//evil` 被拒；只读成员看不到提交按钮；锁定测试覆盖“新版本发布后旧接受不再满足”。
- **涉及路径 / 工位**：`app/legal-hold/**`、`server/session.ts` 闸门调用点 / agy2 + agy1
- **依赖**：M-A1；与 #1206 的既有锁定测试兼容

#### UI-MB-01 手机外壳与首页真实待办（M01）
- **2026-12-15 进度**：✅ 已合入 #1244 (`1c0e1513`)（已在 `main @ 4c6566eb` 验收合入，后续无需重复核查）
- **优先级 / 波次**：P0 · 第一波
- **建议任务 ID**：`ADM-MOBILE-HOME-WIRE`
- **Figma**：M01、RM01、M04、M05；4 帧；12:2、237:117495、12:244、12:339
- **现状**：`app/page.tsx` 五类待办显示“待接入”；M04 / M05 是桌面页响应式堆叠；顶栏点击区 40px。
- **需求明细**：1）五类待办（新询盘、待发报价、待确认事实、待发布、钱包提醒）用真实计数，单项取数失败显示“—”加重试，不能显示成 0。2）M04 网站卡：线上版本、最近发布时间、待发布草稿数，入口跳 `/site/releases`。3）M05 营销卡：只展示已有数据，未连接社媒时显示连接引导。4）把 `app-shell.tsx` 顶栏和底部 Tab 的点击区统一到 ≥44px。5）加载用骨架；零与未知分开显示。
- **接口与数据**：已有 `/api/merchant/inquiries`、`/api/merchant/quotes`、`/api/merchant/facts`、`/api/releases`；建议 agy1 提供聚合接口 `GET /api/merchant/worklist-counts`，省得首页并发 5 个请求。
- **验收标准**：mock 某个接口 500 时只有对应卡显示“—”和重试；390 下所有可交互元素 `getBoundingClientRect` ≥44×44；axe 无违规。
- **涉及路径 / 工位**：`app/page.tsx`、`components/app-shell.tsx`、`components/mobile/*` / agy2
- **依赖**：#1213（已合入）

#### UI-MB-02 手机询盘列表接真、M03 询盘详情与转给同事（OS04）
- **2026-12-15 进度**：✅ 已合入 #1243 (`8b055ecb`)（已在 `main @ 4c6566eb` 验收合入，后续无需重复核查）
- **优先级 / 波次**：P0 · 第一波
- **建议任务 ID**：`ADM-MOBILE-INQUIRY-DETAIL`
- **Figma**：M02、M03、XM/M01、XM/M03、RM16、RM17、RM24、OS04（07 页）；10 帧；12:85、12:173、312:116149、312:116267、237:118811、22:1255
- **现状**：`inquiries/page.tsx` 手机端只渲染静态 `MobileCollectionView`；桌面 `sales-inquiries.tsx` 已接列表、详情、分配、草稿、发送。
- **需求明细**：1）M02 列表复用 `/api/merchant/inquiries`，保留分类 Tab 和三态，并加下拉刷新、分页。2）新增 `/inquiries/[id]` 手机详情：会话时间线（邮件回信归入原会话时显示“已归档”回执）、买家信息、AI 回复草稿、发送；发送被拦截（RM24）时显示原因和下一步。3）OS04“转给同事”：桌面用弹窗，手机用底部弹层，选择成员后加附言，调分配接口，成功后 Toast 提示。4）RM16 分渠道送达明细（只读）、RM17 已升级提醒态。5）详情页复用 UI-OV-05 的“更多操作”底部弹层。
- **接口与数据**：已有 `/api/merchant/inquiries/[id]`、`/assign`、`/reply-draft`、`/reply-send`；成员下拉需要 `GET /api/members`（见 UI-AU-07，未就绪时只允许“分给自己”）。
- **验收标准**：列表与桌面同一租户同一数据（锁定测试比对 id 集）；无权成员看不到“发送”；发送失败时保留草稿；Playwright 390 走列表→详情→草稿→发送。
- **涉及路径 / 工位**：`app/inquiries/page.tsx`、新建 `app/inquiries/[id]/**`、`components/mobile/*` / agy2
- **依赖**：UI-OV-05、#1216 Toast

#### UI-AU-01 登录限次锁定、会话过期专页与短信降级
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-LOGIN-LIMITED-TIMEOUT`
- **Figma**：Access/limited、F01/EN limited、Access/sessiontimeout、Access/sms、Access/smscode；10 帧；237:53647、2129:136936、237:131102、237:53687、237:53727
- **现状**：`auth.ts` L24 `MAX_CODE_ATTEMPTS=5`，到上限后返回 null，界面与“验证码无效”无法区分；会话过期只做重定向；短信流程 UI 已有，通道未接（`sms-flow.ts`）。
- **需求明细**：1）达到上限进入 limited 态：显示解锁倒计时、换邮箱入口和联系支持，提交按钮禁用。2）`/login?reason=expired` 显示“登录已过期”横幅并保留 next。3）短信：B-008 未接时整块显示 `smsNoSendNotice` 并引导回邮箱；接通后显示 60 秒重发倒计时。4）中英文案；390 布局。
- **接口与数据**：需 agy1 把 `completeEmailLogin` 的结果改成判别联合 `{ ok } | { reason: 'invalid'|'limited', retryAfterSec }`；B-008 短信通道，无凭据时按第 3 条降级。
- **验收标准**：连错 5 次后第 6 次显示 limited 而不是 invalid；倒计时 `aria-live=polite`；`reason` 参数被白名单过滤。
- **涉及路径 / 工位**：`app/login/**` / agy2；`server/auth.ts` / agy1
- **依赖**：无

#### UI-AU-05 邀请码开户、开户邮箱验证、协议接受与建租户（a/b 两个 PR）
- **优先级 / 波次**：P0 · 第二波
- **建议任务 ID**：`WWW-SIGNUP-INVITE-WIRE`（a）、`ADM-SIGNUP-VERIFY-TENANT`（b）
- **Figma**：a：L02、Access/invite、badinvite（5 帧）；b：signupcode、badreg、Access/legal、deniedrisk、F01/i18n 02 组（15 帧）；共 20 帧；13:40、237:53847、237:63153、237:63189、237:63261、237:131060
- **现状**：`apps/www/src/components/join-funnel.tsx` 只有前端格式校验，没有 fetch；`apps/www/src/app/actions.ts` 只有 `setLocale`；`tenancy/auth-and-org.ts` L175 `registerWithOtp` 是内存版。
- **需求明细**：a）www `/join` 提交邀请码到服务端判定（不存在 / 已用完 / 已过期 / 可用），可用时带一次性 handoff token 跳 admin `/signup`；Turnstile 复用 #1199 的接法。b）admin `/signup`：开户邮箱 6 位码、码过期（badreg）重发、工作区名和 slug 校验、协议逐份勾选（来源 legal_document_version）、提交后显示建租户进度并跳转开通向导；风控拒绝（deniedrisk）显示原因类别和人工通道，不暴露规则。三语：www 用 zh-CN / en / zh-TW，admin 用 zh-CN / en。
- **接口与数据**：需 agy1 提供 `POST /api/signup/invite-check`（www 侧经服务端代理）、`POST /api/signup/email-code`、`POST /api/signup/complete`（一次事务：租户 + 所有者 + 子域占位，A1-02）；需 swarm 提供 invite_code（0105 L98）仓储。依赖 B-008 发信，无凭据时 local 档位显示 devCode，生产档位按钮禁用并显示“发信未接入”。
- **验收标准**：同一设备 24 小时内第 4 次开户被拒；邀请码次数用完返回 badinvite；未勾全部协议不能提交；端到端从 `/join` 到 `/onboarding` 中位数 <2 分钟（A1 验收）。
- **涉及路径 / 工位**：`apps/www/src/app/join/**`、`components/join-*`；`apps/admin/src/app/signup/**`（新） / agy2；接口 / agy1
- **依赖**：M-A1、UI-AU-06（协议台账共用）

#### UI-AU-07 成员名录与邀请（含 OT01）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-MEMBERS-INVITE-UI`
- **Figma**：Access/teams、teamnew、invitesent、inviteexpired、memberok、teamcap、OT01（07 页）；13 帧；237:64572、237:64626、237:64672、237:64712、237:64784、23:1723
- **现状**：设置页成员表是空态占位，邀请抽屉只读（`ops-settings-workbench.tsx` L193、L600）；仓储 `db-repositories/src/member-invite.ts` 已有（`A2-MEMBER-INVITE-ISSUE-PG`）。
- **需求明细**：1）成员表：姓名、邮箱、角色、最近登录、状态；待接受的邀请单独分组，可撤回、重发。2）邀请弹窗：邮箱、角色（只能选当前角色有权授予的）、7 天有效提示；达到免费上限（teamcap）时禁用并说明。3）`/invite/[token]` 接受页：有效 / 过期 / 邮箱不符 / 已是成员 / 名额已满五态，成功进入 memberok 回执。4）390 列表卡片化。
- **接口与数据**：需 agy1 提供 `GET /api/members`、`GET/POST /api/members/invites`、`DELETE /api/members/invites/[id]`、`POST /api/invites/[token]/accept`；B-008 发信未接时显示邀请链接供手动复制，并注明“邮件未发送”。
- **验收标准**：只读角色调邀请接口得 403，UI 不显示按钮；过期邀请显示 inviteexpired；锁定测试覆盖名额满时原邀请保留（参照 `A2-INVITE-SEAT-RETRY-DOT5`）。
- **涉及路径 / 工位**：`app/settings/members/**`（从工作台拆出）、`app/invite/[token]/**` / agy2
- **依赖**：M-A1、UI-OV-01

#### UI-AU-08 角色权限、无权页、移除成员与设备会话管理
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-ROLES-DEVICES-UI`
- **Figma**：Access/roles、forbidden、manage、removed、devices、deviceout；12 帧；237:64816、237:64888、237:64966、237:65012、237:65158、237:65204
- **现状**：6 角色权限矩阵只读；没有 403 专页；没有设备列表。
- **需求明细**：1）权限矩阵改读服务端唯一矩阵（A2-02），审批人配置（A2-07 属 R2）只展示“R2 开放”。2）全局 `forbidden` 组件：在页面级和动作级复用，说明缺哪项权限、找谁申请。3）移除成员：确认弹窗说明“立即吊销其全部会话”，完成后进入 removed 回执。4）设备与登录安全：列出本人会话（设备、地区、最近活动、当前设备标记），可单个或全部退出（deviceout 回执），并列出最近 20 条登录事件。
- **接口与数据**：需 agy1 提供 `GET /api/account/sessions`、`DELETE /api/account/sessions/[id]`、`DELETE /api/members/[id]`、`GET /api/permissions/matrix`；需 swarm 提供 session（0105 L158）和 login_event（L270）仓储。
- **验收标准**：退出某设备后用其 Cookie 访问得 307；不能退出“当前设备”之外的他人会话；成员被移除后 1 分钟内会话失效（A1-13）。
- **涉及路径 / 工位**：`app/settings/security/**`、`components/forbidden-state.tsx` / agy2
- **依赖**：UI-AU-07、UI-OV-01

#### UI-AU-09 顶栏用户菜单与切换组织（含 OG04）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-ORG-SWITCH-MENU`
- **Figma**：Access/switchorg（3）、OG04（07 页）；4 帧；237:64924、2279:18664、25:3401
- **现状**：`app-shell.tsx` 只有语言下拉和退出按钮；`auth-and-org.ts` L352 `listUserTenants`、L371 `switchTenantContext` 是内存版。
- **需求明细**：1）顶栏头像下拉：账号信息、当前组织、切换组织列表、安全设置、退出。2）切换后整页重载权限，并 Toast 提示“已切换到 X”。3）手机端放进 `MoreSheet` 的“身份”分组。4）只有一个组织时隐藏切换入口。
- **接口与数据**：需 agy1 提供 `GET /api/account/tenants`、`POST /api/account/switch-tenant`（换签会话）。
- **验收标准**：切换后旧租户数据不残留（锁定测试比对切换前后的询盘 id）；下拉可用键盘操作，axe 无违规。
- **涉及路径 / 工位**：`components/app-shell.tsx`、`components/user-menu.tsx`（新）、`more-sheet.tsx` / agy2
- **依赖**：M-A1

#### UI-AU-10 所有权转让 24 小时与客服只读授权（含 OX11）
- **优先级 / 波次**：P1 · 第三波
- **建议任务 ID**：`ADM-OWNERSHIP-SUPPORT-GRANT`
- **Figma**：Access/transfer、supportgrant、grantlive、noaccess、F01/i18n 05、OX11（07 页）；10 帧；237:65044、237:65080、237:65122、237:131024、59:7526
- **现状**：无界面；表 ownership_transfer / support_access_grant 已有（0110 L166/L265），没有仓储。
- **需求明细**：1）转让：选接收人、OX01 再验证、双方确认、显示 24 小时冷静期倒计时，期间可撤销。2）客服授权：选时长（≤2 小时）、范围（只读），生效后顶栏常驻“支持人员正在查看”条，可随时收回；到期或收回后显示 noaccess。3）OX11 里的站点举报入口转 C10，本包只做链接。
- **接口与数据**：需 agy1 提供 `POST/DELETE /api/ownership-transfers`、`POST/DELETE /api/support-grants`；需 swarm 提供两张表的仓储。
- **验收标准**：冷静期内对方无所有者权限；授权到期后 ops 端读取得 403；审计中可见（A2-08）。
- **涉及路径 / 工位**：`app/settings/ownership/**` / agy2
- **依赖**：#1216、UI-AU-07

#### UI-AU-11 企业验证 KYB 专页、分级说明与材料提交
- **优先级 / 波次**：P1 · 第二波（状态页）/ 第三波（提交）
- **建议任务 ID**：`ADM-KYB-CASE-SCREENS`
- **Figma**：Access/trust、kyb、kybwait、kybpending、kybmore、kybdeny、appealed、tiers、recheck；18 帧；237:65236、237:65282、237:65366、237:65448、237:65524、237:130982
- **现状**：`VerificationPanel` 真实读取五个阶段（ADM-SETTINGS-KYB-STATUS）；没有专页、上传和申诉。
- **需求明细**：1）`/settings/verification` 按 status 分支渲染：kybwait（前置条件未满足，列出缺项）、kybpending（轮次和预计复核时间 `nextReviewAt`）、kybmore（逐条补件要求）、kybdeny（原因类别，`appealUsed=false` 时显示申诉入口）、appealed、recheck。2）tiers：T0/T1/T2 能力对照表（域名、自动发帖、在线收款）。3）kyb 提交表单：企业信息、受益人（持股按十进制精确求和）、证照上传；这一部分可单独拆 PR。
- **接口与数据**：已有 `GET /api/merchant/kyb/status`；需 agy1 提供 `POST /api/merchant/kyb/submissions`、`POST /api/merchant/kyb/appeals` 和上传签名接口。B-011 服务商未接时提交进入人工审核队列，界面写明“人工审核”。
- **验收标准**：五个阶段各有快照测试；受益人合计 ≠100% 时阻止提交；不在前端推断材料状态（沿用 `matUnknown`）。
- **涉及路径 / 工位**：`app/settings/verification/**` / agy2
- **依赖**：ADM-SETTINGS-KYB-STATUS（已合入）

#### UI-AU-12 帮助中心抽屉、回答反馈与工单跟踪（含 OG03）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-HELP-DRAWER-TICKETS`
- **Figma**：Access/support、supportfeedback、feedbackdone、D48 Help and diagnostics、F01/i18n 10、Access/tickettrack、D48 01 示例草稿、OG03（07 页）；18 帧；237:65572、237:131138、2100:104326、254:1896、2062:116406、25:3212
- **现状**：`/api/help/guides`（A7-GUIDES-BY-CONTEXT）、`/api/support/tickets/[id]/status` 已有，但没有界面调用；工单提交在设置页。
- **需求明细**：1）顶栏“？”打开右侧帮助抽屉：按当前路由取指南，提供搜索和“提交工单”入口。2）每篇回答下“哪里不合适？”反馈表单和回执。3）`/settings/tickets` 工单列表与进度时间线，可手动刷新。4）D48 自动脱敏示例：提交前高亮邮箱、电话、密钥等将被打码的片段。
- **接口与数据**：已有 guides、tickets、ticket status；需 agy1 提供 `GET /api/support/tickets`（本人列表）、`POST /api/help/feedback`。
- **验收标准**：抽屉内容随路由变化；反馈提交幂等；列表只含本人工单（锁定测试换成员）。
- **涉及路径 / 工位**：`components/help-drawer.tsx`、`app/settings/tickets/**` / agy2
- **依赖**：#1231（工单进展刷新）合并后叠加

#### UI-AU-13 一键自助诊断（域名 / 表单通知 / 社媒 / 支付）
- **优先级 / 波次**：P1 · 第三波
- **建议任务 ID**：`ADM-SELF-DIAGNOSTICS-UI`
- **Figma**：Access/diagnose、diagform、diagsocial、diagpayment、D48 Diagnostic results、A3-11（6）；16 帧；237:65616、254:1760、254:1808、254:1850、2100:104394、1184:174514
- **现状**：后端 `packages/orchestration/src/help-and-diagnostics.ts` L122 已有处理器；admin 没有路由。
- **需求明细**：诊断页列出四类检查，逐项显示通过 / 待处理 / 失败和修复步骤（如“DNS TXT 尚未生效”），可复查；结果可附到工单。变体矩阵：4 类 × 中英 × 1440/390。
- **接口与数据**：需 agy1 提供 `POST /api/support/diagnostics`；社媒和支付项依赖 B-007，未接时显示“未连接”而不是失败。
- **验收标准**：每类各有 pass/pending/fail 快照；复查按钮在请求中禁用。
- **涉及路径 / 工位**：`app/settings/diagnostics/**` / agy2
- **依赖**：UI-AU-12

#### UI-AU-14 开通向导断点续做与资料导入源（含 02 页 RM33–RM41）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-ONBOARDING-RESUME-IMPORT`
- **Figma**：Access/resume、w3、L04、L09、sourcefail、langchoice、RM33–RM41（02 页，9 帧）；19 帧；237:69422、237:66374、13:112、237:130940、254:93379、254:93605
- **现状**：`onboarding-progress.tsx` 能读取会话，但不跳回保存的步骤；上传只在本地排队（`onboarding-wizard.tsx`）。
- **需求明细**：1）进入向导时按 `/api/onboarding/session` 的断点直接跳到对应步骤。2）w3 上传：文件、旧站 URL、阿里 / 亚马逊链接、社媒导出包，每个来源有排队 / 解析中 / 成功 / 失败（sourcefail）状态，失败可重试。3）RM34–RM41 九个来源异常态：robots 禁止抓取、改从公开页继续、阿里店铺不属于本店、候选区、亚马逊不可访问、产品表补回、社媒只读连接不可用、导出包已解析。4）langchoice：说明行业示例之外的语言怎么处理。
- **接口与数据**：已有 `/api/onboarding/session`、`/api/parse-jobs/[id]/retry`；需 agy1 提供 `POST /api/onboarding/sources`（上传签名 + 建解析任务）和 `GET /api/parse-jobs?session=`。
- **验收标准**：刷新页面后回到同一步；同一文件重复提交只建一个任务；九个异常态都有文案快照。
- **涉及路径 / 工位**：`app/onboarding/**` / agy2
- **依赖**：无

#### UI-AU-15 免费版面解析与逐条确认事实
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-ONBOARDING-FACT-SWIPE`
- **Figma**：w4、w6、L12、Access/evidence、Access/missing；9 帧；237:66424、237:66638、53:207、237:66684、237:66470
- **现状**：只有一张示例事实卡；`catalog-facts.tsx` 已接 `/api/merchant/facts` 和确认接口（#1213）。
- **需求明细**：1）w4 显示版面解析结果预览（免费额度）。2）w6 / L12 卡片逐条确认：桌面用按钮，手机支持左右滑和按钮两种操作，每张卡附来源截图。3）证据不足（evidence）时不能确认，引导补料；缺实拍图（missing）时引导拍摄。
- **接口与数据**：复用 `/api/merchant/facts`、`/api/merchant/facts/[id]/confirm`。
- **验收标准**：没有键盘替代的手势不算交付（每次滑动都要有对应按钮）；确认后计数减 1；axe 无违规。
- **涉及路径 / 工位**：`app/onboarding/**`、可复用 `components/desktop/catalog-facts.tsx` 里的卡片 / agy2
- **依赖**：UI-AU-14

#### UI-AU-16 费用预估、钱包首充与待入账
- **优先级 / 波次**：P1 · 第三波
- **建议任务 ID**：`ADM-ONBOARDING-FIRST-FUND`
- **Figma**：w5、L10、Access/waitfund、A5-05 FF01（pick / pu / lu / USD 共 18 帧）；23 帧；237:66550、53:141、237:66596、2113:3047、2113:3128、2166:606
- **现状**：预估是静态文案；币种锁定只在后端（`packages/core/src/money.ts` L15、`wallet-ledger.ts` L685）。
- **需求明细**：预估区间和余额、首充选币种（选后锁定的提示）、对公转账待核对、首次入账回执、证据不足。变体：币种 × 中英 × 390。
- **接口与数据**：依赖 UI-OV-06a 的钱包接口；B-007 未接时只开放“对公转账 + 人工核对”，其余入口隐藏。
- **验收标准**：币种锁定后不可更改；待核对状态不显示余额增加。
- **涉及路径 / 工位**：`app/onboarding/**` / agy2
- **依赖**：UI-OV-06a

#### UI-AU-17 风格选型、生成预览、发布前检查与完成（a/b 两个 PR）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-ONBOARDING-STYLE-PREVIEW`（a）、`ADM-ONBOARDING-PREFLIGHT-DONE`（b）
- **Figma**：a：w7、style A/B/C（6）、watermark、w8、L05（13 帧）；b：w9、w10、qahold、done、L11（9 帧）；22 帧；237:69150、237:130790、237:69196、237:69288、237:69334、237:69376
- **现状**：三套主题只是文字卡；生成和发布都是前端演示。
- **需求明细**：a）三套方案用真内容截图或 iframe 预览（复用 `site/theme/theme-catalog.tsx`），行业示例加水印开关，生成后预览草稿。b）w9 选择询盘接收渠道；w10 发布前检查清单：质检报告、协议、域名、联系方式；qahold 列出阻断项并跳转修复；done 列出发布后待办，读真实任务。
- **接口与数据**：已有 `/api/releases`、`/api/releases/[id]/qa-report`；生成任务需 agy1 提供 `POST /api/onboarding/generate`。B-005 模型密钥未接时“生成”用行业包模板直出，并标注“未经 AI 改写”。
- **验收标准**：有质检阻断时发布按钮禁用；done 页任务数等于接口返回数。
- **涉及路径 / 工位**：`app/onboarding/**` / agy2
- **依赖**：#1215、UI-AU-06

#### UI-AU-04 第三方登录与第三方身份验证
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-LOGIN-OAUTH`
- **Figma**：Access/start、oauth、verifyid、F01/i18n 01；7 帧；237:53339、237:53767、237:53811、254:86985
- **现状**：入口只有邮箱和短信。
- **需求明细**：Google / Apple 按钮（A1-01 R1），只在服务端声明“已配置”时渲染；verifyid 用于再验证；登录页不加载任何被墙的第三方脚本（A1-12）。
- **接口与数据**：需 agy1 提供 Logto 社交连接器回调；Google/Apple OAuth 客户端凭据目前没有登记阻塞项，需所有者新登记；无凭据时不渲染按钮。
- **验收标准**：未配置时 DOM 中没有第三方按钮；CSP 不新增第三方脚本源。
- **涉及路径 / 工位**：`app/login/**` / agy2
- **依赖**：M-A1

#### UI-MB-03 手机客户 / 产品 / 素材列表接真与客户接手
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-MOBILE-LISTS-WIRE`
- **Figma**：M10、M11、M12、RM08、RM09；5 帧；2292:9945、2292:10119、2292:10293、237:117733、237:117792
- **现状**：三个页面都是静态 `MobileCollectionView`。
- **需求明细**：M11 复用 `/api/merchant/products`；M10 客户卡、M12 素材三列网格；RM08 移交客户跟进（选接手人）、RM09 接手后的跟进清单（复用 due-followups）。三态加分页。
- **接口与数据**：已有 products、`/api/crm/deals/due-followups`；需 agy1 提供 `GET /api/crm/contacts`、`GET /api/merchant/assets`。
- **验收标准**：手机与桌面数据集一致；接口未就绪的列表显示“未接入”而不是空态。
- **涉及路径 / 工位**：`components/mobile/mobile-list-shell.tsx`、`app/customers|assets|mobile/products/**` / agy2
- **依赖**：UI-MB-02（共用列表取数 hook）

#### UI-MB-04 手机报价审批、版本修订与发送确认（含 OS02）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-MOBILE-QUOTE-SEND`
- **Figma**：M09、RM10、RM11、RM12、RM23、OS02（07 页）；6 帧；57:250、237:117837、237:118299、237:118348、22:811
- **现状**：`mobile/quotes/mobile-quotes-view.tsx` 审批按钮禁用；桌面发送不经确认直接发出（`sales-quotes.tsx` L331）。
- **需求明细**：1）OS02 发送弹窗（桌面和手机共用）：收件人、语言、附件 PDF 预览、有效期，确认后才调 send。2）RM10 修订时保留旧版并生成新版本号；RM12 版本已更新回执。3）RM11 当前角色不能发送时显示原因。4）RM23 规格变体价格过期提示。
- **接口与数据**：已有 `/api/merchant/quotes`、`/[id]`、`/[id]/send`、`/api/merchant/products/[id]/variants`；修订需 agy1 提供 `POST /api/merchant/quotes/[id]/revisions`。
- **验收标准**：未确认不发请求；无权角色看不到发送；修订后旧版仍可读。
- **涉及路径 / 工位**：`app/mobile/quotes/**`、`components/desktop/sales-quotes.tsx` / agy2
- **依赖**：UI-OV-01

#### UI-MB-05 手机数据看板：漏斗与指标（a），切片与渠道（b）
- **优先级 / 波次**：a P1 · 第二波；b P2 · 第三波
- **建议任务 ID**：`ADM-MOBILE-ANALYTICS-WIRE`（a）、`ADM-MOBILE-ANALYTICS-SLICES`（b）
- **Figma**：a：M13、RM21、XM/A00、A07、A08、A09（10 帧）；b：XM/A01–A06、A10–A12（18 帧）；28 帧；2292:10461、312:163032、312:163497、312:163093、312:163727
- **现状**：`mobile/analytics/mobile-analytics-detail.tsx` 只有占位“—”。
- **需求明细**：a）读取 pageviews / traffic-sources / top-products，漏斗卡、首次响应时长；严格区分零、未知、取数失败（A08），筛选后无记录显示 A09。b）渠道、国家、产品、落地页、帖子切片，同一询盘两种来源归因（A06），渠道刷新失败 / 部分完成，投入产出。
- **接口与数据**：已有 `/api/analytics/{pageviews,traffic-sources,top-products}`；b 需 agy1 提供 G2 归因切片接口，社媒数据依赖 B-007。
- **验收标准**：mock 返回 0 / null / 500 三种情况，界面分别显示“0”“未知”“失败 + 重试”。
- **涉及路径 / 工位**：`app/mobile/analytics/**` / agy2
- **依赖**：无

#### UI-MB-07 一键暂停全部自动化（手机 + 桌面 OY08）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-AUTOMATION-KILL-SWITCH`
- **Figma**：FRZ09 MA（3）、MA1、MGALL、MGALLOFF、MGKEEP、OY08（07 页）；8 帧；254:57109、254:57134、254:61710、254:61725、254:61740、22:2820
- **现状**：`ops-marketing-workbench.tsx` L518 抽屉只读。
- **需求明细**：确认弹窗列出将暂停的任务数，选择范围（社媒派发 / 全部），执行后显示“已暂停”回执或“本次未暂停”（含原因）；顶栏常驻“自动化已暂停”提示和恢复入口。
- **接口与数据**：需 agy1 提供 `POST /api/automation/pause`（scope）和 `POST /api/automation/resume`（`packages/workflows` 已有暂停语义）。
- **验收标准**：失败时不显示“已暂停”；恢复前要再确认。
- **涉及路径 / 工位**：`components/desktop/ops-marketing-workbench.tsx`、`app/marketing/**` / agy2
- **依赖**：UI-OV-01

#### UI-MB-08 商户审计日志（M06 设置 13 帧）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-AUDIT-LOG-UI`
- **Figma**：M06 商户审计组；13 帧；2147:110513、2147:110669、2147:110831
- **现状**：桌面设置只有空表加日期筛选（`ops-settings-workbench.tsx` L780）。
- **需求明细**：列表（成员、动作、对象、时间、IP），按成员 / 动作 / 日期筛选；无匹配态、无权态；导出要先走 OX01 再验证，导出完成后给回执；390 卡片化。
- **接口与数据**：需 agy1 提供 `GET /api/audit/events`、`POST /api/audit/exports`。
- **验收标准**：非所有者 / 管理员得 403 并显示无权态；导出未通过再验证时不发导出请求。
- **涉及路径 / 工位**：`app/settings/audit/**` / agy2
- **依赖**：#1216

#### UI-MB-09 个人通知偏好与 iPhone 网页推送引导（A06）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-NOTIFY-PREFS-MOBILE`
- **Figma**：A6 · 390（26）、A6 iPhone（2）；28 帧；415:171031、415:171065、415:171208、415:194192
- **现状**：`settings/inquiry-preferences.tsx` 只读取摘要，事件 × 渠道矩阵和免打扰都是只读。
- **需求明细**：事件 × 渠道矩阵可编辑并保存，给保存回执；免打扰时段编辑；推送设备列表可停用；iOS 引导分步说明“添加到主屏幕”，再请求权限。变体：中英 × 26 状态。
- **接口与数据**：已有 `/api/notifications/preferences/effective`、`/quiet-hours`、`/push-devices`、`/push-devices/[id]`；保存偏好需 agy1 提供 `PUT /api/notifications/preferences`；推送依赖 B-008，未接时隐藏推送列。
- **验收标准**：保存后重新读取一致；权限被拒时显示恢复说明。
- **涉及路径 / 工位**：`app/settings/inquiry-preferences.tsx`、`app/settings/notifications/**` / agy2
- **依赖**：无

#### UI-MB-10 域名工作台接真与移动端异常态（含 07 页 OX14 / F03-C8 / OT02）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`DOMAIN-C8-UI`（已登记，#1205 已交付本地版）；接真部分新登 `DOMAIN-C8-UI-WIRE`
- **Figma**：D07 m/www/detail 等（27）、tlslog（3）、challenge（3）、deny（3）、block（1）、OX14、F03/C8（11）、OT02；50 帧；415:177219、415:177391、415:177477、415:177524、62:7562、312:139660
- **现状**：`site/domains/domains-workbench.tsx` + `domain-rules.ts` 只在组件本地状态，没有持久化；后端 site-engine C8 已有。
- **需求明细**：1）列表、绑定、TXT 验证、解绑全部改为调用服务端；身份核验挑战（challenge）用 OX01。2）证书日志（tlslog）、拒绝（deny）、拦截（block）三个异常态。3）OT02 向导第 2 步：识别 NS 域名商并给出对应的操作说明。4）变体矩阵：根域 / www × 中英 × 1440/390。
- **接口与数据**：需 agy1 提供 `GET/POST /api/site/domains`、`POST /api/site/domains/[host]/verify`、`DELETE /api/site/domains/[host]`、`GET /api/site/domains/[host]/events`；DNS 和证书依赖 B-006，未接时停在 pending_txt 并显示“等待平台接入”。
- **验收标准**：刷新后域名仍在；caa_blocked / conflict_occupied 文案快照；解绑前必须再验证。
- **涉及路径 / 工位**：`app/site/domains/**` / agy2；接口 / agy1
- **依赖**：#1205（已合入）、#1216

#### UI-MB-11 客户 CSV 导入：预览与逐行结果（a），疑似重复合并（b）
- **优先级 / 波次**：a P1 · 第二波；b P2 · 第三波
- **建议任务 ID**：`ADM-CRM-IMPORT-PREVIEW`（a）、`ADM-CRM-DEDUPE-MERGE`（b）
- **Figma**：a：XM/C00、C01、C02、C06、C07、C09、C11、RM02–RM04（17 帧）；b：XM/C03、C04、C05、C08、C10（10 帧）；27 帧；312:125400、312:125530、312:125769、237:79772、312:125589
- **现状**：`customers/import/contact-import.tsx` 只显示导入数和跳过数。
- **需求明细**：a）先预览前 20 行和列映射，导入后逐行显示结果，可只重试出错行，修正后给回执；无权态。b）两条是否同一家公司的对照、合并影响预览、合并 / 保留两条、档案已变更时提示重新比较。
- **接口与数据**：已有 `/api/crm/contacts/import`；需 agy1 提供 `?dryRun=1` 预览、`GET /api/crm/imports/[id]/rows`；b 需提供 `/api/crm/contacts/merge-candidates`。
- **验收标准**：重试只提交失败行；合并有确认弹窗。
- **涉及路径 / 工位**：`app/customers/import/**` / agy2
- **依赖**：UI-OV-01

#### UI-MB-13 对账：日结 / 月结导出（a），拒付举证与水单核对（b）
- **优先级 / 波次**：P1 · 第三波
- **建议任务 ID**：`ADM-RECON-EXPORTS`（a）、`ADM-DISPUTE-BANKSLIP`（b）
- **Figma**：a：XM/F00–F07、F13–F16（24 帧）；b：XM/F08–F10、F12、F17、F18、RM13–RM15、RM27、RM28（17 帧）；41 帧；312:140012、312:140188、312:159756、312:140475、312:159984、237:118385
- **现状**：`quotes/dispute-evidence.tsx` 有举证队列（缺失 / 就绪）；报价页对账 Tab 为空态。
- **需求明细**：a）报表列表、日结 / 月结 CSV 预览、生成回执、无权导出、导出未完成。b）补传签收证明、已过机构截止、裁决（支持商户 / 维持拒付）、水单与流水匹配、不能手工核销态、退款金额与授权检查、等待机构退款回执。
- **接口与数据**：已有 `/api/merchant/disputes/evidence-queue`、`/api/payment-requests/[id]/status`；需 agy1 提供 `/api/finance/settlements`、`/api/finance/bank-slips`；全部依赖 B-007，无凭据时导出可基于账本，裁决只显示人工录入结果。
- **验收标准**：金额统一用 `@platform/core` money 格式；财务以外角色得 403。
- **涉及路径 / 工位**：`app/quotes/**`、`app/finance/**`（新） / agy2
- **依赖**：UI-OV-09c

#### UI-MB-06 手机实时客服接管与转交（含 OX05）
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-MOBILE-LIVECHAT-WIRE`
- **Figma**：M07、OX05；2 帧；49:192、52:7477
- **现状**：`mobile/chat/mobile-chat-view.tsx` 只有本地草稿预览。
- **需求明细**：会话列表、一键接管 / 交还 AI、快捷回复、转交同事弹窗。
- **接口与数据**：需 agy1 提供客服会话接口（Chatwoot 自托管，B-004 已解）；消息渠道依赖 B-008。
- **验收标准**：接管后 AI 停止自动回复（服务端状态回读）。
- **涉及路径 / 工位**：`app/mobile/chat/**` / agy2
- **依赖**：#1172（D5 浮窗留资，agy1）

#### UI-MB-12 入站邮件渠道与转送
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-INBOUND-MAIL-UI`
- **Figma**：XM/M00、M02、M04–M09；16 帧；312:116091、312:116325、312:116554
- **现状**：无界面。
- **需求明细**：已接入渠道列表、发件人未验证、附件未放行、重复 / 循环邮件拦截、渠道断开、转送失败与重试回执。
- **接口与数据**：需 agy1 提供 `/api/inbound-channels`；依赖 B-008。
- **验收标准**：转送失败时原信仍在会话中（回读断言）。
- **涉及路径 / 工位**：`app/settings/channels/**` / agy2
- **依赖**：UI-MB-02

#### UI-MB-14 移动端回访工作清单（Merchant Return）
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-MOBILE-RETURN-WORKLIST`
- **Figma**：EN Merchant Return 0/1/3、RM06、RM07；8 帧；524:201292、524:201348、524:201451、237:117653
- **现状**：首页待办只有桌面雏形。
- **需求明细**：回访清单、本周行动、唯一证据与引用影响、证据缺失处理，复用 UI-MB-01 的计数。
- **接口与数据**：复用 worklist-counts；水单部分复用 UI-MB-13b。
- **验收标准**：清单项可跳到对应模块的详情页。
- **涉及路径 / 工位**：`app/page.tsx`、`components/mobile/*` / agy2
- **依赖**：UI-MB-01

#### UI-OV-02 全局搜索 ⌘K 命令面板
- **2026-12-15 进度**：✅ 已合入 #1250 (`2ee6b0ab`)（已在 `main @ 4c6566eb` 验收合入，后续无需重复核查）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-COMMAND-PALETTE`
- **Figma**：OG02；1 帧；25:3011
- **现状**：没有。
- **需求明细**：⌘K / Ctrl+K 和顶栏搜索按钮都能打开；分组显示“跳转页面”（来自 `nav.ts`）、“最近访问”、“询盘 / 产品 / 报价”；可用键盘上下选、回车打开；无结果态和取数失败态；手机端改为全屏 Sheet。
- **接口与数据**：第一版对已有列表接口做客户端过滤（限 50 条）；后续由 agy1 提供 `GET /api/search?q=`。
- **验收标准**：combobox 语义完整（`role=combobox`、`aria-activedescendant`）；输入法组合输入（IME）进行中不触发搜索；axe 无违规。
- **涉及路径 / 工位**：`components/command-palette.tsx`、`app-shell.tsx` / agy2
- **依赖**：UI-OV-01

#### UI-OV-03 通知中心抽屉与顶栏未读铃铛
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-NOTIFICATION-DRAWER`
- **Figma**：OG01；1 帧；25:2799
- **现状**：`settings/inbox.tsx` 已调 `/api/notifications`，但嵌在设置页里；仓储 `notification-unread-indicator.ts` 已有。
- **需求明细**：顶栏铃铛显示未读数（>99 显示 99+），点开右侧抽屉，分类 Tab，支持单条和全部已读，点击跳转来源；手机放进 MoreSheet。
- **接口与数据**：已有 `/api/notifications`；需 agy1 提供 `GET /api/notifications/unread-count`、`POST /api/notifications/read`。
- **验收标准**：已读后计数减少且重新读取一致；铃铛 `aria-label` 含未读数。
- **涉及路径 / 工位**：`components/notification-drawer.tsx`、`app-shell.tsx` / agy2
- **依赖**：无

#### UI-OV-05 手机底部弹层：充值 / 分享 / 询盘更多操作（OG08–10）
- **2026-12-15 进度**：✅ 已合入 #1256 (`c60c4cc6`)（已在 `main @ 4c6566eb` 验收合入，后续无需重复核查）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-MOBILE-BOTTOM-SHEETS`
- **Figma**：OG08、OG09、OG10；3 帧；25:3796、25:3841、25:3890
- **现状**：`ui/sheet.tsx` L28 已支持 `side='bottom'`（85dvh，有动效令牌），但没有业务用到。
- **需求明细**：1）新建 `ui/action-sheet.tsx`：拖拽手柄（仅装饰，另提供关闭按钮）、选项列表 ≥44px、危险项样式、`env(safe-area-inset-bottom)` 留白。2）OG10 询盘更多操作：分配、标为垃圾、导出、复制链接。3）OG09 分享：复制链接、系统分享（`navigator.share` 能力检测）、二维码。4）OG08 充值：金额档位，跳转 UI-OV-06a 流程。
- **接口与数据**：各操作复用对应接口；没有新增接口。
- **验收标准**：打开后焦点进入弹层，关闭后回到触发按钮；`prefers-reduced-motion` 下无滑动动画。
- **涉及路径 / 工位**：`components/ui/action-sheet.tsx`、`app/inquiries/[id]/**` / agy2
- **依赖**：UI-MB-02（OG10 落点）

#### UI-OV-06 钱包弹窗：充值支付（a），预算 / 发票 / 价目（b），退款 / 超额 / 争议（c）
- **优先级 / 波次**：P1 · 第二波（a/b）；第三波（c）
- **建议任务 ID**：`ADM-WALLET-TOPUP`（a）、`ADM-WALLET-BUDGET-INVOICE`（b）、`ADM-WALLET-REFUND-DISPUTE`（c）
- **Figma**：a：OW01–04、OW09、OW10（8）；b：OW05–08、F06W/Wallet home / invoice / rates / budgetform（8）；c：F06W/Wallet 19 + OX13（20）；另含 02 页 F06W/Merchant mobile 46 帧和 RM18、RM20 作为 390 变体；共 84 帧；21:3、21:215、160:30163、21:922、1184:181405、1184:181027、1184:181575
- **现状**：`ops-wallet-workbench.tsx` 只有 4 个只读抽屉（L200 预算、L202 充值、L206 发票）；#1191 区分了“未连接”和“空”。
- **需求明细**：a）充值金额和支付方式、扫码中、成功、失败、内测对公转账提交凭证、待到账核对。b）自动充值阈值、月度预算表单、零余额提醒（用 #1216 Toast，再加站内信）、开票抬头表单、版本价目表。c）原路退回未用余额、单笔消耗账单争议、超额授权；退款前先走 OX01。每个包都要做 1440 弹窗和 390 底部弹层（F06W/Merchant）两种形态。
- **接口与数据**：需 agy1 提供 `/api/wallet/{topups,transfers,budget,auto-topup,invoices,refunds,disputes}`；全部依赖 B-007。无凭据时只开放对公转账提交加人工核对（a）和预算 / 发票表单（b），其余按钮隐藏并说明“支付机构未接入”。
- **验收标准**：待到账不计入余额；金额用 `packages/core/src/money.ts` 格式；c 未通过再验证时不发请求。
- **涉及路径 / 工位**：`components/desktop/ops-wallet-workbench.tsx`（建议拆成 `app/wallet/dialogs/*`） / agy2
- **依赖**：#1216、UI-OV-05

#### UI-OV-09 业务操作弹窗：导出 / 垃圾 / 新建产品（a），事实来源对照与冲突裁决（b），收款与退款（c）
- **优先级 / 波次**：a/b P1 · 第二波；c P1 · 第三波
- **建议任务 ID**：`ADM-DIALOGS-EXPORT-SPAM-PRODUCT`（a）、`ADM-FACT-SOURCE-ADJUDICATE`（b）、`ADM-PAYMENT-REFUND-DIALOGS`（c）
- **Figma**：a：OT07、OT08、OT11（3）；b：OT09、OX09、FRZ09 OTFACT / OTDENY / OXCHOSE / OXLATER（6）；c：OT03、OT05、OT06、OX02、OX03，另含 02 页 RM43–RM47（5+5）；共 19 帧；23:2951、23:3157、23:3702、23:3313、59:7478、23:2765、52:7429
- **现状**：导出抽屉只读（`sales-inquiries.tsx` L394）；“垃圾”只有筛选 Tab；`catalog-facts.tsx` L250 批量复核抽屉是空态；没有退款弹窗。
- **需求明细**：a）导出范围和格式，导出前再验证，完成后给回执；标为垃圾时选原因，可撤销；新建产品抽屉（名称、型号、类目），调 POST products。b）左右并排对比来源 A / B、采用 / 两条都保留 / 拒绝，原产地高风险项必须附证据。c）新建收款单、退款（金额 ≤ 可退额，先走 OX01，验证失败显示 RM44）、水单人工核销确认、修改收款账户（触发 24 小时冷静期告警）、连接支付机构和沙箱检查（RM45–47）。
- **接口与数据**：已有 `/api/merchant/products` POST、`/api/merchant/facts/[id]/confirm`、`/api/payment-requests`；需 agy1 提供 `POST /api/merchant/inquiries/[id]/spam`、`POST /api/exports`、`/api/payments/{refunds,payout-account}`；c 依赖 B-007。
- **验收标准**：退款金额超过上限时禁止提交；冷静期内的新账户不可用于收款；b 的裁决结果回读一致。
- **涉及路径 / 工位**：`components/desktop/{sales-inquiries,catalog-facts,catalog-products,sales-quotes}.tsx` / agy2
- **依赖**：UI-OV-01、#1216

#### UI-OV-12 站点交付回执与手机发布检查（含 02 页 mobPub / mobQaArchive）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-DELIVERY-RECEIPTS`
- **Figma**：站点交付 deploy（7）、live、tls、locsum、copydns、FRZ09/misc（2）、mobPub、mobQaArchive（2）；16 帧；237:50193、237:50227、237:50527、237:78889、237:75561、2279:184496
- **现状**：编辑器 L964 有发布成功面板；`/api/releases/[id]/qa-report` 有接口但没有界面。
- **需求明细**：冒烟核验中 / 通过 / 自动退回、撤销分享链接、证书状态、译文同步预览、复制 DNS 后的回执；手机发布检查页和只读质检报告（v17）。
- **接口与数据**：已有 releases、qa-report、locale-coverage；冒烟状态依赖 #1215。
- **验收标准**：冒烟失败显示“已自动退回 vN”，且线上版本不变（回读）。
- **涉及路径 / 工位**：`app/site/releases/**`、`app/editor/**` / agy2
- **依赖**：#1215、#1217

#### UI-OV-04 分享：网站预览链接与经营周报（OS01 / OS03）
- **2026-12-15 进度**：✅ 已合入 #1250 (`2ee6b0ab`)（已在 `main @ 4c6566eb` 验收合入，后续无需重复核查）
- **优先级 / 波次**：P1 · 第三波
- **建议任务 ID**：`ADM-SHARE-PREVIEW-WEEKLY`
- **Figma**：OS01（6）、OS03；7 帧；22:576、160:30213、1933:175401、22:1023
- **现状**：没有预览分享 token 机制；`/api/reports/weekly/recipients` 已有。
- **需求明细**：OS01：生成限时预览链接，可设访问密码和有效期，可撤销，显示访问次数。OS03：周报收件人增删和预览。
- **接口与数据**：OS01 需 swarm 提供预览 token 表、需 agy1 提供 `POST/DELETE /api/sites/[id]/preview-links`，renderer / worker 侧要校验 token；OS03 复用已有接口。
- **验收标准**：撤销后链接返回 410；密码错误不泄露站点内容。
- **涉及路径 / 工位**：`app/site/**`、`app/analytics/**` / agy2
- **依赖**：UI-OV-05

#### UI-OV-08 社媒连接、自动发布授权与视频草稿（含 02 页 M08 / FRZ09 ML·MH）
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-SOCIAL-CONNECT-GRANT`
- **Figma**：OT04、OT10、FRZ09 OTAUTH / OTOK / OTERR / OYREADY、M08、FRZ09 ML / MLD / MH / MHD（14）；21 帧；23:2440、23:3515、254:86121、254:86417、57:211、254:56769
- **现状**：连接和授权抽屉只读；M08 只有本地勾选。
- **需求明细**：YouTube / TikTok 能力检测、已连接但未授权、缺上传权限、双渠道草稿就绪；视频卡显示“仅上传草稿”同意，提交后显示送达回执。
- **接口与数据**：依赖 B-007 社媒聚合商；无凭据时只做草稿保存和同意记录（需 agy1 提供 `POST /api/social/consents`）。
- **验收标准**：未授权时“发布”按钮不存在；同意内容变更后先前的确认失效（沿用 ADM-MOBILE-DRAFT-CONSENT）。
- **涉及路径 / 工位**：`components/desktop/ops-marketing-workbench.tsx`、`app/mobile/products/**` / agy2
- **依赖**：UI-MB-07

#### UI-OV-11 费用熔断（a）与合规杂项弹窗（b）
- **优先级 / 波次**：a P1 · 第三波；b P2 · 第三波
- **建议任务 ID**：`ADM-COST-CAP-DIALOG`（a）、`ADM-COMPLIANCE-DIALOGS`（b）
- **Figma**：a：OX10、FRZ09 OXCAP / OXRES / OXSTOP（4）；b：OX04、OX06、OX07、OX08、OX12、OX15（6）；10 帧；59:7502、254:94358、254:94656、52:7501、52:7525、62:7586
- **现状**：都没有；OX08 在 ops `tenant-detail.tsx` L98 有纯前端的临时只读申请。
- **需求明细**：a）长任务预估冻结，超过 1.5 倍时询问是否同意新上限，之后显示“已按新上限恢复”或“已中止并释放冻结额”。b）OX06 数据处理同意书签署、OX07 PII 级联擦除（输入确认）、OX12 会话合并和 3/7/14 天跟进草稿、OX15 Telegram 绑定 / AI 反馈 / 注销；OX04 买家议价交 agy1 买家线，OX08 交 ops 分段，本包只记录交接。
- **接口与数据**：a 需 agy1 提供 `POST /api/jobs/[id]/cost-cap`；b 依赖 B-005 / B-008 / B-010。
- **验收标准**：拒绝新上限后任务状态为已中止，冻结额回读为 0。
- **涉及路径 / 工位**：`components/ui/confirm-dialog.tsx` 的调用点 / agy2
- **依赖**：UI-OV-01

#### UI-OV-07 同步弹窗（产品 / 多语言 / 社媒 / 同步记录）
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-SYNC-DIALOGS`
- **Figma**：OY01–OY04；4 帧；22:1421、22:1630、22:1868、22:2032
- **现状**：`facts/pending-sync-pages.tsx` 和 `editor/locale-coverage.tsx` 只能查看。
- **需求明细**：同步确认弹窗列出受影响页面和语言，同步记录用抽屉展示。
- **接口与数据**：已有 `/api/company/pending-sync-pages`、`/api/merchant/pages/[id]/locale-coverage`；执行同步需 agy1 提供接口。
- **验收标准**：同步后待同步数回读减少。
- **涉及路径 / 工位**：`app/facts/**`、`app/editor/**` / agy2
- **依赖**：UI-OV-01

#### UI-OV-10 模板全屏预览、使用确认与 Figma 社区模板导入
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-TEMPLATE-PREVIEW-APPLY`
- **Figma**：OP01–OP03；3 帧；37:3401、37:4644、37:5378
- **现状**：`site/theme/theme-catalog.tsx` 只有卡片。
- **需求明细**：全屏预览（桌面 / 手机切换），使用模板确认（说明影响哪些页面），OP03 导入只做“提交请求”。
- **接口与数据**：主题接口 `server/site-theme.ts` 已有；OP03 需新登记任务。
- **验收标准**：取消确认后主题不变。
- **涉及路径 / 工位**：`app/site/theme/**` / agy2
- **依赖**：UI-OV-01

### 汇总表

| WP-ID | 标题 | 优先级 | 波次 | Figma 帧数 | 依赖 | 阻塞 |
|---|---|---|---|---|---|---|
| UI-OV-01 | 共用确认对话框与发布/回滚/删除/离开确认 | P0 | 一 | 5 | #1216、#1217 | — |
| UI-AU-02 | 设置页 2FA 真实绑定与恢复码 | P0 | 一 | 9 | #1216、OV-01、M-A1 | 后端 auth_factor 仓储 |
| UI-AU-03 | 登录第二因素、恢复码登录与 72h 申诉 | P0/P1 | 一/二 | 10 | AU-02 | B-008（仅邮件通知） |
| UI-AU-06 | 协议重签拦截闭环 | P0 | 一 | 11 | M-A1、#1206 | B-010 |
| UI-MB-01 | 手机外壳与首页真实待办 | P0 | 一 | 4 | #1213 | — |
| UI-MB-02 | 手机询盘列表/详情/转同事 | P0 | 一 | 10 | OV-05、#1216 | — |
| UI-AU-01 | 登录限次、会话过期、短信降级 | P1 | 二 | 10 | — | B-008 |
| UI-AU-05a/b | 邀请码开户 / 开户验证与建租户 | P0 | 二 | 5 / 15 | M-A1、AU-06 | B-008 |
| UI-AU-07 | 成员名录与邀请 | P1 | 二 | 13 | M-A1、OV-01 | B-008 |
| UI-AU-08 | 角色、无权、移除与设备会话 | P1 | 二 | 12 | AU-07 | — |
| UI-AU-09 | 用户菜单与切换组织 | P1 | 二 | 4 | M-A1 | — |
| UI-AU-10 | 所有权转让与客服授权 | P1 | 三 | 10 | #1216、AU-07 | — |
| UI-AU-11 | 企业验证专页与材料提交 | P1 | 二/三 | 18 | KYB-STATUS（已合） | B-011 |
| UI-AU-12 | 帮助抽屉、反馈与工单跟踪 | P1 | 二 | 18 | #1231 | — |
| UI-AU-13 | 一键自助诊断 | P1 | 三 | 16 | AU-12 | B-006、B-007 |
| UI-AU-14 | 向导续做与导入源 | P1 | 二 | 19 | — | — |
| UI-AU-15 | 版面解析与逐条确认事实 | P1 | 二 | 9 | AU-14 | — |
| UI-AU-16 | 费用预估与首充 | P1 | 三 | 23 | OV-06a | B-007 |
| UI-AU-17a/b | 风格与生成预览 / 发布前检查与完成 | P1 | 二 | 13 / 9 | #1215、AU-06 | B-005 |
| UI-AU-04 | 第三方登录与身份验证 | P2 | 三 | 7 | M-A1 | OAuth 凭据（待登记） |
| UI-MB-03 | 客户/产品/素材列表与接手 | P1 | 二 | 5 | MB-02 | — |
| UI-MB-04 | 报价审批、修订与发送确认 | P1 | 二 | 6 | OV-01 | — |
| UI-MB-05a/b | 数据看板 / 切片与渠道 | P1 / P2 | 二 / 三 | 10 / 18 | — | B-007（b） |
| UI-MB-07 | 一键暂停全部自动化 | P1 | 二 | 8 | OV-01 | — |
| UI-MB-08 | 商户审计日志 | P1 | 二 | 13 | #1216 | — |
| UI-MB-09 | 通知偏好与 iPhone 推送 | P1 | 二 | 28 | — | B-008 |
| UI-MB-10 | 域名接真与移动异常态 | P1 | 二 | 50 | #1205、#1216 | B-006 |
| UI-MB-11a/b | CSV 导入预览 / 去重合并 | P1 / P2 | 二 / 三 | 17 / 10 | OV-01 | — |
| UI-MB-13a/b | 日结月结导出 / 拒付与水单 | P1 | 三 | 24 / 17 | OV-09c | B-007 |
| UI-MB-06 | 手机实时客服接管 | P2 | 三 | 2 | #1172 | B-008 |
| UI-MB-12 | 入站邮件渠道 | P2 | 三 | 16 | MB-02 | B-008 |
| UI-MB-14 | 回访工作清单 | P2 | 三 | 8 | MB-01 | — |
| UI-OV-02 | ⌘K 命令面板 | P1 | 二 | 1 | OV-01 | — |
| UI-OV-03 | 通知中心抽屉与铃铛 | P1 | 二 | 1 | — | — |
| UI-OV-05 | 手机底部弹层 OG08–10 | P1 | 二 | 3 | MB-02 | — |
| UI-OV-06a/b/c | 钱包：充值 / 预算发票价目 / 退款争议 | P1 | 二 / 二 / 三 | 8 / 8 / 20（+48 移动） | #1216、OV-05 | B-007 |
| UI-OV-09a/b/c | 导出垃圾新建 / 事实裁决 / 收款退款 | P1 | 二 / 二 / 三 | 3 / 6 / 10 | OV-01、#1216 | B-007（c） |
| UI-OV-12 | 站点交付回执与手机发布检查 | P1 | 二 | 16 | #1215、#1217 | — |
| UI-OV-04 | 网站预览链接与周报分享 | P1 | 三 | 7 | OV-05 | — |
| UI-OV-08 | 社媒连接、授权与视频草稿 | P2 | 三 | 21 | MB-07 | B-007 |
| UI-OV-11a/b | 费用熔断 / 合规杂项弹窗 | P1 / P2 | 三 | 4 / 6 | OV-01 | B-005、B-008、B-010 |
| UI-OV-07 | 同步弹窗 | P2 | 三 | 4 | OV-01 | — |
| UI-OV-10 | 模板预览与使用 | P2 | 三 | 3 | OV-01 | — |

> 帧数对账：03 页工作包合计 217 帧 + 已实现 33 帧 = 250；02 页工作包 229 帧 + 转入 AU/OV 包 80 帧 + 已实现 11 帧 = 320；07 页工作包 103 帧 + 转入 AU/MB 包 22 帧 + #1216 2 帧 + 已实现 OG06 1 帧 = 128。
