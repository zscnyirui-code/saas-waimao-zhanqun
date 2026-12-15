> 本文件是《[前端 UI 上线全量需求报告](README.md)》的第 1 分段。通用完成定义、波次排期、去重裁定见 README；与 README 冲突时以 README 为准。

> **2026-12-15 进度同步（`main @ 4c6566eb`，避免重复核查）**：本分段 `UI-DK-00` 已合入 **#1247**（`cf2dc8a8`）；第零波 `0-2` 定时发布排期已合入 **#1246**（`48ee56f3`，取代旧 #1217）；前序 `#1231/#1232/#1233` 与 27 视图审计 **#1239**（`56369960`）已合入。`UI-DK-09` 确认式回滚因既有 1-click 锁测需所有者裁定（见主报告 §6 #6）。

## 商户后台桌面 · 核心业务模块（D/RD/站点交付）（Figma 页：01 商户后台 · 桌面（D01–D53、RD01–RD47、站点交付、完整站套件，共 208 个分组 / 566 帧）；帧：已实现 39 / 部分 182 / 未实现 345，按当前 main @ 3c8fc54 复核后）

> 审计基线（54932659）为 已实现 37 / 部分 128 / 未实现 401。上调全部来自 #1205、#1213（含 `site-releases-console.tsx`）。admin 当前只启用 `zh-CN`、`en` 两种语言（`packages/i18n/src/index.ts#L8` `ENABLED_ADMIN_LOCALES`），下文“三语”对后台一律指 zh-CN + en，zh-TW 不在本段范围内。

### 复核结论
- **D02 询盘收件箱主帧：部分 → 已实现**。`components/desktop/sales-inquiries.tsx#L214-L343` 接上了 `GET /api/merchant/inquiries`、`/[id]`、`/assign`、`/reply-draft`、`/reply-send`（#1213）。**D33 仍为部分**：工作台底部的“批准发送 / 编辑草稿 / 生成报价”三个按钮仍是写死的 `disabled={!selected}`、没有 onClick（`sales-inquiries.tsx#L751-L757`），INQ 的 10 个子状态一个都没做。
- **D08 发布记录主帧：部分 → 已实现**；审阅（2）、站点交付 revert（6）、rev13/rolled13（2）、R107 质检档案（6）：**未实现 → 部分**。`app/site/releases/site-releases-console.tsx` 已接 `GET/POST /api/releases`、`/[id]/rollback`、`/[id]/qa-report`。**风险**：“回滚到此版本”点一下就直接调接口，既没有确认弹窗，也没有 OX01 二次验证（文件里搜不到 `confirm(`/dialog）。定时发布（D08 schedule）留给 #1217。
- **D07 域名（d/ 36 帧 + domain/detached 3 帧）：未实现 → 部分**。#1205 的 `app/site/domains/domains-workbench.tsx` 已有绑定表单、TXT/CNAME/CAA 指引、解绑二次确认和事件日志，但**全部是本地 state**：文件里没有任何 `fetch`，`app/api/**` 下也没有域名接口；T0 提示也没读 `/api/merchant/kyb/status`。
- D04/D09/D10/D23/D24/D31 **状态不变但能力上调**：报价列表、草稿保存和审批发送已接真实接口（`sales-quotes.tsx#L240-L403`）；产品新建/基本信息/英文文案能保存（`catalog-products.tsx#L257-L344`）；事实确认已接（`catalog-facts.tsx#L234-L302`）；开通市场确认已接（`onboarding-markets-confirm.tsx#L149-L221`）。还缺：PDF 预览、分享规格、同步网站这三个按钮仍写死 `disabled`（`sales-quotes.tsx#L682`，`catalog-products.tsx#L568-L571`）；收款单只能创建，没有列表和详情。
- **仍然只有空壳 / 本地态**（复核后无变化）：客户 D03/D25（`sales-customers.tsx` 没有 fetch，CRM 只有 import / deals 接口，没有联系人列表接口）；素材上传 D11（`catalog-assets.tsx` 没有 fetch）；营销 D12–D15、钱包 D17/D30、设置 D18/D20 的占位抽屉；首页五类待办（`app/page.tsx#L29-L45` 的 `count` 都是 undefined）；`/site/pages` 的 6 个静态槽位（`site/pages/page.tsx#L11`）。
- **已写好但没挂载的组件仍未挂载**：`InquiryNotificationRecoveryPanel`（RD16）、`ProductsContentStatePanel`（RD23），全仓除自身文件外零引用。**接口已有但没有界面调用**：`/api/help/guides`（D29）、`/api/reports/weekly/recipients`（RD29）、`/api/parse-jobs/[jobId]/retry`（RD05）、`/api/payment-requests/[id]/status`（D26）、`/api/analytics/pageviews`、`/api/analytics/top-products`（D16）、`/api/company/brand/fonts`（D43）、`/api/merchant/content-plans/*`（D13）、`/api/merchant/social-posts/*/metric-history`（D47）。
- **全段没有一个 `loading.tsx` / `error.tsx`**（`find apps/admin/src/app -name loading.tsx` 结果为空）。D05/D12–D15/D17/D18/D34/D41 一共 20 帧加载/出错态还没做，可以抽一个通用 `RouteStateBoundary` 统一交付（见 UI-DK-00）。
- **完全没有界面的大块**：D22/D50 经营助手、D39 社媒制作、D42 模型路由与同意书（131 帧）、D44 修图合成、D49 询盘规则、D51 收款渠道接入、RD13–RD15 / RD19–RD20 / RD24–RD28 / RD34–RD47。

### 工作包

#### UI-DK-00 通用路由加载 / 出错边界
- **2026-12-15 进度**：✅ 已合入 #1247 (`cf2dc8a8`)（已在 `main @ 4c6566eb` 验收合入，后续无需重复核查）
- **优先级 / 波次**：P1 · 第一波
- **建议任务 ID**：`ADM-ROUTE-STATE-BOUNDARIES`
- **Figma**：D05/D12/D13/D14/D15/D17/D18/D34/D41 ·加载 / ·出错；20 帧；2288:113844、2288:117916、2290:116945、2290:117764、2290:120100、2290:119398
- **现状**：admin 下没有任何 `loading.tsx` / `error.tsx`；D02/D03/D04/D09/D10/D11 各自在组件里实现骨架屏，模式见 `components/desktop/sales-view-state.ts`。
- **需求明细**：1）把 `sales-view-state.ts` 的骨架屏和出错卡抽成 `components/ui/route-state.tsx`（`RouteSkeleton`、`RouteError` 带重试按钮、`role="alert"`）；2）给 `site/pages`、`marketing/*`、`wallet`、`settings`、`live-chat`、`automation` 加上 `loading.tsx` 和 `error.tsx`（`'use client'`，调用 `reset()`）；3）文案 zh-CN/en，放进 `@platform/i18n` 的 `common.state.*`；4）桌面 1440 和手机 390 各截一张图。
- **接口与数据**：不需要新接口。
- **验收标准**：每个路由目录下都有这两个文件；出错页有可聚焦的“重试”按钮，点击后调用 `reset`；Playwright 拦截 RSC 请求，注入 500 后能看到出错卡；axe 0 个严重问题。
- **涉及路径 / 工位**：`apps/admin/src/app/**/loading.tsx|error.tsx`、`components/ui/route-state.tsx` / agy2
- **依赖**：无

#### UI-DK-01 首页真实待办计数与加载 / 出错态
- **优先级 / 波次**：P1 · 第一波
- **建议任务 ID**：`ADM-HOME-LIVE-COUNTS`（相关已登记：`ADM-HOME-UNCONNECTED-STATES`）
- **Figma**：D01、D01 ·加载、D01 ·出错；3 帧（D01b 已实现）；5:2、2288:110886、2288:111200
- **现状**：`app/page.tsx` 的 TODOS/STATS 数组 `count` 都是 undefined，页面显示“待接入”。
- **需求明细**：1）五类待办（未回复询盘、待确认事实、待确认帖子、质检失败、即将到期）显示真实数字，点击跳到带筛选的列表；2）四张统计卡（询盘、转化、报价、访客）显示 7 天数据，没接数据的卡保持“待接入”，不显示 0；3）加载时显示骨架屏，汇总接口失败时显示出错卡加重试，其余卡片照常显示；4）只有一部分模块接上时，逐项显示“待接入”。
- **接口与数据**：已有 `/api/merchant/inquiries`、`/api/merchant/facts`、`/api/releases`、`/api/analytics/pageviews`。**需 agy1 先提供** `GET /api/merchant/home/summary`，返回 `{unrepliedInquiries, factsToConfirm, postsToConfirm|null, qaFailures, expiring}`，`null` 表示该模块未接入。
- **验收标准**：mock 接口返回 `{unrepliedInquiries:3,postsToConfirm:null}` 时，询盘卡显示 3、帖子卡显示“待接入”；接口 500 时出现 `role=alert` 并能重试；锁定测试断言数字不是写死的。
- **涉及路径 / 工位**：`apps/admin/src/app/page.tsx`、`app/loading.tsx` / agy2；summary 接口 / agy1
- **依赖**：UI-DK-00

#### UI-DK-02 询盘回复工作台收尾（D33 子状态 + 送达 / 升级 / 拦截）
- **优先级 / 波次**：P0 · 第一波
- **建议任务 ID**：`ADM-DESK-SALES`（已登记，pending；本 WP 只做询盘部分，可另登 `ADM-INQ-STUDIO-STATES`）
- **Figma**：D33、D33 ⟨INQ-2026-0189⟩×10、RD16、RD17、RD24；14 帧；46:4288、1184:177080、1184:177094、237:70486、237:71097、237:72317
- **现状**：列表、详情、分配、AI 草稿、发送已接真实接口（`sales-inquiries.tsx`）；`assigned-inquiries.tsx` 有分页；`inquiries/escalation/escalation.tsx` 能设置时限；`components/desktop/inquiries-notification-recovery.tsx` 已写好但没挂载。
- **需求明细**：1）把 L751-757 的三个按钮接上真实动作：“编辑草稿”进入可编辑的双语文本区，再走 reply-draft PUT；“批准发送”复用 reply-send；“生成报价”调用 `quote-drafts` 后跳到 `/quotes?quote=<id>`；2）INQ 状态：垃圾、隔离、转报价、内部备注、附件预览、需审批、被拦截（RD24：给出拦截原因、修改建议，以及“改写后再发”或“转人工”）、发送失败重试、已发送回执、只读（非负责人）；3）RD16：在询盘详情里挂载 `InquiryNotificationRecoveryPanel`，展示分渠道送达状态；4）RD17：在时间线上显示“超时提醒已升级”事件；5）zh-CN/en；1440 下三栏布局，390 下列表与详情分屏。
- **接口与数据**：已有 `/api/merchant/inquiries/[id]/{reply-draft,reply-send,quote-drafts,assign}`。**需 agy1 提供**：`PATCH /api/merchant/inquiries/[id]`（status=spam|quarantine|archived，备注）、`GET /api/merchant/inquiries/[id]/deliveries`、`GET /api/merchant/inquiries/[id]/events`。发送通道 B-008 未配置时，“批准发送”的结果显示“已入发送队列（通道未配置）”，不伪造“已送达”。
- **验收标准**：三个按钮没有选中询盘时 disabled，有选中时可用并真正发请求；接口返回 `blocked` 时出现 RD24 卡片、焦点移到卡片标题；deliveries 为空时显示诚实空态；axe 无问题；锁定测试覆盖 10 个状态的 `data-inq-state` 值。
- **涉及路径 / 工位**：`components/desktop/sales-inquiries.tsx`、`inquiries-notification-recovery.tsx`、`sales-messages.ts`、`app/inquiries/*` / agy2；新接口 / agy1
- **依赖**：#1216（OG05 Toast）；B-008（降级）

#### UI-DK-03 客户列表、详情与隐私导出 / 删除
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-CRM-CONTACTS-LIVE`
- **Figma**：D03、D25、D25 ⟨privacy⟩×4、RD02、RD08、RD09、RD25；10 帧；6:329、26:2004、165:73742、237:35151、237:35322、237:72477
- **现状**：`sales-customers.tsx` 只有空表和空档案抽屉，详情按钮在 L321-386 是 `disabled={!detailTarget}` 的占位；`customers/import/contact-import.tsx` 只显示导入计数；到期跟进、未结商机、改期已接真实接口。
- **需求明细**：1）客户列表分页加搜索（公司、国家、来源），行数据来自真实接口；2）客户详情抽屉：基本资料、关联询盘、报价、商机时间线；3）隐私导出 / 删除（D25 privacy）：确认 → 二次验证（OX01）→ 处理中 → 回执，失败可重试；4）RD02：导入结果分页列出失败行和原因，可下载失败行 CSV；5）RD08 移交跟进：选择接手人 → 确认 → 回执；RD09：接手后的跟进清单（复用 due-follow-ups 并按 `handoffFrom` 过滤）；6）RD25 客户数据导出交接。
- **接口与数据**：已有 `/api/crm/contacts/import`、`/api/crm/deals/*`。**需 agy1 提供**：`GET /api/crm/contacts`、`GET /api/crm/contacts/[id]`、`POST /api/crm/contacts/[id]/privacy-requests`（export|erase）、`GET /api/crm/contacts/import/[jobId]/failures`、`POST /api/crm/contacts/[id]/handoff`。
- **验收标准**：列表行数等于接口返回条数；隐私删除缺了二次验证就无法提交；导入失败行表的列和顺序与 Figma 237:35151 一致；切换租户后列表重新拉取（锁定测试）。
- **涉及路径 / 工位**：`components/desktop/sales-customers.tsx`、`app/customers/**` / agy2；CRM 接口 / agy1
- **依赖**：#1216（OX01）

#### UI-DK-04a 报价单编辑器：PDF、版本与角色拦截
- **优先级 / 波次**：P0 · 第一波
- **建议任务 ID**：`QUOTE-PAY-AC-FLOW`（审计建议 ID，未登记；本 WP 为其 a 段，建议登记为 `ADM-QUOTE-EDITOR-STATES`）
- **Figma**：D23、D23 ⟨Q-2026-0142⟩×13、RD10、RD11、RD12；17 帧；11:1849、1184:156492、1184:156507、237:69498、237:69669、237:69833
- **现状**：报价列表、新建 / 更新草稿、审批发送已接真实接口（`sales-quotes.tsx#L240-L337`，`server/merchant-quotes-payments.ts`）；`previewPdf` 按钮写死 `disabled`；`app/quotes/editor` 路由存在。
- **需求明细**：1）行项目编辑（数量、单价、币种、贸易术语），金额实时合计，用 Intl 显示金额；2）PDF 预览（报价单 / PI）、生成中、生成失败重试；3）保存失败（版本冲突 409）时提示“已被他人修改”，并提供“载入最新 / 保留我的”；4）需审批（超过折扣阈值）显示审批人和状态；5）RD10：修订报价时生成新版本，旧版只读保留，可查看版本列表；RD12：版本已更新的回执；6）RD11：当前角色没有发送权限时，发送按钮换成“提交审批”并说明原因；7）条款编辑（付款、交期、有效期）。
- **接口与数据**：已有 `/api/merchant/quotes`、`/[quoteId]`、`/[quoteId]/send`。**需 agy1 提供**：`GET /api/merchant/quotes/[id]/pdf?kind=quote|pi`、`POST /api/merchant/quotes/[id]/revisions`、`GET /api/merchant/quotes/[id]/revisions`；409 响应体里带 `currentRevision`。
- **验收标准**：mock 409 时出现冲突对话框，焦点被限制在对话框内；无发送权限的角色看不到“批准发送”；修订后列表里旧版带“已替代”标记；PDF 失败时有重试按钮；axe 通过。
- **涉及路径 / 工位**：`components/desktop/sales-quotes.tsx`、`app/quotes/editor/**` / agy2；接口 / agy1
- **依赖**：UI-DK-02（从询盘生成报价）

#### UI-DK-04b 收款单详情与操作四态
- **优先级 / 波次**：P0 · 第一波
- **建议任务 ID**：`ADM-PAYMENT-REQUEST-DETAIL`
- **Figma**：D26、D26 ⟨payment-⟩×24、RD26；26 帧；26:2181、165:73850、165:73881、165:73910、237:72644
- **现状**：`sales-quotes.tsx#L403` 只能 POST `/api/payment-requests` 创建；`/api/payment-requests/[requestId]/status` 已有但前端没有调用；收款单列表 / 详情没有界面。
- **需求明细**：1）`/quotes/payments/[id]` 详情页：金额、币种、里程碑、到期日、状态时间线（创建 → 已发送 → 已查看 → 已付 / 部分付 / 过期 / 取消）；2）六个动作（复制链接、分享、提醒、编辑、登记线下付款、取消）各有 确认 / 失败 / 回执 / 加载 四态，变体矩阵 6×4，由 `data-pr-action` × `data-pr-state` 驱动；3）RD26：收款通道受限时显示横幅（原因加“去 PSP 设置”），并禁用分享和提醒；4）报价页的收款子表接真实列表。
- **接口与数据**：已有 `POST /api/payment-requests`、`GET /api/payment-requests/[id]/status`。**需 agy1 提供**：`GET /api/payment-requests`（分页）、`GET /api/payment-requests/[id]`、`POST /[id]/remind`、`PATCH /[id]`、`POST /[id]/offline-receipts`、`POST /[id]/cancel`。B-007 支付沙箱未接时，详情页可以展示，“分享 / 提醒”显示受限横幅（RD26）。
- **验收标准**：24 个变体在 Storybook 或锁定测试中逐一断言；取消必须先确认；状态轮询在页面不可见时暂停；金额格式随语言变化（zh-CN 用 ¥、en 用 USD 代码）。
- **涉及路径 / 工位**：`app/quotes/payments/[id]/**`、`components/desktop/sales-quotes.tsx` / agy2；接口 / agy1
- **依赖**：UI-DK-04a、UI-DK-06（RD26 跳转目标）、B-007

#### UI-DK-05 对账流水、水单核销与退款
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-RECON-REFUNDS`
- **Figma**：D40 及三态、RD13、RD14、RD15、RD27、RD28、RD43、RD44；12 帧；47:4853、237:69990、237:70165、237:70322、237:72804、254:89530
- **现状**：只有 `app/quotes/dispute-evidence.tsx` 的只读举证清单（已接 `/api/merchant/disputes/evidence-queue`，有加载 / 空 / 出错态）。
- **需求明细**：1）`/quotes/reconciliation`：流水表（日期、金额、付款方、匹配状态），筛选“未匹配”；2）RD13：上传水单 → 选流水 → 核销；RD14：不能手工核销（例如已由 PSP 自动入账）时显示原因；RD15：匹配后的结果回执；3）退款（RD27）：输入金额，校验不超过可退金额，并做授权检查；RD43/RD44：提交前验证本人（OX01），验证失败后不提交退款；RD28：等待机构退款回执的时间线；4）D40 三态补齐流水部分。
- **接口与数据**：**需 agy1 提供** `GET /api/merchant/ledger/transactions`、`POST /api/merchant/ledger/matches`、`POST /api/payment-requests/[id]/refunds`、`GET /api/payment-requests/[id]/refunds`。B-007：没有 PSP 时流水只来自线下登记，退款按钮显示“支付机构未连接”。
- **验收标准**：退款金额超过可退金额时有内联报错，提交按钮禁用；没有通过 OX01 不发 POST（mock 断言调用次数为 0）；核销后流水状态变为“已匹配”。
- **涉及路径 / 工位**：`app/quotes/reconciliation/**`、`app/quotes/dispute-evidence.tsx` / agy2；接口 / agy1
- **依赖**：UI-DK-04b、#1216（OX01）、B-007

#### UI-DK-06 收款渠道凭据与沙箱切正式（D51）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-PSP-ONBOARDING`
- **Figma**：D51、RD45、RD46、RD47；4 帧；60:5412、254:89698、254:93060、254:93217
- **现状**：没有界面；报价页里的“连接收款”按钮是禁用的。
- **需求明细**：1）`/settings/payments`：选择渠道（Stripe、PayPal、线下电汇），凭据表单（密钥只写不读，显示掩码），白名单回跳链接；2）沙箱测试：发起测试收款 → RD46 回执不完整（列出缺失的 webhook 事件）→ RD47 通过；3）RD45：切换正式前的检查清单（KYB 等级、沙箱通过、条款签署），任一项没过就不能切换；4）切换时要求 OX01。
- **接口与数据**：**需 agy1 提供** `GET/PUT /api/merchant/psp/connections`、`POST /api/merchant/psp/connections/[id]/sandbox-test`、`POST /[id]/go-live`。B-007：没有沙箱凭据时，表单可以保存成草稿，沙箱测试按钮显示“待平台开通”。
- **验收标准**：密钥输入框是 `type=password` + `autocomplete=off`，保存后不回显；检查清单未全绿时“切换正式”为 disabled，并通过 `aria-describedby` 指向原因。
- **涉及路径 / 工位**：`app/settings/payments/**` / agy2；接口 / agy1
- **依赖**：#1216、B-007、B-011（KYB 等级）

#### UI-DK-07 站点页面、主题与站点维护台
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-SITE-PAGES-LIVE`
- **Figma**：D05 及三态、D06、站点交付 newNav、context×5、stat×2；13 帧（pageNew、themeSaved、restore 已实现，不计入）；7:342、7:629、237:78911、237:78965、237:52366
- **现状**：`site/pages/page.tsx` 写死了 6 个 `PAGE_KEYS`；主题页 `theme-catalog.tsx` 只读；真实的多页管理在编辑器 `lifecycle-panel.tsx` 和 `server/pages.ts`；`app/site/page.tsx` 只有入口卡。
- **需求明细**：1）`/site/pages` 读真实页面清单（标题、路由、语种覆盖、草稿 / 已发布、更新时间），点击跳 `/editor?page=<id>`；空态引导“新建页面”；2）D06：显示当前主题，提供“在编辑器中修改”深链和主题切换入口（跳到 UI-DK-10）；3）newNav：站点维护台汇总当前线上版本、待发布草稿数、域名状态、质检；4）context：页面设置面板（标题、摘要、OG 图、noindex），复用 `seo-workbench.tsx` 并改成真实保存；5）stat：站点统计设置（第三方统计 ID、同意横幅联动），只显示状态。
- **接口与数据**：`server/pages.ts`、`server/site-releases.ts` 已有。**需 agy1 提供** `GET /api/merchant/pages`、`PATCH /api/merchant/pages/[id]/meta`、`GET/PUT /api/merchant/sites/[id]/analytics-settings`。
- **验收标准**：页面清单行数等于数据库页面数；没有页面时不再显示 6 个假槽位；`ADM-SITE-PAGE-SLOT-GUARD` 的锁定测试仍然通过。
- **涉及路径 / 工位**：`app/site/pages/**`、`app/site/page.tsx`、`app/site/theme/**`、`app/seo/**` / agy2
- **依赖**：UI-DK-00

#### UI-DK-08 域名工作台接真实 C8 后端
- **优先级 / 波次**：P0 · 第一波
- **建议任务 ID**：`DOMAIN-C8-UI`（已登记；UI 骨架已由 #1205 交付，本 WP 补后段 `DOMAIN-C8-UI-WIRE`）
- **Figma**：D07、D07 ⟨d/⟩×36、D07 ⟨T0⟩、站点交付 domain×2 / detached / tier；42 帧；7:793、415:170633、415:173803、2061:100614、237:50667、237:50753
- **现状**：`domains-workbench.tsx`（347 行）有校验规则（`domain-rules.ts`）、TXT/CNAME/CAA 指引、解绑确认（OX14）、事件日志，但全部是本地 state；T0 只是写死的文案。
- **需求明细**：1）把绑定、校验、解绑、列表、事件日志接到真实接口；2）T0/T1：读 `/api/merchant/kyb/status`，没达到 T1 时禁用绑定表单并显示 tier 卡，链接到企业验证；3）d/ 子流程变体矩阵：{归属验证 TXT、CNAME 指向、CAA、TLS 签发中 / 成功 / 失败、域名被占用、挑战超时、被拒绝、回执} × {zh-CN, en}；4）主域健康检查卡（最近一次探测、证书到期）；5）解绑后进入 detached 回执态。
- **接口与数据**：已有 `/api/merchant/kyb/status`。**需 agy1 提供**（C8 仓储已有）：`GET/POST /api/merchant/sites/[id]/domains`、`POST /domains/[domainId]/verify`、`DELETE /domains/[domainId]`、`GET /domains/[domainId]/events`。B-006：没有 Cloudflare 时，verify 返回 `pending_probe`，界面保持“待 TXT 核验”（现有 `checkPendingNotice` 文案），不显示假的 HTTPS 已生效。
- **验收标准**：T0 商户的绑定按钮为 disabled 且带说明；校验接口返回 `conflict` 时出现占用态；解绑必须输入完整域名；刷新页面后列表能从接口恢复（证明不是本地 state）。
- **涉及路径 / 工位**：`app/site/domains/**` / agy2；接口 / agy1
- **依赖**：B-006（降级）、B-011

#### UI-DK-09 发布台收尾：质检闸门、确认式回滚与发布版对比
- **2026-12-15 进度**：🟡 0-2 排期已合入 #1246 (`48ee56f3`)；确认式回滚待 4 份旧锁测裁定（已在 `main @ 4c6566eb` 验收合入，后续无需重复核查）
- **优先级 / 波次**：P0 · 第一波
- **建议任务 ID**：`SITE-DELIVERY-ROLLBACK-UI`（#1217 开放，负责 schedule）+ 新登记 `SITE-DELIVERY-QA-GATE-UI`
- **Figma**：D08 审阅×2 / ·加载 / ·出错、站点交付 gate / fix / ready×2 / schedule / compare / revert×6 / factGate×2 / rev13 / rolled13 / R107×6；26 帧；1184:155174、237:35882、237:35928、237:50287、237:50359、1925:121853
- **现状**：`site-releases-console.tsx` 已接发布、回滚、质检报告；回滚没有确认；质检报告只在当前页展开；编辑器发布时也会被质检阻断（`server/editor-publish.ts`）。
- **需求明细**：1）**回滚和以旧版重发都必须先确认**：revert / rev13 对话框写明“以 vN 为来源重新发布”，列出差异摘要，再过 OX01；成功后显示 rolled 回执；2）gate：独立的“发布前检查”清单页 `/site/releases/[id]/qa`，阻断项、警告项分组，每条带 `fixUrl`；fix：站内断链修复列表，一键跳到编辑器定位区块；ready：质检完成页；3）R107 质检档案：按版本列出历史报告，“新报告阻断”时高亮；4）compare：两个**发布版本**之间的页面级 diff；5）D08 审阅视图（只读快照）；6）加载用骨架屏，`errorGeneric` 改成 i18n key；7）schedule 由 #1217 交付，本 WP 不重复做。
- **接口与数据**：已有 `/api/releases`、`/[id]/rollback`、`/[id]/qa-report`。**需 agy1 提供** `GET /api/releases/[id]/diff?against=<id>`、`GET /api/releases/qa-reports?siteId=`。
- **验收标准**：点“回滚”只弹出对话框、不直接发请求（mock 断言）；确认并过 OX01 后才调用 rollback；质检页阻断项数量等于报告的 `blockingCount`；axe 通过。
- **涉及路径 / 工位**：`app/site/releases/**` / agy2；diff 接口 / agy1（发布写入 / swarm 不动）
- **依赖**：#1217 先合并，再基于新 main 叠加；#1216（OX01）；#1211

#### UI-DK-10 模板中心与完整站套件浏览
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-TEMPLATE-CENTER`（相关已登记：`ADM-THEMES-EDITGUARD`、`C1-TPL-T03-T10-THEMES`）
- **Figma**：D32×2、询盘配色×2、筛选×29、完整站套件索引、T02 预览×2、完整站套件×10；46 帧；36:2324、165:79755、165:81774、254:72051、2115:102280、254:71423
- **现状**：`theme-catalog.tsx` 列出内置主题；`apps/renderer/src/builtin-site-templates.ts` 只有 `image-top` 和 T03–T10，**没有 T01、T02**。
- **需求明细**：1）`/site/templates`：卡片网格，筛选维度 = 行业 × 明暗（变体矩阵 29 帧 = 筛选组合 × 结果数，含 0 结果空态）；2）当前模板卡支持询盘配色切换（默认靛蓝等），只改配色 token；3）模板预览页显示桌面 8 页缩略图，有“返回 <行业> · 不限”的面包屑；4）“换用此模板”确认对话框（警告会重排区块），确认后写入草稿主题，不直接发布；5）完整站套件索引：10 行业 × 8 页矩阵。
- **接口与数据**：渲染器模板常量可以直接 import 到前端；换用模板写主题沿用编辑器现有的 `server/site-theme.ts` 保存。T01/T02 的套件需要先进 renderer（swarm/agy2 模板工位），在那之前卡片显示“即将上线”。
- **验收标准**：筛选“浅色 + 灯饰”时结果数与常量一致；换用前必须先确认；预览图都有 alt；1440 下 4 列、390 下 1 列。
- **涉及路径 / 工位**：`app/site/templates/**`、`app/site/theme/**`、`apps/renderer/src/builtin-site-templates.ts`（T01/T02）/ agy2
- **依赖**：UI-DK-07

#### UI-DK-11a 产品详情：同步、分享与保存四态（D24）+ 变体 / 过期价格
- **优先级 / 波次**：P1 · 第一波
- **建议任务 ID**：`ADM-DESK-CATALOG`（已登记，pending；拆为 `ADM-PROD-DETAIL-ACTIONS`）
- **Figma**：D09、D24、D24 ⟨product-⟩×12、RD23；15 帧；8:727、26:1777、165:73382、165:73416、237:72071
- **现状**：列表、新建、基本信息、英文文案已接；“分享规格”“同步网站”按钮写死 `disabled`（`catalog-products.tsx#L568-L571`）；`products-content-states.tsx`（RD23）没有挂载；variants、relations、assets 接口已有。
- **需求明细**：1）详情抽屉分区：基本信息、规格变体（读 `/variants`）、素材（`/assets`）、关联（`/relations`）、各语种文案（`/copy/[locale]`）；2）同步网站 / 分享规格 / 保存三个动作 × {确认、失败、回执、加载}；3）RD23：挂载 `ProductsContentStatePanel`，变体价格超过有效期时显示“过期价格”警示；4）保存冲突 409 的处理与 UI-DK-04a 一致。
- **接口与数据**：已有 `/api/merchant/products/[id]/{basic,variants,assets,relations,copy/[locale]}`。**需 agy1 提供** `POST /api/merchant/products/[id]/sync`（把受影响页面列入草稿）、`POST /api/merchant/products/[id]/share-links`。
- **验收标准**：两个按钮不再写死 disabled；同步回执列出受影响页面数；过期价格行带 `data-stale="true"`。
- **涉及路径 / 工位**：`components/desktop/catalog-products.tsx`、`products-content-states.tsx` / agy2
- **依赖**：无

#### UI-DK-11b 产品批量操作、完整度上架门禁与品类提示（D53）
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-PROD-BATCH-GATE`
- **Figma**：D53、D53 ⟨未经评估品类⟩；2 帧；60:5581、2294:641
- **现状**：`products/custom-attributes/new` 已落库；`server/product-category-label.ts` 有服务但没有界面。
- **需求明细**：1）列表多选后批量上架 / 下架 / 改品类，结果回执列出成功和失败行；2）完整度评分条，不够门槛的不能上架，并说明缺哪些字段；3）未经评估品类提示条（链接到行业包升级预览 `products/pack-preview.tsx`）。
- **接口与数据**：**需 agy1 提供** `POST /api/merchant/products/batch`、`GET /api/merchant/products/[id]/completeness`。
- **验收标准**：完整度不足的行勾选批量上架后，进入失败列表并给出原因；键盘可操作多选（空格键切换）。
- **涉及路径 / 工位**：`components/desktop/catalog-products.tsx` / agy2
- **依赖**：UI-DK-11a

#### UI-DK-12 资料进件解析、列映射与证据处理
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-INTAKE-PARSE-MAPPING`
- **Figma**：D10、D35、D36、RD03、RD04、RD05、RD06、RD07；8 帧；8:971、46:4564、46:4703、237:67161、237:67488、237:67644
- **现状**：`catalog-facts.tsx` 已能读事实、创建、确认；进件抽屉只显示本地选择；`/api/parse-jobs/[jobId]/retry` 没有界面。
- **需求明细**：1）D35：解析结果预览，表格列 → 字段映射下拉（必填字段高亮），确认后入候选区；2）RD03/RD04：失败行核对和修正后重提；RD05：文件没进入解析时显示原因并提供“重试解析”（调用 retry）；3）D36：批量复核候选事实（全选同来源、逐条驳回原因），术语库入口链接 `facts/dnt`；4）RD06：事实只有唯一证据时，显示引用影响（哪些页面、报价在用）；RD07：证据缺失时选择补传或降级为“未核实”。
- **接口与数据**：已有 `/api/merchant/facts*`、`/api/parse-jobs/[jobId]/retry`。**需 agy1 提供** `POST /api/parse-jobs`（上传）、`GET /api/parse-jobs/[id]`（含行级结果）、`PUT /api/parse-jobs/[id]/mapping`、`GET /api/merchant/facts/[id]/references`。B-005：没有模型密钥时只解析 CSV/XLSX 列，PDF 解析显示“待开通”。
- **验收标准**：映射缺少必填字段时“确认”disabled；retry 调用后状态从 failed 变为 queued；引用影响列表为空时显示诚实空态。
- **涉及路径 / 工位**：`components/desktop/catalog-facts.tsx`、`app/facts/**` / agy2；接口 / agy1
- **依赖**：B-005（降级）

#### UI-DK-13 素材上传入库与修图合成工作台
- **优先级 / 波次**：P1（a）/ P2（b）· 第二波 / 第三波
- **建议任务 ID**：`ADM-ASSET-UPLOAD-LIVE`（a）、`ADM-ASSET-SCENE-STUDIO`（b）
- **Figma**：D11（a）；D44（b）；2 帧；8:1205、56:4998
- **现状**：`catalog-assets.tsx` 的上传只是本地选择；存储用量 `/assets/usage` 已接真实接口。
- **需求明细**：a）直传 → 进度 → 入库 → 缩略图，失败可重试；alt 编辑复用 `/api/merchant/assets/[id]/alt/[locale]`；网格显示真实目录。b）D44：裁剪、去背、AI 场景合成的预览和应用，合成结果标注“AI 生成”，不能用于实拍位（复用 `factual-photo-guard.ts`）。
- **接口与数据**：**需 agy1 提供** `POST /api/merchant/assets/uploads`（签名直传）、`GET /api/merchant/assets`。b 需要 B-005 / B-007（图像模型）；没有凭据时只提供裁剪。
- **验收标准**：上传后刷新页面素材仍在；AI 合成图拖到实拍位时被拦截（复用现有守卫测试）。
- **涉及路径 / 工位**：`components/desktop/catalog-assets.tsx`、`app/assets/**` / agy2
- **依赖**：B-005、B-007（仅 b）

#### UI-DK-14 营销账号、内容计划、帖子与制作工作台
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-DESK-OPS`（已登记，pending；拆为 `ADM-MKT-LIVE`）
- **Figma**：D12、D13、D14（各含加载 / 空 / 出错）、D39；13 帧；8:1398、9:1035、9:1255、47:4739
- **现状**：`ops-marketing-workbench.tsx` 是空表加占位抽屉，带“未连接”徽标；`/api/merchant/content-plans/[id]/shot-list`、`/api/merchant/social-posts/[id]/metric-history` 没有界面调用。
- **需求明细**：1）账号列表显示连接状态（未连接 / 已连接 / 授权过期）；2）内容计划日历（月 / 周）加镜头清单（接 shot-list，可忽略条目）；3）帖子列表：待确认 / 已排期 / 已发布，详情显示指标历史；4）D39 制作工作台：图文模板 → 文案（来自事实账本）→ 预览各平台尺寸 → 提交确认。
- **接口与数据**：已有 shot-list、metric-history。B-007（社媒聚合商）：没有凭据时账号一律显示“未连接”，帖子只能保存为草稿，发布按钮说明原因。
- **验收标准**：shot-list 忽略后条目消失，刷新后仍然消失；未连接状态下发布按钮 disabled 且有说明。
- **涉及路径 / 工位**：`components/desktop/ops-marketing-workbench.tsx`、`app/marketing/**` / agy2
- **依赖**：UI-DK-00、UI-DK-15、B-007

#### UI-DK-15 自动化授权、自主度与工作流审批中心
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-AUTOMATION-GRANTS`
- **Figma**：D15、GRANT×5、自主度×1、D41（含三态）；12 帧（D15 三态已计入 UI-DK-00）；9:1468、1695:98675、2294:303、47:4977、2290:120100
- **现状**：授权页是空表加签署占位；`app/automation/page.tsx` 只有三张入口卡。
- **需求明细**：1）常设授权列表（范围、上限、有效期、签署人）；签署向导 → OX01 → 回执；到期续签；首封撤销核对（询盘首封自动回复的撤销窗口）；2）自主度分级（L0–L3）和升级建议卡（附依据指标）；3）D41：运行中的工作流列表（状态、当前步骤）、人工审批队列（批准 / 驳回 + 原因），加载 / 空 / 出错态。
- **接口与数据**：**需 agy1 提供** `GET/POST /api/merchant/automation/grants`、`POST /grants/[id]/revoke`、`GET /api/merchant/workflows/runs`、`POST /api/merchant/workflows/approvals/[id]`。
- **验收标准**：撤销授权必须确认并过 OX01；审批驳回时原因为必填；审批队列为空时显示诚实空态。
- **涉及路径 / 工位**：`app/marketing/grants/**`、`app/automation/**` / agy2
- **依赖**：#1216、UI-DK-00

#### UI-DK-16 数据分析：指标卡、期间切换、漏斗与周报
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-ANALYTICS-OVERVIEW-LIVE`（相关已登记：`ADM-ANALYTICS-TRAFFIC-SOURCES`）
- **Figma**：D16、D16 P.×3 / day / empty / D47 期间×5、D47、D47 社媒效果、RD21、RD22、RD29；16 帧；9:1692、1925:122018、1925:122489、56:5303、2294:1555、237:73132
- **现状**：`analytics/overview-panel.tsx` 的四张卡全是“待接入”，有 7/30/90 天切换；`traffic-sources.tsx` 已接真实接口；pageviews、top-products 接口没有界面调用；周报收件人接口没有界面；漏斗只在手机端（`mobile/analytics/mobile-analytics-detail.tsx`）。
- **需求明细**：1）指标卡接 pageviews 和询盘数，按日明细表；所选期间没有数据时显示 empty 态；2）D47：桌面版询盘七步漏斗（复用手机端计算），指标缺口提示（RD21）；3）社媒效果与平台对比（B-007 未接时显示“未连接”）；4）RD22：周报待办列表，可跳转处理；RD29：`/settings` 中的周报收件人、时间、语言设置（接 `/api/reports/weekly/recipients`）。
- **接口与数据**：已有 pageviews、top-products、traffic-sources、weekly/recipients。**需 agy1 提供** `GET /api/analytics/funnel?period=`。
- **验收标准**：切换期间后 URL 带 `?period=30d`，刷新能保持；收件人增删能回读；空期间不显示 0%。
- **涉及路径 / 工位**：`app/analytics/**`、`app/settings/**` / agy2
- **依赖**：B-007（社媒部分降级）

#### UI-DK-17 钱包、用量明细与账单发票
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-WALLET-LIVE`（相关已登记：`ADM-WALLET-INVOICE-UNCONNECTED`、#1191）
- **Figma**：D17、D30、D30 invoice×4、RD18、RD19、RD20；9 帧（D17 三态在 UI-DK-00）；10:1362、27:2461、165:74959、237:71254、237:71418、237:71582
- **现状**：`ops-wallet-workbench.tsx` 的余额 / 流水是诚实空态；#1191 区分了“未连接”和“真实空表”；充值、预算、开票都是占位抽屉。
- **需求明细**：1）余额、本月用量、预算上限；用量流水分页，RD18 单笔详情（模型、token、单价、关联任务）；2）开票申请：抬头 / 税号表单 → 确认 → 失败 / 回执 / 加载；3）RD19：账单争议提交，调整分录只读展示；4）RD20：余额为零时的引导卡（哪些功能仍可用、充值入口）。
- **接口与数据**：**需 agy1 提供** `GET /api/merchant/wallet`、`GET /api/merchant/wallet/usage`、`POST /api/merchant/invoices`、`POST /api/merchant/billing/disputes`。充值依赖 B-007；没有凭据时充值按钮显示“支付机构未开通”。
- **验收标准**：余额为 0 时出现 RD20 卡；开票税号格式校验有内联报错；金额统一用 Intl 格式化。
- **涉及路径 / 工位**：`components/desktop/ops-wallet-workbench.tsx`、`app/wallet/**` / agy2
- **依赖**：UI-DK-00、B-007

#### UI-DK-18 成员与权限、企业验证提交、审计日志导出
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-SETTINGS-MEMBERS-AUDIT`
- **Figma**：D18、D19、D20、D20 导出×6、EN Log、EN Scope×6；16 帧（D18 三态在 UI-DK-00）；10:1580、10:1956、10:2114、2110:104642、2134:103808
- **现状**：`ops-settings-workbench.tsx` 中成员表为空，RBAC 矩阵只读，邀请是占位；KYB 状态已读真实接口（L997）；审计导出抽屉只有说明文字。
- **需求明细**：1）成员列表、邀请（邮箱 + 角色）、改角色、移除（确认 + OX01）；2）D19：分步提交企业材料（主体、受益人、证件上传），能看到退回原因，可补件；3）D20：审计日志分页加筛选（操作人、动作、日期）；导出流程：选范围 → 预览条数 → OX01 → 生成中 → 下载回执；zh-CN/en 两套帧。
- **接口与数据**：已有 `/api/merchant/kyb/status`。**需 agy1 提供** `GET/POST /api/merchant/members`、`PATCH/DELETE /members/[id]`、`POST /api/merchant/kyb/submissions`、`GET /api/merchant/audit-logs`、`POST /api/merchant/audit-logs/exports`。B-011：没有筛查服务商时，提交后状态停在“已提交待审”。
- **验收标准**：移除自己 / 最后一个店主时被拦截并给出说明；导出缺少 OX01 时无法生成；英文界面列名与 2134:103808 一致。
- **涉及路径 / 工位**：`components/desktop/ops-settings-workbench.tsx`、`app/settings/**` / agy2
- **依赖**：#1216、B-011

#### UI-DK-19 公司资料、通知偏好、品牌档案保存
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-SETTINGS-PROFILE-SAVE`
- **Figma**：D27、company-save×4、D28、notice-save×4、D43；11 帧；26:2329、165:74641、27:2080、165:74746、56:4915
- **现状**：公司资料是只读卡；`facts/company-story.tsx` 读基线；通知矩阵全部“未配置”，`inquiry-preferences.tsx` 只读；`logo-preflight.tsx` 已接；`/api/company/brand/fonts`、`/color-contrast` 没有界面调用。
- **需求明细**：1）D27 编辑表单（公司名、地址、员工人数（#1233）、成立年份），保存四态；2）D28 通知矩阵（事件 × 渠道）可编辑，免打扰时段（接 `/api/notifications/quiet-hours`），保存四态；3）D43：品牌色（对比度校验接 color-contrast）、语气禁词列表、自托管字体上传 / 选择（接 brand/fonts）。
- **接口与数据**：已有 quiet-hours、preferences/effective、brand/fonts、color-contrast、numeric-facts。**需 agy1 提供** `PUT /api/company/profile`、`PUT /api/notifications/preferences`。
- **验收标准**：对比度不足时保存按钮禁用并显示比值；保存失败后保留输入内容。
- **涉及路径 / 工位**：`components/desktop/ops-settings-workbench.tsx`、`app/settings/**` / agy2
- **依赖**：#1233

#### UI-DK-20 登录设备、通行密钥与自助诊断（D48）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-SETTINGS-SECURITY`（与已登记 `ADM-FACTS-COPY-2FA-UI` 衔接）
- **Figma**：D48；1 帧；56:5385
- **现状**：两步验证抽屉是“待接入”占位。
- **需求明细**：登录设备列表（设备、地点、最近活跃，可退出单个设备 / 全部）；通行密钥注册和删除（WebAuthn）；自助诊断：一键收集快照 → 生成工单（复用 `support-ticket.tsx`）。
- **接口与数据**：**需 agy1 提供** `GET/DELETE /api/auth/sessions`、`POST /api/auth/passkeys/*`。
- **验收标准**：不能退出当前设备（或者退出后跳转到登录页）；浏览器不支持 WebAuthn 时隐藏通行密钥并说明原因。
- **涉及路径 / 工位**：`app/settings/security/**` / agy2
- **依赖**：`ADM-FACTS-COPY-2FA-UI`

#### UI-DK-21 帮助中心文章与指南（D29）
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-HELP-CENTER`
- **Figma**：D29；1 帧（工单四态已实现）；27:2298
- **现状**：`/api/help/guides`（`server/help-guides.ts`）没有界面调用。
- **需求明细**：`/settings/help`：指南分类加搜索，文章详情页，“没解决？提交工单”跳到现有工单表单；按当前后台语言取内容。
- **接口与数据**：已有 `/api/help/guides`。
- **验收标准**：搜索无结果时显示空态和工单入口；文章 H1 唯一。
- **涉及路径 / 工位**：`app/settings/help/**` / agy2
- **依赖**：无

#### UI-DK-22a AI 建站向导：汇总与费用预估
- **优先级 / 波次**：P1 · 第一波
- **建议任务 ID**：`ADM-ONBOARDING-PLAN-ESTIMATE`
- **Figma**：D31×5、Wizard summary、站点规划与预计消耗、RD42；8 帧；27:2652、161:38896、2294:1131、254:89366
- **现状**：`onboarding-wizard.tsx` 的行业、市场、会话已接真实接口；L462 的费用预估显示“待接入”；L12 高风险事实确认卡是本地态。
- **需求明细**：1）步骤条下方的汇总行（行业、市场、语言、主题）；2）站点规划：页面清单加预计消耗（tokens / 金额区间），余额不足时链接到钱包；3）RD42：候选事实按风险分组复核，确认结果写入事实账本。
- **接口与数据**：**需 agy1 提供** `GET /api/onboarding/plan-estimate`，以及在 `POST /api/merchant/facts/[id]/confirm` 中复用向导会话。B-005：没有模型时预估显示“按标准价估算”。
- **验收标准**：预估接口失败时可以继续向导，只是那张卡显示出错；高风险事实全部处理完才能进入下一步。
- **涉及路径 / 工位**：`app/onboarding/**` / agy2
- **依赖**：UI-DK-17（余额）

#### UI-DK-22b 旧站 / 店铺 / 社媒导入来源与异常态
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-ONBOARDING-IMPORT-SOURCES`
- **Figma**：RD33–RD41；9 帧；254:89190、254:91640、254:91954、254:92268、254:92582、254:92739
- **现状**：向导 L09 列出了导入来源，但没有选择流程。
- **需求明细**：选择导入内容（RD33）；异常态矩阵：robots 拒抓（RD34）/ 从公开页续抓（RD35）/ 阿里店铺不属于本店（RD36）/ 阿里商品已进候选区（RD37）/ 亚马逊不可访问（RD38）/ 用产品表补回（RD39）/ 社媒只读连接不可用（RD40）/ 社媒导出包已解析（RD41）。每个态都要说明原因并给出下一步。
- **接口与数据**：**需 agy1 提供** `POST /api/onboarding/imports`、`GET /api/onboarding/imports/[id]`（`state` 枚举对应上面 8 态）。B-005/B-007/B-009：没有凭据时只开放“上传产品表”路径。
- **验收标准**：mock 8 种 `state` 时逐一渲染对应卡片，每张卡都有主操作按钮。
- **涉及路径 / 工位**：`app/onboarding/**` / agy2
- **依赖**：UI-DK-12

#### UI-DK-23a 模型路由偏好与预算（D42 task routes）
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-AI-ROUTING-PREFS`
- **Figma**：D42、D42 task routes×112；113 帧；47:5094、1925:96637、1925:96670、1925:96722
- **现状**：没有界面。
- **需求明细**：变体矩阵 = {任务类型（回复、翻译、建站、社媒等）} × {偏好：质量 / 均衡 / 省钱 / 指定模型} × {状态：正常、预算将尽、超预算拦截、模型不可用回退} × {zh-CN, en}，用一个表格组件加状态徽标统一呈现，不逐帧做页面；可按任务设置月预算上限，超出后选“拦截 / 降级”。
- **接口与数据**：**需 agy1 提供** `GET/PUT /api/merchant/ai/routes`、`GET /api/merchant/ai/budgets`。B-005：没有密钥时所有路由显示“平台默认（未开通）”，可以保存偏好。
- **验收标准**：超预算的任务行带 `data-route-state="blocked"`，并说明当前采取的动作；保存后能回读。
- **涉及路径 / 工位**：`app/settings/ai/**` / agy2
- **依赖**：B-005

#### UI-DK-23b 数据处理同意书 v1.3 签署、撤回与成员确认
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-AI-CONSENT`
- **Figma**：D42 consent v1.3×18；18 帧；2075:100627、2075:100658、2075:100689
- **现状**：没有界面；`/legal-hold`（#1206）已有重签拦截页，可以复用。
- **需求明细**：同意书阅读（滚动到底才能签）→ 签署（OX01）→ 回执；撤回后提示哪些 AI 功能会停用；成员逐一确认的进度；版本升级时（UP12 等）显示差异摘要。
- **接口与数据**：**需 agy1 提供** `GET/POST /api/merchant/consents/ai-processing`、`POST /.../withdraw`。法律文本依赖 B-010；没有定稿时显示“草案”水印，不能签署。
- **验收标准**：没滚动到底时“签署”disabled；撤回需要确认；B-010 未定稿时不能提交（锁定测试）。
- **涉及路径 / 工位**：`app/settings/ai/consent/**` / agy2
- **依赖**：#1206、#1216、B-010

#### UI-DK-24 多语言翻译矩阵与过期译文同步
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-LOCALIZATION-MATRIX`
- **Figma**：D45、D45 fact version×22、站点交付 locqa；24 帧；56:5087、1933:188955、237:50855
- **现状**：`editor/locale-coverage.tsx` 只显示单页的语种覆盖；`/api/company/pending-sync-pages` 已在 `facts/pending-sync-pages.tsx` 使用。
- **需求明细**：页面 × 语种矩阵（最新 / 过期 / 缺失 / 人工锁定）；事实版本变更后列出受影响译文，可批量重译或保持；locqa：译文质量与版本报告。
- **接口与数据**：已有 pending-sync-pages、locale-coverage。**需 agy1 提供** `GET /api/merchant/localization/matrix`。B-005：重译按钮显示“待开通”。
- **验收标准**：过期单元格可以键盘聚焦，并带 `aria-label="<页面> <语种> 已过期"`。
- **涉及路径 / 工位**：`app/site/localization/**` / agy2
- **依赖**：UI-DK-07

#### UI-DK-25 商机管道看板与跟进任务
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-CRM-PIPELINE-BOARD`
- **Figma**：D46 及三态、个人跟进任务×11；15 帧；56:5195、2092:101751、2290:120642
- **现状**：`customers/open-deals`、`follow-ups`、`reschedule` 已接真实接口（列表形态）。
- **需求明细**：看板列（阶段），拖拽 + 键盘移动；卡片显示发货 / 尾款节点；跟进任务：指派 → 接受 / 拒绝 → 完成回执。
- **接口与数据**：**需 agy1 提供** `PATCH /api/crm/deals/[id]/stage`、`POST /api/crm/deals/[id]/tasks`。
- **验收标准**：不用鼠标也能移动卡片（键盘方案 + 读屏播报）；拒绝任务时原因为必填。
- **涉及路径 / 工位**：`app/customers/**` / agy2
- **依赖**：UI-DK-03

#### UI-DK-26 询盘隔离箱、自动分配规则与退信抑制
- **优先级 / 波次**：P1 · 第二波
- **建议任务 ID**：`ADM-INQ-RULES`
- **Figma**：D49×10；10 帧；60:5241、1184:177242、1184:177260
- **现状**：没有界面（地区路由已有后端测试 `D2-REGION-ROUTING-*`）。
- **需求明细**：隔离箱列表（放行 / 确认垃圾）；分配规则（地区、品类 → 成员，优先级可拖拽排序）；退信抑制名单（查看、移除）。
- **接口与数据**：**需 agy1 提供** `GET/PUT /api/merchant/inquiry-rules`、`GET /api/merchant/inquiries?box=quarantine`、`GET/DELETE /api/merchant/suppressions`。
- **验收标准**：放行后询盘回到收件箱（e2e）；规则保存后能回读，顺序一致。
- **涉及路径 / 工位**：`app/inquiries/rules/**` / agy2
- **依赖**：UI-DK-02

#### UI-DK-27 多渠道实时客服收件箱（D34）
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-LIVE-CHAT-INBOX`
- **Figma**：D34（主帧 + 三态）；4 帧；46:4424、2290:118994、2290:119201
- **现状**：`app/live-chat/page.tsx` 只有引导页和空态。
- **需求明细**：会话列表（网站聊天、WhatsApp），对话视图，AI 接管 / 人工切换，转为询盘。
- **接口与数据**：**需 agy1 提供** `GET /api/merchant/conversations`、`POST /conversations/[id]/messages`。B-008：WhatsApp 未接时只显示网站聊天。
- **验收标准**：新消息通过 `aria-live=polite` 播报；切换会话时草稿不串。
- **涉及路径 / 工位**：`app/live-chat/**` / agy2
- **依赖**：B-008

#### UI-DK-28 经营助手、常驻 AI 抽屉与整批改站补丁
- **优先级 / 波次**：P2 · 第三波
- **建议任务 ID**：`ADM-COPILOT-DRAWER`
- **Figma**：D22、D50、D37；3 帧；11:1724、60:5324、46:4820
- **现状**：没有 D22/D50；编辑器 `ai-panel.tsx` 只能一句话改单页。
- **需求明细**：D22 `/assistant` 对话页；D50 全局抽屉，涉及写操作时先出权限确认卡（引用 H6 授权），工单聊天入口；D37 跨页补丁 diff（逐页接受 / 拒绝）。
- **接口与数据**：**需 agy1 提供** `POST /api/merchant/assistant/messages`（流式）。B-005：没有密钥时抽屉显示“助手未开通”。
- **验收标准**：没有授权的写操作只出确认卡、不执行；抽屉焦点被限制在抽屉内，按 Esc 关闭后焦点回到原位。
- **涉及路径 / 工位**：`app/assistant/**`、`components/copilot-drawer.tsx`、`app/editor/ai-panel.tsx` / agy2
- **依赖**：UI-DK-15、B-005

### 汇总表

| WP-ID | 标题 | 优先级 | 波次 | Figma 帧数 | 依赖 | 阻塞 |
|---|---|---|---|---|---|---|
| UI-DK-00 | 通用路由加载 / 出错边界 | P1 | 一 | 20 | — | — |
| UI-DK-01 | 首页真实计数 | P1 | 一 | 3 | UI-DK-00 | — |
| UI-DK-02 | 询盘回复工作台收尾 | P0 | 一 | 14 | #1216 | B-008 |
| UI-DK-03 | 客户列表 / 详情 / 隐私 | P1 | 二 | 10 | #1216 | — |
| UI-DK-04a | 报价编辑器 PDF / 版本 | P0 | 一 | 17 | UI-DK-02 | — |
| UI-DK-04b | 收款单详情四态 | P0 | 一 | 26 | UI-DK-04a、UI-DK-06 | B-007 |
| UI-DK-05 | 对账核销与退款 | P1 | 二 | 12 | UI-DK-04b、#1216 | B-007 |
| UI-DK-06 | PSP 凭据与沙箱切正式 | P1 | 二 | 4 | #1216 | B-007、B-011 |
| UI-DK-07 | 站点页面 / 主题 / 维护台 | P1 | 二 | 13 | UI-DK-00 | — |
| UI-DK-08 | 域名工作台接 C8 | P0 | 一 | 42 | #1205 | B-006、B-011 |
| UI-DK-09 | 发布台质检闸门与确认式回滚 | P0 | 一 | 26 | #1217、#1216、#1211 | — |
| UI-DK-10 | 模板中心与完整站套件 | P1 | 二 | 46 | UI-DK-07 | — |
| UI-DK-11a | 产品详情动作四态 | P1 | 一 | 15 | — | — |
| UI-DK-11b | 产品批量与上架门禁 | P2 | 三 | 2 | UI-DK-11a | — |
| UI-DK-12 | 进件解析与证据处理 | P1 | 二 | 8 | — | B-005 |
| UI-DK-13 | 素材上传 / 修图合成 | P1/P2 | 二/三 | 2 | — | B-005、B-007 |
| UI-DK-14 | 营销账号 / 计划 / 帖子 / 制作 | P2 | 三 | 13 | UI-DK-15 | B-007 |
| UI-DK-15 | 自动化授权与审批中心 | P1 | 二 | 12 | #1216 | — |
| UI-DK-16 | 数据分析与周报 | P1 | 二 | 16 | — | B-007 |
| UI-DK-17 | 钱包与账单发票 | P1 | 二 | 9 | UI-DK-00 | B-007 |
| UI-DK-18 | 成员 / KYB / 审计导出 | P1 | 二 | 16 | #1216 | B-011 |
| UI-DK-19 | 公司资料 / 通知 / 品牌保存 | P1 | 二 | 11 | #1233 | — |
| UI-DK-20 | 设备与通行密钥 | P1 | 二 | 1 | ADM-FACTS-COPY-2FA-UI | — |
| UI-DK-21 | 帮助中心 | P2 | 三 | 1 | — | — |
| UI-DK-22a | 建站向导汇总与预估 | P1 | 一 | 8 | UI-DK-17 | B-005 |
| UI-DK-22b | 导入来源异常态 | P2 | 三 | 9 | UI-DK-12 | B-005、B-007、B-009 |
| UI-DK-23a | 模型路由与预算 | P1 | 二 | 113 | — | B-005 |
| UI-DK-23b | AI 处理同意书 | P1 | 二 | 18 | #1206、#1216 | B-010 |
| UI-DK-24 | 翻译矩阵与过期同步 | P2 | 三 | 24 | UI-DK-07 | B-005 |
| UI-DK-25 | 商机看板与跟进任务 | P2 | 三 | 15 | UI-DK-03 | — |
| UI-DK-26 | 询盘隔离与分配规则 | P1 | 二 | 10 | UI-DK-02 | — |
| UI-DK-27 | 实时客服收件箱 | P2 | 三 | 4 | — | B-008 |
| UI-DK-28 | 经营助手与整批补丁 | P2 | 三 | 3 | UI-DK-15 | B-005 |
