> 本文件是《[前端 UI 上线全量需求报告](README.md)》的第 5 分段。通用完成定义、波次排期、去重裁定见 README；与 README 冲突时以 README 为准。

> **2026-12-15 进度同步（`main @ 4c6566eb`，避免重复核查）**：本分段 **`UI-CT-02a`**（#1249 `bebc351e`）、**`UI-CT-01`**（#1257 `980c3bbd`，余 summary API）、编辑器预览多语（#1232 `2a674600`）、编辑器 CSP/未保存离开守卫（#1239/#1260）及 `apps/renderer` 全套响应式/RTL/视觉基线同步（#1238 `2e275785`）已合入 `main`，无需重复核查。

## 报价收款 · 买家站模板与编辑器 · SEO · 商户内容工作台（Figma 页：06 / 08 / 09 / 10 / 11 / 13 / 15 / 商户内容工作台；帧：已实现 552 / 部分 835 / 未实现 218，共 1605 帧，按 main @ 3c8fc54 复核后）

> 审计基线是 546 / 835 / 224。上调的分组：BX factory/resources/faq 共 6 帧，部分 → 已实现（#1200 已在发布时生成这些页）；CT newsku/lang 共 6 帧，未实现 → 部分（#1213 已接商品新建、基本信息和 `copy/en`）。
> 注意：`coverage_rows.tsv` 解析时漏掉了帧名里带 `\|` 的行（页 15 的 BM/T01–T10、页 10 的 BD/BL，约 520 帧），本分段直接按 `docs/engineering/figma-coverage-2026-12-14.md` 原表补齐。

### 复核结论
- **#1200 只接通了一半**：`apps/admin/src/server/merchant-site-compile.ts#L136-L190` 的 `buildMerchantBuyerPagesInput` 现在会生成 `/products`、`/factory`、`/oem-odm`、`/downloads`、`/privacy-center`，但数据是空的或写死的英文：`categories: []`、`certifications: []`、`downloads/faqs: []`，QC 三步和 OEM 四步是硬编码英文，zh-CN/zh-TW 页面也照样输出这些英文。**`quotes` 根本没有传**，所以 `/quote/{token}`、checkout、verify-account、payment 四个路由在真实发布里仍然不会生成（`apps/renderer/src/buyer-site-pages.ts#L245-L305`）。
- **买家表单提交到不存在的接口（上线阻断）**：`apps/storefront-worker/src/api.ts#L750-L800` 只有 `/_api/inquiry|report|pageview|chat|quote/*|invoice-verify/*` 这几个路由。renderer 生成的表单里：DSAR 提交到 `/_api/dsar`（`merchant-site-compile.ts` 的 `dsarFormAction`）、订阅提交到 `/_api/subscribe`（`round2-blocks-render.ts#L374`）、水单上传到 `/_api/payments/wire-slip`（`buyer-site-pages.ts#L268`），这三个都会返回 404。页脚的 “Report this site” 写成 `<a href="/_api/report">`（`compiler.ts#L1772`），点下去是 GET，接口只收 POST，会返回 405。页脚的 “Legal / Privacy Policy / Report this site” 三项在中文页面上也还是英文。
- **报价买家链路没有打通**：#1213 让商户可以发报价、建收款请求（`apps/admin/src/app/api/merchant/quotes/[quoteId]/send`、`api/payment-requests`），但发送结果里不返回买家链接。Worker 的 `/_api/quote/:code` 读的是内存里的 `runtime.tradePayments`，不是 PG（数据库侧 `0610_e1_quote.sql` 已有买家令牌哈希的 RLS）。renderer 只有 4 个模板：报价、结账、核验、结果，其中结果只有 `paid|pending_verification|expired_or_failed` 三种。BX `/ac_` 一共 54 个状态 × D1280/M390 = 108 帧，其中约 40 个状态没有模板。
- **交易单据**：`packages/transactional-docs/src/proforma.ts#L37` 的 `LABELS_BY_LOCALE` 只有 `en|zh-CN`，收据和退款单都没有 A4 版本，Figma 上 24 张 BX PDF 里只有 4 张能对上。
- **商户侧收款**：`apps/admin/src/components/desktop/sales-quotes.tsx#L27` 已经有 `reconciliation`、`disputes` 两个标签页，但只有列表和 KPI；争议举证 `app/quotes/dispute-evidence.tsx` 只能看不能改。D26 收款单详情（25 帧）、水单核销、退款和争议都还没有界面。领域方法其实已经在 `packages/trade-payments/src/types.ts#L135-L156`（`reconcileBankTransferByFinance`、`refundMilestonePayment`、`getDisputes`），只是没有 HTTP 接口。
- **CT 内容工作台**：`products-content-states.tsx`（6 种状态）和 `inquiries-notification-recovery.tsx`（F04，8 种状态）目前只被锁定测试 `apps/admin/tests/adm-content-f04-states.test.ts` 引用，页面里没有挂载。后台也没有 `/content` 路由和导航入口。素材上传 `catalog-assets.tsx` 不调任何接口，后端也没有上传 API。
- **SEO** 仍然全部是本地状态：`apps/admin/src/app/seo/seo-workbench.tsx`（1258 行）里没有一次 `fetch`。不过可以落库的地方已经有了：页面 schema 里有 `title/description/noindex`（`packages/sitespec/src/page.ts#L73-L77`），站点 schema 里有 `settings.seo.titleTemplate/defaultDescription`（`site.ts#L43`），`site-engine` 的 `types.ts#L105` 有 `redirectMap`。
- **编辑器**（页 11）在基线之后只合入了 #1211 发布版本守卫，帧状态没有变化。还缺：区块搜索；表单字段设计器（`inquiry-form-fields` 只有 GET）；离线保值；“只撤 AI / 只撤手改”分离。

### 工作包

#### UI-PAY-01 买家报价段：报价/接受/修订/失效/PI 状态模板
- **优先级 / 波次**：P1 · 第二波；**建议任务 ID**：`QUOTE-PAY-AC-QUOTE-STATES`（审计报告里建议的 `QUOTE-PAY-AC-FLOW` 还没登记，建议拆成 PAY-01～05 分别登记）
- **Figma**：BX `/ac_` 的 quote、accept、revision、revisionok、revised、expiredq、revoked、contactsafe、links、qpdf、qpdfcn、sample、pi、pipdf，共 14 态 × D/M = 28 帧；P01（1 帧）。旧链路 BX `/quote` 中的同名态约 28 帧复用同一套模板。代表节点：237:121693、237:121787、237:121849、237:122015、237:122055、237:124217
- **现状**：`renderBuyerQuotePiPage`（`apps/renderer/src/buyer-pages-templates.ts#L1798`）只有一种静态版式，修订只是一个跳到 `/inquiry` 的链接，没有接受、过期、作废、样品单、打印版。
- **需求明细**：
  1. 把 `BuyerQuotePiPageInput` 改成按状态区分的输入（`state: 'open'|'accept_confirm'|'revision_form'|'revision_recorded'|'superseded'|'expired'|'revoked'`），每种状态各出一份文案和主操作。
  2. 接受确认用原生 `<dialog>`，写清版本号、金额和条款摘要，确认后进入 PI。
  3. 修订表单：数量/交期/备注三类字段，提交后显示回执号。
  4. `revised` 显示“已被 vN 取代”并给出指向最新版的链接（E1-07）。`expiredq` 和 `revoked` 用中性页面，不泄露金额，只给“安全联系供应商”入口（contactsafe）。
  5. `sample` 样品单是简化版式（E1-02）。`qpdf/qpdfcn/pipdf` 是打印预览页：`@media print`，A4 宽度，带平台核验二维码占位。
  6. 三语齐全（en/zh-CN/zh-TW），桌面 1280 和手机 390 都要做，全部 `noindex`，不能有第三方脚本，必须通过 `auditBuyerTemplateHtml`。
- **接口与数据**：需要 agy1/swarm 提供：① Worker 新增动态 HTML 路由 `GET /q/:token`（服务端调用 renderer 渲染，数据按 PG 买家令牌读取，替换掉内存版 `viewQuoteByBuyerToken`）；② `POST /_api/quote/:token/accept`、`POST /_api/quote/:token/revision`；③ 商户发送报价后要返回买家链接。没有这些接口时，先在 renderer 侧用固定 fixture 交付全部状态模板和单元测试，不接入发布。
- **验收标准**：锁定测试对每个 `state` 断言 H1 文案、主按钮和 `meta robots=noindex`；`expired/revoked` 页的 HTML 里不能出现金额和 SKU；三语快照；Playwright 在 390/1280 两档跑 axe 零违规，`<dialog>` 关闭后焦点回到触发按钮。
- **涉及路径 / 工位**：`apps/renderer/src/buyer-pages-templates.ts`、`buyer-site-pages.ts`、新增 `apps/renderer/tests/quote-ac-states.test.ts`（agy2）。改 renderer 必须跑 `pnpm --filter @platform/launch-readiness test`，视觉基线零漂移；**依赖**：agy1 的买家报价读取/接受接口；不能和 agy1 的开放 PR #1159/#1172/#1181/#1193/#1202/#1207–#1209 撞车，开工前先 `gh pr diff` 看一下有没有动 `buyer-pages-templates.ts`。
#### UI-PAY-02 买家付款段：托管跳付、收款核验、水单上传、外部白名单链接
- **优先级 / 波次**：P1 · 第二波；**建议任务 ID**：`QUOTE-PAY-AC-CHECKOUT-STATES`
- **Figma**：ac_ 的 pay、air、paypal、verify、mismatch、flagged、wire、prooffail、proof、pending、external、externalreturn、blocked，共 13 态 × 2 = 26 帧；P02、P03、P05、P06（4 帧）；p6extern、p6return、p6pend、p6block（8 帧）；合计 38 帧。代表节点：237:124379、237:124465、237:124577、237:124647、237:124735、237:125198
- **现状**：`renderMilestoneCheckoutPage#L1868` 有三种付款方式和一个 multipart 表单；`renderAntiFraudBankVerifyPage#L1932` 只有一种静态状态。没有离站确认、核验不一致、水单预览/失败、外部链接白名单这几块。
- **需求明细**：
  1. 选 Airwallex/PayPal 时先弹离站确认，写明会跳到哪个域名，并提示“卡号只在支付机构页面输入”（E3-02）。
  2. 核验页三种状态：一致 / 不一致（“停止转账”加举报）/ 已记录差异。
  3. 水单上传：手机端 `accept="image/*,application/pdf" capture="environment"`（P05）；上传前预览、校验大小和类型、失败重试，提交后进入 `pending`。
  4. 外部付款链接：只放行商户已登记白名单里的域名，不在白名单内显示 `blocked`；从支付机构返回时显示 `externalreturn`。
  5. 三语，1280/390 两档；脚本只能用同源 `assets/buyer.*.js`。
- **接口与数据**：需要 agy1/swarm：`POST /_api/payments/wire-slip`（现在是 404，需要存储，受 B-006 阻塞）、`GET /_api/pay/:token/hosted-url`（受 B-007 支付沙箱阻塞）、`GET /_api/invoice-verify/:qr`（已有，但读的是内存）。没有凭据时：跳付按钮显示“支付通道未连接”，只开放银行转账核验和水单的前端校验。
- **验收标准**：断言没有白名单时 `blocked` 页不输出任何外链 `href`；文件超过上限时停在 `prooffail` 并保留已填的附言；axe 零违规；离站确认 `<dialog>` 必须有 `aria-labelledby`。
- **涉及路径 / 工位**：同 PAY-01（agy2）；视觉基线零漂移；**依赖**：UI-PAY-01；B-006、B-007。
#### UI-PAY-03 买家结果与链接失效段
- **优先级 / 波次**：P1 · 第二波；**建议任务 ID**：`QUOTE-PAY-AC-OUTCOME-STATES`
- **Figma**：ac_ 的 processing、failed、paid、receipt、expiredpay、disabled、used，共 7 态 × 2 = 14 帧，加 P04 1 帧。代表节点：237:125238、237:125302、237:125350、237:125420、237:125482、237:125562
- **现状**：`renderPaymentOutcomeReceiptPage#L1980` 只有 3 种结果。
- **需求明细**：把 `outcome` 扩成 `processing|failed|paid|receipt|link_expired|link_disabled|link_used` 七种；`processing` 用 `aria-live` 轮询提示，不自动跳转；收据页带下载 PDF 的链接；三种失效态统一引导“联系销售重新发链接”，不显示金额。三语，两档断点。
- **接口与数据**：`GET /_api/pay/:token/status`（agy1，对应 E3-06 的状态枚举）。没有接口时由编译期 fixture 驱动。
- **验收标准**：七种状态的快照；`link_used` 页不能出现付款按钮；轮询节点必须带 `role=status`。
- **涉及路径 / 工位**：renderer（agy2）；视觉基线零漂移；**依赖**：UI-PAY-02。
#### UI-PAY-04 买家售后段：退款、争议、尾款、生产/发货/完成
- **优先级 / 波次**：P1 · 第二波；**建议任务 ID**：`QUOTE-PAY-AC-AFTER-STATES`
- **Figma**：ac_ 的 after、refund、fullrefund、refundpdf、dispute、tracking、balance、shipped、complete、balpay、balpending、balpaid，共 12 态 × 2 = 24 帧，加 p6refund 2 帧，合计 26 帧。代表节点：237:125666、237:128085、237:128187、237:128235、254:60510、237:128409
- **现状**：模板里没有任何售后状态；`fulfillmentSteps` 只是一条进度条。
- **需求明细**：
  1. 新增订单进度页 `/q/:token/order`：里程碑时间线（定金 → 生产 → 尾款 → 发货 → 完成），发货状态显示运单号（E3-10）。
  2. 部分退款和全额退款显示金额、原路退回说明和退款确认单链接（E4-03）。
  3. 争议中：中性说明，不给买家显示商户的证据清单。
  4. 尾款的待付、确认中、已收三种状态复用 PAY-02 和 PAY-03 的组件。
- **接口与数据**：`GET /_api/q/:token/order`（agy1，读取 `payment_plan`/`payment_request`/`refund`/`dispute`）。退款和争议的数据要等 B-007 支付沙箱回调。
- **验收标准**：每种状态一个快照；退款金额必须用 `formatMinorUnitsMajor` 格式化；争议页不能出现商户内部备注字段。
- **涉及路径 / 工位**：renderer（agy2）；视觉基线零漂移；**依赖**：UI-PAY-03；B-007。
#### UI-PAY-05 付款上下文产品资料与规格书下载（ac_dl*、specpdf）
- **优先级 / 波次**：P2 · 第二波；**建议任务 ID**：`BUYER-SPEC-PDF-DL`
- **Figma**：ac_ 的 dl、dlform、dlerror、dlsent、dlspec、dllang、dlcn、dltw，共 8 态 × 2 = 16 帧，加 BX specpdf 2 帧，合计 18 帧。代表节点：237:128457、237:128527、237:128707、237:128865、237:120653
- **现状**：产品页和询价三步（`buyer-inquiry-flow.ts`）已经覆盖 dl、dlform、dlerror、dlsent、dlcn、dltw；缺规格书页（dlspec/specpdf）和带型号的语言切换（dllang）。
- **需求明细**：新增 `/products/:slug/spec` 打印页（A4，只写已确认事实，和 B4-12 一致），产品页加“下载规格书”入口；dllang 切换语言后仍停留在同一型号（参考已有的 `C5-BUYER-LOCALE-RETURN`）。
- **接口与数据**：无新接口，数据来自编译期的已确认产品事实。
- **验收标准**：规格书页不能输出未确认事实（用锁定 fixture 里的未确认字段反向断言）；三语。
- **涉及路径 / 工位**：renderer（agy2）；视觉基线零漂移；**依赖**：无。
#### UI-PAY-06 交易单据 PDF：收据、退款单与繁体版
- **优先级 / 波次**：P1 · 第二波；**建议任务 ID**：`TXDOC-RECEIPT-REFUND-ZHTW`
- **Figma**：BX PDF，quote/invoice/receipt/refund × en/zh-CN/zh-TW，分 ac_ 和旧链路两套，共 24 帧（595×842）。代表节点：237:130610、237:130742、237:131603、237:132574、237:132640、237:132684
- **现状**：`renderProformaInvoiceDocument`（`packages/transactional-docs/src/proforma.ts#L161`）只有 en/zh-CN；`types.ts#L18` 的 `locale` 类型是 `'en'|'zh-CN'`。
- **需求明细**：
  1. 新增 `renderPaymentReceiptDocument` 和 `renderRefundConfirmationDocument`（新函数，不改已冻结的签名）。
  2. `proforma` 增加 zh-TW 标签：新增函数或可选重载，不收窄现有类型。
  3. 页面上要有：编号连续（`RC-`/`RF-` 前缀）、商户法定名称、平台核验二维码 URL（`buildInvoiceVerificationUrl`），税费只按贸易术语提示（E1-11）。
- **接口与数据**：纯渲染，无外部阻塞；PDF 二进制化沿用现有方案（打印 HTML）。
- **验收标准**：3 语 × 4 种单据的快照；金额用千分位；HTML 转义注入测试（复用 `sanitize.ts`）。
- **涉及路径 / 工位**：`packages/transactional-docs/src/**`、`tests/`（agy2 或 swarm，需协调，包不在 agy2 默认边界内）；**依赖**：无；UI-PAY-03/04 的下载链接会用到它。
#### UI-PAY-07 商户 D26 收款单详情与 24 个操作态
- **优先级 / 波次**：P1 · 第二波；**建议任务 ID**：`ADM-PAYMENT-REQUEST-DETAIL`
- **Figma**：（页 01，和分段 1 交叉）D26 1 帧（26:2181）+ D26 payment-copy/share/remind/edit/offline/cancel，每项四种状态共 24 帧（165:73850 起），RD26 收款通道受限 1 帧（237:72644）。
- **现状**：`sales-quotes.tsx` 只有收款列表和“生成收款请求”；`api/payment-requests/[requestId]/status` 只读。
- **需求明细**：新增路由 `/quotes/payments/[requestId]`，包含金额、里程碑、链接属性（E3-03）、状态时间线、事件日志；复制/分享/提醒/编辑/标记线下收款/取消六个操作，每个都做确认 → 进行中 → 成功回执 → 失败可重试四种状态；没有支付通道时显示 RD26；无权限时操作按钮禁用并说明原因。中英两语，1440/390 两档。
- **接口与数据**：需要 agy1：`GET /api/payment-requests/:id`、`POST .../remind|cancel|mark-offline`、`PATCH .../`。提醒发信受 B-008 阻塞，没有凭据时提醒按钮显示“发信通道未连接”。
- **验收标准**：财务角色以外的人看不到“标记线下收款”；取消要二次确认；回执里有请求编号；axe 零违规。
- **涉及路径 / 工位**：`apps/admin/src/app/quotes/payments/[requestId]/**`、`components/desktop/payment-request-detail.tsx`（agy2）；API 归 agy1；**依赖**：#1216（OX01 高敏二次验证用于取消和编辑）。
#### UI-PAY-08 商户水单核销、退款与争议举证操作
- **优先级 / 波次**：P1 · 第二波；**建议任务 ID**：`ADM-RECONCILE-REFUND-DISPUTE`
- **Figma**：页 01 的 D40/D51/RD13–15（帧计入分段 1）；本页对应 BX 售后态的商户侧镜像。
- **现状**：`sales-quotes.tsx` 的 `reconciliation`、`disputes` 标签页只有列表；`dispute-evidence.tsx` 只读（`ADM-QUOTE-DISPUTE-EVIDENCE` 已登记）。
- **需求明细**：
  1. 水单核销抽屉：预览水单，按金额和附言匹配，填核销备注，财务角色才能操作（E3-09）。
  2. 退款：选全额或部分，走 OX01 二次验证，显示原路退回说明，提交后有回执和退款单 PDF 链接。
  3. 争议：证据清单逐项上传或标记就绪，显示截止倒计时，提交回执（E4-04）。
- **接口与数据**：需要 agy1 把 `reconcileBankTransferByFinance`、`refundMilestonePayment`、`getDisputes` 包装成 `/api/payment-requests/:id/reconcile|refund`、`/api/merchant/disputes/:id/evidence`。退款要经支付适配器，受 B-007 阻塞，没有凭据时只开放线下核销。
- **验收标准**：退款缺二次验证时返回 `step_up_required` 并弹出 OX01；部分退款金额超过可退余额时在前端拦截；三种回执都要有。
- **涉及路径 / 工位**：`components/desktop/sales-quotes.tsx` 拆出 `quotes-reconcile-drawer.tsx`、`quotes-refund-dialog.tsx`（agy2）；**依赖**：UI-PAY-07、#1216、UI-PAY-06。
#### UI-BY-01 询盘车分态：多品、数量复核、删除撤销、同品确认（含 src_ 来源链路）
- **优先级 / 波次**：P1 · 第一波；**建议任务 ID**：`BUYER-BASKET-STATES`
- **Figma**：BX basket/two/quantity/qty，共 10 帧；src_ 共 50 帧（含 removea/removedonea/removeb/removedoneb、contact/contactok、review2/sent2）；B04 basket confirmation、B05 各 1 帧；合计约 62 帧。代表节点：237:79190、237:82143、254:59313、254:59375、254:59533、1184:151169
- **现状**：`renderInquiryBasketPage#L1316` 能改数量；Worker 的 `/_api/inquiry` 已经接 PG（#1212）。缺数量复核与回执、删除后撤销、同品去重确认、“两件已选”复核。
- **需求明细**：客户端状态机为 `edit → review → saving → sent | savefailed`；删除一项后显示 5 秒“撤销”，用 `aria-live` 播报；同一 SKU 再加入时弹确认（合并数量或保留两行）；`two` 复核页按行列出 SKU 和数量；src_ 链路把来源页的型号带进询盘（参照 BD 缺口）。三语，390/1280。
- **接口与数据**：已有 `/_api/inquiry`（含 Turnstile #1199）。买家询盘提交逻辑归 agy1，本 WP 只改展示和客户端状态，不改提交载荷结构。
- **验收标准**：删除撤销以后 DOM 恢复原行；同品确认之后载荷里只有一行；axe 零违规；键盘可以完成全流程。
- **涉及路径 / 工位**：`apps/renderer/src/buyer-pages-templates.ts`、`buyer-inquiry-flow.ts`（agy2）；视觉基线零漂移；**依赖**：先核对 agy1 的 #1202/#1207–#1209 有没有改询盘车。
#### UI-BY-02 附件上传、拒收与安全扫描态
- **优先级 / 波次**：P2 · 第二波；**建议任务 ID**：`BUYER-ATTACH-SCAN-STATES`
- **Figma**：BX attach 2、reject 6（rejectfile/rejecttype/rejectsize）、scan 2、infected 2，合计 12 帧（src_ 同名态共用）。代表节点：237:79356、237:79420、237:79476、237:79524
- **现状**：只有一个 scanning 徽标（`buyer-pages-templates.ts#L66`）；Worker 明确拒收附件（`api.ts#L116`）。
- **需求明细**：在客户端先校验文件类型白名单（PDF/DWG/STEP/图片）和大小上限，拒收时显示具体原因；上传过程显示进度和“检查中”；被拦截时说明“文件未添加”，不回显文件内容。
- **接口与数据**：需要 swarm 提供 `POST /_api/inquiry/attachment`（存储受 B-006 阻塞，扫描服务另定）。没有凭据时，附件区域只显示“请在回复邮件中发送图纸”，同时保留客户端拒收校验。
- **验收标准**：超过大小限制的文件不发请求（拦截 fetch 断言）；`infected` 态没有下载链接。
- **涉及路径 / 工位**：renderer（agy2）；视觉基线零漂移；**依赖**：UI-BY-01；B-006。
#### UI-BY-03a Cookie 偏好面板与隐私中心状态
- **优先级 / 波次**：P1 · 第一波；**建议任务 ID**：`BUYER-COOKIE-PREF-PANEL`
- **Figma**：BX privacy 2、cook 8（cookie/cookieonpref/cookon/cookoff），BL/T04 privacy 20（页 10），合计 30 帧。代表节点：237:80126、237:80206、254:57951、524:198302
- **现状**：横幅只有接受/拒绝（`compiler.ts#L1646`）；隐私中心 #1200 已生成，但 `subProcessors: []`。
- **需求明细**：在横幅上加“管理选项”，打开原生 `<dialog>` 面板（必要项锁定，统计项可开关）；保存后显示状态页“已开启/已关闭可选追踪”；页脚常驻“Cookie 设置”入口；页脚的 Legal/Privacy/Report 三项按三语本地化（目前只有条款一项本地化了，见 `compiler.ts#L1734`）。
- **接口与数据**：纯客户端，只用一方 cookie。`subProcessors` 要由 agy1 从合规配置注入（B-010 法律模板阻塞，没有模板时显示“清单待商户确认”）。
- **验收标准**：选择拒绝后不发 `/_api/pageview`；面板 Esc 能关闭且焦点回到触发处；zh-TW 页脚没有英文。
- **涉及路径 / 工位**：`apps/renderer/src/compiler.ts`（agy2）；视觉基线零漂移（页脚改动会影响所有基线，需要按规程更新基线并在 PR 里说明）；**依赖**：无。
#### UI-BY-03b DSAR 分类型表单、回执与 Imprint/站点政策页
- **优先级 / 波次**：P0 · 第一波；**建议任务 ID**：`BUYER-DSAR-IMPRINT`
- **Figma**：BX dsar 10（dsaraccess/dsarcorrect/dsarerase/dsarok）、legal 2、BL imprint 10、B11 1，合计 23 帧。代表节点：237:80366、237:80422、237:121377、524:198406
- **现状**：DSAR 表单提交到 `/_api/dsar`，返回 404；没有 Imprint；没有站点政策汇总页。
- **需求明细**：按访问/更正/删除三类分别给表单字段；提交后显示回执页（回执号、法定处理时限）；新增 `/legal` 汇总页（隐私、条款、Cookie、Imprint）和 `/imprint` 法定信息页（法定名称、地址、注册号，数据来自企业档案）。三语。
- **接口与数据**：需要 swarm/agy1 先提供 `POST /_api/dsar`（写入合规队列、反垃圾、Turnstile）。接口未就绪之前，renderer 不能再输出指向 404 的表单：改为显示 `mailto:` 联系方式，只保留说明。
- **验收标准**：编译产物里不能有 `action="/_api/dsar"`，除非 Worker 路由表里有这个路由（加一条跨包断言测试）；Imprint 缺字段时整页不生成，而不是输出空字段。
- **涉及路径 / 工位**：renderer + `merchant-site-compile.ts` 的数据装配（后者归 agy1）；**依赖**：B-010（法律模板）。
#### UI-BY-04 举报表单与回执、修复页脚 405 链接
- **优先级 / 波次**：P0 · 第一波；**建议任务 ID**：`BUYER-REPORT-FORM-RECEIPT`
- **Figma**：BX report 4（含 reportok），T02 report demo 3（页 10）+ BM/T02 report-demo 3（页 15），合计 10 帧。代表节点：237:81993、237:82041、2234:644、2258:4279
- **现状**：页脚 `<a href="/_api/report">` 点下去返回 405；Worker 的 `POST /_api/report` 已经接 PG（#1212）。
- **需求明细**：新增 `/report` 页面（举报类型、说明、可选邮箱、Turnstile），提交后显示回执号；页脚链接改成指向 `/report`（本地化路由）；三语；手机端交互按 `FRZ09-UI-MOBILE-REPORT`（已登记）。
- **接口与数据**：已有 `/_api/report`，无新接口。
- **验收标准**：编译产物里任何 `<a href>` 都不能指向 `/_api/*`（全站扫描断言）；提交成功后 `role=status` 能读到回执号。
- **涉及路径 / 工位**：`compiler.ts`、`buyer-site-pages.ts`（agy2）；视觉基线零漂移（页脚改动需要更新基线）；**依赖**：无。
#### UI-BY-05 供应商信息、工厂、认证、OEM 提交与资料页接真实数据
- **优先级 / 波次**：P1 · 第一波；**建议任务 ID**：`BUYER-PAGES-REAL-DATA`
- **Figma**：BX storeinfo/factory/certificate/resources/faq 共 10 帧，oem 6 帧（oemreview/oemsent）；B06–B09 共 4 帧；合计 20 帧。代表节点：237:120217、237:120369、237:120425、55:264、55:330
- **现状**：#1200 已经生成页面，但分类、认证、下载、FAQ 都是空的，QC/OEM 步骤是硬编码英文；OEM 表单提交后没有复核页和回执页；没有供应商信息页。
- **需求明细**：数据为空时整页不生成，也不进 sitemap，不再输出空壳；QC/OEM 文案走三语字典，或者来自商户的已确认事实；OEM 表单补上复核和回执两种状态（复用询盘三步）；新增 `/supplier` 供应商信息页（法定名称、成立年份、工厂地址，只用已确认事实）。
- **接口与数据**：需要 agy1 在 `buildMerchantBuyerPagesInput` 里接入 B2 已确认事实、B4 分类树、B5 认证文件和下载文件。种子资料受 B-009 阻塞。
- **验收标准**：数据为空时对应路由不在 `files` 和 sitemap 里；zh-CN 页面没有英文 QC 段落；OEM 回执页能显示回执号。
- **涉及路径 / 工位**：renderer（agy2）+ `apps/admin/src/server/merchant-site-compile.ts`（agy1）；**依赖**：B-009。
#### UI-BY-06 外联通道：WhatsApp 离站确认、订阅双重确认、人工会话
- **优先级 / 波次**：P2 · 第三波；**建议任务 ID**：`BUYER-OUTBOUND-CONFIRM`
- **Figma**：BX whatsapp 2、sub 6（subpending/subok）、human 2，合计 10 帧。代表节点：237:120849、237:120897、237:121185、237:80014
- **现状**：WhatsApp 直接跳 wa.me（`extended-blocks.ts#L373`）；订阅提交到 `/_api/subscribe`，返回 404；人工客服只有一句转接提示。
- **需求明细**：WhatsApp 先弹离站确认 `<dialog>`；订阅提交后显示“请查收确认邮件”，用户点链接后进入成功页；买家侧显示人工会话状态（排队中 / 已接入 / 离线转留言）。
- **接口与数据**：需要 swarm 提供 `POST /_api/subscribe` 和确认链接（发信受 B-008 阻塞）；人工会话通道也受 B-008 阻塞。没有凭据时隐藏订阅区块，不输出指向 404 的表单。
- **验收标准**：同 BY-03b，表单 action 必须在 Worker 路由表里能找到。
- **涉及路径 / 工位**：renderer（agy2）；视觉基线零漂移；**依赖**：B-008。
#### UI-BY-07a T01 灯饰 8 页内置模板（含三语手机）
- **优先级 / 波次**：P1 · 第二波；**建议任务 ID**：`TPL-T01-LIGHTING-8P`
- **Figma**：页 10 T01 15 帧，页 08 T01 2 帧 + MOBILE T01 3 帧，页 15 BM/T01 31 帧（en/zh-CN/zh-TW × 00–07、09–11），合计 51 帧。代表节点：112:255、31:9234、165:75922、312:127607、312:131100
- **现状**：只有灯饰主题（`builtin-themes.ts#L8`），`BUILTIN_SITE_TEMPLATES`（`builtin-site-templates.ts#L1049`）从 T03 开始，没有 T01。
- **需求明细**：按 T03–T10 的结构新增 T01（Home/Collection/Model/About/Customization/Evidence/FAQ/Contact 8 页），只用已有区块拼装；手机 390 三语逐页对照；型号 DL-12 的上下文要带进询盘。
- **接口与数据**：无。
- **验收标准**：沿用 `c1-tpl-t03-t10-themes.test.ts` 的写法新增 T01 锁定测试（8 条路由，三语 H1）；新增 T01 视觉基线并在 PR 中登记，已有基线零漂移。
- **涉及路径 / 工位**：`apps/renderer/src/builtin-site-templates.ts`（agy2）；**依赖**：无。
#### UI-BY-07b T02 小家电 8 页内置模板与条款预览
- **优先级 / 波次**：P1 · 第二波；**建议任务 ID**：`TPL-T02-APPLIANCE-8P`
- **Figma**：页 10 T02 9 帧 + terms preview 1 帧，页 08 T02 2 帧 + MOBILE T02 3 帧，页 15 BM/T02 32 帧 + terms-preview 1 帧，合计 48 帧。代表节点：113:254、2247:16880、165:77943、312:132104、2213:127891
- **现状**：只有家电主题（`builtin-themes.ts#L125`）。
- **需求明细**：同 07a，AF-55 型号上下文；条款预览页做桌面和手机两种（缺文案时按 `FRZ09-UI-DESKTOP-TERMS` 的状态处理）。
- **接口与数据**：无；条款正文受 B-010 阻塞，用缺文案状态兜底。
- **验收标准**：同 07a。
- **涉及路径 / 工位**：同 07a；**依赖**：UI-BY-07a（共用改动面，串行做）。
#### UI-BY-07c 行业属性繁体单位文案（Fact 行）
- **优先级 / 波次**：P2 · 第二波；**建议任务 ID**：`INDUSTRY-FACT-ZHTW-LABELS`
- **Figma**：页 15 Fact 30 帧（光效/幅宽/莫氏硬度/定时等 × 三语）。代表节点：312:127686、312:131179、312:131681
- **现状**：`packages/industry-packs/src/lighting-pack.ts#L72-L80` 只有中英标签。
- **需求明细**：给 10 个行业包的属性补 zh-TW 标签和单位，`compiler.ts#L1769` 按语言取标签。
- **接口与数据**：无。
- **验收标准**：zh-TW 页面的 SpecTable 没有简体字（字表断言）。
- **涉及路径 / 工位**：`packages/industry-packs/src/*`（需和 swarm 协调）+ renderer；**依赖**：无。
#### UI-BY-08 站点目录（Explore）、手机分节导航与型号上下文
- **优先级 / 波次**：P2 · 第二波；**建议任务 ID**：`BUYER-EXPLORE-MODEL-CONTEXT`
- **Figma**：BM/T01–T10 `/08` 共 30 帧，Industry 2 帧，BD/T04 共 60 帧（查找/无结果/出错/复核/重试/回执），合计 92 帧。代表节点：312:127936、165:73513、415:192257
- **现状**：没有 `/explore`；BD 的各个状态在 `round2-blocks-render.ts#L252` 里已经有，但型号没有带进询盘。
- **需求明细**：新增 `/explore` 网站导览页（按页面类型列出全部公开路由，三语）；手机端加分节锚点导航；从产品页或搜索结果进入询盘时，自动带上 `sku` 隐藏字段。
- **接口与数据**：无（`/_api/inquiry` 已能接收 `productSku`，需要 agy1 确认字段名）。
- **验收标准**：Explore 页列出的路由和 sitemap 一致；询盘载荷里有 `sku`。
- **涉及路径 / 工位**：renderer（agy2）；视觉基线零漂移；**依赖**：UI-BY-01。
#### UI-BY-09 SDS 开源 10 页型模板
- **优先级 / 波次**：P2 · 第三波；**建议任务 ID**：`TPL-SDS-PAGE-TYPES`
- **Figma**：页 08 的开源基础页型、首页、SDS 20、落地页/商城/产品/关于/联系/文章/作品集/价格/候补，合计 31 帧。代表节点：28:3、28:559、28:1607、28:2709、28:9237
- **现状**：只有区块，没有页型。
- **需求明细**：把 10 个页型做成桌面和手机两套模板预设，供 AI 建站和编辑器“新建页面”选用；候补名单页复用订阅接口。
- **接口与数据**：无；候补名单依赖 BY-06。
- **验收标准**：每个页型能编译，并通过 `auditBuyerTemplateHtml`。
- **涉及路径 / 工位**：renderer + `apps/admin/src/app/editor/create-home.tsx` 的入口（agy2）；**依赖**：UI-BY-06。
#### UI-BY-10 模板来源审核界面、行业插画与 390 模板目录
- **优先级 / 波次**：P2 · 第三波；**建议任务 ID**：`TPL-SOURCE-REVIEW-GALLERY`
- **Figma**：模板来源 3、Industry 产品插画 10、MOBILE 行业模板目录 1、询价预览回执（不发送）1，合计 15 帧。代表节点：1933:183422、165:96747、165:60290、165:73525
- **现状**：只有 `packages/oss-governance/src/license-policy.ts` 的后端策略；后台主题目录不是 390 的模板目录。
- **需求明细**：ops 侧做模板来源和许可审核列表（可导入 / 不可导入及原因）；10 张插画以 SVG 入库；admin `/site/theme` 在手机端做 390 模板目录；编辑器里加“仅预览、不发送”的询盘回执。
- **接口与数据**：需要 agy1 提供许可策略的只读 API。
- **验收标准**：不可导入的模板没有“使用”按钮；插画带 `alt`。
- **涉及路径 / 工位**：`apps/ops/**`、`apps/admin/src/app/site/theme/**`（agy2）；**依赖**：无。
#### UI-ED-01 区块库搜索与扩展区块注册
- **优先级 / 波次**：P2 · 第二波；**建议任务 ID**：`EDITOR-BLOCK-SEARCH`
- **Figma**：E03 1 帧（116:1031）。
- **现状**：`apps/admin/src/editor/puck-config.ts#L276` 有分类和拖拽，没有搜索，只有 coreRegistry 里的区块。
- **需求明细**：区块库顶部加 `type=search` 输入框，按名称、分类、关键词即时过滤；无结果时显示空态；把 round2/extended 区块注册进编辑器（只登记已有的 sitespec 区块）。
- **接口与数据**：无。
- **验收标准**：输入 “faq” 只剩 FAQ 类区块；键盘上下键可选，回车插入；axe 零违规。
- **涉及路径 / 工位**：`apps/admin/src/editor/puck-config.ts`、`app/editor/editor-client.tsx`（agy2）；**依赖**：无。
#### UI-ED-02a 询价表单字段设计器（必填/选填/隐藏 × 三语）
- **优先级 / 波次**：P1 · 第三波；**建议任务 ID**：`EDITOR-FORM-DESIGNER`（对应 FP C3-12）
- **Figma**：站点交付 formBase 等 11 帧，DSN-AUTO 12 帧，合计 23 帧。代表节点：237:129338、237:129414、2309:3908、2309:3986
- **现状**：`app/editor/form-inventory.tsx` 只是只读清单；`api/merchant/sites/[siteId]/inquiry-form-fields` 只有 GET。
- **需求明细**：字段列表，每个字段可切换必填/选填/隐藏，三语标签可编辑，邮箱字段锁定为必填；右侧显示 390 买家预览；保存时有进行中、成功、校验失败三种状态。
- **接口与数据**：需要 agy1 提供 `PUT /api/merchant/sites/:siteId/inquiry-form-fields`（落在 sitespec `INQUIRY_FIELDS` 的 extraFields，不改冻结签名）。
- **验收标准**：隐藏字段不出现在编译产物的表单里；邮箱不能设为隐藏；三语标签缺失时禁止保存。
- **涉及路径 / 工位**：`apps/admin/src/app/editor/form-inventory*`（agy2）；**依赖**：无。
#### UI-ED-02b 表单设计器边界态（公司字段、写入超时、收件编号提示）
- **优先级 / 波次**：P2 · 第三波；**建议任务 ID**：`EDITOR-FORM-DESIGNER-STATES`
- **Figma**：F03/C3-12 共 63 帧（公司字段隐藏/选填/必填 × 三语 × 超时/回执）。代表节点：312:117757、312:117791、312:117807
- **现状**：没有。
- **需求明细**：变体矩阵为“公司字段 3 种模式 × en/zh-CN/zh-TW × {编辑, 保存中, 超时可重试, 已保存并显示收件编号提示}”；超时后保留本地修改。
- **接口与数据**：同 02a。
- **验收标准**：模拟超时后输入不丢；回执里显示收件编号格式示例。
- **涉及路径 / 工位**：同 02a；**依赖**：UI-ED-02a。
#### UI-ED-03 编辑器离线保值、保留副本与重开在线稿
- **优先级 / 波次**：P2 · 第二波；**建议任务 ID**：`EDITOR-OFFLINE-KEEP-COPY`
- **Figma**：C03 共 18 帧（M2 未保存首屏标题等）。代表节点：1361:4045、1361:4108、1361:4167
- **现状**：`editor/autosave.ts`、`edit-conflict-card.tsx` 已经覆盖保存、冲突和锁。
- **需求明细**：断网时把草稿暂存到 IndexedDB 并显示“离线，已在本机保留”；恢复联网后在三个选项里选：保留本机副本 / 重开在线稿 / 对比；手机简易模式同样处理。
- **接口与数据**：无（复用已有的 saved-versions 和 compare API）。
- **验收标准**：Playwright 用 `context.setOffline(true)` 后编辑，刷新页面内容仍在；恢复联网后不会自动覆盖在线稿。
- **涉及路径 / 工位**：`apps/admin/src/editor/autosave.ts`、`app/editor/*`（agy2）；**依赖**：无。
#### UI-ED-04 AI 批次与手动修改分离撤销
- **优先级 / 波次**：P2 · 第二波；**建议任务 ID**：`EDITOR-AI-UNDO-SPLIT`
- **Figma**：C03 AI 批次 4 帧（2085:131624 起）。
- **现状**：`app/editor/ai-panel.tsx` 的 AI 撤销栈是独立的。
- **需求明细**：历史面板把每次修改标成“AI 批次 / 手改”，并提供“只撤 AI”和“只撤手改”；预览显示被撤回的差异。
- **接口与数据**：无。
- **验收标准**：只撤 AI 之后，手改内容保持不变（单元测试）。
- **涉及路径 / 工位**：`app/editor/ai-panel.tsx`、`editor/ai-edit.ts`（agy2）；**依赖**：无（UI-CT-06 会复用它）。
#### UI-SEO-01 逐页标题与描述持久化（含 CT 搜索摘要守卫）
- **优先级 / 波次**：P1 · 第三波（所有者路线定在第三波；它是 C9-01 R1 的基础项，建议提前）；**建议任务 ID**：`SEO-PAGE-META-PERSIST`（本地版 `ADM-SEO-LOCALIZED-META` 已登记）
- **Figma**：S02 25 帧，CT seo-acme/seo-preview 4 帧，CT seo-guard 2 帧，合计 31 帧。代表节点：139:10465、1279:110316、415:181777、415:182231
- **现状**：`seo-workbench.tsx` 的 `drafts` 是 `useState(DEFAULT_DRAFTS)`，里面是写死的槽位，没有 led/ufo 产品页槽位。
- **需求明细**：页面列表改为从站点页面清单读取（包括产品模板页）；按页 × 语言编辑 title/description，写入页面草稿的 meta；站点级 `titleTemplate` 可编辑；保存回执提示“发布后生效”；摘要里出现未核实的声明（例如认证、数字）时拦截（seo-guard）。中英两语，1440/390。
- **接口与数据**：需要 agy1 提供 `PATCH /api/merchant/pages/:pageId/meta`（写 `title/description/noindex`）和 `PATCH /api/merchant/sites/:siteId/settings/seo`；拦截规则复用事实账本的已确认集合。
- **验收标准**：保存后刷新页面值仍在；超长时有内联错误；未核实的声明不能保存；发布产物的 `<title>` 和保存值一致（端到端）。
- **涉及路径 / 工位**：`apps/admin/src/app/seo/**`（agy2），API 归 agy1；**依赖**：无。
#### UI-SEO-02 301 跳转规则持久化
- **优先级 / 波次**：P1 · 第三波；**建议任务 ID**：`SEO-REDIRECT-PERSIST`（本地版 `ADM-SEO-REDIRECT-CHAINS` 已登记）
- **Figma**：F11 R-01～R-04 共 12 帧，S03 1 帧，合计 13 帧。代表节点：524:212134、524:212225、524:212316、139:10703
- **现状**：编辑、错误、添加三种状态都有，也能防环，但只存在本地。
- **需求明细**：列表从服务端读取；增删改都有保存回执；保存失败时保留输入并可重试；结构化数据规则表仍只读。
- **接口与数据**：需要 agy1/swarm 提供 `GET/PUT /api/merchant/sites/:siteId/redirects`（编译进 `site-engine` 的 `redirectMap`）。
- **验收标准**：成环规则在服务端也被拒绝；发布后 Worker 对旧路径返回 301。
- **涉及路径 / 工位**：同 SEO-01；**依赖**：无。
#### UI-SEO-03 SEO 问题详情、hreflang 与产品结构化数据检查
- **优先级 / 波次**：P2 · 第三波；**建议任务 ID**：`SEO-ISSUES-SCHEMA-CHECK`
- **Figma**：SEO 问题详情 23 帧，S03 产品结构化检查 9 帧，合计 32 帧。代表节点：524:201586、524:201628、524:197076
- **现状**：概览只有 4 条写死的问题入口（`seo-workbench.tsx#L333`）。
- **需求明细**：问题列表，点进去看详情（受影响页面、原因、修复入口跳到编辑器或产品）；hreflang 缺对应语言版本时提示；产品 JSON-LD 逐项核对（价格不公开时不输出 offers，见 C9-02）。
- **接口与数据**：需要 agy1 提供 `GET /api/merchant/sites/:siteId/seo-issues`（根据最近一次发布产物静态分析，不依赖外部服务）。
- **验收标准**：价格不公开的产品，检查项显示“已正确省略”；空态和出错态都要有。
- **涉及路径 / 工位**：`apps/admin/src/app/seo/**`（agy2）；**依赖**：UI-SEO-01。
#### UI-SEO-04 图片替代文字来源定位
- **优先级 / 波次**：P2 · 第三波；**建议任务 ID**：`SEO-ALT-SOURCE-ROWS`
- **Figma**：F11/D 6 帧、F11/M 5 帧、Alt source row 1 帧，合计 12 帧。代表节点：1933:174345、1933:174572、2304:2977
- **现状**：没有界面；读取接口 `api/merchant/assets/[assetId]/alt/[locale]` 已有。
- **需求明细**：按页面列出缺 alt 的图片，每行显示来源（素材库 / 区块内联），点击跳到 CT 素材的裁切与 Alt 编辑；桌面和手机各一套。
- **接口与数据**：需要 agy1 提供“页面 → 图片引用”的列表接口。
- **验收标准**：每行有 `alt` 状态徽标和跳转链接；390 无溢出。
- **涉及路径 / 工位**：`apps/admin/src/app/seo/**`；**依赖**：UI-CT-05b。
#### UI-SEO-05 站长工具验证、概览指标与 AI 可见性（诚实未连接）
- **优先级 / 波次**：P2 · 第三波；**建议任务 ID**：`SEO-WEBMASTER-METRICS`
- **Figma**：站点交付 seoVerify 等 7 帧，S01、MS01、S04 各 1 帧，合计 10 帧。代表节点：237:53249、139:10227、141:1499、139:10941
- **现状**：全是示例状态或“待接入”占位。
- **需求明细**：验证 TXT 记录可以保存并显示“等待验证”；站点地图提交显示队列状态；指标卡片在未连接时统一显示“未连接 · 连接后可见”（参考 #1191 钱包未连接的区分方式）。
- **接口与数据**：Search Console/Bing 凭据受 B-006 阻塞（域名验证依赖 DNS）；C9-08 是 R3。没有凭据时只交付 TXT 保存和未连接状态。
- **验收标准**：没有任何伪造的数字（快照里不能出现示例数值）。
- **涉及路径 / 工位**：同上；**依赖**：B-006。
#### UI-SEO-06 相似文案改写、图片说明确认与主动推送
- **优先级 / 波次**：P2 · 第三波；**建议任务 ID**：`SEO-SIMILAR-COPY-C9`
- **Figma**：F11/C9 共 9 帧（312:200834 起）。
- **现状**：没有。
- **需求明细**：发布前提示和其他站点相似的段落（C9-06），提供 AI 改写两处并预览、恢复原文；图片说明确认；页面更新后主动推送的开关（C9-09）。
- **接口与数据**：改写受 B-005 阻塞；推送受 B-006 阻塞。没有凭据时只交付相似度结果的只读列表（需要 agy1 提供）。
- **验收标准**：恢复以后文案和原文逐字一致。
- **涉及路径 / 工位**：同上；**依赖**：B-005、B-006。
#### UI-CT-01 内容工作台入口、总览与产品目录
- **2026-12-15 进度**：🟡 /content 总览已合入 #1257 (`980c3bbd`)；待 agy1 补 summary API（已在 `main @ 4c6566eb` 验收合入，后续无需重复核查）
- **优先级 / 波次**：P1 · 第二波；**建议任务 ID**：`CT-WORKBENCH-SHELL`
- **Figma**：CT desk 2、cataloglist 2、item 2，合计 6 帧（桌面 1440 + 手机 390）。代表节点：312:192033、312:215127、312:192157
- **现状**：没有 `/content`；产品目录和抽屉在 `components/desktop/catalog-products.tsx`（#1213 已接 PG）。
- **需求明细**：新增 `/content` 总览页，含产品、品牌、素材、草稿四张入口卡和各自的待办计数（未接数据时不显示 0，诚实写“未读取”）；导航里加入口；产品目录复用 `ProductsCatalogWorkbench`。
- **接口与数据**：计数接口需要 agy1 提供 `GET /api/merchant/content/summary`；没有时只显示入口。
- **验收标准**：未连接时不出现数字 0；手机 390 卡片单列排列。
- **涉及路径 / 工位**：`apps/admin/src/app/content/**`、`components/desktop-nav.tsx`（agy2）；**依赖**：无。
#### UI-CT-02a 挂载 products-content-states（来源、包装、过期、不公开、版本对比）
- **2026-12-15 进度**：✅ 已合入 #1249 (`bebc351e`)（已在 `main @ 4c6566eb` 验收合入，后续无需重复核查）
- **优先级 / 波次**：P1 · 第二波；**建议任务 ID**：`CT-PRODUCT-STATES-MOUNT`（组件任务 `ADM-CONTENT-F04-STATES` 已登记）
- **Figma**：CT vsource、pack、packdone、expired、private、hist，共 6 态 × D/M = 12 帧。代表节点：312:192355、312:192439、312:192701、312:193789、312:193873
- **现状**：`ProductsContentStatePanel`（`components/desktop/products-content-states.tsx#L92`）已写好，但没被任何页面引用。
- **需求明细**：在产品抽屉（`catalog-products.tsx#L550` 的 Sheet）里按商品真实状态选择 `kind` 来渲染；把回调接上，例如 `onSaveDraft` 调用 `/api/merchant/products/:id/basic`；文案用 `app/products/messages/content-states-*.json`。
- **接口与数据**：已有 `products/[productId]`、`variants`、`assets`。包装字段和价格有效期需要 agy1 提供 `PATCH .../packaging`、`PATCH .../pricing`；没有接口时，对应按钮显示“未连接”。
- **验收标准**：不能修改 `adm-content-f04-states.test.ts`；新增挂载测试，断言抽屉里出现 `data-kind`；1440/390 无溢出。
- **涉及路径 / 工位**：`components/desktop/catalog-products.tsx`、`app/products/page.tsx`（agy2）；**依赖**：UI-CT-01。
#### UI-CT-02b 按型号核对规格、公开价格有效期与跨品类样例
- **优先级 / 波次**：P1 · 第二波；**建议任务 ID**：`CT-VARIANT-PRICE-VALIDITY`
- **Figma**：CT variant、price、renew 共 6 帧；CT t3/t3draft/af2/af2draft/pl66/pl66draft/w8/w8draft 共 16 帧；合计 22 帧。代表节点：312:192261、312:192607、312:193705、312:203187、312:203271
- **现状**：没有。
- **需求明细**：变体表按型号逐项核对规格，每项有来源徽标；价格设置有效期，到期前提醒，过期后自动改成询价（B4-05）；4 个跨品类样例用来验证行业包必填属性的展示。
- **接口与数据**：`variants` 接口已有；价格有效期需要 agy1 提供。
- **验收标准**：过期价格不进编译产物（端到端）；变体缺来源时不能公开。
- **涉及路径 / 工位**：同 02a；**依赖**：UI-CT-02a。
#### UI-CT-02c 产品版本恢复与规格书预览
- **优先级 / 波次**：P2 · 第二波；**建议任务 ID**：`CT-PRODUCT-RESTORE-SPEC`
- **Figma**：CT restore/restored 4 帧，pdf/pdfcn 4 帧，合计 8 帧。代表节点：312:193967、312:194051、312:194135、312:194219
- **现状**：没有。
- **需求明细**：从历史版本恢复成新的草稿（不覆盖当前版本，B4-13）；规格书预览按语言切换，复用 UI-PAY-05 的打印模板。
- **接口与数据**：需要 agy1 提供 `POST /api/merchant/products/:id/restore`。
- **验收标准**：恢复后版本号 +1，旧版本仍在。
- **涉及路径 / 工位**：同 02a；**依赖**：UI-PAY-05。
#### UI-CT-03 新建产品上架门禁、批量预检与多语言文案
- **优先级 / 波次**：P1 · 第二波；**建议任务 ID**：`CT-NEW-SKU-BATCH-GATE`
- **Figma**：CT newsku/newguard 4、batch/batchfail 4、lp-batch/lp-hold/lp-ready/lp-copy 8、lang 2、media-acme 2，合计 20 帧。代表节点：312:202263、312:202347、312:194303、415:182704、312:215251
- **现状**：#1213 已接新建和 `copy/en`；没有完整度门禁、批量预检，zh-CN/zh-TW 文案也没接。
- **需求明细**：新建产品向导按行业包必填项打分，低于门槛时不能上架（B4-08）；批量操作先做预检，只保留合格项，并预览批量文案；文案按 en/zh-CN/zh-TW 分标签编辑；产品文件页复用 `products/[productId]/assets`。
- **接口与数据**：需要 agy1 提供完整度接口、批量预检接口；AI 生成文案受 B-005 阻塞，没有凭据时只能手填。
- **验收标准**：不合格项不进入批量上架的请求；三语标签都能保存。
- **涉及路径 / 工位**：`components/desktop/catalog-products.tsx` 拆出子组件（agy2）；**依赖**：UI-CT-02a。
#### UI-CT-04a 企业与品牌档案、公开范围与品牌变更复核
- **优先级 / 波次**：P1 · 第二波；**建议任务 ID**：`CT-BRAND-PROFILE-VISIBILITY`
- **Figma**：CT brand、visibility、publicbrand 共 6 帧，brand-acme/brand-saved/brand-denied 6 帧，合计 12 帧。代表节点：312:194565、312:194659、312:194743、415:180943
- **现状**：品牌分区只读（`ops-settings-workbench.tsx`、`facts/company-story.tsx`）。
- **需求明细**：按字段设置公开范围（B3-03）；公开品牌预览要和买家站页脚、About 页一致；品牌变更提交复核，复核结果分已保存和被拒两种（被拒要写原因）。
- **接口与数据**：需要 agy1 提供 `PATCH /api/company/profile`（含 visibility）。
- **验收标准**：设为不公开的字段不出现在编译产物里。
- **涉及路径 / 工位**：`apps/admin/src/app/content/brand/**`（agy2）；**依赖**：UI-CT-01。
#### UI-CT-04b 品牌语气、术语与禁译词、标识派生
- **优先级 / 波次**：P2 · 第二波；**建议任务 ID**：`CT-BRAND-VOICE-TERMS`
- **Figma**：CT voice/voicefail 4、identity 2、term 2、impact 2、termfail 2、termdone 2、mark 2，合计 16 帧。代表节点：312:196015、312:196109、312:196287、312:196381、312:203103
- **现状**：只有 Logo 预检（`settings/logo-preflight.tsx`）和只读的禁译词清单（`facts/dnt-inventory.tsx`）。
- **需求明细**：语气预设加禁用词和必用词（B3-06）；含禁词时不能采用；改术语前先展示影响到的旧译法页面，改完存为建议；标识自动派生浅色、深色和 favicon 版本，商户核对后采用（B3-04）。
- **接口与数据**：术语重写受 B-005 阻塞；需要 agy1 提供 `PUT /api/glossary/terms`。
- **验收标准**：禁词命中时“采用”按钮禁用并说明原因。
- **涉及路径 / 工位**：同 04a；**依赖**：UI-CT-04a。
#### UI-CT-05a 素材上传、去重、失败重试与分组
- **优先级 / 波次**：P1 · 第二波；**建议任务 ID**：`CT-ASSET-UPLOAD-FOLDERS`
- **Figma**：CT upload 2、uploaddup/uploaderr/uploadok 6、folder/folderok 4、asset 2、assets-acme 2，合计 16 帧。代表节点：312:202431、312:202515、312:202599、312:202767、415:180718
- **现状**：`catalog-assets.tsx` 的 `UploadDropzone` 只在本地选文件，不调用任何接口。
- **需求明细**：直传进度；遇到重复文件时可选“复用原素材”；失败可重试；新增分组并保存；素材详情抽屉显示来源标记（B5-01）。
- **接口与数据**：需要 agy1/swarm 提供 `POST /api/merchant/assets`（预签名上传，存储受 B-006 阻塞）。没有凭据时显示“存储未连接”，保留选择列表，不假装上传成功（与已登记的 `ADM-ASSET-UNCONNECTED-STATES` 一致）。
- **验收标准**：重复文件不发起第二次上传；未连接时不出现“已上传”文案。
- **涉及路径 / 工位**：`components/desktop/catalog-assets.tsx`（agy2）；**依赖**：B-006。
#### UI-CT-05b 第三方标志核对、内部保存、裁切与多语言 Alt、引用检查
- **优先级 / 波次**：P2 · 第二波；**建议任务 ID**：`CT-ASSET-RIGHTS-CROP-ALT`
- **Figma**：CT rights 2、hold 2、crop/cropped 4、used 2、replaced 2，合计 12 帧。代表节点：312:196737、312:196821、312:196905、312:197929、312:198013
- **现状**：没有；alt 读取接口已有。
- **需求明细**：检测到第三方标志时要求商户确认有权使用（B5-07），未确认的素材只保存在内部；设焦点裁切并记录派生版本；按语言编辑 Alt；删除前检查引用，只有草稿引用的可以一键替换。
- **接口与数据**：需要 agy1 提供 `PUT .../alt/:locale` 和引用查询接口；标志检测受 B-005 阻塞。
- **验收标准**：被引用的素材不能直接删除；内部保存状态的素材不进编译产物。
- **涉及路径 / 工位**：同 05a；**依赖**：UI-CT-05a。
#### UI-CT-05c AI 场景合成验收与视频字幕确认
- **优先级 / 波次**：P2 · 第三波；**建议任务 ID**：`CT-ASSET-SCENE-VIDEO`
- **Figma**：CT scene/scenefail/sceneok 6、video/videoapproved 4，合计 10 帧。代表节点：312:197073、312:197761、312:202935、312:203019
- **现状**：没有。
- **需求明细**：场景合成结果和原图并排对比，主体差异超出容许范围时拒绝（B5-05/B5-06，带 AI 标记）；视频字幕逐条确认后才能选用（B5-08）。
- **接口与数据**：受 B-005 和 B-007（视频模型）阻塞。没有凭据时只交付“未连接”状态。
- **验收标准**：AI 编辑过的素材必须带可见标识。
- **涉及路径 / 工位**：同 05a；**依赖**：B-005、B-007。
#### UI-CT-06 站点草稿生成、自检与逐页 AI 补丁
- **优先级 / 波次**：P2 · 第三波；**建议任务 ID**：`CT-DRAFT-GEN-PATCH`
- **Figma**：CT gen、plan、genqa、fallback、locked、patch、diff、patchfail、candidate/canddone、applied、undone、cancel，合计 26 帧。代表节点：312:198097、312:198369、312:198537、312:198631、312:198819
- **现状**：向导 L05 的草稿生成是本地状态；`ai-panel.tsx` 能审查提议，但不能逐页选补丁。
- **需求明细**：生成前核对资料并规划默认页面；生成后自检；预算不够或超时时改用模板；局部重新生成时保留人工锁定的内容；逐页选择补丁，校验不通过的拒绝写入；新事实进入候选、不直接改页面；应用后只创建新草稿；撤回和取消各有回执。
- **接口与数据**：受 B-005 阻塞；需要 agy1 提供 `POST /api/merchant/sites/:id/draft-patches`。没有凭据时只交付“改用模板”路径。
- **验收标准**：被锁定的区块在补丁前后逐字不变；应用后版本号 +1，当前发布版本不变。
- **涉及路径 / 工位**：`apps/admin/src/app/content/drafts/**`、`app/editor/ai-panel.tsx`（agy2）；**依赖**：UI-ED-04、B-005。
#### UI-CT-07 挂载 F04 询盘通知恢复面板
- **优先级 / 波次**：P1 · 第二波；**建议任务 ID**：`INQ-NOTIFICATION-RECOVERY-MOUNT`（组件任务 `ADM-CONTENT-F04-STATES` 已登记）
- **Figma**：F04 共 8 态（237:120125 起，帧计入分段 1 / 页 01）。
- **现状**：`InquiryNotificationRecoveryPanel`（`components/desktop/inquiries-notification-recovery.tsx#L96`）没有被挂载。
- **需求明细**：在询盘详情（`sales-inquiries.tsx`，#1213 已接 PG）里，按通知投递状态显示恢复面板（发送失败、重发、改用备用邮件等）。
- **接口与数据**：需要 agy1 提供通知投递状态和重发接口（发信受 B-008 阻塞，没有凭据时只读）。
- **验收标准**：不改原锁定测试；新增挂载测试；没有失败投递时不渲染面板。
- **涉及路径 / 工位**：`components/desktop/sales-inquiries.tsx`（agy2）；**依赖**：#1231（agy2 工单刷新）不冲突，但开工前需要 rebase。

### 汇总表

| WP-ID | 标题 | 优先级 | 波次 | Figma 帧数 | 依赖 | 阻塞 |
|---|---|---|---|---|---|---|
| UI-PAY-01 | 买家报价段状态模板 | P1 | 二 | 29（另复用 28） | agy1 报价接口 | — |
| UI-PAY-02 | 付款段：跳付/核验/水单/白名单 | P1 | 二 | 38 | PAY-01 | B-006、B-007 |
| UI-PAY-03 | 结果与链接失效段 | P1 | 二 | 15 | PAY-02 | — |
| UI-PAY-04 | 售后：退款/争议/尾款/发货 | P1 | 二 | 26 | PAY-03 | B-007 |
| UI-PAY-05 | 规格书与 ac_dl* | P2 | 二 | 18 | — | — |
| UI-PAY-06 | 收据/退款单 PDF 与繁体 | P1 | 二 | 24 | — | — |
| UI-PAY-07 | 商户 D26 收款单详情 | P1 | 二 | 26（页 01） | #1216 | B-008 |
| UI-PAY-08 | 水单核销/退款/争议操作 | P1 | 二 | 页 01 计 | PAY-07、PAY-06、#1216 | B-007 |
| UI-BY-01 | 询盘车分态与 src_ 链路 | P1 | 一 | 62 | agy1 PR 核对 | — |
| UI-BY-02 | 附件上传与扫描态 | P2 | 二 | 12 | BY-01 | B-006 |
| UI-BY-03a | Cookie 偏好与隐私中心 | P1 | 一 | 30 | — | B-010 |
| UI-BY-03b | DSAR 回执与 Imprint | P0 | 一 | 23 | `/_api/dsar` | B-010 |
| UI-BY-04 | 举报表单与页脚 405 修复 | P0 | 一 | 10 | — | — |
| UI-BY-05 | 买家功能页接真实数据 | P1 | 一 | 20 | agy1 装配 | B-009 |
| UI-BY-06 | WhatsApp/订阅/人工会话 | P2 | 三 | 10 | `/_api/subscribe` | B-008 |
| UI-BY-07a | T01 灯饰 8 页模板 | P1 | 二 | 51 | — | — |
| UI-BY-07b | T02 小家电 8 页与条款预览 | P1 | 二 | 48 | BY-07a | B-010 |
| UI-BY-07c | 行业属性繁体单位 | P2 | 二 | 30 | — | — |
| UI-BY-08 | Explore 与型号上下文 | P2 | 二 | 92 | BY-01 | — |
| UI-BY-09 | SDS 10 页型 | P2 | 三 | 31 | BY-06 | — |
| UI-BY-10 | 来源审核/插画/390 目录 | P2 | 三 | 15 | — | — |
| UI-ED-01 | 区块库搜索 | P2 | 二 | 1 | — | — |
| UI-ED-02a | 表单字段设计器 | P1 | 三 | 23 | agy1 PUT | — |
| UI-ED-02b | 表单设计器边界态 | P2 | 三 | 63 | ED-02a | — |
| UI-ED-03 | 离线保值与保留副本 | P2 | 二 | 18 | — | — |
| UI-ED-04 | AI/手改分离撤销 | P2 | 二 | 4 | — | — |
| UI-SEO-01 | 逐页 meta 持久化 | P1 | 三 | 31 | agy1 meta API | — |
| UI-SEO-02 | 301 持久化 | P1 | 三 | 13 | agy1 redirects API | — |
| UI-SEO-03 | 问题详情/hreflang/结构化 | P2 | 三 | 32 | SEO-01 | — |
| UI-SEO-04 | Alt 来源定位 | P2 | 三 | 12 | CT-05b | — |
| UI-SEO-05 | 站长工具与指标 | P2 | 三 | 10 | — | B-006 |
| UI-SEO-06 | 相似文案与主动推送 | P2 | 三 | 9 | — | B-005、B-006 |
| UI-CT-01 | 内容工作台入口与总览 | P1 | 二 | 6 | — | — |
| UI-CT-02a | 挂载 products-content-states | P1 | 二 | 12 | CT-01 | — |
| UI-CT-02b | 型号规格与价格有效期 | P1 | 二 | 22 | CT-02a | — |
| UI-CT-02c | 版本恢复与规格书预览 | P2 | 二 | 8 | PAY-05 | — |
| UI-CT-03 | 新建门禁/批量预检/三语文案 | P1 | 二 | 20 | CT-02a | B-005（仅 AI 文案） |
| UI-CT-04a | 品牌档案与公开范围 | P1 | 二 | 12 | CT-01 | — |
| UI-CT-04b | 语气/术语/标识派生 | P2 | 二 | 16 | CT-04a | B-005 |
| UI-CT-05a | 素材上传/去重/分组 | P1 | 二 | 16 | — | B-006 |
| UI-CT-05b | 标志核对/裁切/Alt/引用 | P2 | 二 | 12 | CT-05a | B-005 |
| UI-CT-05c | AI 场景与视频字幕 | P2 | 三 | 10 | CT-05a | B-005、B-007 |
| UI-CT-06 | 草稿生成与逐页补丁 | P2 | 三 | 26 | ED-04 | B-005 |
| UI-CT-07 | 挂载 F04 通知恢复面板 | P1 | 二 | 页 01 计 | — | B-008 |

**需 agy1/swarm 先提供的接口（汇总）**：
- Worker 侧：`GET /q/:token` 动态 HTML 及 accept/revision/status/order 读写；`POST /_api/payments/wire-slip`；`POST /_api/dsar`；`POST /_api/subscribe`；`POST /_api/inquiry/attachment`。
- admin 侧：`/api/payment-requests/:id` 系列（remind/cancel/mark-offline/reconcile/refund）、`/api/merchant/disputes/:id/evidence`、`PATCH pages/:id/meta`、`sites/:id/settings/seo`、`sites/:id/redirects`、`sites/:id/seo-issues`、`PUT inquiry-form-fields`、`POST /api/merchant/assets`、`products/:id/packaging|pricing|restore`、`/api/company/profile`、`content/summary`。
- 装配：`buildMerchantBuyerPagesInput` 接入 quotes 和真实事实、分类、认证、下载。

**renderer 相关 WP（PAY-01～05、BY-01～09）**：每个 PR 都必须跑 `pnpm --filter @platform/launch-readiness test`，确认视觉基线（`packages/launch-readiness/visual-baselines.json`）零漂移。页脚改动（BY-03a、BY-04）会碰到全部基线，需要按规程更新基线，并在 PR 里列出受影响的 digest。
