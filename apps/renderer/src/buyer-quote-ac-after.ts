// QUOTE-PAY-AC-AFTER-STATES (UI-PAY-04 / P1) · 买家售后与尾款段 12 状态模块化渲染器
// 对齐 Figma BX /ac_ 12 态 × D1280/M390（24 帧）+ p6refund（2 帧），共 26 帧：
//   after / refund / fullrefund / refundpdf / dispute / tracking / balance / shipped / complete / balpay / balpending / balpaid
// 代表节点：237:125666 / 237:128085 / 237:128187 / 237:128235 / 254:60510 / 237:128409
// 核心业务与安全红线：
// 1. 订单进度页（/q/:token/order）与 5 阶段里程碑时间线（定金 → 生产 → 尾款 → 发货 → 完成），
//    tracking / shipped 展示物流承运商、脱敏安全运单号（E3-10，拦截 PAN/PII/密钥/XSS，支持中间位掩码）与发货节点；
// 2. 部分退款、全额退款与退款确认单（refund / fullrefund / refundpdf + p6refund，E4-03）：
//    使用 formatMinorUnitsMajor 无损格式化金额、原路退回说明与退款确认单 PDF 下载链接，refundpdf 提供 A4 可打印/下载正式视图；
// 3. 中性争议态严格隐私隔离（dispute，E4-04）：向买家展示客观中性的争议处理说明与参考编号，
//    渲染层强制剥离所有商户侧内部证据清单、辩护材料、内部风险评分、举证截止时间与商户备注，绝不出现在输出 HTML 中；
// 4. 尾款四态（balance / balpay / balpending / balpaid）与 complete：展示剩余尾款与已付定金抵扣明细；
//    balpay 复用 PAY-02 托管跳付原生 <dialog closedby="any" aria-labelledby> 离站确认与 B-007 未连接诚实提示；
//    balpending 携带 role="status" + aria-live="polite" 且严禁自动跳转；balpaid / complete 展示结清确认与收据入口；
// 5. en / zh-CN / zh-TW（及 ar RTL 兜底）对称文案，zh-TW 零简体残留，1280/390 响应式 >=44px 触控目标，
//    全页 noindex, nofollow，零第三方脚本，Tokens v2 零硬编码十六进制色值，100% 通过 auditBuyerTemplateHtml。

import { money, type SiteLocale, safeInt, subtract, toMajorString } from '@platform/core'
import { type BuyerPageShellOptions, type RenderedBuyerPageArtifact, renderBuyerShellDocument } from './buyer-pages-templates.ts'

export const BUYER_AFTER_AC_STATES = [
  'after',
  'refund',
  'fullrefund',
  'refundpdf',
  'dispute',
  'tracking',
  'balance',
  'shipped',
  'complete',
  'balpay',
  'balpending',
  'balpaid',
] as const

export type BuyerAfterAcState = (typeof BUYER_AFTER_AC_STATES)[number]

export const BUYER_ORDER_MILESTONE_STAGES = ['deposit', 'production', 'balance', 'shipped', 'complete'] as const

export type BuyerOrderMilestoneStageId = (typeof BUYER_ORDER_MILESTONE_STAGES)[number]

export type BuyerMilestoneStageStatus = 'done' | 'active' | 'pending'

export interface BuyerOrderMilestoneStageView {
  readonly id: BuyerOrderMilestoneStageId
  readonly label: string
  readonly status: BuyerMilestoneStageStatus
}

export type BuyerRefundChannelVariant = 'standard' | 'p6refund'

export interface BuyerAfterAcPageInput extends BuyerPageShellOptions {
  readonly state?: BuyerAfterAcState
  readonly quoteToken?: string
  readonly orderRoutePath?: string
  readonly piNumber: string
  readonly versionLabel?: string
  readonly orderNumber?: string
  readonly trustBadgeLabel?: string
  readonly buyerCompany?: string
  readonly currency?: string
  readonly totalOrderAmountMinor?: number | string | bigint
  readonly depositPaidMinor?: number | string | bigint
  readonly balanceDueMinor?: number | string | bigint
  readonly paidAmountMinor?: number | string | bigint
  readonly refundAmountMinor?: number | string | bigint
  readonly depositReceiptNumber?: string
  readonly depositPaidAtLabel?: string
  readonly productionNote?: string
  readonly estimatedShipDateLabel?: string
  readonly carrierName?: string
  readonly trackingNumber?: string
  readonly maskTrackingNumber?: boolean
  readonly shippingMethodLabel?: string
  readonly shippedAtLabel?: string
  readonly estimatedArrivalLabel?: string
  readonly completedAtLabel?: string
  readonly refundNumber?: string
  readonly refundReasonSummary?: string
  readonly originalPaymentMethodLabel?: string
  readonly refundedAtLabel?: string
  readonly refundPdfHref?: string
  readonly refundViewHref?: string
  readonly refundChannelVariant?: BuyerRefundChannelVariant
  readonly verificationCode?: string
  readonly verificationPath?: string
  readonly disputeCaseRef?: string
  readonly disputeOpenedAtLabel?: string
  readonly disputeSupportHref?: string
  // 以下为可能由上游对象透传的商户侧内部字段，类型上允许接收但渲染层必须 100% 强制剥离，严禁输出到买家 HTML
  readonly evidenceChecklist?: unknown
  readonly evidence_checklist?: unknown
  readonly merchantDefenseMaterials?: unknown
  readonly defenseMaterials?: unknown
  readonly internalRiskScore?: unknown
  readonly riskScore?: unknown
  readonly merchantNotes?: unknown
  readonly internalNotes?: unknown
  readonly merchantRemark?: unknown
  readonly evidenceDueAt?: unknown
  readonly evidence_due_at?: unknown
  readonly chargebackRate?: unknown
  readonly balanceMilestoneLabel?: string
  readonly balanceCheckoutHref?: string
  readonly enabledMethods?: readonly ('airwallex' | 'paypal' | 'bank_wire')[]
  readonly pspConnected?: boolean
  readonly airwallexConnected?: boolean
  readonly paypalConnected?: boolean
  readonly airwallexHostedUrl?: string
  readonly paypalHostedUrl?: string
  readonly verifyAccountHref?: string
  readonly wireTransferHref?: string
  readonly bankTailDigits?: string
  readonly statusRefreshHref?: string
  readonly statusEndpointPath?: string
  readonly balanceTransactionId?: string
  readonly balancePaidAtLabel?: string
  readonly balanceReceiptNumber?: string
  readonly receiptViewHref?: string
  readonly receiptPdfHref?: string
  readonly contactSalesHref?: string
  readonly milestoneOverrides?: Partial<Readonly<Record<BuyerOrderMilestoneStageId, BuyerMilestoneStageStatus>>>
}

type AfterCopyLang = 'en' | 'zh-CN' | 'zh-TW' | 'ar'

export interface BuyerAfterAcCopy {
  readonly eyebrowOrderProgress: string
  readonly eyebrowRefund: string
  readonly eyebrowRefundPdf: string
  readonly eyebrowDispute: string
  readonly eyebrowBalance: string
  readonly timelineAriaLabel: string
  readonly stageDeposit: string
  readonly stageProduction: string
  readonly stageBalance: string
  readonly stageShipped: string
  readonly stageComplete: string
  readonly afterBadge: string
  readonly afterTitle: string
  readonly afterIntro: string
  readonly afterRefreshCta: string
  readonly refundPartialBadge: string
  readonly refundPartialTitle: string
  readonly refundFullBadge: string
  readonly refundFullTitle: string
  readonly refundP6Badge: string
  readonly refundPdfBadge: string
  readonly refundPdfTitle: string
  readonly refundOriginalRouteTitle: string
  readonly refundOriginalRouteBody: string
  readonly refundDownloadPdfCta: string
  readonly refundOpenPdfViewCta: string
  readonly refundPrintCta: string
  readonly refundNoLabel: string
  readonly refundTypeLabel: string
  readonly refundTypePartial: string
  readonly refundTypeFull: string
  readonly refundAmountLabel: string
  readonly originalPaidAmountLabel: string
  readonly retainedAmountLabel: string
  readonly originalChannelLabel: string
  readonly refundedAtLabel: string
  readonly refundReasonLabel: string
  readonly disputeBadge: string
  readonly disputeTitle: string
  readonly disputeNeutralHeading: string
  readonly disputeNeutralBody: string
  readonly disputeRefLabel: string
  readonly disputeOpenedAtLabel: string
  readonly disputeContactSupportCta: string
  readonly trackingBadge: string
  readonly trackingTitle: string
  readonly trackingIntro: string
  readonly trackingRefreshCta: string
  readonly shippedBadge: string
  readonly shippedTitle: string
  readonly shippedIntro: string
  readonly shippedViewProgressCta: string
  readonly carrierLabel: string
  readonly waybillLabel: string
  readonly waybillPendingPlaceholder: string
  readonly shippingMethodLabel: string
  readonly shippedAtLabel: string
  readonly etaLabel: string
  readonly completeBadge: string
  readonly completeTitle: string
  readonly completeIntro: string
  readonly completeAtLabel: string
  readonly completeOpenReceiptCta: string
  readonly balanceBadge: string
  readonly balanceTitle: string
  readonly balanceIntro: string
  readonly balanceProceedCheckoutCta: string
  readonly balanceBreakdownHeading: string
  readonly orderTotalLabel: string
  readonly depositDeductedLabel: string
  readonly remainingBalanceLabel: string
  readonly settledBalanceLabel: string
  readonly balpayBadge: string
  readonly balpayTitle: string
  readonly pciGuaranteeTitle: string
  readonly pciCardOnlyNotice: string
  readonly hostedChannelsHeading: string
  readonly airwallexOptionTitle: string
  readonly airwallexOptionDesc: string
  readonly airwallexPayCta: string
  readonly paypalOptionTitle: string
  readonly paypalOptionDesc: string
  readonly paypalPayCta: string
  readonly channelNotConnectedLabel: string
  readonly channelNotConnectedBanner: string
  readonly wireFallbackCta: string
  readonly verifyBankAccountCta: (tailDigits: string) => string
  readonly leaveDialogTitle: string
  readonly leaveDialogIntro: string
  readonly leaveProviderLabel: string
  readonly leaveTargetDomainLabel: string
  readonly leaveCancelCta: string
  readonly leaveConfirmCta: string
  readonly balpendingBadge: string
  readonly balpendingTitle: string
  readonly balpendingLiveAnnouncement: string
  readonly balpendingHint: string
  readonly balpendingRefreshCta: string
  readonly balpaidBadge: string
  readonly balpaidTitle: string
  readonly balpaidIntro: string
  readonly balpaidOpenReceiptCta: string
  readonly downloadReceiptPdfCta: string
  readonly contactSalesCta: string
  readonly piNoLabel: string
  readonly orderNoLabel: string
  readonly sellerEntityLabel: string
  readonly buyerOrgLabel: string
  readonly productionStatusLabel: string
  readonly estShipDateLabel: string
  readonly transactionRefLabel: string
  readonly qrSectionLabel: string
  readonly qrSvgTitle: string
  readonly qrCaptionPrefix: string
}

const AFTER_AC_COPY: Readonly<Record<AfterCopyLang, BuyerAfterAcCopy>> = {
  en: {
    eyebrowOrderProgress: 'Order Milestone Fulfillment · E3-10',
    eyebrowRefund: 'Original-Route Settlement Refund · E4-03',
    eyebrowRefundPdf: 'A4 Official Refund Confirmation Voucher · E4-03',
    eyebrowDispute: 'Payment Institution Case Status · E4-04',
    eyebrowBalance: 'Pre-Shipment Balance Settlement · E3-02 / E3-06',
    timelineAriaLabel: '5-stage order fulfillment milestone timeline',
    stageDeposit: 'Deposit',
    stageProduction: 'Production',
    stageBalance: 'Balance',
    stageShipped: 'Shipped',
    stageComplete: 'Complete',
    afterBadge: 'In Production',
    afterTitle: 'Order Fulfillment Progress',
    afterIntro: 'Your deposit settlement is locked against the Proforma Invoice and production milestones are underway.',
    afterRefreshCta: 'Refresh Order Milestone Status',
    refundPartialBadge: 'Partial Refund Completed',
    refundPartialTitle: 'Partial Refund Issued',
    refundFullBadge: 'Full Refund Completed',
    refundFullTitle: 'Full Refund Issued',
    refundP6Badge: 'External Licensed Channel Refund · P06',
    refundPdfBadge: 'Official Refund Voucher',
    refundPdfTitle: 'Official Refund Confirmation',
    refundOriginalRouteTitle: 'Original Payment Route Return Notice',
    refundOriginalRouteBody:
      'For anti-money-laundering compliance and fund safety, refunded funds are returned strictly to the original payment card or bank account used at checkout.',
    refundDownloadPdfCta: 'Download Refund Confirmation PDF',
    refundOpenPdfViewCta: 'Open Printable Refund Voucher',
    refundPrintCta: 'Print / Save A4 Refund Voucher',
    refundNoLabel: 'Refund Voucher No.',
    refundTypeLabel: 'Refund Scope',
    refundTypePartial: 'Partial Milestone Refund',
    refundTypeFull: '100% Full Settlement Refund',
    refundAmountLabel: 'Confirmed Refund Amount',
    originalPaidAmountLabel: 'Original Settled Amount',
    retainedAmountLabel: 'Net Retained Settlement',
    originalChannelLabel: 'Original Payment Route',
    refundedAtLabel: 'Refund Issued At',
    refundReasonLabel: 'Agreed Adjustment Note',
    disputeBadge: 'Under Institution Review',
    disputeTitle: 'Payment Dispute Under Review',
    disputeNeutralHeading: 'Neutral Settlement Hold Notice',
    disputeNeutralBody:
      'A payment inquiry or dispute case has been registered with the payment institution. Order payment actions are temporarily paused while the institution completes its objective review.',
    disputeRefLabel: 'Case Reference ID',
    disputeOpenedAtLabel: 'Registered At',
    disputeContactSupportCta: 'Contact Order Support Channel',
    trackingBadge: 'In Transit · Waybill Active',
    trackingTitle: 'Shipment In Transit & Tracking',
    trackingIntro: 'Your shipment has been handed over to the logistics carrier. Use the verified waybill reference below to track transit milestones.',
    trackingRefreshCta: 'Refresh Transit Status',
    shippedBadge: 'Dispatched · E3-10',
    shippedTitle: 'Order Shipped · Waybill Confirmed',
    shippedIntro: 'Factory dispatch is complete and the carrier waybill has been recorded on your order timeline.',
    shippedViewProgressCta: 'View Latest Transit Milestones',
    carrierLabel: 'Logistics Carrier',
    waybillLabel: 'Verified Waybill No.',
    waybillPendingPlaceholder: 'Protected / Updating with Carrier',
    shippingMethodLabel: 'Trade Terms & Dispatch Mode',
    shippedAtLabel: 'Dispatched At',
    etaLabel: 'Estimated Arrival',
    completeBadge: 'All Milestones Complete',
    completeTitle: 'Order Fulfillment Completed',
    completeIntro: 'All five order milestones—deposit, production, balance settlement, dispatch, and delivery completion—are finalized.',
    completeAtLabel: 'Completed At',
    completeOpenReceiptCta: 'Open Final Official Receipt',
    balanceBadge: 'Balance Milestone Due',
    balanceTitle: 'Remaining Balance Due Before Shipment',
    balanceIntro: 'Production is ready for pre-shipment settlement. Review your paid deposit deduction and settle the remaining balance below.',
    balanceProceedCheckoutCta: 'Proceed to Balance Checkout',
    balanceBreakdownHeading: 'Deposit Deduction & Balance Breakdown',
    orderTotalLabel: 'Locked PI Total Amount',
    depositDeductedLabel: 'Less: Paid Deposit Deducted',
    remainingBalanceLabel: 'Remaining Balance Due',
    settledBalanceLabel: 'Confirmed Balance Paid',
    balpayBadge: 'Balance Checkout · E3-02',
    balpayTitle: 'Balance Settlement Checkout',
    pciGuaranteeTitle: 'PCI-DSS Zero Card-Handling Guarantee',
    pciCardOnlyNotice: 'Card numbers are entered only on the licensed payment provider page — this site never collects or stores card details.',
    hostedChannelsHeading: 'Hosted Online Balance Payment Channels',
    airwallexOptionTitle: 'Airwallex Hosted Checkout',
    airwallexOptionDesc: 'Cards & local rails on official Airwallex hosted checkout.',
    airwallexPayCta: 'Pay Balance via Airwallex',
    paypalOptionTitle: 'PayPal Express Checkout',
    paypalOptionDesc: 'PayPal Business redirect with signed settlement webhook.',
    paypalPayCta: 'Pay Balance via PayPal',
    channelNotConnectedLabel: 'Payment channel not connected',
    channelNotConnectedBanner:
      'Online hosted payment channels are not connected yet. Please verify the locked beneficiary bank account and settle the remaining balance via bank wire (T/T).',
    wireFallbackCta: 'Settle Balance via Verified Bank Wire (T/T)',
    verifyBankAccountCta: (tail) => `Verify Beneficiary Bank Account (****${tail})`,
    leaveDialogTitle: 'Confirm Leaving Site to Payment Provider',
    leaveDialogIntro: 'You are leaving this storefront to complete your balance payment on a licensed payment institution domain.',
    leaveProviderLabel: 'Payment Institution',
    leaveTargetDomainLabel: 'Destination Domain',
    leaveCancelCta: 'Stay on Order Page',
    leaveConfirmCta: 'Continue to Payment Provider',
    balpendingBadge: 'Confirming Balance',
    balpendingTitle: 'Confirming Balance Settlement',
    balpendingLiveAnnouncement:
      'Confirming your balance settlement result with the payment institution… Please do not close this page or submit a duplicate payment.',
    balpendingHint:
      'Balance status updates once the signed settlement confirmation arrives. This page never redirects automatically; refresh manually below at any time.',
    balpendingRefreshCta: 'Refresh Balance Status Manually',
    balpaidBadge: 'Balance Paid in Full',
    balpaidTitle: 'Balance Settled in Full',
    balpaidIntro: 'Both your deposit and remaining balance are settled in full. Pre-shipment dispatch is now unlocked.',
    balpaidOpenReceiptCta: 'Open Official Balance Receipt',
    downloadReceiptPdfCta: 'Download Official Receipt PDF',
    contactSalesCta: 'Contact Sales Support',
    piNoLabel: 'Proforma Invoice',
    orderNoLabel: 'Order Reference',
    sellerEntityLabel: 'Beneficiary Legal Entity',
    buyerOrgLabel: 'Buyer Organization',
    productionStatusLabel: 'Production Milestone Note',
    estShipDateLabel: 'Target Dispatch Date',
    transactionRefLabel: 'Transaction Reference',
    qrSectionLabel: 'Platform Anti-Tamper Verification QR',
    qrSvgTitle: 'Platform official refund confirmation verification QR placeholder',
    qrCaptionPrefix: 'Verify refund voucher authenticity & merchant entity fingerprint',
  },
  'zh-CN': {
    eyebrowOrderProgress: '订单五阶段履约跟踪 · E3-10',
    eyebrowRefund: '收款原路退回凭证 · E4-03',
    eyebrowRefundPdf: 'A4 正式电子退款确认单 · E4-03',
    eyebrowDispute: '支付机构款项争议状态 · E4-04',
    eyebrowBalance: '发货前尾款结算与抵扣 · E3-02 / E3-06',
    timelineAriaLabel: '订单五阶段履约里程碑时间线',
    stageDeposit: '定金',
    stageProduction: '生产',
    stageBalance: '尾款',
    stageShipped: '发货',
    stageComplete: '完成',
    afterBadge: '生产履约中',
    afterTitle: '订单履约进度总览',
    afterIntro: '您的定金款项已核验入账并锁定形式发票条款，工厂正按里程碑推进生产。',
    afterRefreshCta: '手动刷新订单进度',
    refundPartialBadge: '部分退款已执行',
    refundPartialTitle: '部分退款已发起 · 原路退回',
    refundFullBadge: '全额退款已执行',
    refundFullTitle: '全额退款已发起 · 原路退回',
    refundP6Badge: '外部白名单持牌通道退款 · P06',
    refundPdfBadge: '正式退款确认单已签发',
    refundPdfTitle: '正式电子退款确认单',
    refundOriginalRouteTitle: '原路退回说明',
    refundOriginalRouteBody: '依据反洗钱合规与资金安全规则，退款资金一律按原付款通道原路退回至您的原支付卡或原付款银行账户，不支持退往第三方账户。',
    refundDownloadPdfCta: '下载退款确认单 PDF',
    refundOpenPdfViewCta: '查看可打印退款确认单',
    refundPrintCta: '打印 / 导出 A4 退款确认单',
    refundNoLabel: '退款确认单编号',
    refundTypeLabel: '退款类型',
    refundTypePartial: '里程碑部分退款',
    refundTypeFull: '100% 全额原路退款',
    refundAmountLabel: '已确认退款金额',
    originalPaidAmountLabel: '原已实付金额',
    retainedAmountLabel: '退款后保留结算额',
    originalChannelLabel: '原路退回通道',
    refundedAtLabel: '退款签发时间',
    refundReasonLabel: '协商调整说明',
    disputeBadge: '机构核查处理中',
    disputeTitle: '款项争议处理中',
    disputeNeutralHeading: '客观中性的争议处理说明',
    disputeNeutralBody: '支付机构已登记该笔款项核查或争议案件。在支付机构完成客观审理与裁定前，本订单在线收款操作已暂时挂起。',
    disputeRefLabel: '争议参考编号',
    disputeOpenedAtLabel: '案件登记时间',
    disputeContactSupportCta: '联系订单专员沟通',
    trackingBadge: '在途运输中 · 运单已生效',
    trackingTitle: '货物运输与物流跟踪',
    trackingIntro: '订单货物已交由物流承运商发运，您可凭下方经脱敏核验的安全运单号查询在途节点。',
    trackingRefreshCta: '刷新物流在途状态',
    shippedBadge: '已发货 · E3-10',
    shippedTitle: '订单已发货 · 运单已登记',
    shippedIntro: '工厂已完成出库装运并在订单时间线登记物流承运商与安全运单号。',
    shippedViewProgressCta: '查看最新物流节点',
    carrierLabel: '物流承运商',
    waybillLabel: '安全运单号',
    waybillPendingPlaceholder: '运单号安全核验同步中',
    shippingMethodLabel: '贸易术语与发运方式',
    shippedAtLabel: '发货登记时间',
    etaLabel: '预计到港 / 送达日期',
    completeBadge: '五阶段全部完成',
    completeTitle: '订单履约已完成',
    completeIntro: '定金、生产、尾款结算、发货与签收完成五个阶段已全部闭环。',
    completeAtLabel: '履约完成时间',
    completeOpenReceiptCta: '查看正式结算总收据',
    balanceBadge: '待付尾款阶段',
    balanceTitle: '待付尾款与定金抵扣明细',
    balanceIntro: '订单已完成大货生产节点，请核对下方已付定金抵扣明细并完成剩余尾款结算。',
    balanceProceedCheckoutCta: '前往支付剩余尾款',
    balanceBreakdownHeading: '已付定金抵扣与剩余尾款明细',
    orderTotalLabel: '锁定形式发票总额',
    depositDeductedLabel: '减：已付定金抵扣',
    remainingBalanceLabel: '当前应付剩余尾款',
    settledBalanceLabel: '已结清尾款实付额',
    balpayBadge: '尾款安全收银台 · E3-02',
    balpayTitle: '订单尾款结算收银台',
    pciGuaranteeTitle: 'PCI-DSS 零卡号经手安全承诺',
    pciCardOnlyNotice: '卡号只在支付机构页面输入，本站绝不采集、经手或存储任何银行卡敏感信息。',
    hostedChannelsHeading: '持牌在线托管尾款支付通道',
    airwallexOptionTitle: 'Airwallex 托管收银台',
    airwallexOptionDesc: '跳转至 Airwallex 官方持牌页面完成国际卡或本地通道尾款结算。',
    airwallexPayCta: '通过 Airwallex 支付尾款',
    paypalOptionTitle: 'PayPal 快捷收银台',
    paypalOptionDesc: '跳转至 PayPal 官方企业收款页完成尾款授权与签名确认。',
    paypalPayCta: '通过 PayPal 支付尾款',
    channelNotConnectedLabel: '支付通道未连接',
    channelNotConnectedBanner: '当前商户在线托管支付通道未连接。请先核验锁定收款银行账户指纹，并通过银行电汇（T/T）完成尾款结算。',
    wireFallbackCta: '改用已核验银行电汇（T/T）支付尾款',
    verifyBankAccountCta: (tail) => `核验锁定收款银行账户（尾号 ****${tail}）`,
    leaveDialogTitle: '确认离开本站前往支付机构页面',
    leaveDialogIntro: '您即将离开当前买家站点，跳转至外部持牌支付机构域名完成尾款支付。',
    leaveProviderLabel: '目标支付机构',
    leaveTargetDomainLabel: '跳转目标域名',
    leaveCancelCta: '留在订单页',
    leaveConfirmCta: '确认前往支付机构',
    balpendingBadge: '尾款确认中',
    balpendingTitle: '正在确认尾款入账结果',
    balpendingLiveAnnouncement: '正在向支付机构确认尾款入账结果，请勿关闭页面或重复发起尾款扣款…',
    balpendingHint: '尾款入账状态以支付机构签名回调或财务核销为准。本页绝不自动跳转，您可随时点击下方按钮手动刷新状态。',
    balpendingRefreshCta: '手动刷新尾款确认状态',
    balpaidBadge: '尾款已全部结清',
    balpaidTitle: '订单尾款已结清',
    balpaidIntro: '您的已付定金与本期剩余尾款均已全部核验结清，工厂即将安排出库发运。',
    balpaidOpenReceiptCta: '查看尾款正式电子收据',
    downloadReceiptPdfCta: '下载正式收据 PDF',
    contactSalesCta: '联系销售顾问协助',
    piNoLabel: '对应形式发票号',
    orderNoLabel: '订单跟踪编号',
    sellerEntityLabel: '收款法定主体',
    buyerOrgLabel: '采购买方企业',
    productionStatusLabel: '生产排期说明',
    estShipDateLabel: '预计发货日期',
    transactionRefLabel: '尾款交易参考号',
    qrSectionLabel: '平台防篡改核验二维码占位',
    qrSvgTitle: '平台正式退款确认单核验二维码占位图',
    qrCaptionPrefix: '扫码核对退款确认单真伪与收款主体指纹',
  },
  'zh-TW': {
    eyebrowOrderProgress: '訂單五階段履約追蹤 · E3-10',
    eyebrowRefund: '收款原路退回憑單 · E4-03',
    eyebrowRefundPdf: 'A4 正式電子退款確認單 · E4-03',
    eyebrowDispute: '支付機構款項爭議進程 · E4-04',
    eyebrowBalance: '出貨前尾款結算與抵扣 · E3-02 / E3-06',
    timelineAriaLabel: '訂單五階段履約里程碑時間軸',
    stageDeposit: '訂金',
    stageProduction: '生產',
    stageBalance: '尾款',
    stageShipped: '發貨',
    stageComplete: '完成',
    afterBadge: '生產履約中',
    afterTitle: '訂單履約進度總覽',
    afterIntro: '您的訂金款項已完成查核入帳並鎖定形式發票條款，工廠正依排程推進生產作業。',
    afterRefreshCta: '手動重新整理訂單進度',
    refundPartialBadge: '部分退款已核發',
    refundPartialTitle: '部分退款已核發 · 原路退回',
    refundFullBadge: '全額退款已核發',
    refundFullTitle: '全額退款已核發 · 原路退回',
    refundP6Badge: '外部白名單持牌管道退款 · P06',
    refundPdfBadge: '正式退款確認單已核發',
    refundPdfTitle: '正式電子退款確認單',
    refundOriginalRouteTitle: '原路退回作業說明',
    refundOriginalRouteBody: '依循反洗錢法規與資金安全準則，退還款項一律循原付款管道原路退回至您原先使用的刷卡卡片或原匯款銀行帳戶，恕不接受退往第三方帳戶。',
    refundDownloadPdfCta: '下載退款確認單 PDF',
    refundOpenPdfViewCta: '檢視可列印退款確認單',
    refundPrintCta: '列印 / 儲存 A4 退款確認單',
    refundNoLabel: '退款確認單編號',
    refundTypeLabel: '退款類別',
    refundTypePartial: '里程碑部分退款',
    refundTypeFull: '100% 全額原路退款',
    refundAmountLabel: '核定退款總額',
    originalPaidAmountLabel: '原實付入帳總額',
    retainedAmountLabel: '退款後保留結算額',
    originalChannelLabel: '原路退回管道',
    refundedAtLabel: '退款核發時間',
    refundReasonLabel: '協議調整備註',
    disputeBadge: '機構審理處理中',
    disputeTitle: '款項爭議處理中',
    disputeNeutralHeading: '客觀中立之爭議處理說明',
    disputeNeutralBody: '支付機構已立案受理此筆款項查詢或爭議案件。於支付機構完成客觀審理前，本訂單線上付款作業暫時停止運作。',
    disputeRefLabel: '爭議案件參考編號',
    disputeOpenedAtLabel: '案件立案時間',
    disputeContactSupportCta: '聯絡訂單專員協助',
    trackingBadge: '在途運輸中 · 託運單生效',
    trackingTitle: '貨物運輸與物流追蹤',
    trackingIntro: '訂單貨物已交付承運物流商啟運，您可憑下方經遮罩保護之安全託運單號查詢在途節點。',
    trackingRefreshCta: '重新整理物流在途進程',
    shippedBadge: '已發貨 · E3-10',
    shippedTitle: '訂單已發貨 · 託運單已登錄',
    shippedIntro: '工廠已完成出庫裝運，並於訂單時間軸正式登錄承運物流商與安全託運單號。',
    shippedViewProgressCta: '檢視最新物流節點',
    carrierLabel: '承運物流商',
    waybillLabel: '安全託運單號',
    waybillPendingPlaceholder: '託運單號安全查核同步中',
    shippingMethodLabel: '貿易條件與啟運方式',
    shippedAtLabel: '發貨登錄時間',
    etaLabel: '預計抵港 / 送達日期',
    completeBadge: '五階段全數完成',
    completeTitle: '訂單履約已完成',
    completeIntro: '訂金、生產、尾款結算、發貨與簽收完成五項里程碑皆已圓滿結案。',
    completeAtLabel: '履約結案時間',
    completeOpenReceiptCta: '檢視正式結算總收據',
    balanceBadge: '待付尾款階段',
    balanceTitle: '待付尾款與訂金抵扣明細',
    balanceIntro: '訂單大貨生產階段已就緒，請檢視下方已付訂金抵扣明細並完成剩餘尾款結算。',
    balanceProceedCheckoutCta: '前往支付剩餘尾款',
    balanceBreakdownHeading: '已付訂金抵扣與剩餘尾款明細',
    orderTotalLabel: '鎖定形式發票總額',
    depositDeductedLabel: '減：已付訂金抵扣',
    remainingBalanceLabel: '本期應付剩餘尾款',
    settledBalanceLabel: '已結清尾款實付額',
    balpayBadge: '尾款安全收銀台 · E3-02',
    balpayTitle: '訂單尾款結算收銀台',
    pciGuaranteeTitle: 'PCI-DSS 零卡號經手安全承諾',
    pciCardOnlyNotice: '卡號僅於持牌支付機構頁面輸入，本站絕不蒐集、經手或儲存任何信用卡敏感資料。',
    hostedChannelsHeading: '持牌線上託管尾款付款管道',
    airwallexOptionTitle: 'Airwallex 官方託管收銀台',
    airwallexOptionDesc: '跳轉至 Airwallex 官方持牌頁面完成國際卡或在地管道尾款結算。',
    airwallexPayCta: '透過 Airwallex 支付尾款',
    paypalOptionTitle: 'PayPal 商務快捷收銀台',
    paypalOptionDesc: '跳轉至 PayPal 官方商務收款頁完成尾款授權與簽章查核。',
    paypalPayCta: '透過 PayPal 支付尾款',
    channelNotConnectedLabel: '支付管道尚未連接',
    channelNotConnectedBanner: '此賣家目前尚未連接線上託管付款管道。請先查核鎖定收款銀行帳戶指紋，並改採銀行電匯（T/T）完成尾款結算。',
    wireFallbackCta: '改採經查核銀行電匯（T/T）支付尾款',
    verifyBankAccountCta: (tail) => `查核鎖定收款銀行帳戶（末碼 ****${tail}）`,
    leaveDialogTitle: '確認離開本站前往支付機構頁面',
    leaveDialogIntro: '您即將離開此買家網站，跳轉至外部持牌支付機構網域完成尾款付款。',
    leaveProviderLabel: '目標支付機構',
    leaveTargetDomainLabel: '跳轉目標網域',
    leaveCancelCta: '留在訂單頁',
    leaveConfirmCta: '確認前往支付機構',
    balpendingBadge: '尾款查核中',
    balpendingTitle: '正在確認尾款入帳結果',
    balpendingLiveAnnouncement: '正在向支付機構查核尾款入帳結果，請勿關閉頁面或重複發起尾款扣款…',
    balpendingHint: '尾款入帳紀錄以持牌支付機構簽章通知或財務核銷為準。本頁絕不自動跳轉，您可隨時點擊下方按鈕手動重新整理檢視最新進度。',
    balpendingRefreshCta: '手動重新整理尾款進度',
    balpaidBadge: '尾款業已結清',
    balpaidTitle: '訂單尾款已結清',
    balpaidIntro: '您的前期訂金與本期剩餘尾款皆已全數查核結清，工廠即將安排出庫啟運。',
    balpaidOpenReceiptCta: '檢視尾款正式電子收據',
    downloadReceiptPdfCta: '下載正式收據 PDF',
    contactSalesCta: '聯絡業務專員協助',
    piNoLabel: '對應形式發票號',
    orderNoLabel: '訂單追蹤編號',
    sellerEntityLabel: '收款法定主體',
    buyerOrgLabel: '採購買方企業',
    productionStatusLabel: '生產排程備註',
    estShipDateLabel: '預計發貨日期',
    transactionRefLabel: '尾款交易參考編號',
    qrSectionLabel: '平台防篡改查核行動條碼佔位',
    qrSvgTitle: '平台正式退款確認單查核行動條碼佔位圖',
    qrCaptionPrefix: '掃碼比對退款確認單真偽與收款主體指紋',
  },
  ar: {
    eyebrowOrderProgress: 'متابعة مراحل تنفيذ الطلب · E3-10',
    eyebrowRefund: 'إشعار استرداد عبر المسار الأصلي · E4-03',
    eyebrowRefundPdf: 'إشعار تأكيد الاسترداد الرسمي A4 · E4-03',
    eyebrowDispute: 'حالة مراجعة النزاع لدى مؤسسة الدفع · E4-04',
    eyebrowBalance: 'تسوية الدفعة المتبقية قبل الشحن · E3-02 / E3-06',
    timelineAriaLabel: 'الجدول الزمني لمراحل تنفيذ الطلب الخمس',
    stageDeposit: 'العربون',
    stageProduction: 'الإنتاج',
    stageBalance: 'الدفعة المتبقية',
    stageShipped: 'تم الشحن',
    stageComplete: 'مكتمل',
    afterBadge: 'قيد الإنتاج',
    afterTitle: 'تقدم تنفيذ الطلب',
    afterIntro: 'تم تأكيد دفعة العربون مقابل الفاتورة المبدئية المعتمدة وجاري تنفيذ مراحل الإنتاج.',
    afterRefreshCta: 'تحديث حالة مراحل الطلب',
    refundPartialBadge: 'استرداد جزئي مكتمل',
    refundPartialTitle: 'تم إصدار استرداد جزئي',
    refundFullBadge: 'استرداد كامل مكتمل',
    refundFullTitle: 'تم إصدار استرداد كامل',
    refundP6Badge: 'استرداد عبر قناة دفع مرخصة · P06',
    refundPdfBadge: 'مستند استرداد رسمي',
    refundPdfTitle: 'تأكيد الاسترداد الإلكتروني الرسمي',
    refundOriginalRouteTitle: 'إشعار الإرجاع إلى وسيلة الدفع الأصلية',
    refundOriginalRouteBody: 'لضمان أمان الأموال والامتثال المالي، تُعاد المبالغ المستردة حصرياً إلى البطاقة أو الحساب البنكي الأصلي المستخدم عند الدفع.',
    refundDownloadPdfCta: 'تنزيل تأكيد الاسترداد PDF',
    refundOpenPdfViewCta: 'فتح مستند الاسترداد للطباعة',
    refundPrintCta: 'طباعة / حفظ مستند الاسترداد A4',
    refundNoLabel: 'رقم مستند الاسترداد',
    refundTypeLabel: 'نطاق الاسترداد',
    refundTypePartial: 'استرداد مرحلي جزئي',
    refundTypeFull: 'استرداد كامل بنسبة 100%',
    refundAmountLabel: 'مبلغ الاسترداد المؤكد',
    originalPaidAmountLabel: 'المبلغ المدفوع الأصلي',
    retainedAmountLabel: 'صافي التسوية المتبقية',
    originalChannelLabel: 'قناة الإرجاع الأصلية',
    refundedAtLabel: 'تاريخ إصدار الاسترداد',
    refundReasonLabel: 'ملاحظة التعديل المتفق عليه',
    disputeBadge: 'قيد مراجعة المؤسسة',
    disputeTitle: 'نزاع الدفع قيد المراجعة',
    disputeNeutralHeading: 'إشعار محايد بتعليق التسوية مؤقتاً',
    disputeNeutralBody: 'تم تسجيل طلب مراجعة لدى مؤسسة الدفع. تم إيقاف عمليات الدفع مؤقتاً حتى تستكمل المؤسسة مراجعتها الموضوعية.',
    disputeRefLabel: 'الرقم المرجعي للحالة',
    disputeOpenedAtLabel: 'تاريخ التسجيل',
    disputeContactSupportCta: 'التواصل مع دعم الطلبات',
    trackingBadge: 'قيد الشحن · بوليصة نشطة',
    trackingTitle: 'الشحنة في الطريق والتتبع',
    trackingIntro: 'تم تسليم الشحنة لشركة النقل اللوجستي. استخدم رقم البوليصة الموثق أدناه لمتابعة مسار الشحن.',
    trackingRefreshCta: 'تحديث حالة الشحن',
    shippedBadge: 'تم الإرسال · E3-10',
    shippedTitle: 'تم شحن الطلب · تأكيد رقم البوليصة',
    shippedIntro: 'اكتمل شحن الطلب من المصنع وتم تسجيل شركة النقل ورقم بوليصة الشحن.',
    shippedViewProgressCta: 'عرض تفاصيل مسار الشحن',
    carrierLabel: 'شركة النقل اللوجستي',
    waybillLabel: 'رقم بوليصة الشحن الآمن',
    waybillPendingPlaceholder: 'قيد التحديث الآمن مع الناقل',
    shippingMethodLabel: 'شروط التجارة وطريقة الشحن',
    shippedAtLabel: 'وقت الشحن',
    etaLabel: 'موعد الوصول المتوقع',
    completeBadge: 'اكتملت جميع المراحل',
    completeTitle: 'اكتمل تنفيذ الطلب بالكامل',
    completeIntro: 'اكتملت جميع المراحل الخمس للطلب من العربون والإنتاج وتسوية المتبقي والشحن وحتى الاستلام.',
    completeAtLabel: 'تاريخ الاكتمال',
    completeOpenReceiptCta: 'فتح الإيصال النهائي الرسمي',
    balanceBadge: 'استحقاق الدفعة المتبقية',
    balanceTitle: 'الدفعة المتبقية المستحقة قبل الشحن',
    balanceIntro: 'اكتمل الإنتاج وأصبح الطلب جاهزاً لتسوية المبلغ المتبقي بعد خصم العربون المدفوع.',
    balanceProceedCheckoutCta: 'المتابعة لدفع المبلغ المتبقي',
    balanceBreakdownHeading: 'تفاصيل خصم العربون والمبلغ المتبقي',
    orderTotalLabel: 'إجمالي الفاتورة المبدئية',
    depositDeductedLabel: 'ناقص: العربون المدفوع المخصوم',
    remainingBalanceLabel: 'صافي المبلغ المتبقي المستحق',
    settledBalanceLabel: 'الدفعة المتبقية المسددة',
    balpayBadge: 'بوابة تسوية المتبقي · E3-02',
    balpayTitle: 'بوابة دفع المبلغ المتبقي',
    pciGuaranteeTitle: 'ضمان عدم التعامل مع بيانات البطاقات PCI-DSS',
    pciCardOnlyNotice: 'يتم إدخال أرقام البطاقات حصرياً في صفحة مؤسسة الدفع المرخصة — لا يجمع هذا الموقع بيانات البطاقة أبداً.',
    hostedChannelsHeading: 'قنوات الدفع الإلكتروني المستضافة',
    airwallexOptionTitle: 'بوابة Airwallex المستضافة',
    airwallexOptionDesc: 'الدفع بالبطاقات عبر صفحة Airwallex الرسمية المرخصة.',
    airwallexPayCta: 'دفع المتبقي عبر Airwallex',
    paypalOptionTitle: 'بوابة PayPal السريعة',
    paypalOptionDesc: 'التحويل إلى PayPal للأعمال مع تأكيد موقّع.',
    paypalPayCta: 'دفع المتبقي عبر PayPal',
    channelNotConnectedLabel: 'قناة الدفع غير متصلة',
    channelNotConnectedBanner: 'قنوات الدفع الإلكتروني غير متصلة حالياً. يرجى التحقق من الحساب البنكي المعتمد وإتمام الدفعة المتبقية عبر التحويل البنكي.',
    wireFallbackCta: 'تسوية المتبقي عبر التحويل البنكي الموثق',
    verifyBankAccountCta: (tail) => `التحقق من الحساب البنكي للمستفيد (****${tail})`,
    leaveDialogTitle: 'تأكيد مغادرة الموقع إلى مؤسسة الدفع',
    leaveDialogIntro: 'أنت على وشك مغادرة المتجر لإتمام الدفعة المتبقية على نطاق مؤسسة دفع مرخصة.',
    leaveProviderLabel: 'مؤسسة الدفع',
    leaveTargetDomainLabel: 'نطاق الوجهة',
    leaveCancelCta: 'البقاء في صفحة الطلب',
    leaveConfirmCta: 'المتابعة إلى مؤسسة الدفع',
    balpendingBadge: 'قيد تأكيد المتبقي',
    balpendingTitle: 'جاري تأكيد تسوية الدفعة المتبقية',
    balpendingLiveAnnouncement: 'جاري تأكيد نتيجة تسوية الدفعة المتبقية مع مؤسسة الدفع… يرجى عدم إغلاق الصفحة أو تكرار الدفع.',
    balpendingHint: 'يتم تحديث الحالة فور وصول الإشعار الموقّع. لا تتم إعادة التوجيه تلقائياً؛ يمكنك التحديث يدوياً أدناه.',
    balpendingRefreshCta: 'تحديث حالة المتبقي يدوياً',
    balpaidBadge: 'تم سداد المتبقي بالكامل',
    balpaidTitle: 'تم تسوية المبلغ المتبقي بالكامل',
    balpaidIntro: 'تم تسوية كل من العربون والمبلغ المتبقي بالكامل، وجاري تجهيز الشحن.',
    balpaidOpenReceiptCta: 'فتح الإيصال الرسمي للدفعة المتبقية',
    downloadReceiptPdfCta: 'تنزيل الإيصال الرسمي PDF',
    contactSalesCta: 'التواصل مع فريق المبيعات',
    piNoLabel: 'الفاتورة المبدئية',
    orderNoLabel: 'مرجع الطلب',
    sellerEntityLabel: 'الكيان القانوني للمستفيد',
    buyerOrgLabel: 'مؤسسة المشتري',
    productionStatusLabel: 'ملاحظة مرحلة الإنتاج',
    estShipDateLabel: 'تاريخ الشحن المستهدف',
    transactionRefLabel: 'الرقم المرجعي للمعاملة',
    qrSectionLabel: 'رمز التحقق الرسمي للمنصة',
    qrSvgTitle: 'عنصر نائب لرمز التحقق من مستند الاسترداد الرسمي',
    qrCaptionPrefix: 'امسح الرمز للتحقق من صحة مستند الاسترداد وبصمة المستفيد',
  },
}

export function getBuyerAfterAcCopy(locale: SiteLocale): BuyerAfterAcCopy {
  if (locale === 'zh-CN' || locale === 'zh-TW' || locale === 'ar') {
    return AFTER_AC_COPY[locale]
  }
  return AFTER_AC_COPY.en
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/(\bon[a-z]+)\s*=/gi, '$1&#61;')
}

function sanitizeSafeInternalHref(raw: string | undefined, fallback = '#after-main-card'): string {
  if (!raw) return fallback
  const trimmed = raw.trim()
  if ((trimmed.startsWith('/') && !trimmed.startsWith('//')) || trimmed.startsWith('#') || /^mailto:/i.test(trimmed)) {
    return trimmed
  }
  return fallback
}

/**
 * 按 ISO 4217 小数位将最小货币单位无损格式化为带千分位的主单位字符串（E4-03 / UI-PAY-04）：
 * 如 USD 125000 -> "1,250.00"，JPY 125000 -> "125,000"，BHD 125000 -> "125.000"。
 * 全程基于整数与字符串运算，不经过任何浮点除法。
 */
export function formatMinorUnitsMajor(minorAmount: number | string | bigint, currency: string): string {
  const majorStr = toMajorString(money(minorAmount, currency))
  const parts = majorStr.split('.')
  const intRaw = parts[0] ?? '0'
  const fracPart = parts[1]
  const isNeg = intRaw.startsWith('-')
  const digits = isNeg ? intRaw.slice(1) : intRaw
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const signedHead = isNeg ? `-${grouped}` : grouped
  return fracPart !== undefined ? `${signedHead}.${fracPart}` : signedHead
}

function formatCurrencyMinorDisplay(minorAmount: number | string | bigint, currency: string): string {
  return `${currency} ${formatMinorUnitsMajor(minorAmount, currency)}`
}

/**
 * 脱敏并校验物流运单号（E3-10 / UI-PAY-04）：
 * - 严格匹配 order_lite.tracking_number 合法字符集 `^[A-Za-z0-9][A-Za-z0-9 ._/-]{2,63}$`；
 * - 强制拦截 13–19 位银行卡号 PAN、邮箱地址、URL、脚本标签及各类 API 密钥前缀；
 * - 支持 `maskMiddle: true` 中间位隐私掩码（保留前 4 位与后 4 位）。
 */
export function sanitizeTrackingNumber(raw: string | undefined, options?: { readonly maskMiddle?: boolean }): string | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed.length < 3 || trimmed.length > 64) return null
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._/-]{2,63}$/.test(trimmed)) return null
  if (/(?<!\d)\d{13,19}(?!\d)/.test(trimmed)) return null
  if (/^(?:sk_|rk_|whsec_|pk_)/i.test(trimmed)) return null
  if (/\b(?:Bearer|http|https|node_modules)\b/i.test(trimmed)) return null

  if (options?.maskMiddle) {
    if (trimmed.length > 8) {
      return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`
    }
    if (trimmed.length > 2) {
      return `${trimmed.slice(0, 1)}****${trimmed.slice(-1)}`
    }
    return '****'
  }

  return trimmed
}

/**
 * 争议态严格隐私剥离器（E4-04 / UI-PAY-04）：
 * 仅白名单提取经安全格式校验的争议参考编号与案件登记时间，
 * 100% 剥离商户内部证据清单（evidenceChecklist / evidence_checklist）、商户辩护材料、内部风险评分、举证截止时间及商户备注。
 */
export function stripMerchantDisputeInternals(raw: Readonly<Record<string, unknown>>): {
  readonly disputeCaseRef?: string
  readonly disputeOpenedAtLabel?: string
} {
  const rawRef = typeof raw.disputeCaseRef === 'string' ? raw.disputeCaseRef.trim() : ''
  const safeRef = /^[A-Za-z0-9_:-]{3,40}$/.test(rawRef) ? rawRef : undefined

  const rawOpened = typeof raw.disputeOpenedAtLabel === 'string' ? raw.disputeOpenedAtLabel.trim() : ''
  const safeOpened = rawOpened.length > 0 && rawOpened.length <= 48 && /^[A-Za-z0-9 +:/._-]{4,48}$/.test(rawOpened) ? rawOpened : undefined

  return {
    ...(safeRef !== undefined ? { disputeCaseRef: safeRef } : {}),
    ...(safeOpened !== undefined ? { disputeOpenedAtLabel: safeOpened } : {}),
  }
}

/**
 * 解析订单 5 阶段里程碑时间线（定金 → 生产 → 尾款 → 发货 → 完成）。
 */
export function resolveOrderMilestoneTimeline(
  state: BuyerAfterAcState,
  locale: SiteLocale,
  overrides?: Partial<Readonly<Record<BuyerOrderMilestoneStageId, BuyerMilestoneStageStatus>>>,
): readonly BuyerOrderMilestoneStageView[] {
  const copy = getBuyerAfterAcCopy(locale)

  const defaultByState: Readonly<Record<BuyerAfterAcState, Readonly<Record<BuyerOrderMilestoneStageId, BuyerMilestoneStageStatus>>>> = {
    after: { deposit: 'done', production: 'active', balance: 'pending', shipped: 'pending', complete: 'pending' },
    refund: { deposit: 'done', production: 'active', balance: 'pending', shipped: 'pending', complete: 'pending' },
    fullrefund: { deposit: 'done', production: 'pending', balance: 'pending', shipped: 'pending', complete: 'pending' },
    refundpdf: { deposit: 'done', production: 'pending', balance: 'pending', shipped: 'pending', complete: 'pending' },
    dispute: { deposit: 'done', production: 'active', balance: 'pending', shipped: 'pending', complete: 'pending' },
    balance: { deposit: 'done', production: 'done', balance: 'active', shipped: 'pending', complete: 'pending' },
    balpay: { deposit: 'done', production: 'done', balance: 'active', shipped: 'pending', complete: 'pending' },
    balpending: { deposit: 'done', production: 'done', balance: 'active', shipped: 'pending', complete: 'pending' },
    balpaid: { deposit: 'done', production: 'done', balance: 'done', shipped: 'active', complete: 'pending' },
    tracking: { deposit: 'done', production: 'done', balance: 'done', shipped: 'active', complete: 'pending' },
    shipped: { deposit: 'done', production: 'done', balance: 'done', shipped: 'done', complete: 'active' },
    complete: { deposit: 'done', production: 'done', balance: 'done', shipped: 'done', complete: 'done' },
  }

  const labelByStage: Readonly<Record<BuyerOrderMilestoneStageId, string>> = {
    deposit: copy.stageDeposit,
    production: copy.stageProduction,
    balance: copy.stageBalance,
    shipped: copy.stageShipped,
    complete: copy.stageComplete,
  }

  const base = defaultByState[state]
  return BUYER_ORDER_MILESTONE_STAGES.map((id) => ({
    id,
    label: labelByStage[id],
    status: overrides?.[id] ?? base[id],
  }))
}

interface TrustedPspChannelInfo {
  readonly connected: boolean
  readonly domain: string
  readonly href: string
}

function parseTrustedHostedPspUrl(rawUrl: string | undefined, expectedBaseDomain: string, allowed: boolean): TrustedPspChannelInfo {
  if (!allowed || !rawUrl) {
    return { connected: false, domain: expectedBaseDomain, href: '' }
  }
  try {
    const parsed = new URL(rawUrl.trim())
    if (parsed.protocol !== 'https:') {
      return { connected: false, domain: expectedBaseDomain, href: '' }
    }
    const host = parsed.hostname.toLowerCase()
    const rootDomain = expectedBaseDomain.replace(/^(?:www|checkout)\./, '')
    if (host === expectedBaseDomain || host === rootDomain || host.endsWith(`.${rootDomain}`)) {
      return { connected: true, domain: host, href: parsed.toString() }
    }
    return { connected: false, domain: expectedBaseDomain, href: '' }
  } catch {
    return { connected: false, domain: expectedBaseDomain, href: '' }
  }
}

// 组件专属补充样式：严格使用 Tokens v2 CSS 变量（零硬编码十六进制色值、零 100vw、>=44px 触控目标、@container 自适应、A4 打印与 prefers-reduced-motion 降级）。
const AFTER_AC_EXTRA_CSS = [
  '/* quote-ac-after-css-start */',
  '.bt-after-ac-root {',
  '  display: grid;',
  '  gap: 1.25rem;',
  '  min-inline-size: 0;',
  '  container: after-order / inline-size;',
  '}',
  '.bt-after-card {',
  '  inline-size: 100%;',
  '  max-inline-size: 52rem;',
  '  margin-inline: auto;',
  '  min-inline-size: 0;',
  '  overflow-wrap: anywhere;',
  '}',
  '.bt-after-card :is(h1, h2, h3) { text-wrap: balance; }',
  '.bt-after-timeline {',
  '  display: grid;',
  '  grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr));',
  '  gap: 0.5rem;',
  '  list-style: none;',
  '  padding: 0;',
  '  margin-block: 1rem;',
  '}',
  '.bt-after-grid-2 {',
  '  display: grid;',
  '  gap: 1rem;',
  '  min-inline-size: 0;',
  '}',
  '@container after-order (inline-size > 44rem) {',
  '  .bt-after-grid-2 { grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr); align-items: start; }',
  '}',
  '.bt-after-polling-box {',
  '  display: flex;',
  '  flex-wrap: wrap;',
  '  align-items: center;',
  '  gap: 0.75rem;',
  '  border: 1px solid var(--bt-warning);',
  '  background: var(--bt-warning-bg);',
  '  color: var(--bt-text);',
  '  border-radius: var(--bt-radius-md);',
  '  padding-block: 0.9rem;',
  '  padding-inline: 1rem;',
  '  margin-block: 0.85rem;',
  '}',
  '.bt-after-pulse {',
  '  inline-size: 0.75rem;',
  '  block-size: 0.75rem;',
  '  border-radius: 999px;',
  '  background: var(--bt-warning);',
  '  flex-shrink: 0;',
  '  animation: bt-after-blink 1.6s ease-in-out infinite;',
  '}',
  '@keyframes bt-after-blink {',
  '  0%, 100% { opacity: 1; }',
  '  50% { opacity: 0.35; }',
  '}',
  '@media (prefers-reduced-motion: reduce) {',
  '  .bt-after-pulse { animation: none; }',
  '}',
  '.bt-after-psp-grid {',
  '  display: grid;',
  '  gap: 0.75rem;',
  '  margin-block: 0.85rem;',
  '}',
  '.bt-after-psp-card {',
  '  display: grid;',
  '  gap: 0.65rem;',
  '  border: 1px solid var(--bt-border);',
  '  border-radius: var(--bt-radius-md);',
  '  background: var(--bt-surface);',
  '  padding-block: 0.9rem;',
  '  padding-inline: 1rem;',
  '}',
  '.bt-after-dialog {',
  '  inline-size: min(100% - 2rem, 32rem);',
  '  border: 1px solid var(--bt-border);',
  '  border-radius: var(--bt-radius-lg);',
  '  background: var(--bt-bg);',
  '  color: var(--bt-text);',
  '  padding-block: 1.25rem;',
  '  padding-inline: 1.25rem;',
  '  overscroll-behavior: contain;',
  '}',
  '.bt-after-a4-sheet {',
  '  inline-size: 100%;',
  '  max-inline-size: 210mm;',
  '  margin-inline: auto;',
  '  background: var(--bt-bg);',
  '  border: 1px solid var(--bt-border);',
  '  padding-block: 1.5rem;',
  '  padding-inline: 1.5rem;',
  '  min-inline-size: 0;',
  '  overflow-wrap: anywhere;',
  '}',
  '.bt-after-a4-header {',
  '  display: flex;',
  '  flex-wrap: wrap;',
  '  justify-content: space-between;',
  '  align-items: flex-start;',
  '  gap: 1rem;',
  '  padding-block-end: 1rem;',
  '  margin-block-end: 1rem;',
  '  border-block-end: 2px solid var(--bt-border);',
  '}',
  '.bt-after-qr-box {',
  '  display: inline-flex;',
  '  flex-direction: column;',
  '  align-items: center;',
  '  gap: 0.4rem;',
  '  margin: 0;',
  '  padding-block: 0.65rem;',
  '  padding-inline: 0.75rem;',
  '  border: 1px dashed var(--bt-border);',
  '  border-radius: var(--bt-radius-sm);',
  '  background: var(--bt-surface);',
  '  color: var(--bt-text);',
  '}',
  '.bt-after-ac-root :where(.bt-btn, button) { min-block-size: var(--bt-target-min, 44px); }',
  '@page { size: A4; margin: 12mm; }',
  '@media print {',
  '  .bt-header, .bt-footer, .bt-mobile-sticky-bar, .bt-skip-link, .bt-no-print { display: none !important; }',
  '  body { background: var(--bt-bg); padding-block-end: 0 !important; }',
  '  .bt-main { padding-block: 0; }',
  '  .bt-container { max-inline-size: 210mm; padding-inline: 0; }',
  '  .bt-after-a4-sheet { max-inline-size: 210mm; border: 0; padding-block: 0; padding-inline: 0; }',
  '}',
  '/* quote-ac-after-css-end */',
].join('\n')

function buildAfterInlineJs(params: { readonly hasLeaveDialog: boolean; readonly hasPrintTrigger: boolean }): string {
  if (!params.hasLeaveDialog && !params.hasPrintTrigger) return ''
  const chunks: string[] = ['(()=>{']

  if (params.hasPrintTrigger) {
    chunks.push(
      `document.querySelector('[data-print-trigger]')?.addEventListener('click',()=>{if(typeof window!=='undefined'&&typeof window.print==='function'){window.print();}});`,
    )
  }

  if (params.hasLeaveDialog) {
    chunks.push(
      `const dialog=document.getElementById('balance-leave-dialog');`,
      `if(dialog){`,
      `let lastInvoker=null;`,
      `const providerEl=dialog.querySelector('[data-leave-provider-name]');`,
      `const domainEl=dialog.querySelector('[data-leave-target-domain]');`,
      `const confirmEl=dialog.querySelector('[data-leave-confirm]');`,
      `const applyInvoker=(btn)=>{`,
      `const prov=btn.getAttribute('data-psp-provider')||'';`,
      `const dom=btn.getAttribute('data-psp-domain')||'';`,
      `const url=btn.getAttribute('data-psp-url')||'';`,
      `if(providerEl&&prov)providerEl.textContent=prov;`,
      `if(domainEl&&dom)domainEl.textContent=dom;`,
      `if(confirmEl&&url)confirmEl.setAttribute('href',url);`,
      `};`,
      `const openModal=(btn)=>{`,
      `if(!btn||btn.disabled)return;`,
      `lastInvoker=btn;`,
      `applyInvoker(btn);`,
      `if(typeof dialog.showModal==='function'&&!dialog.open){dialog.showModal();}`,
      `};`,
      `document.querySelectorAll('[data-leave-trigger]').forEach(btn=>{`,
      `btn.addEventListener('click',e=>{e.preventDefault();openModal(btn);});`,
      `});`,
      `dialog.querySelector('[data-leave-cancel]')?.addEventListener('click',e=>{e.preventDefault();if(typeof dialog.close==='function')dialog.close('cancel');});`,
      `if(typeof HTMLDialogElement!=='undefined'&&!('closedBy' in HTMLDialogElement.prototype)){`,
      `dialog.addEventListener('click',e=>{if(e.target!==dialog||typeof dialog.getBoundingClientRect!=='function')return;const r=dialog.getBoundingClientRect();const inside=r.top<=e.clientY&&e.clientY<=r.top+r.height&&r.left<=e.clientX&&e.clientX<=r.left+r.width;if(!inside&&r.width>0&&r.height>0)dialog.close('');});`,
      `}`,
      `dialog.addEventListener('close',()=>{`,
      `dialog.returnValue='';`,
      `if(lastInvoker&&document.activeElement!==lastInvoker&&typeof lastInvoker.focus==='function'){lastInvoker.focus();}`,
      `});`,
      `}`,
    )
  }

  chunks.push('})();')
  return chunks.join('')
}

function renderMilestoneTimelineHtml(
  state: BuyerAfterAcState,
  locale: SiteLocale,
  overrides?: Partial<Readonly<Record<BuyerOrderMilestoneStageId, BuyerMilestoneStageStatus>>>,
): string {
  const copy = getBuyerAfterAcCopy(locale)
  const stages = resolveOrderMilestoneTimeline(state, locale, overrides)
  const isShippedHighlighted = state === 'tracking' || state === 'shipped' || state === 'complete'

  const itemsHtml = stages
    .map((stage) => {
      const cls = stage.status === 'done' ? 'bt-step bt-step-done' : stage.status === 'active' ? 'bt-step bt-step-active' : 'bt-step'
      const shippedAttr = stage.id === 'shipped' && isShippedHighlighted ? ' data-shipped-node="true"' : ''
      return `<li class="${cls}" data-milestone-stage="${escapeHtml(stage.id)}" data-milestone-status="${escapeHtml(stage.status)}"${shippedAttr}>${escapeHtml(stage.label)}</li>`
    })
    .join('')

  return `<ol class="bt-steps bt-after-timeline" aria-label="${escapeHtml(copy.timelineAriaLabel)}" data-order-milestone-timeline="true">${itemsHtml}</ol>`
}

function renderRefundQrPlaceholderHtml(copy: BuyerAfterAcCopy, verificationCode: string, verificationPath: string): string {
  return [
    `<figure class="bt-after-qr-box" data-platform-verify-qr="true">`,
    `<svg viewBox="0 0 96 96" width="88" height="88" role="img" aria-labelledby="after-refund-qr-title">`,
    `<title id="after-refund-qr-title">${escapeHtml(copy.qrSvgTitle)}</title>`,
    `<rect x="4" y="4" width="88" height="88" rx="6" fill="none" stroke="currentColor" stroke-width="2"/>`,
    `<rect x="12" y="12" width="24" height="24" fill="none" stroke="currentColor" stroke-width="4"/>`,
    `<rect x="19" y="19" width="10" height="10" fill="currentColor"/>`,
    `<rect x="60" y="12" width="24" height="24" fill="none" stroke="currentColor" stroke-width="4"/>`,
    `<rect x="67" y="19" width="10" height="10" fill="currentColor"/>`,
    `<rect x="12" y="60" width="24" height="24" fill="none" stroke="currentColor" stroke-width="4"/>`,
    `<rect x="19" y="67" width="10" height="10" fill="currentColor"/>`,
    `<rect x="44" y="44" width="10" height="10" fill="currentColor"/>`,
    `<rect x="60" y="46" width="8" height="8" fill="currentColor"/>`,
    `<rect x="74" y="58" width="10" height="10" fill="currentColor"/>`,
    `<rect x="46" y="66" width="10" height="16" fill="currentColor"/>`,
    `<rect x="62" y="72" width="20" height="10" fill="currentColor"/>`,
    `</svg>`,
    `<figcaption class="bt-field-hint" style="text-align:center;max-inline-size:13rem">`,
    `<strong style="display:block;color:var(--bt-text)">${escapeHtml(copy.qrSectionLabel)}</strong>`,
    `<span>${escapeHtml(copy.qrCaptionPrefix)}</span>`,
    `<span class="bt-mono" style="display:block;margin-block-start:0.2rem">${escapeHtml(verificationCode)}</span>`,
    `<span class="bt-mono" style="display:block;font-size:0.74rem">${escapeHtml(verificationPath)}</span>`,
    `</figcaption>`,
    `</figure>`,
  ].join('\n')
}

function resolveBalanceBreakdownAmounts(input: BuyerAfterAcPageInput): {
  readonly currency: string
  readonly totalDisplay: string
  readonly depositDisplay: string
  readonly balanceDisplay: string
} {
  const currency = input.currency && /^[A-Z]{3}$/.test(input.currency) ? input.currency : 'USD'
  const totalMinor = input.totalOrderAmountMinor !== undefined ? safeInt(input.totalOrderAmountMinor, 'totalOrderAmountMinor') : 0
  const depositMinor = input.depositPaidMinor !== undefined ? safeInt(input.depositPaidMinor, 'depositPaidMinor') : 0
  const derivedBalanceMinor =
    input.balanceDueMinor !== undefined
      ? safeInt(input.balanceDueMinor, 'balanceDueMinor')
      : Math.max(0, subtract(money(totalMinor, currency), money(depositMinor, currency)).amount)

  return {
    currency,
    totalDisplay: formatCurrencyMinorDisplay(totalMinor, currency),
    depositDisplay: formatCurrencyMinorDisplay(depositMinor, currency),
    balanceDisplay: formatCurrencyMinorDisplay(derivedBalanceMinor, currency),
  }
}

function renderBalanceBreakdownHtml(copy: BuyerAfterAcCopy, amounts: ReturnType<typeof resolveBalanceBreakdownAmounts>, isSettled: boolean): string {
  const balanceRowLabel = isSettled ? copy.settledBalanceLabel : copy.remainingBalanceLabel
  return [
    `<section class="bt-card" aria-label="${escapeHtml(copy.balanceBreakdownHeading)}" data-balance-breakdown="true">`,
    `<h2 style="margin-block-start:0">${escapeHtml(copy.balanceBreakdownHeading)}</h2>`,
    `<dl class="bt-kv-list">`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.orderTotalLabel)}</dt><dd class="bt-mono" data-order-total-amount="true">${escapeHtml(amounts.totalDisplay)}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.depositDeductedLabel)}</dt><dd class="bt-mono" data-deposit-deducted-amount="true">- ${escapeHtml(amounts.depositDisplay)}</dd></div>`,
    `<div class="bt-kv-row"><dt><strong>${escapeHtml(balanceRowLabel)}</strong></dt><dd class="bt-mono" data-balance-due-amount="true"><strong>${escapeHtml(amounts.balanceDisplay)}</strong></dd></div>`,
    `</dl>`,
    `</section>`,
  ].join('\n')
}

function renderLogisticsCardHtml(copy: BuyerAfterAcCopy, input: BuyerAfterAcPageInput): string {
  const safeWaybill = sanitizeTrackingNumber(input.trackingNumber, { maskMiddle: input.maskTrackingNumber === true })
  const waybillText = safeWaybill ?? copy.waybillPendingPlaceholder
  return [
    `<div class="bt-card" style="margin-block:1rem" data-logistics-tracking-card="true">`,
    `<dl class="bt-kv-list">`,
    input.carrierName
      ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.carrierLabel)}</dt><dd data-carrier-name="true">${escapeHtml(input.carrierName)}</dd></div>`
      : '',
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.waybillLabel)}</dt><dd class="bt-mono" data-waybill-number="true">${escapeHtml(waybillText)}</dd></div>`,
    input.shippingMethodLabel
      ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.shippingMethodLabel)}</dt><dd>${escapeHtml(input.shippingMethodLabel)}</dd></div>`
      : '',
    input.shippedAtLabel
      ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.shippedAtLabel)}</dt><dd class="bt-mono">${escapeHtml(input.shippedAtLabel)}</dd></div>`
      : '',
    input.estimatedArrivalLabel
      ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.etaLabel)}</dt><dd class="bt-mono">${escapeHtml(input.estimatedArrivalLabel)}</dd></div>`
      : '',
    `</dl>`,
    `</div>`,
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * UI-PAY-04 (`QUOTE-PAY-AC-AFTER-STATES`) 买家售后、退款、中性争议、尾款四态与订单进度 12 状态模块化渲染器。
 */
export function renderBuyerAfterAcPage(input: BuyerAfterAcPageInput): RenderedBuyerPageArtifact {
  const copy = getBuyerAfterAcCopy(input.locale)
  const state: BuyerAfterAcState = input.state ?? 'after'
  const rawSlug = input.quoteToken ?? ''
  const routeSlug = /^[A-Za-z0-9_-]{3,64}$/.test(rawSlug) ? rawSlug : 'order'
  const orderRoutePath = sanitizeSafeInternalHref(input.orderRoutePath, `/q/${routeSlug}/order`)
  const versionSuffix = input.versionLabel ? ` (${input.versionLabel})` : ''
  const piDisplay = `${input.piNumber}${versionSuffix}`
  const orderDisplay = input.orderNumber ?? `ORD-${input.piNumber}`
  const contactHref = sanitizeSafeInternalHref(input.contactSalesHref, '/inquiry')
  const timelineHtml = renderMilestoneTimelineHtml(state, input.locale, input.milestoneOverrides)

  // ============================================================================
  // 1. dispute：中性争议处理态（E4-04）—— 强制剥离所有商户内部证据清单、辩护材料、风险评分与备注！
  // ============================================================================
  if (state === 'dispute') {
    const strippedDispute = stripMerchantDisputeInternals(input as unknown as Readonly<Record<string, unknown>>)
    const safeCaseRef = strippedDispute.disputeCaseRef ?? `DSP-${input.piNumber}`
    const supportHref = sanitizeSafeInternalHref(input.disputeSupportHref ?? input.contactSalesHref, '/inquiry')

    const disputeMainHtml = [
      `<div class="bt-after-ac-root" data-after-ac-root data-after-state="dispute" data-order-route="${escapeHtml(orderRoutePath)}">`,
      `<section id="after-main-card" class="bt-card bt-after-card" data-neutral-dispute-card="true">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowDispute)}</p>`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-warning">${escapeHtml(copy.disputeBadge)}</span>`,
      `<span class="bt-badge bt-mono">${escapeHtml(piDisplay)}</span>`,
      `</div>`,
      `<h1 style="margin-block-start:0.65rem">${escapeHtml(copy.disputeTitle)}</h1>`,
      timelineHtml,
      `<div class="bt-alert bt-alert-warning" role="status" data-dispute-neutral-notice="true">`,
      `<strong>${escapeHtml(copy.disputeNeutralHeading)}</strong>`,
      `<p style="margin:0.35rem 0 0">${escapeHtml(copy.disputeNeutralBody)}</p>`,
      `</div>`,
      `<dl class="bt-kv-list" style="margin-block:1rem">`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.disputeRefLabel)}</dt><dd class="bt-mono" data-dispute-ref="true">${escapeHtml(safeCaseRef)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.piNoLabel)}</dt><dd class="bt-mono">${escapeHtml(piDisplay)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.orderNoLabel)}</dt><dd class="bt-mono">${escapeHtml(orderDisplay)}</dd></div>`,
      strippedDispute.disputeOpenedAtLabel
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.disputeOpenedAtLabel)}</dt><dd class="bt-mono">${escapeHtml(strippedDispute.disputeOpenedAtLabel)}</dd></div>`
        : '',
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.sellerEntityLabel)}</dt><dd>${escapeHtml(input.legalEntityName)}</dd></div>`,
      `</dl>`,
      `<div class="bt-actions">`,
      `<a class="bt-btn bt-btn-primary" href="${escapeHtml(supportHref)}" data-primary-action="contact-dispute-support">${escapeHtml(copy.disputeContactSupportCta)}</a>`,
      `</div>`,
      `</section>`,
      `</div>`,
    ]
      .filter(Boolean)
      .join('\n')

    return renderBuyerShellDocument({
      pageId: 'P04_PAYMENT_OUTCOME',
      figmaNodeId: '237:128235',
      title: `${copy.disputeTitle} · ${input.piNumber}`,
      description: copy.disputeNeutralHeading,
      noindex: true,
      shell: { ...input, activeNav: 'payment', includeStickyMobileBar: false },
      mainHtml: disputeMainHtml,
      extraCss: AFTER_AC_EXTRA_CSS,
    })
  }

  // ============================================================================
  // 2. refund / fullrefund / refundpdf（E4-03 原路退回说明、无损金额格式化、退款确认单 PDF + p6refund）
  // ============================================================================
  if (state === 'refund' || state === 'fullrefund' || state === 'refundpdf') {
    const currency = input.currency && /^[A-Z]{3}$/.test(input.currency) ? input.currency : 'USD'
    const paidMinor =
      input.paidAmountMinor !== undefined
        ? safeInt(input.paidAmountMinor, 'paidAmountMinor')
        : input.depositPaidMinor !== undefined
          ? safeInt(input.depositPaidMinor, 'depositPaidMinor')
          : 0
    const refundMinor =
      state === 'fullrefund'
        ? input.refundAmountMinor !== undefined && safeInt(input.refundAmountMinor, 'refundAmountMinor') >= paidMinor
          ? safeInt(input.refundAmountMinor, 'refundAmountMinor')
          : paidMinor > 0
            ? paidMinor
            : safeInt(input.refundAmountMinor ?? 0, 'refundAmountMinor')
        : safeInt(input.refundAmountMinor ?? paidMinor, 'refundAmountMinor')

    const retainedMinor = Math.max(0, subtract(money(paidMinor, currency), money(Math.min(paidMinor, refundMinor), currency)).amount)
    const refundDisplay = formatCurrencyMinorDisplay(refundMinor, currency)
    const paidDisplay = formatCurrencyMinorDisplay(paidMinor, currency)
    const retainedDisplay = formatCurrencyMinorDisplay(retainedMinor, currency)

    const refundNo = input.refundNumber ?? `RF-${input.piNumber}`
    const refundPdfHref = sanitizeSafeInternalHref(input.refundPdfHref, '#after-main-card')
    const refundViewHref = input.refundViewHref ? sanitizeSafeInternalHref(input.refundViewHref, '#after-main-card') : null
    const isFull = state === 'fullrefund' || (paidMinor > 0 && refundMinor >= paidMinor)
    const variantAttr = input.refundChannelVariant === 'p6refund' ? ' data-refund-variant="p6refund"' : ''

    if (state === 'refundpdf') {
      const verifyCode = input.verificationCode ?? `VRF-${refundNo}`
      const verifyPath = input.verificationPath ?? `/_api/invoice-verify/${encodeURIComponent(verifyCode)}`

      const refundPdfMainHtml = [
        `<div class="bt-after-ac-root" data-after-ac-root data-after-state="refundpdf" data-order-route="${escapeHtml(orderRoutePath)}"${variantAttr}>`,
        `<article id="after-main-card" class="bt-card bt-after-a4-sheet" data-official-refund-doc="true" data-print-format="A4">`,
        `<div class="bt-after-a4-header">`,
        `<div>`,
        `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowRefundPdf)}</p>`,
        `<div class="bt-chip-row" style="margin-block-start:0">`,
        `<span class="bt-badge bt-badge-success">${escapeHtml(copy.refundPdfBadge)}</span>`,
        `<span class="bt-badge bt-mono" data-refund-number="true">${escapeHtml(refundNo)}</span>`,
        `</div>`,
        `<h1 style="margin-block-start:0.65rem">${escapeHtml(copy.refundPdfTitle)}</h1>`,
        `<p class="bt-kpi-value bt-mono" style="margin-block:0.5rem 0" data-refund-amount="true">${escapeHtml(refundDisplay)}</p>`,
        `</div>`,
        renderRefundQrPlaceholderHtml(copy, verifyCode, verifyPath),
        `</div>`,
        timelineHtml,
        `<div class="bt-alert bt-alert-success" data-original-route-notice="true">`,
        `<strong>${escapeHtml(copy.refundOriginalRouteTitle)}</strong>`,
        `<p style="margin:0.35rem 0 0">${escapeHtml(copy.refundOriginalRouteBody)}</p>`,
        `</div>`,
        `<dl class="bt-kv-list" style="margin-block:1rem">`,
        `<div class="bt-kv-row"><dt>${escapeHtml(copy.refundNoLabel)}</dt><dd class="bt-mono">${escapeHtml(refundNo)}</dd></div>`,
        `<div class="bt-kv-row"><dt>${escapeHtml(copy.piNoLabel)}</dt><dd class="bt-mono">${escapeHtml(piDisplay)}</dd></div>`,
        `<div class="bt-kv-row"><dt>${escapeHtml(copy.refundTypeLabel)}</dt><dd>${escapeHtml(isFull ? copy.refundTypeFull : copy.refundTypePartial)}</dd></div>`,
        `<div class="bt-kv-row"><dt>${escapeHtml(copy.refundAmountLabel)}</dt><dd class="bt-mono">${escapeHtml(refundDisplay)}</dd></div>`,
        paidMinor > 0
          ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.originalPaidAmountLabel)}</dt><dd class="bt-mono">${escapeHtml(paidDisplay)}</dd></div>`
          : '',
        `<div class="bt-kv-row"><dt>${escapeHtml(copy.sellerEntityLabel)}</dt><dd>${escapeHtml(input.legalEntityName)}</dd></div>`,
        input.buyerCompany ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.buyerOrgLabel)}</dt><dd>${escapeHtml(input.buyerCompany)}</dd></div>` : '',
        input.originalPaymentMethodLabel
          ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.originalChannelLabel)}</dt><dd>${escapeHtml(input.originalPaymentMethodLabel)}</dd></div>`
          : '',
        input.refundedAtLabel
          ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.refundedAtLabel)}</dt><dd class="bt-mono">${escapeHtml(input.refundedAtLabel)}</dd></div>`
          : '',
        input.refundReasonSummary
          ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.refundReasonLabel)}</dt><dd>${escapeHtml(input.refundReasonSummary)}</dd></div>`
          : '',
        `</dl>`,
        `<div class="bt-actions bt-no-print">`,
        `<a class="bt-btn bt-btn-primary" href="${escapeHtml(refundPdfHref)}" download data-primary-action="download-refund-pdf" data-refund-pdf-link="true">${escapeHtml(copy.refundDownloadPdfCta)}</a>`,
        `<button type="button" class="bt-btn bt-btn-secondary" data-print-trigger="true">${escapeHtml(copy.refundPrintCta)}</button>`,
        `</div>`,
        `</article>`,
        `</div>`,
      ]
        .filter(Boolean)
        .join('\n')

      return renderBuyerShellDocument({
        pageId: 'P04_PAYMENT_OUTCOME',
        figmaNodeId: '237:128187',
        title: `${copy.refundPdfTitle} · ${refundNo}`,
        description: copy.refundOriginalRouteTitle,
        noindex: true,
        shell: { ...input, activeNav: 'payment', includeStickyMobileBar: false },
        mainHtml: refundPdfMainHtml,
        extraCss: AFTER_AC_EXTRA_CSS,
        inlineJs: buildAfterInlineJs({ hasLeaveDialog: false, hasPrintTrigger: true }),
      })
    }

    const badgeText = state === 'fullrefund' ? copy.refundFullBadge : copy.refundPartialBadge
    const headingText = state === 'fullrefund' ? copy.refundFullTitle : copy.refundPartialTitle
    const figmaNodeId = input.refundChannelVariant === 'p6refund' ? '254:60510' : state === 'fullrefund' ? '237:128135' : '237:128085'

    const refundMainHtml = [
      `<div class="bt-after-ac-root" data-after-ac-root data-after-state="${escapeHtml(state)}" data-order-route="${escapeHtml(orderRoutePath)}"${variantAttr}>`,
      `<section id="after-main-card" class="bt-card bt-after-card">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowRefund)}</p>`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-success">${escapeHtml(badgeText)}</span>`,
      input.refundChannelVariant === 'p6refund' ? `<span class="bt-badge bt-badge-warning">${escapeHtml(copy.refundP6Badge)}</span>` : '',
      `<span class="bt-badge bt-mono" data-refund-number="true">${escapeHtml(refundNo)}</span>`,
      `</div>`,
      `<h1 style="margin-block-start:0.65rem">${escapeHtml(headingText)}</h1>`,
      `<p class="bt-kpi-value bt-mono" data-refund-amount="true">${escapeHtml(refundDisplay)}</p>`,
      timelineHtml,
      `<div class="bt-alert bt-alert-success" data-original-route-notice="true">`,
      `<strong>${escapeHtml(copy.refundOriginalRouteTitle)}</strong>`,
      `<p style="margin:0.35rem 0 0">${escapeHtml(copy.refundOriginalRouteBody)}</p>`,
      `</div>`,
      `<dl class="bt-kv-list" style="margin-block:1rem">`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.refundNoLabel)}</dt><dd class="bt-mono">${escapeHtml(refundNo)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.piNoLabel)}</dt><dd class="bt-mono">${escapeHtml(piDisplay)}</dd></div>`,
      paidMinor > 0
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.originalPaidAmountLabel)}</dt><dd class="bt-mono">${escapeHtml(paidDisplay)}</dd></div>`
        : '',
      state === 'refund' && paidMinor > 0
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.retainedAmountLabel)}</dt><dd class="bt-mono">${escapeHtml(retainedDisplay)}</dd></div>`
        : '',
      input.originalPaymentMethodLabel
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.originalChannelLabel)}</dt><dd>${escapeHtml(input.originalPaymentMethodLabel)}</dd></div>`
        : '',
      input.refundedAtLabel
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.refundedAtLabel)}</dt><dd class="bt-mono">${escapeHtml(input.refundedAtLabel)}</dd></div>`
        : '',
      input.refundReasonSummary
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.refundReasonLabel)}</dt><dd>${escapeHtml(input.refundReasonSummary)}</dd></div>`
        : '',
      `</dl>`,
      `<div class="bt-actions">`,
      `<a class="bt-btn bt-btn-primary" href="${escapeHtml(refundPdfHref)}" download data-primary-action="download-refund-pdf" data-refund-pdf-link="true">${escapeHtml(copy.refundDownloadPdfCta)}</a>`,
      refundViewHref ? `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(refundViewHref)}">${escapeHtml(copy.refundOpenPdfViewCta)}</a>` : '',
      `</div>`,
      `</section>`,
      `</div>`,
    ]
      .filter(Boolean)
      .join('\n')

    return renderBuyerShellDocument({
      pageId: 'P04_PAYMENT_OUTCOME',
      figmaNodeId,
      title: `${headingText} · ${input.piNumber}`,
      description: copy.refundOriginalRouteTitle,
      noindex: true,
      shell: { ...input, activeNav: 'payment', includeStickyMobileBar: false },
      mainHtml: refundMainHtml,
      extraCss: AFTER_AC_EXTRA_CSS,
    })
  }

  // ============================================================================
  // 3. tracking / shipped（E3-10 物流承运商、脱敏安全运单号与发货里程碑）
  // ============================================================================
  if (state === 'tracking' || state === 'shipped') {
    const isTracking = state === 'tracking'
    const badgeText = isTracking ? copy.trackingBadge : copy.shippedBadge
    const headingText = isTracking ? copy.trackingTitle : copy.shippedTitle
    const introText = isTracking ? copy.trackingIntro : copy.shippedIntro
    const primaryActionId = isTracking ? 'refresh-tracking-status' : 'view-shipment-progress'
    const primaryCtaText = isTracking ? copy.trackingRefreshCta : copy.shippedViewProgressCta
    const primaryHref = sanitizeSafeInternalHref(input.statusRefreshHref ?? orderRoutePath, '#after-main-card')

    const logisticsMainHtml = [
      `<div class="bt-after-ac-root" data-after-ac-root data-after-state="${escapeHtml(state)}" data-order-route="${escapeHtml(orderRoutePath)}">`,
      `<section id="after-main-card" class="bt-card bt-after-card">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowOrderProgress)}</p>`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-success">${escapeHtml(badgeText)}</span>`,
      `<span class="bt-badge bt-mono">${escapeHtml(piDisplay)}</span>`,
      `</div>`,
      `<h1 style="margin-block-start:0.65rem">${escapeHtml(headingText)}</h1>`,
      `<p class="bt-subtitle">${escapeHtml(introText)}</p>`,
      timelineHtml,
      renderLogisticsCardHtml(copy, input),
      `<dl class="bt-kv-list" style="margin-block:1rem">`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.orderNoLabel)}</dt><dd class="bt-mono">${escapeHtml(orderDisplay)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.piNoLabel)}</dt><dd class="bt-mono">${escapeHtml(piDisplay)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.sellerEntityLabel)}</dt><dd>${escapeHtml(input.legalEntityName)}</dd></div>`,
      `</dl>`,
      `<div class="bt-actions">`,
      `<a class="bt-btn bt-btn-primary" href="${escapeHtml(primaryHref)}" data-primary-action="${primaryActionId}">${escapeHtml(primaryCtaText)}</a>`,
      `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(contactHref)}">${escapeHtml(copy.contactSalesCta)}</a>`,
      `</div>`,
      `</section>`,
      `</div>`,
    ].join('\n')

    return renderBuyerShellDocument({
      pageId: 'P04_PAYMENT_OUTCOME',
      figmaNodeId: isTracking ? '237:128285' : '237:128371',
      title: `${headingText} · ${input.piNumber}`,
      description: introText,
      noindex: true,
      shell: { ...input, activeNav: 'payment', includeStickyMobileBar: false },
      mainHtml: logisticsMainHtml,
      extraCss: AFTER_AC_EXTRA_CSS,
    })
  }

  const amounts = resolveBalanceBreakdownAmounts(input)

  // ============================================================================
  // 4. balance：待付尾款通知与已付定金抵扣明细
  // ============================================================================
  if (state === 'balance') {
    const checkoutHref = sanitizeSafeInternalHref(input.balanceCheckoutHref, `${orderRoutePath}?state=balpay`)

    const balanceMainHtml = [
      `<div class="bt-after-ac-root" data-after-ac-root data-after-state="balance" data-order-route="${escapeHtml(orderRoutePath)}">`,
      `<section id="after-main-card" class="bt-card bt-after-card">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowBalance)}</p>`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-warning">${escapeHtml(copy.balanceBadge)}</span>`,
      `<span class="bt-badge bt-mono">${escapeHtml(piDisplay)}</span>`,
      input.balanceMilestoneLabel ? `<span class="bt-badge">${escapeHtml(input.balanceMilestoneLabel)}</span>` : '',
      `</div>`,
      `<h1 style="margin-block-start:0.65rem">${escapeHtml(copy.balanceTitle)}</h1>`,
      `<p class="bt-subtitle">${escapeHtml(copy.balanceIntro)}</p>`,
      timelineHtml,
      renderBalanceBreakdownHtml(copy, amounts, false),
      `<div class="bt-actions" style="margin-block-start:1rem">`,
      `<a class="bt-btn bt-btn-primary" href="${escapeHtml(checkoutHref)}" data-primary-action="proceed-balance-checkout">${escapeHtml(copy.balanceProceedCheckoutCta)} · ${escapeHtml(amounts.balanceDisplay)}</a>`,
      `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(contactHref)}">${escapeHtml(copy.contactSalesCta)}</a>`,
      `</div>`,
      `</section>`,
      `</div>`,
    ]
      .filter(Boolean)
      .join('\n')

    return renderBuyerShellDocument({
      pageId: 'P04_PAYMENT_OUTCOME',
      figmaNodeId: '237:128335',
      title: `${copy.balanceTitle} · ${input.piNumber}`,
      description: copy.balanceIntro,
      noindex: true,
      shell: { ...input, activeNav: 'payment', includeStickyMobileBar: false },
      mainHtml: balanceMainHtml,
      extraCss: AFTER_AC_EXTRA_CSS,
    })
  }

  // ============================================================================
  // 5. balpay：尾款结算收银台（复用 PAY-02 原生 <dialog> 托管跳付安全语义 + B-007 未连接诚实降级）
  // ============================================================================
  if (state === 'balpay') {
    const methods = input.enabledMethods ?? ['airwallex', 'paypal', 'bank_wire']
    const globalPspAllowed = input.pspConnected !== false
    const airChannel = parseTrustedHostedPspUrl(input.airwallexHostedUrl, 'checkout.airwallex.com', globalPspAllowed && (input.airwallexConnected ?? true))
    const paypalChannel = parseTrustedHostedPspUrl(input.paypalHostedUrl, 'www.paypal.com', globalPspAllowed && (input.paypalConnected ?? true))

    const anyHostedConnected = (methods.includes('airwallex') && airChannel.connected) || (methods.includes('paypal') && paypalChannel.connected)
    const defaultDialogChannel = airChannel.connected
      ? { provider: 'Airwallex', domain: airChannel.domain, href: airChannel.href }
      : paypalChannel.connected
        ? { provider: 'PayPal', domain: paypalChannel.domain, href: paypalChannel.href }
        : null

    const airPrimaryAttr = airChannel.connected ? ' data-primary-action="open-balance-leave-dialog"' : ''
    const paypalPrimaryAttr = !airChannel.connected && paypalChannel.connected ? ' data-primary-action="open-balance-leave-dialog"' : ''

    const wireHref = sanitizeSafeInternalHref(input.wireTransferHref, '#after-main-card')
    const verifyHref = sanitizeSafeInternalHref(input.verifyAccountHref, '#after-main-card')
    const tailDigits = input.bankTailDigits && /^[A-Za-z0-9]{2,8}$/.test(input.bankTailDigits) ? input.bankTailDigits : '0000'

    const balpayMainHtml = [
      `<div class="bt-after-ac-root" data-after-ac-root data-after-state="balpay" data-order-route="${escapeHtml(orderRoutePath)}">`,
      `<section id="after-main-card" class="bt-card bt-after-card">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowBalance)}</p>`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-warning">${escapeHtml(copy.balpayBadge)}</span>`,
      `<span class="bt-badge bt-mono">${escapeHtml(piDisplay)}</span>`,
      input.trustBadgeLabel ? `<span class="bt-badge bt-badge-success">${escapeHtml(input.trustBadgeLabel)}</span>` : '',
      `</div>`,
      `<h1 style="margin-block-start:0.65rem">${escapeHtml(copy.balpayTitle)}</h1>`,
      timelineHtml,
      `<div class="bt-after-grid-2">`,
      `<section class="bt-card" aria-label="${escapeHtml(copy.hostedChannelsHeading)}">`,
      `<h2 style="margin-block-start:0">${escapeHtml(copy.hostedChannelsHeading)}</h2>`,
      `<div class="bt-alert bt-alert-success">`,
      `<strong>${escapeHtml(copy.pciGuaranteeTitle)}</strong>`,
      `<p style="margin:0.35rem 0 0" data-pci-card-notice="true">${escapeHtml(copy.pciCardOnlyNotice)}</p>`,
      `</div>`,
      !anyHostedConnected
        ? `<div class="bt-alert bt-alert-warning" role="status" data-b007-unconnected-banner="true"><p style="margin:0">${escapeHtml(copy.channelNotConnectedBanner)}</p></div>`
        : '',
      `<div class="bt-after-psp-grid">`,
      methods.includes('airwallex')
        ? [
            `<article class="bt-after-psp-card">`,
            `<div>`,
            `<strong>${escapeHtml(copy.airwallexOptionTitle)}</strong>`,
            `<p class="bt-field-hint" style="margin-block-start:0.25rem">${escapeHtml(copy.airwallexOptionDesc)}</p>`,
            `</div>`,
            airChannel.connected
              ? `<button type="button" id="balance-psp-trigger-airwallex" class="bt-btn bt-btn-primary bt-btn-block" data-leave-trigger="true" data-psp-provider="Airwallex" data-psp-domain="${escapeHtml(airChannel.domain)}" data-psp-url="${escapeHtml(airChannel.href)}" command="show-modal" commandfor="balance-leave-dialog"${airPrimaryAttr}>${escapeHtml(copy.airwallexPayCta)} · ${escapeHtml(amounts.balanceDisplay)}</button>`
              : `<button type="button" id="balance-psp-trigger-airwallex" class="bt-btn bt-btn-secondary bt-btn-block" disabled aria-disabled="true" data-psp-unconnected="true">${escapeHtml(copy.airwallexOptionTitle)} · ${escapeHtml(copy.channelNotConnectedLabel)}</button>`,
            `</article>`,
          ].join('\n')
        : '',
      methods.includes('paypal')
        ? [
            `<article class="bt-after-psp-card">`,
            `<div>`,
            `<strong>${escapeHtml(copy.paypalOptionTitle)}</strong>`,
            `<p class="bt-field-hint" style="margin-block-start:0.25rem">${escapeHtml(copy.paypalOptionDesc)}</p>`,
            `</div>`,
            paypalChannel.connected
              ? `<button type="button" id="balance-psp-trigger-paypal" class="bt-btn bt-btn-secondary bt-btn-block" data-leave-trigger="true" data-psp-provider="PayPal" data-psp-domain="${escapeHtml(paypalChannel.domain)}" data-psp-url="${escapeHtml(paypalChannel.href)}" command="show-modal" commandfor="balance-leave-dialog"${paypalPrimaryAttr}>${escapeHtml(copy.paypalPayCta)} · ${escapeHtml(amounts.balanceDisplay)}</button>`
              : `<button type="button" id="balance-psp-trigger-paypal" class="bt-btn bt-btn-secondary bt-btn-block" disabled aria-disabled="true" data-psp-unconnected="true">${escapeHtml(copy.paypalOptionTitle)} · ${escapeHtml(copy.channelNotConnectedLabel)}</button>`,
            `</article>`,
          ].join('\n')
        : '',
      `</div>`,
      `<div class="bt-actions">`,
      !anyHostedConnected
        ? `<a class="bt-btn bt-btn-primary bt-btn-block" href="${escapeHtml(wireHref)}" data-primary-action="balance-wire-fallback">${escapeHtml(copy.wireFallbackCta)}</a>`
        : `<a class="bt-btn bt-btn-secondary bt-btn-block" href="${escapeHtml(wireHref)}">${escapeHtml(copy.wireFallbackCta)}</a>`,
      `<a class="bt-btn bt-btn-secondary bt-btn-block" href="${escapeHtml(verifyHref)}">${escapeHtml(copy.verifyBankAccountCta(tailDigits))}</a>`,
      `</div>`,
      `</section>`,
      renderBalanceBreakdownHtml(copy, amounts, false),
      `</div>`,
      `</section>`,
      defaultDialogChannel
        ? [
            `<dialog id="balance-leave-dialog" class="bt-after-dialog" closedby="any" aria-labelledby="balance-leave-dialog-title" data-balance-leave-dialog="true">`,
            `<h2 id="balance-leave-dialog-title" style="margin-block-end:0.25rem">${escapeHtml(copy.leaveDialogTitle)}</h2>`,
            `<p class="bt-field-hint">${escapeHtml(copy.leaveDialogIntro)}</p>`,
            `<dl class="bt-kv-list">`,
            `<div class="bt-kv-row"><dt>${escapeHtml(copy.leaveProviderLabel)}</dt><dd data-leave-provider-name="true">${escapeHtml(defaultDialogChannel.provider)}</dd></div>`,
            `<div class="bt-kv-row"><dt>${escapeHtml(copy.leaveTargetDomainLabel)}</dt><dd class="bt-mono" data-leave-target-domain="true">${escapeHtml(defaultDialogChannel.domain)}</dd></div>`,
            `<div class="bt-kv-row"><dt>${escapeHtml(copy.piNoLabel)}</dt><dd class="bt-mono">${escapeHtml(piDisplay)}</dd></div>`,
            `<div class="bt-kv-row"><dt>${escapeHtml(copy.remainingBalanceLabel)}</dt><dd class="bt-mono">${escapeHtml(amounts.balanceDisplay)}</dd></div>`,
            `</dl>`,
            `<div class="bt-alert bt-alert-success" style="margin-block:0.5rem">`,
            `<p style="margin:0;font-weight:600" data-leave-card-notice="true">${escapeHtml(copy.pciCardOnlyNotice)}</p>`,
            `</div>`,
            `<form method="dialog">`,
            `<div class="bt-actions" style="justify-content:flex-end">`,
            `<button type="submit" value="cancel" class="bt-btn bt-btn-secondary" data-leave-cancel="true" autofocus>${escapeHtml(copy.leaveCancelCta)}</button>`,
            `<a id="balance-leave-confirm-link" class="bt-btn bt-btn-primary" href="${escapeHtml(defaultDialogChannel.href)}" rel="noopener noreferrer" data-leave-confirm="true">${escapeHtml(copy.leaveConfirmCta)}</a>`,
            `</div>`,
            `</form>`,
            `</dialog>`,
          ].join('\n')
        : '',
      `</div>`,
    ]
      .filter(Boolean)
      .join('\n')

    return renderBuyerShellDocument({
      pageId: 'P04_PAYMENT_OUTCOME',
      figmaNodeId: '254:60510',
      title: `${copy.balpayTitle} · ${input.piNumber}`,
      description: copy.pciCardOnlyNotice,
      noindex: true,
      shell: { ...input, activeNav: 'payment', includeStickyMobileBar: false },
      mainHtml: balpayMainHtml,
      extraCss: AFTER_AC_EXTRA_CSS,
      inlineJs: buildAfterInlineJs({ hasLeaveDialog: Boolean(defaultDialogChannel), hasPrintTrigger: false }),
    })
  }

  // ============================================================================
  // 6. balpending：尾款确认中（role="status" + aria-live="polite" · 严禁任何自动跳转）
  // ============================================================================
  if (state === 'balpending') {
    const refreshHref = sanitizeSafeInternalHref(input.statusRefreshHref, '#after-main-card')
    const endpointAttr = input.statusEndpointPath
      ? ` data-status-endpoint="${escapeHtml(sanitizeSafeInternalHref(input.statusEndpointPath, '/_api/q/order'))}"`
      : ''

    const balpendingMainHtml = [
      `<div class="bt-after-ac-root" data-after-ac-root data-after-state="balpending" data-order-route="${escapeHtml(orderRoutePath)}"${endpointAttr}>`,
      `<section id="after-main-card" class="bt-card bt-after-card">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowBalance)}</p>`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-warning">${escapeHtml(copy.balpendingBadge)}</span>`,
      `<span class="bt-badge bt-mono">${escapeHtml(piDisplay)}</span>`,
      `</div>`,
      `<h1 style="margin-block-start:0.65rem">${escapeHtml(copy.balpendingTitle)}</h1>`,
      timelineHtml,
      `<div class="bt-after-polling-box" role="status" aria-live="polite" aria-atomic="true" data-balance-polling-status="true">`,
      `<span class="bt-after-pulse" aria-hidden="true"></span>`,
      `<strong>${escapeHtml(copy.balpendingLiveAnnouncement)}</strong>`,
      `</div>`,
      `<p class="bt-field-hint">${escapeHtml(copy.balpendingHint)}</p>`,
      renderBalanceBreakdownHtml(copy, amounts, false),
      `<div class="bt-actions" style="margin-block-start:1rem">`,
      `<a class="bt-btn bt-btn-primary" href="${escapeHtml(refreshHref)}" data-primary-action="refresh-balance-status" data-manual-status-refresh="true">${escapeHtml(copy.balpendingRefreshCta)}</a>`,
      `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(contactHref)}">${escapeHtml(copy.contactSalesCta)}</a>`,
      `</div>`,
      `</section>`,
      `</div>`,
    ].join('\n')

    return renderBuyerShellDocument({
      pageId: 'P04_PAYMENT_OUTCOME',
      figmaNodeId: '254:60558',
      title: `${copy.balpendingTitle} · ${input.piNumber}`,
      description: copy.balpendingLiveAnnouncement,
      noindex: true,
      shell: { ...input, activeNav: 'payment', includeStickyMobileBar: false },
      mainHtml: balpendingMainHtml,
      extraCss: AFTER_AC_EXTRA_CSS,
    })
  }

  // ============================================================================
  // 7. balpaid & complete：尾款已结清 / 订单履约已完成与收据入口
  // ============================================================================
  if (state === 'balpaid' || state === 'complete') {
    const isComplete = state === 'complete'
    const badgeText = isComplete ? copy.completeBadge : copy.balpaidBadge
    const headingText = isComplete ? copy.completeTitle : copy.balpaidTitle
    const introText = isComplete ? copy.completeIntro : copy.balpaidIntro
    const primaryActionId = isComplete ? 'open-final-receipt' : 'open-balance-receipt'
    const primaryCtaText = isComplete ? copy.completeOpenReceiptCta : copy.balpaidOpenReceiptCta
    const openReceiptHref = sanitizeSafeInternalHref(input.receiptViewHref ?? input.receiptPdfHref, '#after-main-card')
    const pdfDirectHref = input.receiptPdfHref ? sanitizeSafeInternalHref(input.receiptPdfHref, '#after-main-card') : null

    const settledMainHtml = [
      `<div class="bt-after-ac-root" data-after-ac-root data-after-state="${escapeHtml(state)}" data-order-route="${escapeHtml(orderRoutePath)}">`,
      `<section id="after-main-card" class="bt-card bt-after-card">`,
      `<p class="bt-eyebrow">${escapeHtml(isComplete ? copy.eyebrowOrderProgress : copy.eyebrowBalance)}</p>`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-success">${escapeHtml(badgeText)}</span>`,
      `<span class="bt-badge bt-mono">${escapeHtml(piDisplay)}</span>`,
      input.balanceReceiptNumber ? `<span class="bt-badge bt-mono">${escapeHtml(input.balanceReceiptNumber)}</span>` : '',
      `</div>`,
      `<h1 style="margin-block-start:0.65rem">${escapeHtml(headingText)}</h1>`,
      `<p class="bt-subtitle">${escapeHtml(introText)}</p>`,
      timelineHtml,
      renderBalanceBreakdownHtml(copy, amounts, true),
      isComplete && (input.carrierName || input.trackingNumber) ? renderLogisticsCardHtml(copy, input) : '',
      `<dl class="bt-kv-list" style="margin-block:1rem">`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.orderNoLabel)}</dt><dd class="bt-mono">${escapeHtml(orderDisplay)}</dd></div>`,
      input.balanceTransactionId
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.transactionRefLabel)}</dt><dd class="bt-mono">${escapeHtml(input.balanceTransactionId)}</dd></div>`
        : '',
      isComplete && input.completedAtLabel
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.completeAtLabel)}</dt><dd class="bt-mono">${escapeHtml(input.completedAtLabel)}</dd></div>`
        : '',
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.sellerEntityLabel)}</dt><dd>${escapeHtml(input.legalEntityName)}</dd></div>`,
      `</dl>`,
      `<div class="bt-actions">`,
      `<a class="bt-btn bt-btn-primary" href="${escapeHtml(openReceiptHref)}" data-primary-action="${primaryActionId}" data-open-receipt-cta="true">${escapeHtml(primaryCtaText)}</a>`,
      pdfDirectHref
        ? `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(pdfDirectHref)}" download data-receipt-pdf-link="true">${escapeHtml(copy.downloadReceiptPdfCta)}</a>`
        : '',
      `</div>`,
      `</section>`,
      `</div>`,
    ]
      .filter(Boolean)
      .join('\n')

    return renderBuyerShellDocument({
      pageId: 'P04_PAYMENT_OUTCOME',
      figmaNodeId: isComplete ? '237:128409' : '254:60606',
      title: `${headingText} · ${input.piNumber}`,
      description: introText,
      noindex: true,
      shell: { ...input, activeNav: 'payment', includeStickyMobileBar: false },
      mainHtml: settledMainHtml,
      extraCss: AFTER_AC_EXTRA_CSS,
    })
  }

  // ============================================================================
  // 8. after：默认订单进度总览页（/q/:token/order · 定金已付 · 生产推进中）
  // ============================================================================
  const refreshOrderHref = sanitizeSafeInternalHref(input.statusRefreshHref ?? orderRoutePath, '#after-main-card')

  const afterMainHtml = [
    `<div class="bt-after-ac-root" data-after-ac-root data-after-state="after" data-order-route="${escapeHtml(orderRoutePath)}">`,
    `<section id="after-main-card" class="bt-card bt-after-card">`,
    `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowOrderProgress)}</p>`,
    `<div class="bt-chip-row" style="margin-block-start:0">`,
    `<span class="bt-badge bt-badge-success">${escapeHtml(copy.afterBadge)}</span>`,
    `<span class="bt-badge bt-mono">${escapeHtml(piDisplay)}</span>`,
    input.trustBadgeLabel ? `<span class="bt-badge bt-badge-success">${escapeHtml(input.trustBadgeLabel)}</span>` : '',
    `</div>`,
    `<h1 style="margin-block-start:0.65rem">${escapeHtml(copy.afterTitle)}</h1>`,
    `<p class="bt-subtitle">${escapeHtml(copy.afterIntro)}</p>`,
    timelineHtml,
    renderBalanceBreakdownHtml(copy, amounts, false),
    `<dl class="bt-kv-list" style="margin-block:1rem">`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.orderNoLabel)}</dt><dd class="bt-mono">${escapeHtml(orderDisplay)}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.piNoLabel)}</dt><dd class="bt-mono">${escapeHtml(piDisplay)}</dd></div>`,
    input.productionNote ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.productionStatusLabel)}</dt><dd>${escapeHtml(input.productionNote)}</dd></div>` : '',
    input.estimatedShipDateLabel
      ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.estShipDateLabel)}</dt><dd class="bt-mono">${escapeHtml(input.estimatedShipDateLabel)}</dd></div>`
      : '',
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.sellerEntityLabel)}</dt><dd>${escapeHtml(input.legalEntityName)}</dd></div>`,
    `</dl>`,
    `<div class="bt-actions">`,
    `<a class="bt-btn bt-btn-primary" href="${escapeHtml(refreshOrderHref)}" data-primary-action="refresh-order-progress">${escapeHtml(copy.afterRefreshCta)}</a>`,
    `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(contactHref)}">${escapeHtml(copy.contactSalesCta)}</a>`,
    `</div>`,
    `</section>`,
    `</div>`,
  ]
    .filter(Boolean)
    .join('\n')

  return renderBuyerShellDocument({
    pageId: 'P04_PAYMENT_OUTCOME',
    figmaNodeId: '237:125666',
    title: `${copy.afterTitle} · ${input.piNumber}`,
    description: copy.afterIntro,
    noindex: true,
    shell: { ...input, activeNav: 'payment', includeStickyMobileBar: false },
    mainHtml: afterMainHtml,
    extraCss: AFTER_AC_EXTRA_CSS,
  })
}
