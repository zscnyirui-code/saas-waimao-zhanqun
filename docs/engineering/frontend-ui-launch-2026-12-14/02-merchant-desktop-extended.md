> 本文件是《[前端 UI 上线全量需求报告](README.md)》的第 2 分段。通用完成定义、波次排期、去重裁定见 README；与 README 冲突时以 README 为准。

> **2026-12-15 进度同步（`main @ 4c6566eb`，避免重复核查）**：本分段 **P0 `UI-DX-13`**（#1240 `b853f6d6`）、**`UI-DX-09`**（#1248 `08b3fdc6`）、**`UI-DX-11`**（#1251 `2737ac91`）已完整合入；**`UI-DX-07`**（#1253 `ee911b6a`，余渠道 PUT）与 **`UI-DX-22`**（#1258 `26c33f16`，余 pause API）已完成 UI 闭环并合入，无需重复核查。

## 商户后台桌面 · 扩展流程（钱包/社媒/模型路由/事实溯源/通知等）（Figma 页：01 商户后台 · 桌面（D01–D53、RD*、站点交付、完整站套件除外）；共 1012 帧：已实现 8 / 部分 107 / 未实现 897，按当前 main @ 3c8fc54 复核后）

> 审计基线 54932659 的数字是 8 / 96 / 908。基线后与本段相关的合入只有 #1213、#1191、ADM-SETTINGS-KYB-STATUS（a74e101）。admin 只开了 zh-CN / en 两种语言（`packages/i18n/src/index.ts` L8 `ENABLED_ADMIN_LOCALES`），所以本段的“多语”都指中英两版，不做 zh-TW。仓库里没有 Playwright 基建，验收里写的“Playwright/axe”点在基建落地前先用 vitest + jsdom 渲染断言加 axe-core 代替。

### 复核结论
- **F02/D36 上调（8 帧未实现 → 部分）**：#1213 已把 `catalog-facts.tsx` 接到 `GET/POST /api/merchant/facts` 和 `POST /api/merchant/facts/[factId]/confirm`（L234/L259/L302），单条“人工确认”和高风险拦截文案（`errorHighRisk`）已能用，对应 confirm208/done208 四个变体。驳回、证书范围、临期跟进、复核详情都还没有接口（没有 reject/flag 路由），D36 批量复核抽屉（L610）仍是空占位。
- **BrightHome 上调（2 帧 → 部分）**：#1213 的 `POST /api/merchant/inquiries/[id]/assign` 已在 `sales-inquiries.tsx` L229 接入。但缺 Figma 里的“仅移交这一条 / 首次响应时限不重置”确认卡、无权角色态和范围说明。
- **F04 Nordlicht 发现 P0 数据问题**：#1213 接的 `sales-quotes.tsx` 在新建和 PATCH 时，单价空了就写 `unitPriceMinor: '0'`，数量空了就写 `'1'`，还硬编码了 `currency:'USD'`、`incoterm:'FOB'`、`incotermPlace:'Shenzhen'`、`paymentTerms`、`leadTime`（L270–L301）。Figma F04/check 明确要求“AI 没有价格依据，两个单价留空，不默认 0”。服务端其实允许 `unitPriceMinor` 为 null（`server/merchant-quotes-payments.ts` L30），所以只改 UI 就能修。F04/ready 只上调 1 帧到部分。
- **D30 / F06W 开票维持“部分”**：#1191（64dbcf7）只区分了“未读取”和“空账单”，开票仍是说明抽屉。`ops-wallet-workbench.tsx` 里一次 `fetch` 都没有，admin 下也没有任何 `/api/wallet*` 路由。后端只有迁移 `0151_a5_wallet_ledger.sql`、`0152_a5_budget_invoice_outbox.sql` 和 `packages/tenancy/src/billing-and-tax-guards.ts`。钱包 46+12+8 帧整条流程都要等 agy1 先出接口。
- **营销 / 社媒（F08 Grant 448 帧等约 527 帧）没有变化**：`ops-marketing-workbench.tsx` 是纯静态，零 `fetch`，四个 `/marketing/*` 页面都只挂这个壳。后端有 `0700_f1_social_account.sql`、`0204_h6_autonomy.sql`、`0720_f2_content_plan.sql`、`0730_f3_publish_gates.sql`、`packages/workflows/src/autopilot.ts`，但 admin 没有任何社媒 / 授权 API，只有 `api/merchant/social-posts/[postId]/metric-history`。真实连接受 B-007 阻塞。
- **A06 通知偏好**：读接口（`preferences/effective` GET）、免打扰写入（`quiet-hours` POST/DELETE）、推送设备（`push-devices` GET、`[deviceId]` DELETE）都已有路由；`inquiry-preferences.tsx` 仍只读，**免打扰写入接口已经存在却没有界面**，这是最快能交付的一项。“按事件改渠道”还缺写接口。
- **F08.3 模型路由 / 同意书 / DSAR（70 帧）+ D42（11 帧）**：DSAR 在 `ops-settings-workbench.tsx` 里只有 `export`/`deleteAccount` 说明抽屉（L34、L457–L459）。后端有 `0200_h1_model_routing.sql` 和 `packages/ai-gateway/src/routing.ts`，但没有 admin API。DSAR 的高敏二次验证（DSAR.STEPUP/CODE）依赖 #1216 的 OX01。
- **两个已写好但没挂页面的组件**还在：`components/desktop/inquiries-notification-recovery.tsx`（F04 通知恢复）和 `products-content-states.tsx`（CT/D.*），`rg` 查不到引用。本段的 CT/Native 工作包挂载时复用后者的样式约定。

### 工作包

#### UI-DX-01 钱包 a：概览、内测转账凭证、价目表
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-WALLET-TRANSFER-SLIP-UI`（`ADM-WALLET`、`ADM-WALLET-INVOICE-UNCONNECTED` 已登记，都只覆盖只读壳）
- **Figma**：F06W/Merchant home/transfer/pending/duplicate/matched/rates（中英各 6）；12 帧；1184:177336、1184:177384、1184:177410、1184:177440、1184:177458、1184:177824
- **现状**：`ops-wallet-workbench.tsx` 的 `topup` 抽屉（L222、L506）只有说明文字，余额显示为“—”，没有任何接口。
- **需求明细**：1）`/wallet` 概览：余额、冻结中、本月已用三张卡，未连接时显示“—”和原因，不显示 0；2）“提交转账凭证”抽屉：金额、币种、付款账户名、凭证文件，校验后提交；3）回执三态：pending（待核对、尚未入账）、duplicate（同一凭证不重复入账，链到原记录）、matched（已入账，含流水号）；4）价目表：按版本列出费用分类和单价，显示生效时间；5）加载、出错、无权限（只有所有者和财务能提交）四态齐全；6）桌面 1440 保留双栏，手机 390 改为单列，抽屉全屏。
- **接口与数据**：需 agy1 新增 `GET /api/wallet/summary`、`POST /api/wallet/transfer-slips`、`GET /api/wallet/transfer-slips/[id]`、`GET /api/wallet/rates`，读写 `0151`/`0152` 两张账本表。走转账不需要支付沙箱；如果做在线充值，受 B-007 阻塞，届时只显示“暂不开放”。
- **验收标准**：未连接时页面不出现数字 0 或 ¥0.00；同一凭证号提交两次，第二次显示 duplicate 并给出原凭证号；无权限角色看不到提交按钮，只看到说明；抽屉关闭后焦点回到触发按钮；axe 零 serious。
- **涉及路径 / 工位**：`apps/admin/src/components/desktop/ops-wallet-workbench.tsx`、`app/wallet/**`（agy2）；`app/api/wallet/**`、`server/wallet-*.ts`（agy1）
- **依赖**：#1216（成功 Toast）

#### UI-DX-02 钱包 b：预算、任务冻结与超额授权（含自动充值）
- **优先级 / 波次**：P1 · 第二波（自动充值三帧对应 A5-07，属 R2，同 PR 内做成可隐藏）
- **建议任务 ID**：`ADM-WALLET-BUDGET-OVERRUN-UI`
- **Figma**：F06W budget/over/authorize/approved/stopped/budgetform/budgetfail/budgetok/auto/off/cap（中英）+ FRZ09/D 里 D42/W14/D17 DEMO-TR-042/043 任务估价 8 帧；30 帧；1184:177557、1184:177587、1184:177617、1184:177848、1184:177481、1464:92550
- **现状**：`budget` 抽屉是占位（L219），没有预算表单。
- **需求明细**：1）预算表单：月总预算，以及社媒、询盘处理、站点客服、周报四项分项预算（A5-13）；2）保存三态：budgetfail 时保留草稿并给出可重试提示，budgetok 时显示已保存值；3）超额停顿卡（实际费用超过预估 1.5 倍，A5-10）：显示原上限、已用、新上限，提供“批准续跑同一任务”和“停止剩余处理”，结果分 approved / stopped 两种回执；4）任务开始前的估价卡 DEMO-TR（Q/N/B/F/FB/W0/L/W1 八态）：估价、冻结金额、余额不足、改换模型；5）自动充值：阈值、金额、每月上限、关闭，以及“已达上限”提示；6）`authorize` 需要二次确认。
- **接口与数据**：需 agy1 新增 `GET/PUT /api/wallet/budgets`、`GET /api/wallet/holds`、`POST /api/wallet/holds/[id]/decision`、`GET/PUT /api/wallet/auto-topup`。自动充值扣款受 B-007 阻塞，降级为只保存设置并标注“扣款通道未接入”。
- **验收标准**：预算保存失败后刷新，草稿仍在（sessionStorage）；超额卡上两个按钮防止重复提交；approved 回执里的任务编号与原任务一致；自动充值上限小于单次金额时表单报错；数字一律按 `formatCnyAmount` 格式化。
- **涉及路径 / 工位**：同 UI-DX-01；新增 `components/desktop/wallet-budget-*.tsx`
- **依赖**：UI-DX-01、#1216（OX01 高敏确认）

#### UI-DX-03 钱包 c：退款、单笔争议、开票与已开具样票
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-WALLET-REFUND-INVOICE-UI`
- **Figma**：F06W refund/refundpending/dispute/ticket/invoice/invpending（中英）12 帧 + F06/D30 Issued-sample record/preview/blocked（1440/390 × 中英）12 帧；24 帧；1184:177676、1184:177729、1184:177775、1925:152343、1925:152372、1925:152428
- **现状**：D30 账单表只区分了未读取和空表（#1191）；开票抽屉只有说明。
- **需求明细**：1）未用余额退款：显示可退金额、手续费扣除和不可退的运营补偿（A5-17），提交后进入 refundpending；2）对单笔消耗发起争议：选择用量行、填写理由，回执显示工单号（ticket）；3）开票申请：税号、抬头、金额区间，提交后进入 invpending；4）已开具样票：预览 PDF 元数据；附件不可信时显示 blocked（未显示附件）而不是空白；5）四态加三语切换（中英）。
- **接口与数据**：需 agy1 新增 `POST /api/wallet/refunds`、`POST /api/wallet/usage/[id]/disputes`、`POST /api/wallet/invoices`、`GET /api/wallet/invoices/[id]`。实际开票主体和税率受 B-010 影响，降级为只登记申请，不显示税率。
- **验收标准**：退款金额与后端返回逐字一致，不在前端计算；blocked 态不渲染 `<a download>`；争议回执里有工单号，可复制。
- **涉及路径 / 工位**：`ops-wallet-workbench.tsx`、新增 `wallet-refund-invoice.tsx`（agy2）；`api/wallet/**`（agy1）
- **依赖**：UI-DX-01

#### UI-DX-04 数据主体请求 DSAR（查阅 / 携带 / 更正 / 删除）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-PRIVACY-DSAR-UI`
- **Figma**：F08.3/D DSAR、DSARPEND、DSARDENY、DSAR.MENU/LOOK/TAKE/FIX/ERASE/NO/RESULTLOOK/RESULTTAKE/RESULTFIX/STEPUP/CODE/READY/PART/HOLD；17 帧；1289:92634、1925:121270、1925:121438、1925:121625、1925:121749、1925:121785
- **现状**：`ops-settings-workbench.tsx` 的 `export`/`deleteAccount` 抽屉只是文字说明，“历史导出任务 0 条”是写死的文案（L162）。
- **需求明细**：1）请求菜单：查阅、携带（导出）、更正、删除四类，加“不处理”；2）高敏操作先经二次验证（STEPUP→CODE），复用 #1216 的 OX01；3）结果页：READY（可下载，并显示过期时间）、PART（部分完成，列出未含的数据类别）、HOLD（因法律保留暂停，链到 `/legal-hold`）；4）DSARPEND（处理中，显示法定期限）、DSARDENY（拒绝及理由）；5）删除请求显示“90 天内可恢复”，只有所有者可发起。
- **接口与数据**：需 agy1 新增 `POST /api/privacy/requests`、`GET /api/privacy/requests`、`GET /api/privacy/requests/[id]`，复用 #1206 legal-hold 读取；导出文件签名链接走现有存储。法律文案受 B-010 阻塞，期间使用中性占位文案并标注待法务审定。
- **验收标准**：没通过二次验证时不能提交删除；HOLD 态链接指向 `/legal-hold`；READY 的下载链接有过期时间；非所有者看到 forbidden 态；axe 零 serious。
- **涉及路径 / 工位**：`ops-settings-workbench.tsx` 拆出 `settings-privacy-requests.tsx`（agy2）；`api/privacy/**`（agy1）
- **依赖**：#1216、#1206

#### UI-DX-05 境内处理同意书（签署 / 成员同意 / 撤回）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-MODEL-CONSENT-UI`
- **Figma**：F08.3/D CONSENT、WITHDRAW、REVOKED、CONSENT.MEMBER12/12R/UP12/UP12R/SIGNED13/MEMBER13P/MEMBER13/WITH13/REVOKED13；12 帧；1289:92541、1289:92574、1925:96284、1925:96428、1925:96532
- **现状**：没有任何界面。迁移 `0200_h1_model_routing.sql` 里有 consent 字段。
- **需求明细**：1）同意书正文、范围（内部资料 / 询盘）和签署人；2）成员视角：未签时显示限制说明，签署后显示 SIGNED；版本升级（UP12→13）后要求重签；3）撤回确认，撤回后显示 REVOKED 和受影响的任务清单；4）只有所有者可签署或撤回，其他成员只读。
- **接口与数据**：需 agy1 新增 `GET/POST /api/model-consent`、`POST /api/model-consent/withdraw`。正文受 B-010 阻塞，期间可以先交付流程和状态。
- **验收标准**：版本号变化时必定显示重签提示；撤回后，模型路由页（UI-DX-06）中依赖同意书的选项显示为不可用；回执里显示签署时间（租户时区）。
- **涉及路径 / 工位**：新增 `app/settings/model/**`（agy2）；`api/model-consent/**`（agy1）
- **依赖**：#1216

#### UI-DX-06a 模型价目、任务总览、规则与 D42 预设 / 供应商资格
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-MODEL-ROUTING-OVERVIEW-UI`
- **Figma**：F08.3/D HOME、PRICE、TASKS、T1、T2、RULES、NOFALL + FRZ09/D D42 预设 overview/high/standard/blocked/savedHigh/savedStandard + D42 供应商资格四类状态/A/B/C/D；18 帧；1208:182840、1208:182909、1289:92721、1289:92751、1698:95477、1925:95520
- **现状**：无。`packages/ai-gateway/src/routing.ts` 已有路由函数（H1-09）。
- **需求明细**：1）`/settings/model` 首页：七类任务当前使用的模型、境内 / 境外类别和单价；2）价目表按版本显示；3）预设二选一（高质量 / 标准），blocked 时说明原因（无资格或无同意书）；4）供应商资格 A–D 四类的说明卡；5）NOFALL：没有可用的兜底模型时，明确提示“该任务会停在人工”。
- **接口与数据**：需 agy1 新增 `GET /api/model-routing`、`PUT /api/model-routing/preset`、`GET /api/model-routing/prices`。真实模型密钥受 B-005 阻塞，但页面可以只读端点登记表，不调用模型。
- **验收标准**：没有同意书时境内选项置灰并链到 UI-DX-05；预设保存后回读一致；价格显示到小数点后 4 位并带币种。
- **涉及路径 / 工位**：`app/settings/model/**`（agy2）；`api/model-routing/**`（agy1）
- **依赖**：UI-DX-05

#### UI-DX-06b 七类任务的路由编辑矩阵（site/assistant/reply/chat/image/video/check）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-MODEL-ROUTING-TASK-EDIT-UI`
- **Figma**：F08.3/D R.* / EDIT.* / OK.* / BUDGET.*（各 7）+ BLOCK.*（6）；34 帧；1426:92532、1426:92565、1697:95381、1697:95471、1697:96044、1697:96287
- **现状**：无。
- **需求明细**：变体矩阵为“任务 7 × 状态 5（只读 R、编辑 EDIT、已保存 OK、超预算 BUDGET、拦截 BLOCK；site 没有 BLOCK）”，用一个 `TaskRouteCard` 组件按 `task`、`state` 渲染；编辑时显示估价差额，超预算时跳到 UI-DX-02 的预算表单。
- **接口与数据**：`PUT /api/model-routing/tasks/[task]`（agy1 新增）；B-005 同上。
- **验收标准**：34 种组合用快照或参数化测试覆盖；BLOCK 态不渲染保存按钮；OK 回执显示新旧模型对比。
- **涉及路径 / 工位**：同 UI-DX-06a
- **依赖**：UI-DX-06a、UI-DX-02

#### UI-DX-07 A06 个人通知偏好：按事件选渠道与免打扰（可编辑）
- **2026-12-15 进度**：🟡 UI 与免打扰已合入 #1253 (`ee911b6a`)；待 agy1 补渠道 PUT（已在 `main @ 4c6566eb` 验收合入，后续无需重复核查）
- **优先级 / 波次**：P1 · 第一波（免打扰写入接口已存在）
- **建议任务 ID**：`ADM-NOTIFY-PREFS-EDIT-UI`
- **Figma**：A6 个人通知偏好/按事件选择渠道/新询盘通知渠道/未保存/没有保存草稿还在/个人偏好已更新/免打扰/免打扰已保存（中英）+ EN Choose an event/Channels for this event/Demo complete + 选择 14 个事件/按事件配置渠道/按事件设置回执；22 帧；415:170741、415:170819、415:170842、415:170880、415:170899、415:187925
- **现状**：`app/settings/inquiry-preferences.tsx` 只读两个事件；D28 通知矩阵全是“未配置”。
- **需求明细**：1）14 个事件列表，选中一个事件后编辑其渠道（站内 / 网页推送 / 邮件；WhatsApp 等 R2 渠道置灰）；2）未保存离开时提示，保存失败时保留草稿；3）免打扰：起止小时加个人时区，跨夜时显示“次日”，可清除（`{startHour:null,endHour:null}`）；4）保存回执显示生效值（回读 `preferences/effective`）。
- **接口与数据**：已有 `POST /api/notifications/quiet-hours`、`DELETE` 同路由、`GET /api/notifications/preferences/effective`。需 agy1 新增 `PUT /api/notifications/preferences/[eventType]`（渠道写入，表见 `packages/db-repositories/src/notification-preference.ts`）。
- **验收标准**：startHour === endHour 时前端拦截；保存后重新拉取 effective 并显示一致；未保存提示在路由切换时触发；保留 `inquiry-preferences.tsx` 现有锁测断言。
- **涉及路径 / 工位**：`app/settings/inquiry-preferences.tsx`、`ops-settings-workbench.tsx` 通知区（agy2）；偏好 PUT（agy1）
- **依赖**：#1216（Toast）

#### UI-DX-08 A06 网页推送、备用渠道与一次性短链
- **优先级 / 波次**：P2 · 第三波（A6-08 短链属 R2）
- **建议任务 ID**：`ADM-NOTIFY-PUSH-SHORTLINK-UI`
- **Figma**：A6 iPhone 网页推送/通知渠道与资格/提醒已使用备用渠道/通知短链仅限一次/链接已过期/已处理链接不再可用（中英）；12 帧；415:170918、415:170940、415:170962、415:170981、415:171004、415:171016
- **现状**：`push-devices` GET 和 `[deviceId]` DELETE 已有，界面没有。
- **需求明细**：1）推送设备列表及删除；iPhone 需先“添加到主屏幕”，给图文指引（A6-02）；2）渠道资格说明；3）通知详情显示“已改用邮件”；4）短链落地页三态：有效（确认操作）、过期、已处理。
- **接口与数据**：订阅写入需要 `POST /api/notifications/push-devices`（agy1）；VAPID 和发信受 B-008 阻塞，降级为只列设备、可删除。
- **验收标准**：删除设备后列表回读里不再出现；短链过期态不渲染操作按钮；手机 390 下指引图不溢出。
- **涉及路径 / 工位**：`app/settings/**`、新增 `app/n/[token]/page.tsx`（agy2）；推送接口（agy1）
- **依赖**：UI-DX-07

#### UI-DX-09 D36 事实复核队列：确认、驳回、证书范围、临期跟进
- **2026-12-15 进度**：✅ 已合入 #1248 (`08b3fdc6`)（已在 `main @ 4c6566eb` 验收合入，后续无需重复核查）
- **优先级 / 波次**：P1 · 第一波（确认接口已在 #1213 接通）
- **建议任务 ID**：`ADM-FACT-REVIEW-QUEUE-UI`
- **Figma**：F02/D36 queue/s208/confirm208/done208/detail208/reject208/no208/s104/hold104/flag104/sent104/s089/impact089/flag089/sent089；变体矩阵为 15 状态 ×（1440/390）×（中/英）；60 帧；1184:170189、1184:170191、1184:170194、1184:170197、1184:170201、1184:170219
- **现状**：`catalog-facts.tsx` 列表、新建、确认已接通（L234/L259/L302），D36 区（L519）和批量抽屉（L610）是占位。
- **需求明细**：1）队列页列出待复核事实，按风险等级和到期日排序；2）单条核对：原始出处预览（文件名、页码、摘录）；3）确认二次确认后显示回执（已有接口）；4）驳回需选择原因（枚举）后提交；5）证书范围 s104：持证人不是本公司时禁止扩大声明（B2-09），hold 态只允许“由持证工厂生产”类措辞；6）flag：报告证书资料问题，并登记复核请求；7）临期 s089：显示到期当天影响（徽章撤下、帖子取消，B2-10），登记待补续期文件；8）复核记录详情显示操作人和时间（B2-14）。
- **接口与数据**：已有 `/api/merchant/facts`、`/api/merchant/facts/[id]/confirm`。需 agy1 新增 `POST /api/merchant/facts/[id]/reject`、`POST /api/merchant/facts/[id]/flags`、`GET /api/merchant/facts/[id]/history`、`GET /api/merchant/facts/[id]/impact`（基于 `packages/db-repositories/src/fact-repo.ts`、`packages/catalog-facts/src/certificates.ts`）。
- **验收标准**：高风险事实没有证据时确认按钮禁用，并显示 `errorHighRisk`；驳回不选原因时不可提交；impact 页列出的页面数与接口一致；文案中不出现“模拟 / 演示”字样（Figma 里的“模拟确认已记录”要换成真实回执用语）。
- **涉及路径 / 工位**：`components/desktop/catalog-facts.tsx` 拆出 `fact-review-queue.tsx`（agy2）；`api/merchant/facts/**`（agy1）
- **依赖**：无

#### UI-DX-10 事实溯源：变体逐行核对、删除联动出处、多来源取值、内容工作台素材 / 事实来源
- **优先级 / 波次**：P2 · 第二波
- **建议任务 ID**：`ADM-FACT-SOURCE-TRACE-UI`
- **Figma**：F02/Variant-source match/reorder/review/done（1440/390 × 中英）16 帧 + F02/B1-13 dual-before/retained-after 2 帧 + CT/Native.asset/asset-limits/fact/fact-hold/fact-select 5 帧 + FRZ09 WSEL/WSELECTED/WREJECT 3 帧；26 帧；1925:120726、1925:120786、2103:101984、415:187085、415:187161、254:72695
- **现状**：`catalog-assets.tsx` 的素材详情抽屉是结构占位；`products-content-states.tsx` 没有挂载。
- **需求明细**：1）变体逐行核对：两个规格并排显示；重新导入后仍是两条事实；只复核有更正的那一行；2）删除一个出处时，保留仍有其他出处支持的事实（B1-13）；3）多来源取值：选择来源 B 时二次确认，回执写明“人工选择”；拒绝候选后不进入公开内容；4）素材详情：使用边界（授权范围、地区）；事实字段来源核对，没有新证据时显示 fact-hold。
- **接口与数据**：需 agy1 新增 `GET /api/merchant/facts/[id]/sources`、`POST /api/merchant/facts/[id]/select-source`、`POST /api/merchant/candidates/[id]/reject`；变体读取已有 `api/merchant/products/[id]/variants`。
- **验收标准**：reorder 后事实条数不变；拒绝后的候选不出现在公开预览接口里；挂载 `products-content-states.tsx` 时不改动其锁测。
- **涉及路径 / 工位**：`catalog-facts.tsx`、`catalog-assets.tsx`、`products-content-states.tsx`（agy2）
- **依赖**：UI-DX-09

#### UI-DX-11 资料抽取进度与仅重试失败页（W1–W8）
- **2026-12-15 进度**：✅ 已合入 #1251 (`2737ac91`)（已在 `main @ 4c6566eb` 验收合入，后续无需重复核查）
- **优先级 / 波次**：P1 · 第一波（重试接口已有）
- **建议任务 ID**：`ADM-PARSE-JOB-PROGRESS-UI`
- **Figma**：FRZ09/W W1–W8 + W4A/W4B/W4C + W7；10 帧；237:122465、237:122635、237:122792、237:123395、237:123553、237:123708
- **现状**：`api/parse-jobs/[jobId]/retry` POST 已有，界面没有；向导 L05 草稿生成仍是本地状态（`onboarding-wizard.tsx`）。
- **需求明细**：1）进度：按文件和页显示已解析、失败、待人工；2）“仅重试失败页”按钮调用 retry，已成功的页不重跑；3）证据选择 W3 和候选三态（确认 / 跳过 / 证据不足）；4）逐页生成与恢复 W5；W6 费用达到停询条件时暂停，链到 UI-DX-02；5）W7 草稿已生成未上线，W8 保留任务记录。
- **接口与数据**：已有 retry；需 agy1 新增 `GET /api/parse-jobs/[jobId]`（进度）。解析模型受 B-005 阻塞，降级为只显示已有任务记录和重试。
- **验收标准**：重试请求带 `jobId` 且只包含失败页；进度轮询在页面隐藏时暂停（`document.visibilityState`）；W6 态不显示“继续”按钮。
- **涉及路径 / 工位**：新增 `app/onboarding/parse-progress.tsx`（agy2）；进度 GET（agy1）
- **依赖**：UI-DX-02（W6 链接，可先只放文字）

#### UI-DX-12 成员离任交接（A2-04）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-MEMBER-OFFBOARD-UI`
- **Figma**：F01/D18 离任 START/CHECK/OK/OPEN/STALE/KEPT/SCANCEL/DENY/OLD；9 帧；1933:174837、1933:175023、1933:175213、1933:175801、1933:176343
- **现状**：D18 成员区只有 `invite` 占位抽屉；admin 下没有成员 API（成员表在 `0110_a2_members.sql`，邀请仓储在 `db-repositories/src/member-invite.ts`）。
- **需求明细**：1）离任前列出该成员未完成的询盘，并保留首响截止（不重置）；2）选择接手人（同租户在职、且有询盘权限）；3）确认后立即吊销会话（A2-04），回执 OK；4）STALE：数据已变化，要求重新核对；KEPT：取消后成员资格保持不变；DENY：非所有者无权操作；OLD：已离任成员只读。
- **接口与数据**：需 agy1 新增 `GET /api/members`、`GET /api/members/[id]/open-work`、`POST /api/members/[id]/offboard`（带 `expectedVersion`）。
- **验收标准**：接手人下拉只列有资格的成员；STALE 时提交返回 409 并显示重新核对；DENY 态没有提交按钮。
- **涉及路径 / 工位**：`ops-settings-workbench.tsx` 成员区拆出 `settings-member-offboard.tsx`（agy2）；`api/members/**`（agy1）
- **依赖**：#1216（OX01 高敏确认）

#### UI-DX-13 报价草稿价格来源守卫（F04 Nordlicht）与移除硬编码条款
- **2026-12-15 进度**：✅ 已合入 #1240 (`b853f6d6`)（已在 `main @ 4c6566eb` 验收合入，后续无需重复核查）
- **优先级 / 波次**：P0 · 第一波
- **建议任务 ID**：`ADM-QUOTE-PRICE-SOURCE-GUARD`
- **Figma**：F04/check、source、denied、approve、fail、ready、buyer；7 帧；1279:92515、1279:92530、1279:92549、1279:92575、1279:92605
- **现状**：`sales-quotes.tsx` L270–L301 在单价为空时补 `'0'`、数量为空时补 `'1'`，并硬编码 USD / FOB / Shenzhen / 付款条件 / 交期。服务端已允许单价为 null。
- **需求明细**：1）单价为空时提交 `null`，行内显示“价格来源待定”；不允许静默写 0；2）币种、贸易术语、地点、付款条件、交期改为表单字段，默认值取企业档案（`/api/company/trade-terms`、`/api/merchant/company/trade-terms/incoterms`），没有档案时留空并给出 CTA；3）check：选择“已批准价目”或“保留空价草稿”；4）denied：没有报价权限时不能发送，原草稿保留；5）fail：保存失败时保留输入；6）ready / buyer：发送前汇总，单价含 null 时禁止发送。
- **接口与数据**：已有 `/api/merchant/quotes`、`/[quoteId]`、`/[quoteId]/send`；企业贸易条款接口已有。无外部阻塞。
- **验收标准**：锁定测试断言请求体里不存在 `unitPriceMinor:'0'` 的回退，也不再出现 `'Shenzhen'`、`'21 days'` 字面量；单价为 null 时发送按钮 disabled；forbidden 响应显示 denied 态并保留草稿。
- **涉及路径 / 工位**：`components/desktop/sales-quotes.tsx`（agy2）
- **依赖**：与第 1 分段的 D23 报价编辑工作包共用同一文件，必须先合本 WP，或者合并进 D23 那个 PR

#### UI-DX-14 单条询盘移交确认（BrightHome T3）
- **优先级 / 波次**：P2 · 第二波
- **建议任务 ID**：`ADM-INQUIRY-HANDOFF-CONFIRM-UI`
- **Figma**：BrightHome/T3/F04 review/denied/done/scoped；4 帧；2049:100145、2049:100176、2049:100206、2049:100236
- **现状**：assign 接口已接（`sales-inquiries.tsx` L229），没有确认卡。
- **需求明细**：移交前确认卡写明三点：只移交这一条、客户档案和其他询盘不变、首响时限不重置；无权角色显示 denied；完成后显示新负责人；scoped 说明范围。
- **接口与数据**：已有 `POST /api/merchant/inquiries/[id]/assign`。
- **验收标准**：确认前不发请求；403 时进入 denied；done 回执的负责人与接口回读一致。
- **涉及路径 / 工位**：`sales-inquiries.tsx`（agy2）
- **依赖**：无

#### UI-DX-15 D41 报价审批（AP-301）
- **优先级 / 波次**：P2 · 第二波
- **建议任务 ID**：`ADM-QUOTE-APPROVAL-UI`
- **Figma**：FRZ09/D D41 报价审批 AP/FAIL/QUEUED/DUP/DENY/STALE/R0/RERR/RREADY/RDONE；10 帧；1695:97159、1695:97315、1695:97611、1695:97898、1695:98508
- **现状**：`sales-quotes.tsx` 只有 `approvalGate` 检查文字（L886）。
- **需求明细**：发起审批 → QUEUED；重复提交 → DUP；无权 → DENY；数据已变 → STALE；审批人视角 R0→RREADY→RDONE，出错时 RERR。
- **接口与数据**：需 agy1 新增 `POST /api/merchant/quotes/[id]/approvals`、`POST /api/merchant/approvals/[id]/decision`（引擎在 `packages/workflows/src/engine.ts`）。
- **验收标准**：DUP 不新建审批单；STALE 必须重新载入后才能再提交。
- **涉及路径 / 工位**：`sales-quotes.tsx` 拆出 `quote-approval.tsx`（agy2）；审批 API（agy1）
- **依赖**：UI-DX-13

#### UI-DX-16 社媒账号连接、范围核对与断开
- **优先级 / 波次**：P2 · 第三波（F1 属 R2）
- **建议任务 ID**：`ADM-SOCIAL-ACCOUNTS-UI`
- **Figma**：FRZ09/F0；F1–F8（Facebook、Instagram、LinkedIn、Pinterest、YouTube、TikTok、X、Threads 各“核对范围 / 已连接”）；FH、FD、FDONE、FR；21 帧；237:133559、237:133746、237:135002、237:136266、237:136418、237:136712
- **现状**：`/marketing/accounts` 只有连接占位抽屉。
- **需求明细**：1）选择平台 → 核对账号与授权范围 → 已连接回执；8 个平台共用一个 `PlatformScopeCard`，按平台参数化；2）FH：权限异常，自动暂停；3）FD/FDONE：断开时取消全部待发帖（F1-06），并在回执中列出取消数；4）FR：仅导入已发布内容。
- **接口与数据**：需 agy1 新增 `GET /api/social/accounts`、`POST /api/social/accounts/connect`（返回授权跳转）、`DELETE /api/social/accounts/[id]`（表 `0700_f1_social_account.sql`）。聚合商受 B-007 阻塞，降级为平台列表加“尚未开放连接”空态，FD/FH 可以用后端状态驱动。
- **验收标准**：不显示或保存令牌；断开回执的取消数与接口一致；8 个平台的参数化渲染全部通过。
- **涉及路径 / 工位**：`ops-marketing-workbench.tsx` 拆出 `marketing-accounts.tsx`（agy2）；`api/social/**`（agy1）
- **依赖**：无

#### UI-DX-17a 常设授权签署（8 平台 × 10 态 × 2 断点）
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-SOCIAL-GRANT-SIGN-UI`
- **Figma**：FRZ09/F08 Grant 2 INDEX；{FB,IG,LI,PI,YT,TT,X,TH} × {FORM,BUILDER,EDIT,SIGNED,UNDO,AUTO,LIVE,AUTOLIVE,LIMITED,SPECIAL} × {1440,390}；S2、S3、S3A、S3B、S3C、TEN、ELEVEN；169 帧；312:115860、312:128109、312:179711、312:179894、237:76725、254:73287
- **现状**：`/marketing/grants` 空表壳和占位抽屉。
- **需求明细**：1）授权索引表：平台、范围、限额、签署人、到期日、状态（复用现有 `GrantSortKey` 排序）；2）签署向导：范围构建器 → 编辑 → 签署 → 可撤销窗口 UNDO；3）新商户默认模式二选一（F3-16）：前 10 条逐条确认（预选）或签署后全自动；第 10 条确认后，第 11 条起按授权自动发布（TEN/ELEVEN）；4）LIMITED（平台限制）、SPECIAL（特殊类目需逐条确认）；5）一个 `GrantFlow` 组件用 `platform × state` 驱动，390 宽度下改为全屏步骤。
- **接口与数据**：需 agy1 新增 `GET/POST /api/autonomy/grants`、`POST /api/autonomy/grants/[id]/undo`（`0204_h6_autonomy.sql`、`packages/workflows/src/autopilot.ts`）。签署本身不依赖外部服务，可以先交付；生效发布受 B-007 阻塞。
- **验收标准**：160 种平台×状态组合参数化测试；签署记录包含范围、限额、有效期、签署人、时间（H6-03）；“前 10 条确认”默认选中。
- **涉及路径 / 工位**：新增 `components/desktop/marketing-grants/**`（agy2）；`api/autonomy/**`（agy1）
- **依赖**：UI-DX-16

#### UI-DX-17b 常设授权生命周期（续期 / 过期 / 撤销 / 失联 / 复检 / 拒绝）
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-SOCIAL-GRANT-LIFECYCLE-UI`
- **Figma**：8 平台 × {DUE,EXPIRED,REVOKE,REVOKED,LOST,RETURN,POSTCHECK,DENIED} × 2 断点，加 S13、S14；130 帧；312:129331、312:129532、312:129725、312:130119、312:130714、237:78595
- **现状**：无。
- **需求明细**：临期提醒 → 续期；过期后自动停发；撤销确认 → 回执（1 分钟内停止发帖，F3 验收）；LOST：账号失联；RETURN：恢复后需复检 POSTCHECK；DENIED：平台拒绝。
- **接口与数据**：`POST /api/autonomy/grants/[id]/revoke`、`/renew`（agy1）。
- **验收标准**：REVOKED 回执显示撤销时间和受影响的待发数；EXPIRED 态不渲染“继续自动”按钮。
- **涉及路径 / 工位**：同 UI-DX-17a
- **依赖**：UI-DX-17a

#### UI-DX-18 发布前七道闸门与证据不足拦截
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-SOCIAL-GATES-UI`
- **Figma**：OPS.GATES、OPS.G1–G7 及子态（G1.0–G1.4 … G7.3，1440/390）78 帧；S5、S6、S7；SIG；OPS.WORD1–3（1440/390）6 帧；88 帧；312:208269、237:77346、237:77510、254:48006、524:202598
- **现状**：`ops-model.ts` 里只有 `MARKETING_GATES` 常量。
- **需求明细**：七道闸门（事实 / 平台规则 / 独特性 / 素材 / 额度幂等 / 日历 / 授权状态，F3-02–08）按“通过 / 拦截 / 待人工 / 未检”四类子态渲染成一个 `GateChecklist`；SIG：认证说法缺证时不能排期，链到 UI-DX-09；禁词检查 WORD1–3 高亮命中词；S7 修订稿复检通过。
- **接口与数据**：需 agy1 新增 `GET /api/social/posts/[id]/gates`（`0730_f3_publish_gates.sql`、`packages/guards`）。闸门判定本身不需要外部凭据，可以离线交付。
- **验收标准**：任一闸门拦截时“排期”按钮 disabled；每个闸门结果可展开，显示依据（事实版本 / 规则编号，F3-15）。
- **涉及路径 / 工位**：新增 `components/desktop/marketing-gates.tsx`（agy2）
- **依赖**：UI-DX-17a

#### UI-DX-19 发布工作台：排期、部分成功、只重试失败平台、撤下
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-SOCIAL-PUBLISH-OPS-UI`
- **Figma**：OPS.ROOT/PLAN/KEEP/DIFF/CALFAIL/RETIME/PRE/READY/POST/TRACE/DELETE/GONE/MANUAL 等（1440/390）24 帧；S1、S8–S12、S11R；UNPUB、UNOK、UNMAN；34 帧；237:76397、237:77970、237:78281、2095:101865、254:91205、312:204794
- **现状**：`/marketing/posts` 空表壳。
- **需求明细**：已排期未公开 S8；部分成功时只重试失败平台 S9/S10；连续失败后暂停 S11，不再盲重试；受影响帖子审核 S12（证书过期等）；撤下流程 UNPUB → 平台确认 UNOK，或提示去平台内手动处理 UNMAN；TRACE 留痕页（F3-15）。
- **接口与数据**：需 agy1 新增 `GET /api/social/posts`、`POST /api/social/posts/[id]/retry`（只重试失败平台，带幂等键）、`POST /api/social/posts/[id]/unpublish`。实际发布受 B-007 阻塞，降级为列表、留痕和状态只读。
- **验收标准**：重试请求只包含失败的平台；S11 态没有重试按钮；UNMAN 给出平台外链并带 `rel="noopener"`。
- **涉及路径 / 工位**：`marketing-posts.tsx`（agy2）；`api/social/posts/**`（agy1）
- **依赖**：UI-DX-18

#### UI-DX-20 内容计划、目标市场时段与跨日排期
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-SOCIAL-CONTENT-PLAN-UI`
- **Figma**：FRZ09/D D0–D6；F2-07 跨日排期 日历/列表/详情/编辑 × 纽约 10:00/11:30；OPS.PREF/PREF.EDIT/PREF.SAVED；21 帧；237:137491、237:137818、237:138129、2076:104662、2076:104752、312:205148
- **现状**：`/marketing/plans` 空表壳（有 `WEEKDAY_HEADERS` 和 `DatePicker`）。
- **需求明细**：四周计划；按平台改写同一主题；缺实拍素材提示（链到 shot-list：已有 `api/merchant/content-plans/[planId]/shot-list`）；移除排期；按目标市场时窗调整（显示目标市场和租户两个时区，跨日时标出日期变化）；发布偏好编辑和保存。
- **接口与数据**：已有 shot-list GET 和 dismiss；需 agy1 新增 `GET/PUT /api/social/plans`、`GET/PUT /api/social/preferences`（`0720_f2_content_plan.sql`、`growth-ops/rolling-calendar-state.ts`）。
- **验收标准**：纽约 11:30 对应上海次日 00:30 时，日历格必须落在次日；列表和日历两种视图数据一致。
- **涉及路径 / 工位**：`marketing-plans.tsx`（agy2）
- **依赖**：UI-DX-16

#### UI-DX-21a 媒体画布比例与素材授权 / 渲染
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-MEDIA-CANVAS-UI`
- **Figma**：FRZ09/RAT0–4（1:1、4:5、9:16、16:9、2:3）；OPS.RATIO / RATIO.C0–C4；OPS.SHOOT/MEDIA/LICENSE/MUTED/TRACK/RENDER/RFAIL/STAMP（1440/390）；28 帧；254:89964、254:90435、312:206470、524:197722
- **现状**：无。
- **需求明细**：画布在五种比例间切换并显示安全区；素材授权检查（LICENSE）；静音或配乐状态；渲染中、失败可重试；AI 标签水印（STAMP，F3-05）。
- **接口与数据**：需 agy1 新增 `POST /api/media/renders`、`GET /api/media/renders/[id]`。渲染模型受 B-007 阻塞，降级为只做比例预览，不生成成片。
- **验收标准**：比例切换不改变原素材；RFAIL 态保留参数并可重试；STAMP 态必定显示 AI 披露标签。
- **涉及路径 / 工位**：新增 `components/desktop/media-canvas.tsx`（agy2）
- **依赖**：UI-DX-18

#### UI-DX-21b 视频生成派发、比对与短视频交付（公开发布 / TikTok 草稿箱）
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-MEDIA-VIDEO-DISPATCH-UI`
- **Figma**：FRZ09/V0–V3、VPICK、VB、VN；OPS.V.*（WPRE…HOLD，21 帧）；FRZ09 T0–T3、T0AF–T3AF、TD1–TD3、TD1AF–TD3AF；42 帧；237:138578、237:138893、254:90749、254:91058、237:63461、237:64077
- **现状**：无。适配器 `packages/adapters/src/external-sandbox-adapters.ts` 有视频模型沙箱。
- **需求明细**：选择作品类型和规格 → 选择已配置的模型，未配置时显示 VN 空态 → 生成前重新估价 VB（链到 UI-DX-02）→ 实拍首帧与抽样帧比对，不一致时禁止派发 V3 → 交付方式二选一：公开发布（T1 确认 → T2 → T3 回执）或上传 TikTok 草稿箱（TD1–TD3，回执写“未公开”）。
- **接口与数据**：需 agy1 新增 `GET /api/media/video-models`、`POST /api/media/videos`、`POST /api/media/videos/[id]/deliver`；受 B-005、B-007 阻塞，降级为 VN 空态和流程预览。
- **验收标准**：V3 态派发按钮 disabled；TD3 文案中不出现“已发布”；估价超出预算时要求确认。
- **涉及路径 / 工位**：新增 `components/desktop/media-video-*.tsx`（agy2）
- **依赖**：UI-DX-21a、UI-DX-02

#### UI-DX-22 一键停止全部自动化与询盘提醒启用回执
- **2026-12-15 进度**：🟡 UI 与 EAON 已合入 #1258 (`26c33f16`)；待 agy1 补 pause API（已在 `main @ 4c6566eb` 验收合入，后续无需重复核查）
- **优先级 / 波次**：P1 · 第一波（H6-04 停止开关属 R1）
- **建议任务 ID**：`ADM-AUTOMATION-KILL-SWITCH-UI`
- **Figma**：FRZ09 GALL、GALLOFF、GKEEP、EAON；4 帧；254:60748、254:60905、254:61056、254:72548
- **现状**：`stopAll` 抽屉是占位（`ops-marketing-workbench.tsx` L368、L434）；`escalation.tsx` 能保存时限，但没有启用开关和“已启用”回执。
- **需求明细**：1）暂停全部自动化：确认卡列出影响范围（社媒、询盘自动处理、客服、周报），确认后显示 GALLOFF，取消显示 GKEEP；恢复入口；2）`/automation` 页顶部常驻显示状态徽标；3）EAON：询盘提醒的启用开关，加“4 小时提醒已启用”回执。
- **接口与数据**：需 agy1 新增 `GET/PUT /api/automation/pause`（`packages/workflows/src/standard-workflows-and-autonomy.ts` 已有停止逻辑）；EAON 复用 `api/notifications/inquiry-escalation`（如需 enabled 字段，由 agy1 补）。
- **验收标准**：暂停后营销和自动化页都显示“已暂停”；GKEEP 不发写请求；按钮需要二次确认（OX01）。
- **涉及路径 / 工位**：`ops-marketing-workbench.tsx`、`app/automation/page.tsx`、`app/inquiries/escalation/escalation.tsx`（agy2）；pause API（agy1）
- **依赖**：#1216

#### UI-DX-23 自动化配方库与流程画布
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-AUTOMATION-RECIPES-UI`
- **Figma**：FRZ09/P0–P3、P1ON–P3ON、P1OFF–P3OFF；10 帧；237:126557、237:126723、237:127188、237:127644
- **现状**：`app/automation/page.tsx` 只有三张入口卡（escalation / grants / seo）。
- **需求明细**：配方库（询盘超时提醒、展会倒计时、证书到期提醒）；只读流程画布“触发 → 动作 → 授权范围”，节点可展开查看约束；启用前核对；启用或停用回执；明确写出“保存草稿不会启动任务”。
- **接口与数据**：需 agy1 新增 `GET /api/automation/recipes`、`PUT /api/automation/recipes/[id]`（`0201_h2_workflow.sql`）。
- **验收标准**：画布用语义列表（`<ol>`）实现，可键盘遍历；草稿态没有“运行中”标记。
- **涉及路径 / 工位**：`app/automation/**`（agy2）
- **依赖**：UI-DX-22

#### UI-DX-24 经营助手操作卡（A1–A8）与 D50 PI 草稿权限确认
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-ASSISTANT-ACTION-CARDS-UI`
- **Figma**：FRZ09/A1–A8；F08/D50 PI-2026-0044 DRAFT/REVIEW/BLOCK/DENIED；12 帧；237:33923、237:34247、237:34854、2049:100275、2049:100643
- **现状**：没有助手页面（D22 归第 1 分段）。
- **需求明细**：询盘摘要附原始依据；“暂停所有社媒自动发布”确认卡（A3–A6，复用 UI-DX-22 接口）；清除对话历史 A7 / 空历史 A8；D50 助手起草的 PI 草稿卡：来源待选定、单价和币种未确认、不引用其他报价，BLOCK/DENIED 时不能提交发送申请。
- **接口与数据**：依赖 D22 助手接口（第 1 分段）；模型受 B-005 阻塞，降级为卡片组件和空历史态。
- **验收标准**：助手执行任何写操作前必定出现确认卡；A5（未执行）态不改变任何状态。
- **涉及路径 / 工位**：新增 `components/assistant/**`（agy2）
- **依赖**：第 1 分段的 D22 工作包、UI-DX-22、UI-DX-13

#### UI-DX-25 客户 CSV 导入：预览、判重合并、逐行结果与仅重试失败行
- **优先级 / 波次**：P2 · 第二波
- **建议任务 ID**：`ADM-CRM-IMPORT-MERGE-UI`（`ADM-CRM-CONTACT-IMPORT` 已登记，只覆盖 C00/C01/C09）
- **Figma**：XD/C02–C08、C10、C11（中英，C06 为部分）；18 帧；312:123470、312:123647、312:123823、312:124181、312:124357、312:124889
- **现状**：`customers/import/contact-import.tsx` 一次提交后只显示 `imported`/`skipped` 计数（L12、L184）。
- **需求明细**：上传后先预览 CSV（前 20 行加列映射）；疑似同公司时并排对比，选择合并或保留两个（C08）；合并前列出影响（询盘、商机数）；逐行结果表；只重试出错行并单独补入（C11）；档案已变化时要求重新比较（C10）。
- **接口与数据**：已有 `POST /api/crm/contacts/import`；需 agy1 新增 `POST /api/crm/contacts/import/preview`、`POST /api/crm/contacts/merge`、`GET /api/crm/imports/[batchId]/rows`（D4-01 合并属 R2）。
- **验收标准**：疑似重复不会自动合并；重试请求只包含失败行号；C09 现有锁测不改。
- **涉及路径 / 工位**：`app/customers/import/**`（agy2）；CRM API（agy1）
- **依赖**：无

#### UI-DX-26 入站邮件渠道：来源、回信归并、拦截与转送重试
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-INBOUND-MAIL-CHANNEL-UI`
- **Figma**：XD/M00–M09（中英）；20 帧；312:121299、312:121653、312:122005、312:122180、312:122531、312:122882
- **现状**：无。后端有 `0540_d3_reply_mail.sql` 和 `packages/webhooks-and-channels/src/hub.ts`。
- **需求明细**：说明询盘来源；已接入渠道列表；单封回信核对，确认归入原会话；发件人验证失败、附件未放行、重复或循环邮件拦截；渠道断开；转送失败但回信未丢；转送重试已受理。
- **接口与数据**：需 agy1 新增 `GET /api/inbound-mail/channels`、`GET /api/inbound-mail/events`、`POST /api/inbound-mail/events/[id]/retry`；收发信受 B-008 阻塞，降级为渠道“未连接”空态和事件只读列表。
- **验收标准**：附件被拦截时不渲染下载链接；重试按钮带幂等键，受理后禁用。
- **涉及路径 / 工位**：新增 `app/settings/inbound-mail/**`（agy2）
- **依赖**：无

#### UI-DX-27a 对账报表：日结、月结与 CSV 预览 / 导出
- **优先级 / 波次**：P2 · 第二波（E4-02 属 R2）
- **建议任务 ID**：`ADM-RECON-SETTLEMENT-EXPORT-UI`
- **Figma**：XD/F00–F07、F13–F16（中英）；24 帧；312:145090、312:145268、312:145620、312:145972、312:146147、312:151735
- **现状**：无。与第 1 分段的 D40 对账流水同一领域，需要约定由本 WP 负责“报表 / 导出”，D40 负责“流水 / 核销”。
- **需求明细**：报表首页；日结和月结汇总；CSV 预览（前 50 行加字段说明）；生成后的文件回执（含过期时间）；无权导出；导出未完成或失败时可重试；钱包用量明细导出（F13/F14）。
- **接口与数据**：需 agy1 新增 `GET /api/reports/settlements?period=`、`POST /api/reports/settlements/export`、`GET /api/reports/exports/[id]`（`packages/trade-payments/src/milestones-and-reconcile.ts`）。
- **验收标准**：失败态保留所选期间；无权角色不显示导出按钮；金额与币种逐字显示接口返回值。
- **涉及路径 / 工位**：新增 `app/quotes/reports/**`（agy2）
- **依赖**：第 1 分段的 D40 工作包（边界约定）

#### UI-DX-27b 拒付举证：准备证据、补齐签收、裁决
- **优先级 / 波次**：P2 · 第二波
- **建议任务 ID**：`ADM-DISPUTE-EVIDENCE-ACTIONS-UI`（`ADM-QUOTE-DISPUTE-EVIDENCE` 已登记，只读部分）
- **Figma**：XD/F08、F09、F10、F12、F17、F18（中英）；12 帧；312:146497、312:146674、312:151385、312:151560、312:152443
- **现状**：`quotes/dispute-evidence.tsx` 只读证据清单，有加载、空、出错三态。
- **需求明细**：准备证据（PI、沟通记录、签收单逐项勾选或上传）；先补齐签收证明；举证包提交后进入“待机构裁决”；过截止时间锁定；裁决结果（支持商户 / 不支持）。
- **接口与数据**：已有 `GET /api/merchant/disputes/evidence-queue`；需 agy1 新增 `POST /api/merchant/disputes/[id]/evidence`、`POST /api/merchant/disputes/[id]/submit`；PSP 受 B-007 阻塞，降级为只登记材料。
- **验收标准**：超过截止时间后提交按钮 disabled 并显示 F12；保留现有只读锁测。
- **涉及路径 / 工位**：`app/quotes/dispute-evidence.tsx`（agy2）
- **依赖**：UI-DX-27a

#### UI-DX-28 分析扩展：帖子切片、双来源归因、首响 / 表单流失、零 · 未知 · 失败区分
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-ANALYTICS-ATTRIBUTION-UI`
- **Figma**：XD/A00–A12（中英；A00/A08/A09/A10 为部分）；26 帧；312:156667、312:156843、312:157018、312:157193、312:157720、312:157895
- **现状**：`analytics/traffic-sources.tsx` 已实现“不补零”、空态和失败态。
- **需求明细**：把“零 / 未知 / 取数失败”三分法推广到所有指标卡；帖子切片（已有 `social-posts/[postId]/metric-history`）；同一询盘两种来源的归因；首次响应与表单流失；刷新完成后保留缺失项；渠道投入产出。
- **接口与数据**：已有 analytics 三个 GET 和 metric-history；需 agy1 新增 `GET /api/analytics/attribution`、`GET /api/analytics/funnel`。
- **验收标准**：未知值显示“—”加原因，不显示 0；刷新部分失败时，已有数据不清空。
- **涉及路径 / 工位**：`app/analytics/**`（agy2）
- **依赖**：无

#### UI-DX-29 模板预览、换用确认、T02 首屏版式对比与失效链接预览
- **优先级 / 波次**：P2 · 第二波
- **建议任务 ID**：`ADM-THEME-PREVIEW-SWITCH-UI`（`ADM-THEMES-EDITGUARD` 已登记，只覆盖主题接入）
- **Figma**：FRZ09 T01–T09 模板预览（10）、换用确认（9）；T02 首屏版式对比 6；T02 Invalid link preview 2；27 帧；161:38903、161:40156、161:41222、2142:103635、2217:127404
- **现状**：`site/theme/theme-catalog.tsx` 只列内置主题和首屏版式摘要；`BUILTIN_SITE_TEMPLATES` 只有 T03–T09，没有 T01、T02。
- **需求明细**：模板预览页（iframe 嵌入 renderer 预览，桌面和 390 切换）；换用确认要列出会保留什么（内容、事实）、会变什么（版式、配色），并提示“不会自动发布”；T02 三种首屏版式并排对比；失效链接预览展示 404 模板。
- **接口与数据**：主题保存已有 `server/site-theme.ts`；T01/T02 入库属于 renderer 模板（agy2 可改 `apps/renderer` 样式），如需新增模板编译，与 swarm 协调。
- **验收标准**：换用确认前不写主题；预览 iframe 带 `sandbox` 且有标题；404 预览中有 H1。
- **涉及路径 / 工位**：`app/site/theme/**`、`apps/renderer/src/builtin-site-templates.ts`（agy2）
- **依赖**：第 1 分段的 D32 模板中心工作包

#### UI-DX-30 EN 商户日常工作清单与原型演示入口清理
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-MERCHANT-WORKLIST-UI`
- **Figma**：EN Merchant Return 0–5（工作清单 / 水单核对 / 用量明细 / 周报动作 / 只读工作区 / 销售工作区）6 帧；FRZ09/misc（草稿确认回执、模板授权待审、社区模板导入授权复核等）5 帧；11 帧；524:200305、524:200478、524:200970、161:40299、161:40387
- **现状**：首页 `app/page.tsx` 有待办，但没有按角色区分的工作清单。
- **需求明细**：首页按角色（所有者 / 销售 / 只读）显示工作清单，条目链到 UI-DX-01、UI-DX-25、UI-DX-27a、周报；只读工作区隐藏所有写入按钮；misc 帧中标“原型演示”的不实现为页面，只把社区模板授权复核作为 UI-DX-29 的一个状态。
- **接口与数据**：聚合现有接口；周报已有 `api/reports/weekly/recipients`。
- **验收标准**：只读角色在 DOM 中没有任何可写按钮；任何条目都不出现“示例 / 演示”字样。
- **涉及路径 / 工位**：`app/page.tsx`（agy2）
- **依赖**：UI-DX-01、UI-DX-25、UI-DX-27a

### 汇总表

| WP-ID | 标题 | 优先级 | 波次 | Figma 帧数 | 依赖 | 阻塞 |
|---|---|---|---|---|---|---|
| UI-DX-01 | 钱包概览、转账凭证、价目表 | P1 | 二 | 12 | #1216 | 在线充值 B-007（转账不受影响） |
| UI-DX-02 | 预算、任务冻结、超额授权、自动充值 | P1 | 二 | 30 | DX-01、#1216 | 自动扣款 B-007 |
| UI-DX-03 | 退款、争议、开票、样票 | P1 | 二 | 24 | DX-01 | 开票口径 B-010 |
| UI-DX-04 | DSAR 数据主体请求 | P1 | 二 | 17 | #1216、#1206 | 文案 B-010 |
| UI-DX-05 | 境内处理同意书 | P1 | 二 | 12 | #1216 | 正文 B-010 |
| UI-DX-06a | 模型价目、预设、供应商资格 | P1 | 二 | 18 | DX-05 | B-005（只读可交付） |
| UI-DX-06b | 七类任务路由编辑矩阵 | P1 | 二 | 34 | DX-06a、DX-02 | B-005 |
| UI-DX-07 | 通知偏好与免打扰编辑 | P1 | 一 | 22 | #1216 | — |
| UI-DX-08 | 网页推送、备用渠道、短链 | P2 | 三 | 12 | DX-07 | B-008 |
| UI-DX-09 | D36 事实复核队列 | P1 | 一 | 60 | — | — |
| UI-DX-10 | 事实溯源与多来源取值 | P2 | 二 | 26 | DX-09 | — |
| UI-DX-11 | 资料抽取进度与仅重试失败 | P1 | 一 | 10 | DX-02（软） | 解析 B-005 |
| UI-DX-12 | 成员离任交接 | P1 | 二 | 9 | #1216 | — |
| UI-DX-13 | 报价价格来源守卫与去硬编码 | **P0** | 一 | 7 | 第 1 分段 D23 同文件 | — |
| UI-DX-14 | 单条询盘移交确认 | P2 | 二 | 4 | — | — |
| UI-DX-15 | D41 报价审批 | P2 | 二 | 10 | DX-13 | — |
| UI-DX-16 | 社媒账号连接与断开 | P2 | 三 | 21 | — | B-007 |
| UI-DX-17a | 常设授权签署 | P2 | 三 | 169 | DX-16 | 生效 B-007 |
| UI-DX-17b | 常设授权生命周期 | P2 | 三 | 130 | DX-17a | B-007 |
| UI-DX-18 | 七道闸门与证据拦截 | P2 | 三 | 88 | DX-17a | — |
| UI-DX-19 | 发布工作台、重试、撤下 | P2 | 三 | 34 | DX-18 | B-007 |
| UI-DX-20 | 内容计划与跨日排期 | P2 | 三 | 21 | DX-16 | — |
| UI-DX-21a | 媒体画布与素材渲染 | P2 | 三 | 28 | DX-18 | B-007 |
| UI-DX-21b | 视频派发与短视频交付 | P2 | 三 | 42 | DX-21a、DX-02 | B-005、B-007 |
| UI-DX-22 | 一键停止全部自动化 + EAON | P1 | 一 | 4 | #1216 | — |
| UI-DX-23 | 自动化配方与流程画布 | P2 | 三 | 10 | DX-22 | — |
| UI-DX-24 | 经营助手操作卡与 D50 | P2 | 三 | 12 | 第 1 分段 D22、DX-22、DX-13 | B-005 |
| UI-DX-25 | 客户导入预览与判重合并 | P2 | 二 | 18 | — | — |
| UI-DX-26 | 入站邮件渠道 | P2 | 三 | 20 | — | B-008 |
| UI-DX-27a | 日结 / 月结与导出 | P2 | 二 | 24 | 第 1 分段 D40 | — |
| UI-DX-27b | 拒付举证操作 | P2 | 二 | 12 | DX-27a | PSP B-007 |
| UI-DX-28 | 分析归因扩展 | P2 | 三 | 26 | — | — |
| UI-DX-29 | 模板预览、换用、T02 对比 | P2 | 二 | 27 | 第 1 分段 D32 | — |
| UI-DX-30 | 商户工作清单与演示入口清理 | P2 | 三 | 11 | DX-01、DX-25、DX-27a | — |

> 帧数合计 1004，加上已实现的 8 帧（FRZ09/EA 2、XD/C00/C01/C09 6），等于本段负责的 1012 帧。除 UI-DX-13、UI-DX-14 只动 UI 以外，其余工作包都要 agy1 先提供“接口与数据”里列出的路由；接口没出来前，agy2 可以先按真实空态和未连接态交付界面，并锁定测试。
