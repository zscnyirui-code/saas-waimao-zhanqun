// QUOTE-PAY-AC-CHECKOUT-STATES (UI-PAY-02 / P1) · 买家付款段多状态模板渲染器（对齐 Figma BX /ac_ 13 态 × D1280/M390 + P02/P03/P05/P06 + p6* 共 38 帧）。
// 覆盖 13 种付款/核验/水单/外链状态：
//   pay / air / paypal / verify / mismatch / flagged / wire / prooffail / proof / pending / external / externalreturn / blocked
// 核心业务与安全红线：
// 1. 托管跳付离站确认（Airwallex / PayPal，E3-02）：原生 <dialog closedby="any" aria-labelledby>（无冗余 role/aria-modal），
//    写明目标支付机构域名与“卡号只在支付机构页面输入”，关闭后焦点回到触发按钮；B-007 未连接时诚实显示“支付通道未连接”并禁用外跳，
//    仅开放银行转账核验与水单前端校验；
// 2. 防诈骗银行收款核验三态：verify（一致核验通过） / mismatch（不一致醒目警示“停止转账 Stop Transfer”+安全举报） / flagged（已记录差异回执并阻断继续汇款展示）；
// 3. 银行水单上传（P05）：accept="image/*,application/pdf" + capture="environment"，支持上传前预览（proof）、大小上限与白名单类型前端校验，
//    失败进入 prooffail 且 100% 完整保留买家已填写的汇款附言（remittanceMemo）并提供重试，提交成功后进入 pending；
// 4. 外部白名单链接守卫：严格只放行商户已登记白名单域名内的 HTTPS 链接；不在白名单、无白名单或非 HTTPS 协议时强制渲染 blocked 态，
//    HTML 全文严禁输出任何指向未授权外链的 href；支付机构返回时渲染 externalreturn；
// 5. en / zh-CN / zh-TW（及 ar RTL）对称文案，Tokens v2 零硬编码十六进制色值，全页 noindex, nofollow，零第三方外链脚本。

import type { SiteLocale } from '@platform/core'
import { type BuyerPageShellOptions, type BuyerPageTemplateId, type RenderedBuyerPageArtifact, renderBuyerShellDocument } from './buyer-pages-templates.ts'

export const BUYER_CHECKOUT_AC_STATES = [
  'pay',
  'air',
  'paypal',
  'verify',
  'mismatch',
  'flagged',
  'wire',
  'prooffail',
  'proof',
  'pending',
  'external',
  'externalreturn',
  'blocked',
] as const

export type BuyerCheckoutAcState = (typeof BUYER_CHECKOUT_AC_STATES)[number]

export const BUYER_BANK_VERIFY_STATES = ['verified', 'mismatch', 'flagged'] as const
export type BuyerBankVerifyState = (typeof BUYER_BANK_VERIFY_STATES)[number]

export const DEFAULT_MAX_WIRE_PROOF_BYTES = 10 * 1024 * 1024

export type BuyerWireProofErrorReason = 'size_exceeded' | 'invalid_type' | 'upload_failed'

export interface BuyerWireProofDraftInput {
  readonly fileName: string
  readonly fileSizeLabel?: string
  readonly fileSizeBytes?: number
  readonly mimeType?: string
  readonly previewDataUrl?: string
}

export interface BuyerBankWireInfoInput {
  readonly bankName: string
  readonly swiftCode: string
  readonly maskedAccount: string
  readonly tailDigits: string
  readonly remittanceRef: string
  readonly lastLockedLabel?: string
}

export interface BuyerCheckoutAcPageInput extends BuyerPageShellOptions {
  readonly piNumber: string
  readonly versionLabel: string
  readonly milestoneLabel?: string
  readonly amountDisplay: string
  readonly remainingValidityLabel?: string
  readonly trustBadgeLabel?: string
  readonly bankWire: BuyerBankWireInfoInput
  readonly verifyAccountHref?: string
  readonly wireSlipUploadAction?: string
  readonly enabledMethods?: readonly ('airwallex' | 'paypal' | 'bank_wire')[]
  readonly state?: BuyerCheckoutAcState
  readonly pspConnected?: boolean
  readonly airwallexConnected?: boolean
  readonly paypalConnected?: boolean
  readonly airwallexHostedUrl?: string
  readonly paypalHostedUrl?: string
  readonly returnToCheckoutHref?: string
  readonly reportMismatchHref?: string
  readonly mismatchReportAction?: string
  readonly flaggedReceiptCode?: string
  readonly contactSafeHref?: string
  readonly wireMemo?: string
  readonly maxProofBytes?: number
  readonly proofDraft?: BuyerWireProofDraftInput
  readonly proofErrorReason?: BuyerWireProofErrorReason
  readonly pendingReceiptCode?: string
  readonly allowedExternalDomains?: readonly string[]
  readonly externalPaymentUrl?: string
  readonly externalProviderName?: string
  readonly externalReturnRef?: string
  readonly paymentStatusHref?: string
  readonly checkoutHomeHref?: string
}

export interface BuyerBankVerifyAcPageInput extends BuyerPageShellOptions {
  readonly piNumber: string
  readonly versionLabel: string
  readonly depositAmount: string
  readonly bankName: string
  readonly swiftCode: string
  readonly maskedAccount: string
  readonly tailDigits: string
  readonly lastLockedLabel: string
  readonly returnToCheckoutHref: string
  readonly reportMismatchHref: string
  readonly verifyState?: BuyerBankVerifyState | 'verify'
  readonly mismatchReportAction?: string
  readonly flaggedReceiptCode?: string
  readonly contactSafeHref?: string
}

export type ExternalPaymentBlockReason = 'missing_url' | 'empty_allowlist' | 'invalid_url' | 'insecure_protocol' | 'domain_not_allowlisted'

export type ExternalPaymentValidationResult =
  | {
      readonly allowed: true
      readonly normalizedUrl: string
      readonly hostname: string
      readonly matchedDomain: string
    }
  | {
      readonly allowed: false
      readonly reason: ExternalPaymentBlockReason
    }

type CheckoutCopyLang = 'en' | 'zh-CN' | 'zh-TW' | 'ar'

export interface BuyerCheckoutAcCopy {
  readonly eyebrowCheckout: string
  readonly eyebrowVerify: string
  readonly eyebrowWire: string
  readonly eyebrowExternal: string
  readonly payTitle: string
  readonly airTitle: string
  readonly paypalTitle: string
  readonly verifyTitle: string
  readonly mismatchTitle: string
  readonly flaggedTitle: string
  readonly wireTitle: string
  readonly prooffailTitle: string
  readonly proofTitle: string
  readonly pendingTitle: string
  readonly externalTitle: string
  readonly externalReturnTitle: string
  readonly blockedTitle: string
  readonly pciGuaranteeTitle: string
  readonly pciCardOnlyNotice: string
  readonly hostedChannelsSectionTitle: string
  readonly airwallexOptionTitle: string
  readonly airwallexOptionDesc: string
  readonly airwallexPayCta: string
  readonly paypalOptionTitle: string
  readonly paypalOptionDesc: string
  readonly paypalPayCta: string
  readonly channelNotConnectedLabel: string
  readonly channelNotConnectedBanner: string
  readonly bankTransferSectionTitle: string
  readonly bankVerifyCta: (tailDigits: string) => string
  readonly goWireTransferCta: string
  readonly summarySectionLabel: string
  readonly beneficiaryLabel: string
  readonly bankNameLabel: string
  readonly swiftCodeLabel: string
  readonly lockedAccountLabel: string
  readonly remittanceRefLabel: string
  readonly lastLockedLabel: string
  readonly piRefLabel: string
  readonly payableAmountLabel: string
  readonly leaveDialogTitle: string
  readonly leaveDialogIntro: string
  readonly leaveProviderLabel: string
  readonly leaveTargetDomainLabel: string
  readonly leaveCancelCta: string
  readonly leaveConfirmCta: string
  readonly verifyAttestedBadge: string
  readonly verifyPassNotice: (tailDigits: string) => string
  readonly verifyConfirmReturnCta: string
  readonly verifySwitchMismatchCta: string
  readonly mismatchBadge: string
  readonly mismatchStopAlertTitle: string
  readonly mismatchStopAlertBody: (tailDigits: string) => string
  readonly mismatchFormLabel: string
  readonly mismatchFormPlaceholder: string
  readonly mismatchFormError: string
  readonly mismatchSubmitCta: string
  readonly mismatchBackSafeCta: string
  readonly flaggedBadge: string
  readonly flaggedStatusBody: string
  readonly flaggedReceiptLabel: string
  readonly flaggedBlockedHint: string
  readonly contactSafeCta: string
  readonly wireSlipFileLabel: (maxMb: number) => string
  readonly wireSlipFileHint: (maxMb: number) => string
  readonly wireMemoLabel: string
  readonly wireMemoPlaceholder: string
  readonly wirePreviewHeading: string
  readonly wirePreviewFileNameLabel: string
  readonly wirePreviewSizeLabel: string
  readonly wirePreviewTypeLabel: string
  readonly wireErrorSizeExceeded: (maxMb: number) => string
  readonly wireErrorInvalidType: string
  readonly wireErrorUploadFailed: string
  readonly wirePreservedMemoNotice: string
  readonly wireSubmitCta: string
  readonly wireRetryCta: string
  readonly pendingBadge: string
  readonly pendingStatusBody: string
  readonly pendingReceiptLabel: string
  readonly pendingUploadedFileLabel: string
  readonly pendingSubmittedMemoLabel: string
  readonly pendingViewStatusCta: string
  readonly externalAllowlistedBadge: string
  readonly externalIntro: string
  readonly externalOpenDialogCta: (domain: string) => string
  readonly externalFallbackWireCta: string
  readonly externalReturnBadge: string
  readonly externalReturnBody: string
  readonly externalReturnRefLabel: string
  readonly externalCheckStatusCta: string
  readonly blockedBadge: string
  readonly blockedAlertTitle: string
  readonly blockedAlertBody: string
  readonly blockedReturnSafeCta: string
  readonly blockedReportLinkCta: string
}

const CHECKOUT_AC_COPY: Readonly<Record<CheckoutCopyLang, BuyerCheckoutAcCopy>> = {
  en: {
    eyebrowCheckout: 'Direct Merchant Licensed Settlement · E3-02',
    eyebrowVerify: 'Anti-Fraud Beneficiary Account Fingerprint · P03',
    eyebrowWire: 'Bank Wire Transfer & Remittance Proof · P05',
    eyebrowExternal: 'Merchant External Payment Guard · P06',
    payTitle: 'Milestone Payment Checkout',
    airTitle: 'Confirm Redirect to Airwallex Hosted Checkout',
    paypalTitle: 'Confirm Redirect to PayPal Express Checkout',
    verifyTitle: 'Beneficiary Bank Account Verified',
    mismatchTitle: 'Account Mismatch Detected — Stop Transfer',
    flaggedTitle: 'Bank Account Discrepancy Recorded — Transfer Blocked',
    wireTitle: 'Bank Wire Transfer & Remittance Slip Upload',
    prooffailTitle: 'Wire Slip Upload Failed — Review & Retry',
    proofTitle: 'Preview Bank Wire Slip Before Submission',
    pendingTitle: 'Bank Wire Slip Submitted — Pending Finance Verification',
    externalTitle: 'Verified External Payment Link',
    externalReturnTitle: 'Returned from External Payment Provider',
    blockedTitle: 'External Payment Link Blocked for Security',
    pciGuaranteeTitle: 'PCI-DSS Zero Card-Handling Guarantee',
    pciCardOnlyNotice: 'Card numbers are entered only on the licensed payment provider page — this site never collects or stores card details.',
    hostedChannelsSectionTitle: 'Hosted Online Payment Channels',
    airwallexOptionTitle: 'Airwallex Hosted Checkout',
    airwallexOptionDesc: 'Visa / Mastercard / Apple Pay / Local Rails · Official Airwallex hosted payment page.',
    airwallexPayCta: 'Pay via Airwallex',
    paypalOptionTitle: 'PayPal Express Checkout',
    paypalOptionDesc: 'PayPal Business wallet redirect with signed webhook confirmation.',
    paypalPayCta: 'Pay via PayPal',
    channelNotConnectedLabel: 'Payment channel not connected',
    channelNotConnectedBanner:
      'Online hosted card/wallet channels are not connected for this merchant yet. Please verify the locked beneficiary bank account below and use bank wire (T/T) slip upload.',
    bankTransferSectionTitle: 'Bank Wire (T/T) & Remittance Slip Validation',
    bankVerifyCta: (tail) => `Verify Beneficiary Bank Account (****${tail})`,
    goWireTransferCta: 'Proceed with Verified Bank Wire (T/T)',
    summarySectionLabel: 'Milestone Settlement Summary',
    beneficiaryLabel: 'Beneficiary Legal Entity',
    bankNameLabel: 'Beneficiary Bank',
    swiftCodeLabel: 'SWIFT / BIC Code',
    lockedAccountLabel: 'Platform-Locked Account',
    remittanceRefLabel: 'Required Remittance Reference',
    lastLockedLabel: 'Attestation & Cooling Status',
    piRefLabel: 'Proforma Invoice',
    payableAmountLabel: 'Current Payable Stage',
    leaveDialogTitle: 'Confirm Leaving Site to Payment Provider',
    leaveDialogIntro: 'You are leaving this storefront to complete payment on an external licensed payment institution domain.',
    leaveProviderLabel: 'Payment Institution',
    leaveTargetDomainLabel: 'Destination Domain',
    leaveCancelCta: 'Stay on This Page',
    leaveConfirmCta: 'Continue to Payment Provider',
    verifyAttestedBadge: 'Platform Attestation Verified · Digits Match',
    verifyPassNotice: (tail) =>
      `Verified: the locked beneficiary account ending in ${tail} matches the merchant's 2FA + 24-hour cooling-period attestation record.`,
    verifyConfirmReturnCta: 'Account Matches — Return to Checkout',
    verifySwitchMismatchCta: 'Account Does Not Match — Flag Discrepancy',
    mismatchBadge: 'Critical Anti-Fraud Alert',
    mismatchStopAlertTitle: 'Stop Transfer Immediately',
    mismatchStopAlertBody: (tail) =>
      `Stop Transfer: if an email, PDF, or chat message asks you to wire funds to an account NOT ending in ${tail}, do not remit any funds and report the discrepancy below.`,
    mismatchFormLabel: 'Suspicious Account Details or Message Reference *',
    mismatchFormPlaceholder: 'Paste the mismatched account ending digits, sender address, or invoice note...',
    mismatchFormError: 'Please describe the mismatched account details so the security team can freeze the link.',
    mismatchSubmitCta: 'Submit Security Mismatch Report',
    mismatchBackSafeCta: 'Return to Safe Verification Summary',
    flaggedBadge: 'Discrepancy Logged · Remittance Suspended',
    flaggedStatusBody: 'Your bank account discrepancy report has been logged. Remittance details on this link are suspended until verified.',
    flaggedReceiptLabel: 'Discrepancy Receipt Reference',
    flaggedBlockedHint: 'For your fund safety, bank account numbers and payment actions are hidden while this discrepancy is under investigation.',
    contactSafeCta: 'Contact Verified Supplier Channel',
    wireSlipFileLabel: (maxMb) => `Upload Bank Wire Slip (Image / PDF, up to ${maxMb} MB) *`,
    wireSlipFileHint: (maxMb) => `Accepted formats: JPG, PNG, WebP, HEIC, or PDF · Maximum size: ${maxMb} MB · Mobile camera capture supported.`,
    wireMemoLabel: 'Buyer Remittance Memo / Bank Reference',
    wireMemoPlaceholder: 'e.g. PI-2026-0042 / 30% Deposit / SWIFT MT103 Reference',
    wirePreviewHeading: 'Pre-Upload Wire Slip Preview Ready',
    wirePreviewFileNameLabel: 'Selected File',
    wirePreviewSizeLabel: 'File Size',
    wirePreviewTypeLabel: 'Document Type',
    wireErrorSizeExceeded: (maxMb) => `File exceeds the ${maxMb} MB size limit. Your remittance memo is preserved — please choose a smaller image or PDF.`,
    wireErrorInvalidType: 'Unsupported file format. Only image/* photos and application/pdf documents are accepted. Your remittance memo is preserved.',
    wireErrorUploadFailed: 'Wire slip upload could not be completed. Your remittance memo is preserved below — please retry submission.',
    wirePreservedMemoNotice: 'Your entered remittance memo has been preserved.',
    wireSubmitCta: 'Confirm & Submit Wire Slip',
    wireRetryCta: 'Retry Wire Slip Submission',
    pendingBadge: 'Pending Finance Reconciliation',
    pendingStatusBody: 'Your bank wire slip and remittance memo have been submitted. Finance reconciliation is in progress; please do not pay twice.',
    pendingReceiptLabel: 'Submission Receipt Reference',
    pendingUploadedFileLabel: 'Submitted Wire Slip',
    pendingSubmittedMemoLabel: 'Recorded Remittance Memo',
    pendingViewStatusCta: 'View Payment Verification Status',
    externalAllowlistedBadge: 'Merchant Allowlisted HTTPS Domain',
    externalIntro: 'This external payment link matches the merchant’s registered HTTPS payment domain allowlist.',
    externalOpenDialogCta: (domain) => `Review & Continue to ${domain}`,
    externalFallbackWireCta: 'Use Bank Wire (T/T) Instead',
    externalReturnBadge: 'Returned from Payment Institution',
    externalReturnBody:
      'You have returned from the external payment provider. Final settlement status is confirmed asynchronously via signed provider notification — do not submit a duplicate payment.',
    externalReturnRefLabel: 'Provider Return Reference',
    externalCheckStatusCta: 'Check Settlement Status',
    blockedBadge: 'Unverified External Link Blocked',
    blockedAlertTitle: 'Outbound Payment Link Blocked',
    blockedAlertBody:
      'The target payment URL is either outside the merchant’s registered domain allowlist, missing an active allowlist, or not using HTTPS. Outbound navigation has been disabled.',
    blockedReturnSafeCta: 'Return to Safe Milestone Checkout',
    blockedReportLinkCta: 'Report Suspicious Payment Link',
  },
  'zh-CN': {
    eyebrowCheckout: '持牌机构直达结算 · E3-02',
    eyebrowVerify: '防诈骗收款账户锁定指纹 · P03',
    eyebrowWire: '银行电汇与水单凭证核验 · P05',
    eyebrowExternal: '商户外部付款域名白名单守卫 · P06',
    payTitle: '里程碑付款收银台',
    airTitle: '确认跳转至 Airwallex 官方托管收银台',
    paypalTitle: '确认跳转至 PayPal 官方钱包收银台',
    verifyTitle: '收款银行账户核验一致',
    mismatchTitle: '收款账号不一致 · 请立即停止转账',
    flaggedTitle: '收款账户差异已记录 · 已阻断继续汇款',
    wireTitle: '银行电汇指引与水单凭证上传',
    prooffailTitle: '水单校验或上传未通过 · 请重试',
    proofTitle: '核对水单预览并确认提交',
    pendingTitle: '银行水单已提交 · 等待财务核销',
    externalTitle: '商户已登记白名单外部付款链接',
    externalReturnTitle: '已从外部支付机构返回 · 正在确认付款结果',
    blockedTitle: '未授权外部付款链接已安全阻断',
    pciGuaranteeTitle: 'PCI-DSS 零卡号经手安全承诺',
    pciCardOnlyNotice: '卡号只在支付机构页面输入，本站点绝不采集、经手或存储任何银行卡号。',
    hostedChannelsSectionTitle: '在线托管支付通道',
    airwallexOptionTitle: 'Airwallex 官方托管收银台',
    airwallexOptionDesc: '支持 Visa / Mastercard / Apple Pay / 本地清算网络 · 跳转至 Airwallex 官方持牌页面完成支付。',
    airwallexPayCta: '使用 Airwallex 跳转支付',
    paypalOptionTitle: 'PayPal 官方钱包收银台',
    paypalOptionDesc: '跳转至 PayPal 官方企业收款页面授权支付，签名回调验真后自动更新状态。',
    paypalPayCta: '使用 PayPal 跳转支付',
    channelNotConnectedLabel: '支付通道未连接',
    channelNotConnectedBanner: '当前商户尚未连接在线托管支付通道（支付通道未连接），外跳按钮已禁用；请先核对下方锁定收款账户并通过银行电汇上传水单。',
    bankTransferSectionTitle: '银行电汇 (T/T) 账户核验与水单上传',
    bankVerifyCta: (tail) => `汇款前核验锁定收款账户（尾号 ****${tail}）`,
    goWireTransferCta: '通过已核验银行电汇 (T/T) 付款',
    summarySectionLabel: '本期里程碑应付摘要',
    beneficiaryLabel: '收款法定主体',
    bankNameLabel: '收款开户银行',
    swiftCodeLabel: 'SWIFT / BIC 代码',
    lockedAccountLabel: '平台锁定收款账号',
    remittanceRefLabel: '指定汇款附言编号',
    lastLockedLabel: '存证与冷静期状态',
    piRefLabel: '形式发票编号',
    payableAmountLabel: '本期应付金额',
    leaveDialogTitle: '离站跳转至第三方持牌支付机构确认',
    leaveDialogIntro: '您即将离开当前商户站点，前往外部持牌支付机构官方域名完成付款，请仔细核对目标域名：',
    leaveProviderLabel: '目标支付机构',
    leaveTargetDomainLabel: '即将跳转域名',
    leaveCancelCta: '取消并留在本页',
    leaveConfirmCta: '已核对域名，继续跳转支付',
    verifyAttestedBadge: '平台存证核验通过 · 尾号一致',
    verifyPassNotice: (tail) => `核验通过：当前平台锁定收款账户尾号 ${tail} 与卖家经 2FA + 24 小时冷静期存证的主体记录完全一致。`,
    verifyConfirmReturnCta: '核对一致，返回收银台继续付款',
    verifySwitchMismatchCta: '收到的账号不一致 · 立即登记举报',
    mismatchBadge: '防电诈高危警示',
    mismatchStopAlertTitle: '立即停止转账（Stop Transfer）',
    mismatchStopAlertBody: (tail) =>
      `请立即停止转账（Stop Transfer）！若您在邮件、聊天附件或线下单据中看到的银行账号尾号不是 ${tail}，切勿汇出任何款项，并在下方提交安全举报。`,
    mismatchFormLabel: '可疑收款账号尾号或异常单据说明 *',
    mismatchFormPlaceholder: '请填写对方提供的异常账号尾号、发件邮箱或沟通渠道说明...',
    mismatchFormError: '请填写您收到的异常账号或差异情况以便安全团队冻结核查。',
    mismatchSubmitCta: '提交账号不一致安全举报',
    mismatchBackSafeCta: '返回查看平台锁定指纹',
    flaggedBadge: '差异已记录 · 汇款已阻断',
    flaggedStatusBody: '您提交的收款账户差异记录已生成存证回执。在平台与卖家安全核实完成前，本页已阻断继续汇款展示。',
    flaggedReceiptLabel: '差异存证回执号',
    flaggedBlockedHint: '为保障您的资金安全，当前页面已隐藏全部银行汇款账号与在线付款入口，请勿向任何未核实账户打款。',
    contactSafeCta: '通过官方安全渠道联系供应商',
    wireSlipFileLabel: (maxMb) => `上传银行水单凭证（图片或 PDF，不超过 ${maxMb} MB） *`,
    wireSlipFileHint: (maxMb) => `支持格式：image/* 照片或 application/pdf 文档 · 单文件上限 ${maxMb} MB · 手机端支持直接拍照上传。`,
    wireMemoLabel: '买家汇款附言 / 银行流水备注',
    wireMemoPlaceholder: '例如：PI-2026-0042 / 30% 定金 / 付款行流水备注',
    wirePreviewHeading: '上传前水单预览已就绪',
    wirePreviewFileNameLabel: '已选水单文件',
    wirePreviewSizeLabel: '文件大小',
    wirePreviewTypeLabel: '文件类型',
    wireErrorSizeExceeded: (maxMb) => `水单文件大小超过 ${maxMb} MB 上限，未发起上传。您已填写的汇款附言已完整保留，请压缩或改选合规文件后重试。`,
    wireErrorInvalidType: '文件类型不在白名单内（仅支持图片 image/* 或 application/pdf）。您已填写的汇款附言已完整保留，请重新选择水单重试。',
    wireErrorUploadFailed: '水单上传暂时未成功。您已填写的汇款附言与流水备注已完整保留，请点击下方按钮重试提交。',
    wirePreservedMemoNotice: '已为您完整保留下方已填写的汇款附言备注。',
    wireSubmitCta: '确认提交银行水单',
    wireRetryCta: '保留附言并重试提交水单',
    pendingBadge: '待卖家财务核销',
    pendingStatusBody: '您的银行水单与汇款附言已成功提交，正等待卖家财务核销入账，请勿重复汇款。',
    pendingReceiptLabel: '水单提交回执号',
    pendingUploadedFileLabel: '已提交水单文件',
    pendingSubmittedMemoLabel: '已记录汇款附言',
    pendingViewStatusCta: '查看收款核销进度',
    externalAllowlistedBadge: '商户白名单已登记 HTTPS 域名',
    externalIntro: '该外部收款链接已通过商户白名单域名与 HTTPS 加密校验，跳转前请再次确认目标域名。',
    externalOpenDialogCta: (domain) => `核对域名并前往 ${domain}`,
    externalFallbackWireCta: '改用银行电汇 (T/T) 方式',
    externalReturnBadge: '已从支付机构返回',
    externalReturnBody: '您已从白名单外部支付机构返回本站。最终到账状态以支付机构签名通知或财务确认为准，确认前请勿重复发起付款。',
    externalReturnRefLabel: '回跳确认参考号',
    externalCheckStatusCta: '查看最新付款确认状态',
    blockedBadge: '越权外链已安全拦截',
    blockedAlertTitle: '已阻断未登记或不安全的外部付款链接',
    blockedAlertBody: '目标付款地址不在商户已登记的白名单域名内、商户尚未配置白名单或未使用安全 HTTPS 加密传输，系统已阻断外跳并移除全部外链入口。',
    blockedReturnSafeCta: '返回安全里程碑付款页',
    blockedReportLinkCta: '向平台举报可疑付款链接',
  },
  'zh-TW': {
    eyebrowCheckout: '持牌機構直達結算 · E3-02',
    eyebrowVerify: '防詐騙收款帳戶鎖定指紋 · P03',
    eyebrowWire: '銀行電匯與水單憑證核驗 · P05',
    eyebrowExternal: '商戶外部付款網域白名單守衛 · P06',
    payTitle: '分期付款收銀台',
    airTitle: '確認跳轉至 Airwallex 官方託管收銀台',
    paypalTitle: '確認跳轉至 PayPal 官方錢包收銀台',
    verifyTitle: '收款銀行帳戶核驗一致',
    mismatchTitle: '收款帳號不一致 · 請立即停止轉帳',
    flaggedTitle: '收款帳戶差異已記錄 · 已阻斷繼續匯款',
    wireTitle: '銀行電匯指引與水單憑證上傳',
    prooffailTitle: '水單校驗或上傳未通過 · 請重試',
    proofTitle: '核對水單預覽並確認送出',
    pendingTitle: '銀行水單已送出 · 等待財務核銷',
    externalTitle: '商戶已登記白名單外部付款連結',
    externalReturnTitle: '已從外部支付機構返回 · 正在確認付款結果',
    blockedTitle: '未授權外部付款連結已安全阻斷',
    pciGuaranteeTitle: 'PCI-DSS 零卡號經手安全承諾',
    pciCardOnlyNotice: '卡號只在支付機構頁面輸入，本站點絕不蒐集、經手或儲存任何銀行卡號。',
    hostedChannelsSectionTitle: '線上託管支付通道',
    airwallexOptionTitle: 'Airwallex 官方託管收銀台',
    airwallexOptionDesc: '支援 Visa / Mastercard / Apple Pay / 當地清算網路 · 跳轉至 Airwallex 官方持牌頁面完成付款。',
    airwallexPayCta: '透過 Airwallex 跳轉付款',
    paypalOptionTitle: 'PayPal 官方錢包收銀台',
    paypalOptionDesc: '跳轉至 PayPal 官方商務收款頁面授權付款，簽章回呼驗真後自動更新狀態。',
    paypalPayCta: '透過 PayPal 跳轉付款',
    channelNotConnectedLabel: '支付通道未連接',
    channelNotConnectedBanner: '目前商戶尚未串接線上託管支付通道（支付通道未連接），外跳按鈕已停用；請先核對下方鎖定收款帳戶並透過銀行電匯上傳水單。',
    bankTransferSectionTitle: '銀行電匯 (T/T) 帳戶核驗與水單上傳',
    bankVerifyCta: (tail) => `匯款前核驗鎖定收款帳戶（尾碼 ****${tail}）`,
    goWireTransferCta: '透過已核驗銀行電匯 (T/T) 付款',
    summarySectionLabel: '本期應付分期款項摘要',
    beneficiaryLabel: '收款法定主體',
    bankNameLabel: '收款開戶銀行',
    swiftCodeLabel: 'SWIFT / BIC 代碼',
    lockedAccountLabel: '平台鎖定收款帳號',
    remittanceRefLabel: '指定匯款附言編號',
    lastLockedLabel: '存證與冷靜期狀態',
    piRefLabel: '形式發票編號',
    payableAmountLabel: '本期應付金額',
    leaveDialogTitle: '離站跳轉至第三方持牌支付機構確認',
    leaveDialogIntro: '您即將離開目前商戶網站，前往外部持牌支付機構官方網域完成付款，請仔細核對目標網域：',
    leaveProviderLabel: '目標支付機構',
    leaveTargetDomainLabel: '即將跳轉網域',
    leaveCancelCta: '取消並留在本頁',
    leaveConfirmCta: '已核對網域，繼續跳轉付款',
    verifyAttestedBadge: '平台存證核驗通過 · 尾碼一致',
    verifyPassNotice: (tail) => `核驗通過：目前平台鎖定收款帳戶尾碼 ${tail} 與賣家經 2FA + 24 小時冷靜期存證的主體紀錄完全一致。`,
    verifyConfirmReturnCta: '核對一致，返回收銀台繼續付款',
    verifySwitchMismatchCta: '收到的帳號不一致 · 立即登記檢舉',
    mismatchBadge: '防詐騙高風險警示',
    mismatchStopAlertTitle: '立即停止轉帳（Stop Transfer）',
    mismatchStopAlertBody: (tail) =>
      `請立即停止轉帳（Stop Transfer）！若您在郵件、通訊附件或線下單據中看到的銀行帳號尾碼不是 ${tail}，切勿匯出任何款項，並於下方送出安全檢舉。`,
    mismatchFormLabel: '可疑收款帳號尾碼或異常單據說明 *',
    mismatchFormPlaceholder: '請填寫對方提供的異常帳號尾碼、寄件信箱或聯繫管道說明...',
    mismatchFormError: '請填寫您收到的異常帳號或差異情況以便安全團隊凍結查核。',
    mismatchSubmitCta: '送出帳號不一致安全檢舉',
    mismatchBackSafeCta: '返回檢視平台鎖定指紋',
    flaggedBadge: '差異已記錄 · 匯款已阻斷',
    flaggedStatusBody: '您送出的收款帳戶差異紀錄已產生存證回執。在平台與賣家安全核實完成前，本頁已阻斷繼續匯款展示。',
    flaggedReceiptLabel: '差異存證回執號',
    flaggedBlockedHint: '為保障您的資金安全，目前頁面已隱藏全部銀行匯款帳號與線上付款入口，請勿向任何未核實帳戶匯款。',
    contactSafeCta: '透過官方安全管道聯絡供應商',
    wireSlipFileLabel: (maxMb) => `上傳銀行水單憑證（圖片或 PDF，不超過 ${maxMb} MB） *`,
    wireSlipFileHint: (maxMb) => `支援格式：image/* 照片或 application/pdf 檔案 · 單檔上限 ${maxMb} MB · 行動裝置支援直接拍照上傳。`,
    wireMemoLabel: '買家匯款附言 / 銀行流水備註',
    wireMemoPlaceholder: '例如：PI-2026-0042 / 30% 訂金 / 匯款行流水備註',
    wirePreviewHeading: '上傳前水單預覽已就緒',
    wirePreviewFileNameLabel: '已選水單檔案',
    wirePreviewSizeLabel: '檔案大小',
    wirePreviewTypeLabel: '檔案類型',
    wireErrorSizeExceeded: (maxMb) => `水單檔案大小超過 ${maxMb} MB 上限，未發起上傳。您已填寫的匯款附言已完整保留，請壓縮或改選合規檔案後重試。`,
    wireErrorInvalidType: '檔案類型不在白名單內（僅支援圖片 image/* 或 application/pdf）。您已填寫的匯款附言已完整保留，請重新選擇水單重試。',
    wireErrorUploadFailed: '水單上傳暫時未完成。您已填寫的匯款附言與流水備註已完整保留，請點擊下方按鈕重試送出。',
    wirePreservedMemoNotice: '已為您完整保留下方已填寫的匯款附言備註。',
    wireSubmitCta: '確認送出銀行水單',
    wireRetryCta: '保留附言並重試送出水單',
    pendingBadge: '待賣家財務核銷',
    pendingStatusBody: '您的銀行水單與匯款附言已成功送出，正等待賣家財務核銷入帳，請勿重複匯款。',
    pendingReceiptLabel: '水單送出回執號',
    pendingUploadedFileLabel: '已送出水單檔案',
    pendingSubmittedMemoLabel: '已記錄匯款附言',
    pendingViewStatusCta: '檢視收款核銷進度',
    externalAllowlistedBadge: '商戶白名單已登記 HTTPS 網域',
    externalIntro: '此外部收款連結已通過商戶白名單網域與 HTTPS 加密校驗，跳轉前請再次確認目標網域。',
    externalOpenDialogCta: (domain) => `核對網域並前往 ${domain}`,
    externalFallbackWireCta: '改用銀行電匯 (T/T) 方式',
    externalReturnBadge: '已從支付機構返回',
    externalReturnBody: '您已從白名單外部支付機構返回本站。最終入帳狀態以支付機構簽章通知或財務確認為準，確認前請勿重複發起付款。',
    externalReturnRefLabel: '回跳確認參考號',
    externalCheckStatusCta: '檢視最新付款確認狀態',
    blockedBadge: '越權外連已安全攔截',
    blockedAlertTitle: '已阻斷未登記或不安全的外部付款連結',
    blockedAlertBody: '目標付款位址不在商戶已登記的白名單網域內、商戶尚未設定白名單或未使用安全 HTTPS 加密傳輸，系統已阻斷外跳並移除全部外連入口。',
    blockedReturnSafeCta: '返回安全分期付款頁',
    blockedReportLinkCta: '向平台檢舉可疑付款連結',
  },
  ar: {
    eyebrowCheckout: 'تسوية مرخصة مباشرة للتاجر · E3-02',
    eyebrowVerify: 'بصمة حساب المستفيد لمنع الاحتيال · P03',
    eyebrowWire: 'تحويل بنكي وإيصال الحوالة · P05',
    eyebrowExternal: 'حماية نطاقات الدفع الخارجية · P06',
    payTitle: 'صفحة دفع الدفعات المرحلية',
    airTitle: 'تأكيد الانتقال إلى صفحة دفع Airwallex',
    paypalTitle: 'تأكيد الانتقال إلى صفحة دفع PayPal',
    verifyTitle: 'تم التحقق من تطابق حساب المستفيد البنكي',
    mismatchTitle: 'عدم تطابق الحساب — أوقف التحويل فوراً',
    flaggedTitle: 'تم تسجيل تعارض الحساب البنكي — تم إيقاف التحويل',
    wireTitle: 'تحويل بنكي ورفع إيصال الحوالة',
    prooffailTitle: 'تعذر رفع إيصال الحوالة — يرجى المراجعة وإعادة المحاولة',
    proofTitle: 'معاينة إيصال الحوالة قبل الإرسال',
    pendingTitle: 'تم إرسال إيصال الحوالة — بانتظار مراجعة المالية',
    externalTitle: 'رابط دفع خارجي موثق ضمن القائمة البيضاء',
    externalReturnTitle: 'تمت العودة من مزود الدفع الخارجي',
    blockedTitle: 'تم حظر رابط الدفع الخارجي غير المصرح به',
    pciGuaranteeTitle: 'ضمان PCI-DSS لعدم استلام بيانات البطاقات',
    pciCardOnlyNotice: 'يتم إدخال أرقام البطاقات حصراً في صفحة مؤسسة الدفع المرخصة — لا يجمع هذا الموقع بيانات البطاقات أبداً.',
    hostedChannelsSectionTitle: 'قنوات الدفع الإلكتروني المستضافة',
    airwallexOptionTitle: 'صفحة دفع Airwallex المستضافة',
    airwallexOptionDesc: 'الانتقال المباشر إلى بوابة Airwallex الرسمية المرخصة.',
    airwallexPayCta: 'الدفع عبر Airwallex',
    paypalOptionTitle: 'صفحة دفع PayPal الرسمية',
    paypalOptionDesc: 'الدفع عبر محفظة PayPal مع تأكيد تلقائي موقّع.',
    paypalPayCta: 'الدفع عبر PayPal',
    channelNotConnectedLabel: 'قناة الدفع غير متصلة',
    channelNotConnectedBanner: 'قنوات الدفع المستضافة غير متصلة حالياً لهذا التاجر. يرجى التحقق من الحساب البنكي أدناه واستخدام التحويل البنكي.',
    bankTransferSectionTitle: 'التحويل البنكي (T/T) والتحقق من الإيصال',
    bankVerifyCta: (tail) => `التحقق من حساب المستفيد (****${tail})`,
    goWireTransferCta: 'المتابعة عبر التحويل البنكي الموثق',
    summarySectionLabel: 'ملخص الدفعة المرحلية',
    beneficiaryLabel: 'الكيان القانوني للمستفيد',
    bankNameLabel: 'بنك المستفيد',
    swiftCodeLabel: 'رمز SWIFT / BIC',
    lockedAccountLabel: 'الحساب البنكي المعتمد',
    remittanceRefLabel: 'مرجع الحوالة المطلوب',
    lastLockedLabel: 'حالة التوثيق وفترة التهدئة',
    piRefLabel: 'رقم الفاتورة المبدئية',
    payableAmountLabel: 'المبلغ المستحق حالياً',
    leaveDialogTitle: 'تأكيد مغادرة الموقع إلى مؤسسة الدفع',
    leaveDialogIntro: 'أنت على وشك مغادرة هذا الموقع لإتمام الدفع على نطاق مؤسسة دفع مرخصة:',
    leaveProviderLabel: 'مؤسسة الدفع',
    leaveTargetDomainLabel: 'النطاق المستهدف',
    leaveCancelCta: 'البقاء في هذه الصفحة',
    leaveConfirmCta: 'المتابعة إلى مؤسسة الدفع',
    verifyAttestedBadge: 'تم التحقق الرسمي · الأرقام متطابقة',
    verifyPassNotice: (tail) => `تم التحقق: الحساب المنتهي بـ ${tail} يطابق سجل التوثيق المحمي بالمصادقة الثنائية وفترة 24 ساعة.`,
    verifyConfirmReturnCta: 'الحساب متطابق — العودة للدفع',
    verifySwitchMismatchCta: 'الحساب غير متطابق — الإبلاغ عن تعارض',
    mismatchBadge: 'تحذير أمني عاجل',
    mismatchStopAlertTitle: 'أوقف التحويل فوراً (Stop Transfer)',
    mismatchStopAlertBody: (tail) => `أوقف التحويل فوراً! إذا طُلب منك التحويل لحساب لا ينتهي بـ ${tail} فلا تحول أي مبلغ وأبلغ أدناه.`,
    mismatchFormLabel: 'تفاصيل الحساب المشبوه أو المرجع *',
    mismatchFormPlaceholder: 'أدخل تفاصيل الحساب غير المتطابق...',
    mismatchFormError: 'يرجى إدخال تفاصيل التعارض للمراجعة الأمنية.',
    mismatchSubmitCta: 'إرسال بلاغ عدم تطابق الحساب',
    mismatchBackSafeCta: 'العودة لملخص التحقق الآمن',
    flaggedBadge: 'تم تسجيل التعارض · التحويل موقوف',
    flaggedStatusBody: 'تم تسجيل بلاغ تعارض الحساب البنكي وإيقاف عرض بيانات التحويل لحين المراجعة.',
    flaggedReceiptLabel: 'رقم إيصال البلاغ',
    flaggedBlockedHint: 'لحماية أموالك تم إخفاء أرقام الحسابات وإجراءات الدفع مؤقتاً.',
    contactSafeCta: 'التواصل الآمن مع المورد',
    wireSlipFileLabel: (maxMb) => `رفع إيصال الحوالة البنكية (صورة أو PDF حتى ${maxMb} ميجابايت) *`,
    wireSlipFileHint: (maxMb) => `الصيغ المدعومة: صور أو PDF بحد أقصى ${maxMb} ميجابايت.`,
    wireMemoLabel: 'ملاحظة الحوالة / مرجع المشتري',
    wireMemoPlaceholder: 'مثال: PI-2026-0042 / دفعة مقدمة 30%',
    wirePreviewHeading: 'معاينة إيصال الحوالة جاهزة',
    wirePreviewFileNameLabel: 'الملف المحدد',
    wirePreviewSizeLabel: 'حجم الملف',
    wirePreviewTypeLabel: 'نوع المستند',
    wireErrorSizeExceeded: (maxMb) => `حجم الملف يتجاوز الحد الأقصى (${maxMb} ميجابايت). تم الاحتفاظ بملاحظة الحوالة — اختر ملفاً أصغر.`,
    wireErrorInvalidType: 'صيغة الملف غير مدعومة (يُقبل الصور وملفات PDF فقط). تم الاحتفاظ بملاحظة الحوالة.',
    wireErrorUploadFailed: 'تعذر إكمال رفع الإيصال. تم الاحتفاظ بملاحظة الحوالة أدناه — يرجى إعادة المحاولة.',
    wirePreservedMemoNotice: 'تم الاحتفاظ بملاحظة الحوالة التي أدخلتها.',
    wireSubmitCta: 'تأكيد وإرسال إيصال الحوالة',
    wireRetryCta: 'إعادة إرسال إيصال الحوالة',
    pendingBadge: 'بانتظار مطابقة المالية',
    pendingStatusBody: 'تم استلام إيصال الحوالة وملاحظة المرجع بنجاح وبانتظار مراجعة القسم المالي.',
    pendingReceiptLabel: 'رقم إيصال الاستلام',
    pendingUploadedFileLabel: 'ملف الإيصال المرسل',
    pendingSubmittedMemoLabel: 'ملاحظة الحوالة المسجلة',
    pendingViewStatusCta: 'عرض حالة التحقق من الدفع',
    externalAllowlistedBadge: 'نطاق HTTPS معتمد في القائمة البيضاء',
    externalIntro: 'يطابق رابط الدفع الخارجي قائمة النطاقات المعتمدة للتاجر عبر HTTPS.',
    externalOpenDialogCta: (domain) => `مراجعة والمتابعة إلى ${domain}`,
    externalFallbackWireCta: 'استخدام التحويل البنكي بدلاً من ذلك',
    externalReturnBadge: 'تمت العودة من مؤسسة الدفع',
    externalReturnBody: 'لقد عدت من مزود الدفع الخارجي. يتم تأكيد التسوية النهائية عبر إشعار موقّع — تجنب الدفع المكرر.',
    externalReturnRefLabel: 'مرجع العودة',
    externalCheckStatusCta: 'التحقق من حالة التسوية',
    blockedBadge: 'تم حظر الرابط الخارجي',
    blockedAlertTitle: 'تم حظر رابط الدفع الخارجي غير الموثق',
    blockedAlertBody: 'الرابط المستهدف خارج القائمة البيضاء المسجلة للتاجر أو لا يستخدم بروتوكول HTTPS الآمن.',
    blockedReturnSafeCta: 'العودة إلى صفحة الدفع الآمنة',
    blockedReportLinkCta: 'الإبلاغ عن رابط دفع مشبوه',
  },
}

export function getBuyerCheckoutAcCopy(locale: SiteLocale): BuyerCheckoutAcCopy {
  if (locale === 'zh-CN' || locale === 'zh-TW' || locale === 'ar') {
    return CHECKOUT_AC_COPY[locale]
  }
  return CHECKOUT_AC_COPY.en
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

function sanitizeInternalHref(raw: string | undefined, fallback = '#'): string {
  if (!raw) return fallback
  const trimmed = raw.trim()
  if ((trimmed.startsWith('/') && !trimmed.startsWith('//')) || trimmed.startsWith('#')) {
    return trimmed
  }
  return fallback
}

function normalizeAllowlistedDomainEntry(raw: string): string | null {
  const cleaned = raw.trim().toLowerCase()
  if (!cleaned) return null
  if (cleaned.includes('://') || cleaned.includes('/') || cleaned.includes('?') || cleaned.includes('#') || cleaned.includes(':') || cleaned.includes('*')) {
    return null
  }
  if (/\s/.test(cleaned) || cleaned.startsWith('.') || cleaned.endsWith('.')) {
    return null
  }
  const labels = cleaned.split('.')
  if (labels.length < 2 || labels.some((part) => part.length === 0)) {
    return null
  }
  return cleaned
}

/**
 * 严格校验商户外部付款链接（UI-PAY-02 / P06）：
 * - 必须存在非空商户白名单域名配置；
 * - 必须使用严格的 `https:` 协议且不含内嵌凭据；
 * - 目标主机名必须精确等于白名单域名或其合法子域名（`host === domain || host.endsWith('.' + domain)`），防止前缀/后缀欺骗。
 */
export function validateExternalPaymentUrl(rawUrl: string | undefined, allowedDomains: readonly string[] | undefined): ExternalPaymentValidationResult {
  if (!rawUrl || typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    return { allowed: false, reason: 'missing_url' }
  }
  if (!allowedDomains || allowedDomains.length === 0) {
    return { allowed: false, reason: 'empty_allowlist' }
  }
  const normalizedAllowlist: string[] = []
  for (const entry of allowedDomains) {
    if (typeof entry !== 'string') continue
    const normalized = normalizeAllowlistedDomainEntry(entry)
    if (normalized) normalizedAllowlist.push(normalized)
  }
  if (normalizedAllowlist.length === 0) {
    return { allowed: false, reason: 'empty_allowlist' }
  }

  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    return { allowed: false, reason: 'invalid_url' }
  }

  if (parsed.protocol !== 'https:') {
    return { allowed: false, reason: 'insecure_protocol' }
  }
  if (parsed.username || parsed.password) {
    return { allowed: false, reason: 'invalid_url' }
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '')
  if (!hostname.includes('.')) {
    return { allowed: false, reason: 'invalid_url' }
  }

  for (const domain of normalizedAllowlist) {
    if (hostname === domain || hostname.endsWith(`.${domain}`)) {
      return {
        allowed: true,
        normalizedUrl: parsed.toString(),
        hostname,
        matchedDomain: domain,
      }
    }
  }

  return { allowed: false, reason: 'domain_not_allowlisted' }
}

function parseTrustedPspHttpsUrl(
  rawUrl: string | undefined,
  defaultDomain: string,
  channelEnabled: boolean,
): { readonly connected: boolean; readonly domain: string; readonly href: string } {
  if (!channelEnabled) {
    return { connected: false, domain: defaultDomain, href: '' }
  }
  if (!rawUrl || rawUrl.trim().length === 0) {
    return { connected: false, domain: defaultDomain, href: '' }
  }
  try {
    const parsed = new URL(rawUrl.trim())
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname) {
      return { connected: false, domain: defaultDomain, href: '' }
    }
    return {
      connected: true,
      domain: parsed.hostname.toLowerCase(),
      href: parsed.toString(),
    }
  } catch {
    return { connected: false, domain: defaultDomain, href: '' }
  }
}

// 组件专属补充样式：严格遵循 Tokens v2 CSS 变量（零硬编码十六进制色值、零 100vw、>=44px 触控目标、原生 <dialog> 滚动隔离）。
const CHECKOUT_AC_EXTRA_CSS = [
  '/* quote-ac-checkout-css-start */',
  '.bt-checkout-ac-root { display: grid; gap: 1.25rem; min-inline-size: 0; }',
  '.bt-checkout-dialog {',
  '  inline-size: min(34rem, calc(100% - 1.5rem));',
  '  max-inline-size: 34rem;',
  '  border: 1px solid var(--bt-border);',
  '  border-radius: var(--bt-radius-lg);',
  '  background: var(--bt-bg);',
  '  color: var(--bt-text);',
  '  padding-block: 1.35rem;',
  '  padding-inline: 1.35rem;',
  '}',
  '.bt-checkout-dialog[open] { display: grid; gap: 1rem; }',
  'dialog:modal { overscroll-behavior: contain; }',
  'dialog::backdrop {',
  '  overflow: hidden;',
  '  overscroll-behavior: contain;',
  '  background: color-mix(in srgb, var(--bt-text) 48%, transparent);',
  '}',
  '.bt-psp-grid { display: grid; gap: 0.85rem; margin-block: 0.75rem 1rem; min-inline-size: 0; }',
  '.bt-psp-card {',
  '  display: grid;',
  '  gap: 0.65rem;',
  '  padding-block: 1rem;',
  '  padding-inline: 1rem;',
  '  border: 1px solid var(--bt-border);',
  '  border-radius: var(--bt-radius-md);',
  '  background: var(--bt-bg);',
  '  min-inline-size: 0;',
  '}',
  '.bt-psp-card[data-selected="true"] { border-color: var(--bt-primary); }',
  '.bt-btn[disabled] {',
  '  opacity: 0.62;',
  '  cursor: not-allowed;',
  '  background: var(--bt-surface-alt);',
  '  color: var(--bt-text-muted);',
  '  border-color: var(--bt-border);',
  '}',
  '.bt-wire-preview {',
  '  border: 1px solid var(--bt-success);',
  '  background: var(--bt-success-bg);',
  '  border-radius: var(--bt-radius-md);',
  '  padding-block: 0.9rem;',
  '  padding-inline: 1rem;',
  '  margin-block: 0.75rem;',
  '}',
  '.bt-wire-thumb {',
  '  max-inline-size: 12rem;',
  '  max-block-size: 9rem;',
  '  border-radius: var(--bt-radius-sm);',
  '  border: 1px solid var(--bt-border);',
  '  margin-block-start: 0.5rem;',
  '  object-fit: contain;',
  '}',
  '.bt-error-msg { display: none; color: var(--bt-danger); font-size: 0.84rem; margin-block: 0.2rem 0; }',
  '.bt-field :is(:user-invalid, .user-invalid-fallback) { border-color: var(--bt-danger); background: var(--bt-danger-bg); }',
  '.bt-field :is(:user-invalid, .user-invalid-fallback) + .bt-error-msg { display: block; }',
  '.bt-visually-hidden:where(:not(:focus-within, :active)) {',
  '  position: absolute;',
  '  clip-path: inset(50%);',
  '  overflow: hidden;',
  '  inline-size: 1px;',
  '  block-size: 1px;',
  '  margin: -1px;',
  '  padding: 0;',
  '  border: 0;',
  '  white-space: nowrap;',
  '}',
  '/* quote-ac-checkout-css-end */',
].join('\n')

function buildCheckoutAcInlineJs(params: {
  readonly hasLeaveDialog: boolean
  readonly autoOpenInvokerId?: string
  readonly hasWireProofForm: boolean
  readonly hasMismatchForm: boolean
}): string {
  // 注意：inline script 中严禁出现任何带双斜杠的外部协议字面量，以确保 auditBuyerTemplateHtml 零违规。
  const chunks: string[] = ['(()=>{']

  if (params.hasLeaveDialog) {
    const autoIdJson = params.autoOpenInvokerId ? JSON.stringify(params.autoOpenInvokerId) : 'null'
    chunks.push(
      `const dialog=document.getElementById('checkout-leave-dialog');`,
      `if(dialog){`,
      `const providerEl=dialog.querySelector('[data-leave-provider-name]');`,
      `const domainEl=dialog.querySelector('[data-leave-target-domain]');`,
      `const confirmEl=dialog.querySelector('[data-leave-confirm]');`,
      `let lastInvoker=null;`,
      `const applyInvoker=(btn)=>{`,
      `if(!btn)return;`,
      `const prov=btn.getAttribute('data-psp-provider');`,
      `const dom=btn.getAttribute('data-psp-domain');`,
      `const url=btn.getAttribute('data-psp-url');`,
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
      `const autoId=${autoIdJson};`,
      `if(autoId){const autoBtn=document.getElementById(autoId);if(autoBtn&&!autoBtn.disabled){openModal(autoBtn);}}`,
      `}`,
    )
  }

  if (params.hasWireProofForm) {
    chunks.push(
      `const root=document.querySelector('[data-checkout-ac-root]');`,
      `const form=document.querySelector('form[data-wire-proof-form]');`,
      `const fileInput=document.getElementById('wire-slip-file');`,
      `const errPanel=document.querySelector('[data-wire-error-panel]');`,
      `const errText=document.querySelector('[data-wire-error-text]');`,
      `const previewPanel=document.querySelector('[data-wire-preview-panel]');`,
      `const nameOut=document.querySelector('[data-preview-file-name]');`,
      `const sizeOut=document.querySelector('[data-preview-file-size]');`,
      `const typeOut=document.querySelector('[data-preview-file-type]');`,
      `const thumbImg=document.querySelector('[data-preview-image-thumb]');`,
      `const live=document.getElementById('checkout-live-region');`,
      `let prevObjUrl='';`,
      `if(form&&fileInput){`,
      `const maxBytes=Number(fileInput.getAttribute('data-max-bytes')||'10485760');`,
      `const msgSize=fileInput.getAttribute('data-msg-size-exceeded')||'File too large';`,
      `const msgType=fileInput.getAttribute('data-msg-invalid-type')||'Invalid file format';`,
      `const fmtSize=(bytes)=>{if(bytes>=1048576)return (bytes/1048576).toFixed(2)+' MB';return Math.max(1,Math.round(bytes/1024))+' KB';};`,
      `const isAllowed=(f)=>{`,
      `const mime=String(f.type||'').toLowerCase();`,
      `if(mime==='application/pdf'||mime.startsWith('image/'))return true;`,
      `if(!mime){const n=String(f.name||'').toLowerCase();return /\\.(pdf|png|jpe?g|webp|gif|heic|heif)$/.test(n);}`,
      `return false;`,
      `};`,
      `const setFail=(msg)=>{`,
      `if(root)root.setAttribute('data-checkout-state','prooffail');`,
      `fileInput.setAttribute('aria-invalid','true');`,
      `fileInput.setAttribute('aria-describedby','wire-error-panel');`,
      `fileInput.classList?.add('user-invalid-fallback');`,
      `if(errText)errText.textContent=msg;`,
      `if(errPanel)errPanel.hidden=false;`,
      `if(previewPanel)previewPanel.hidden=true;`,
      `if(live)live.textContent=msg;`,
      `};`,
      `const setPreview=(f)=>{`,
      `if(root)root.setAttribute('data-checkout-state','proof');`,
      `fileInput.setAttribute('aria-invalid','false');`,
      `fileInput.removeAttribute('aria-describedby');`,
      `fileInput.classList?.remove('user-invalid-fallback');`,
      `if(errPanel)errPanel.hidden=true;`,
      `if(nameOut)nameOut.textContent=f.name||'wire-slip';`,
      `if(sizeOut)sizeOut.textContent=fmtSize(Number(f.size||0));`,
      `if(typeOut)typeOut.textContent=f.type||'application/octet-stream';`,
      `if(thumbImg){`,
      `if(prevObjUrl&&typeof URL!=='undefined'&&typeof URL.revokeObjectURL==='function'){URL.revokeObjectURL(prevObjUrl);prevObjUrl='';}`,
      `if(String(f.type||'').toLowerCase().startsWith('image/')&&typeof URL!=='undefined'&&typeof URL.createObjectURL==='function'){`,
      `prevObjUrl=URL.createObjectURL(f);thumbImg.setAttribute('src',prevObjUrl);thumbImg.hidden=false;`,
      `}else{thumbImg.hidden=true;}`,
      `}`,
      `if(previewPanel)previewPanel.hidden=false;`,
      `};`,
      `fileInput.addEventListener('change',()=>{`,
      `const f=fileInput.files&&fileInput.files[0];`,
      `if(!f)return;`,
      `if(Number(f.size||0)>maxBytes){setFail(msgSize);return;}`,
      `if(!isAllowed(f)){setFail(msgType);return;}`,
      `setPreview(f);`,
      `});`,
      `form.addEventListener('submit',e=>{`,
      `const curState=root?.getAttribute('data-checkout-state');`,
      `const f=fileInput.files&&fileInput.files[0];`,
      `if(curState==='prooffail'||fileInput.getAttribute('aria-invalid')==='true'){e.preventDefault();fileInput.focus();return;}`,
      `if(f&&(Number(f.size||0)>maxBytes||!isAllowed(f))){e.preventDefault();if(Number(f.size||0)>maxBytes)setFail(msgSize);else setFail(msgType);fileInput.focus();}`,
      `});`,
      `}`,
    )
  }

  if (params.hasMismatchForm) {
    chunks.push(
      `const mForm=document.querySelector('form[data-mismatch-report-form]');`,
      `const mLive=document.getElementById('checkout-live-region');`,
      `if(mForm){`,
      `const sync=(el,force=false)=>{if(!el||typeof el.setAttribute!=='function')return;const bad=force||!String(el.value||'').trim();el.classList?.toggle('user-invalid-fallback',bad);el.setAttribute('aria-invalid',bad?'true':'false');const errId=el.dataset?.error;if(errId){if(bad)el.setAttribute('aria-describedby',errId);else el.removeAttribute('aria-describedby');if(bad&&mLive){const node=document.getElementById(errId);if(node)mLive.textContent=node.textContent||'';}}};`,
      `mForm.querySelectorAll('textarea,input').forEach(el=>{el.addEventListener('blur',()=>sync(el));el.addEventListener('input',()=>{if(el.getAttribute('aria-invalid')==='true')sync(el);});el.addEventListener('invalid',()=>sync(el,true));});`,
      `}`,
    )
  }

  chunks.push('})();')
  return chunks.join('')
}

function renderSettlementSummaryAsideHtml(input: BuyerCheckoutAcPageInput, copy: BuyerCheckoutAcCopy, includeBankAccount: boolean): string {
  const milestoneLabel = input.milestoneLabel ?? copy.payableAmountLabel
  return [
    `<aside class="bt-card" aria-label="${escapeHtml(copy.summarySectionLabel)}">`,
    `<p class="bt-eyebrow">${escapeHtml(milestoneLabel)}</p>`,
    `<p class="bt-kpi-value bt-mono">${escapeHtml(input.amountDisplay)}</p>`,
    `<div class="bt-alert bt-alert-success">`,
    `<strong>${escapeHtml(copy.pciGuaranteeTitle)}</strong>`,
    `<p style="margin:0.35rem 0 0">${escapeHtml(copy.pciCardOnlyNotice)}</p>`,
    `</div>`,
    `<dl class="bt-kv-list">`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.piRefLabel)}</dt><dd class="bt-mono">${escapeHtml(input.piNumber)} (${escapeHtml(input.versionLabel)})</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.beneficiaryLabel)}</dt><dd>${escapeHtml(input.legalEntityName)}</dd></div>`,
    includeBankAccount
      ? [
          `<div class="bt-kv-row"><dt>${escapeHtml(copy.bankNameLabel)}</dt><dd>${escapeHtml(input.bankWire.bankName)}</dd></div>`,
          `<div class="bt-kv-row"><dt>${escapeHtml(copy.swiftCodeLabel)}</dt><dd class="bt-mono">${escapeHtml(input.bankWire.swiftCode)}</dd></div>`,
          `<div class="bt-kv-row"><dt>${escapeHtml(copy.lockedAccountLabel)}</dt><dd class="bt-mono">${escapeHtml(input.bankWire.maskedAccount)}</dd></div>`,
          `<div class="bt-kv-row"><dt>${escapeHtml(copy.remittanceRefLabel)}</dt><dd class="bt-mono">${escapeHtml(input.bankWire.remittanceRef)}</dd></div>`,
        ].join('\n')
      : '',
    `</dl>`,
    `</aside>`,
  ]
    .filter(Boolean)
    .join('\n')
}

function renderLeaveConfirmationDialogHtml(params: {
  readonly copy: BuyerCheckoutAcCopy
  readonly piNumber: string
  readonly versionLabel: string
  readonly amountDisplay: string
  readonly providerName: string
  readonly targetDomain: string
  readonly confirmHref: string
  readonly confirmIsPrimaryAction: boolean
}): string {
  const { copy } = params
  const primaryAttr = params.confirmIsPrimaryAction ? ' data-primary-action="confirm-hosted-redirect"' : ''
  return [
    `<dialog id="checkout-leave-dialog" class="bt-checkout-dialog" closedby="any" aria-labelledby="checkout-leave-dialog-title" data-checkout-leave-dialog="true">`,
    `<h2 id="checkout-leave-dialog-title" style="margin-block-end:0.25rem">${escapeHtml(copy.leaveDialogTitle)}</h2>`,
    `<p class="bt-field-hint">${escapeHtml(copy.leaveDialogIntro)}</p>`,
    `<dl class="bt-kv-list">`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.leaveProviderLabel)}</dt><dd data-leave-provider-name="true">${escapeHtml(params.providerName)}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.leaveTargetDomainLabel)}</dt><dd class="bt-mono" data-leave-target-domain="true">${escapeHtml(params.targetDomain)}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.piRefLabel)}</dt><dd class="bt-mono" data-leave-pi="true">${escapeHtml(params.piNumber)} (${escapeHtml(params.versionLabel)})</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.payableAmountLabel)}</dt><dd class="bt-mono" data-leave-amount="true">${escapeHtml(params.amountDisplay)}</dd></div>`,
    `</dl>`,
    `<div class="bt-alert bt-alert-success" style="margin-block:0.5rem">`,
    `<p style="margin:0;font-weight:600" data-leave-card-notice="true">${escapeHtml(copy.pciCardOnlyNotice)}</p>`,
    `</div>`,
    `<form method="dialog" data-leave-dialog-form="true">`,
    `<div class="bt-actions" style="justify-content:flex-end">`,
    `<button type="submit" value="cancel" class="bt-btn bt-btn-secondary" data-leave-cancel="true" autofocus>${escapeHtml(copy.leaveCancelCta)}</button>`,
    params.confirmHref
      ? `<a id="checkout-leave-confirm-link" class="bt-btn bt-btn-primary" href="${escapeHtml(params.confirmHref)}" rel="noopener noreferrer" data-leave-confirm="true"${primaryAttr}>${escapeHtml(copy.leaveConfirmCta)}</a>`
      : '',
    `</div>`,
    `</form>`,
    `</dialog>`,
  ]
    .filter(Boolean)
    .join('\n')
}

function renderWireUploadSectionHtml(params: {
  readonly input: BuyerCheckoutAcPageInput
  readonly copy: BuyerCheckoutAcCopy
  readonly mode: 'inline' | 'wire' | 'proof' | 'prooffail'
  readonly isPrimarySubmit: boolean
}): string {
  const { input, copy, mode } = params
  const maxBytes = input.maxProofBytes && input.maxProofBytes > 0 ? Math.trunc(input.maxProofBytes) : DEFAULT_MAX_WIRE_PROOF_BYTES
  const maxMb = Math.max(1, Math.round(maxBytes / (1024 * 1024)))
  const uploadAction = sanitizeInternalHref(input.wireSlipUploadAction, '/_api/payments/wire-slip')
  const verifyHref = sanitizeInternalHref(input.verifyAccountHref, '/verify-bank')
  const memoValue = input.wireMemo ?? ''
  const draft = input.proofDraft

  const errReason = input.proofErrorReason ?? 'size_exceeded'
  const initialErrText =
    errReason === 'invalid_type' ? copy.wireErrorInvalidType : errReason === 'upload_failed' ? copy.wireErrorUploadFailed : copy.wireErrorSizeExceeded(maxMb)

  const isFail = mode === 'prooffail'
  const isProof = mode === 'proof'
  const previewDataUrl = draft?.previewDataUrl && /^data:image\/[a-z0-9.+-]+;base64,/i.test(draft.previewDataUrl) ? draft.previewDataUrl : ''

  const submitPrimaryAttr = params.isPrimarySubmit
    ? isFail
      ? ' data-primary-action="retry-wire-proof" data-wire-retry-submit="true"'
      : ' data-primary-action="submit-wire-proof"'
    : ''
  const submitLabel = isFail ? copy.wireRetryCta : copy.wireSubmitCta

  return [
    `<form method="post" action="${escapeHtml(uploadAction)}" enctype="multipart/form-data" data-wire-proof-form="true" novalidate>`,
    `<div id="wire-error-panel" class="bt-alert bt-alert-danger" role="alert" data-wire-error-panel="true"${isFail ? '' : ' hidden'}>`,
    `<p style="margin:0;font-weight:600" data-wire-error-text="true">${escapeHtml(initialErrText)}</p>`,
    memoValue ? `<p class="bt-field-hint" style="margin-block-start:0.3rem;color:var(--bt-danger)">${escapeHtml(copy.wirePreservedMemoNotice)}</p>` : '',
    `</div>`,
    `<div class="bt-field">`,
    `<label for="wire-remittance-memo">${escapeHtml(copy.wireMemoLabel)}</label>`,
    `<input id="wire-remittance-memo" name="remittanceMemo" type="text" value="${escapeHtml(memoValue)}" placeholder="${escapeHtml(copy.wireMemoPlaceholder)}" autocorrect="off" autocapitalize="none" spellcheck="false" aria-invalid="false" data-wire-memo-input="true">`,
    `</div>`,
    `<div class="bt-field">`,
    `<label for="wire-slip-file">${escapeHtml(copy.wireSlipFileLabel(maxMb))}</label>`,
    `<input id="wire-slip-file" name="wireSlip" type="file" accept="image/*,application/pdf" capture="environment" aria-invalid="${isFail ? 'true' : 'false'}"${isFail ? ' aria-describedby="wire-error-panel"' : ''} data-max-bytes="${maxBytes}" data-msg-size-exceeded="${escapeHtml(copy.wireErrorSizeExceeded(maxMb))}" data-msg-invalid-type="${escapeHtml(copy.wireErrorInvalidType)}">`,
    `<p class="bt-field-hint">${escapeHtml(copy.wireSlipFileHint(maxMb))}</p>`,
    `</div>`,
    `<div class="bt-wire-preview" data-wire-preview-panel="true"${isProof ? '' : ' hidden'}>`,
    `<strong style="display:block;margin-block-end:0.45rem">${escapeHtml(copy.wirePreviewHeading)}</strong>`,
    `<dl class="bt-kv-list">`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.wirePreviewFileNameLabel)}</dt><dd class="bt-mono" data-preview-file-name="true">${escapeHtml(draft?.fileName ?? '—')}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.wirePreviewSizeLabel)}</dt><dd class="bt-mono" data-preview-file-size="true">${escapeHtml(draft?.fileSizeLabel ?? '—')}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.wirePreviewTypeLabel)}</dt><dd class="bt-mono" data-preview-file-type="true">${escapeHtml(draft?.mimeType ?? 'application/pdf')}</dd></div>`,
    `</dl>`,
    `<img class="bt-wire-thumb" alt="" data-preview-image-thumb="true"${previewDataUrl ? ` src="${escapeHtml(previewDataUrl)}"` : ' hidden'}>`,
    `</div>`,
    `<div id="checkout-live-region" class="bt-visually-hidden" aria-live="polite"></div>`,
    `<div class="bt-actions">`,
    `<button type="submit" class="bt-btn bt-btn-primary bt-btn-block"${submitPrimaryAttr}>${escapeHtml(submitLabel)} · ${escapeHtml(input.amountDisplay)}</button>`,
    `<a class="bt-btn bt-btn-secondary bt-btn-block" href="${escapeHtml(verifyHref)}" data-verify-account-link="true">${escapeHtml(copy.bankVerifyCta(input.bankWire.tailDigits))}</a>`,
    `</div>`,
    `</form>`,
  ]
    .filter(Boolean)
    .join('\n')
}

function buildSanitizedSafeShell(shell: BuyerPageShellOptions): BuyerPageShellOptions {
  const safeLangHrefs: Partial<Record<SiteLocale, string>> = {}
  if (shell.languageSwitchHrefs) {
    for (const [loc, raw] of Object.entries(shell.languageSwitchHrefs) as [SiteLocale, string | undefined][]) {
      safeLangHrefs[loc] = sanitizeInternalHref(raw, loc === 'en' ? '/' : `/${loc}/`)
    }
  }
  return {
    ...shell,
    activeNav: 'payment',
    includeStickyMobileBar: false,
    whatsappHref: undefined,
    reportSiteHref: sanitizeInternalHref(shell.reportSiteHref, '/report'),
    languageSwitchHrefs: Object.keys(safeLangHrefs).length > 0 ? safeLangHrefs : undefined,
  }
}

/**
 * UI-PAY-02 (`QUOTE-PAY-AC-CHECKOUT-STATES`) 13 态买家付款收银台、托管离站确认、防诈骗银行核验三态、
 * 银行水单预览与失败保留附言、外部白名单链接守卫渲染器。
 */
export function renderBuyerCheckoutAcPage(input: BuyerCheckoutAcPageInput): RenderedBuyerPageArtifact {
  const copy = getBuyerCheckoutAcCopy(input.locale)
  const requestedState: BuyerCheckoutAcState = input.state ?? 'pay'
  const safeShell = buildSanitizedSafeShell(input)

  // 外部白名单守卫：当请求 external 态但白名单为空、域名越权或非 HTTPS 时，强制降级为 blocked 态且绝不输出任何外链 href！
  const externalCheck =
    requestedState === 'external'
      ? validateExternalPaymentUrl(input.externalPaymentUrl, input.allowedExternalDomains)
      : { allowed: false as const, reason: 'missing_url' as const }

  const effectiveState: BuyerCheckoutAcState = requestedState === 'external' && !externalCheck.allowed ? 'blocked' : requestedState

  const pageId: BuyerPageTemplateId =
    effectiveState === 'verify' || effectiveState === 'mismatch' || effectiveState === 'flagged' ? 'P03_ANTIFRAUD_BANK_VERIFY' : 'P02_MILESTONE_CHECKOUT'

  const checkoutHomeHref = sanitizeInternalHref(input.checkoutHomeHref ?? input.returnToCheckoutHref, '/checkout')
  const verifyHref = sanitizeInternalHref(input.verifyAccountHref, '/verify-account')
  const reportMismatchHref = sanitizeInternalHref(input.reportMismatchHref, '/report?type=bank-mismatch')
  const reportSiteHref = sanitizeInternalHref(input.reportSiteHref, '/report')
  const contactSafeHref = sanitizeInternalHref(input.contactSafeHref, '/inquiry')
  const paymentStatusHref = sanitizeInternalHref(input.paymentStatusHref, '#payment-status')

  // ============================================================================
  // 分支 A：blocked（未授权外部付款链接阻断态 — 整页 HTML 严禁输出任何外链 href 或未授权 URL 字串）
  // ============================================================================
  if (effectiveState === 'blocked') {
    const blockedMainHtml = [
      `<div class="bt-checkout-ac-root" data-checkout-ac-root data-checkout-state="blocked">`,
      `<section class="bt-card" style="max-inline-size:42rem;margin-inline:auto;padding-block:1.75rem;padding-inline:1.5rem" data-external-blocked-card="true">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowExternal)}</p>`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-danger">${escapeHtml(copy.blockedBadge)}</span>`,
      `<span class="bt-badge bt-mono">${escapeHtml(input.piNumber)} (${escapeHtml(input.versionLabel)})</span>`,
      `</div>`,
      `<h1 style="margin-block-start:0.65rem">${escapeHtml(copy.blockedTitle)}</h1>`,
      `<div class="bt-alert bt-alert-danger" role="alert">`,
      `<strong>${escapeHtml(copy.blockedAlertTitle)}</strong>`,
      `<p style="margin:0.35rem 0 0">${escapeHtml(copy.blockedAlertBody)}</p>`,
      `</div>`,
      `<div class="bt-actions">`,
      `<a class="bt-btn bt-btn-primary" href="${escapeHtml(checkoutHomeHref)}" data-primary-action="return-safe-checkout">${escapeHtml(copy.blockedReturnSafeCta)}</a>`,
      `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(reportSiteHref)}">${escapeHtml(copy.blockedReportLinkCta)}</a>`,
      `</div>`,
      `</section>`,
      `</div>`,
    ].join('\n')

    return renderBuyerShellDocument({
      pageId,
      figmaNodeId: '237:125198',
      title: `${copy.blockedTitle} · ${input.piNumber}`,
      description: copy.blockedAlertTitle,
      noindex: true,
      shell: safeShell,
      mainHtml: blockedMainHtml,
      extraCss: CHECKOUT_AC_EXTRA_CSS,
    })
  }

  // ============================================================================
  // 分支 B：external（已通过白名单与 HTTPS 严格核验的外部付款链接态）
  // ============================================================================
  if (effectiveState === 'external' && externalCheck.allowed) {
    const providerLabel = input.externalProviderName ?? externalCheck.matchedDomain
    const externalMainHtml = [
      `<div class="bt-checkout-ac-root" data-checkout-ac-root data-checkout-state="external">`,
      `<section class="bt-page-head">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowExternal)}</p>`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-success">${escapeHtml(copy.externalAllowlistedBadge)}</span>`,
      `<span class="bt-badge bt-mono">${escapeHtml(input.piNumber)} (${escapeHtml(input.versionLabel)})</span>`,
      `</div>`,
      `<h1 style="margin-block-start:0.5rem">${escapeHtml(copy.externalTitle)}</h1>`,
      `<p class="bt-subtitle">${escapeHtml(copy.externalIntro)}</p>`,
      `</section>`,
      `<div class="bt-layout-2col">`,
      `<section class="bt-card" aria-label="${escapeHtml(copy.externalTitle)}">`,
      `<dl class="bt-kv-list">`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.leaveProviderLabel)}</dt><dd>${escapeHtml(providerLabel)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.leaveTargetDomainLabel)}</dt><dd class="bt-mono" data-external-target-domain="true">${escapeHtml(externalCheck.hostname)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.payableAmountLabel)}</dt><dd class="bt-mono">${escapeHtml(input.amountDisplay)}</dd></div>`,
      `</dl>`,
      `<div class="bt-alert bt-alert-success">`,
      `<strong>${escapeHtml(copy.pciGuaranteeTitle)}</strong>`,
      `<p style="margin:0.35rem 0 0" data-external-card-notice="true">${escapeHtml(copy.pciCardOnlyNotice)}</p>`,
      `</div>`,
      `<div class="bt-actions">`,
      `<button type="button" id="external-pay-trigger" class="bt-btn bt-btn-primary bt-btn-block" data-primary-action="open-external-leave-dialog" data-leave-trigger="true" data-psp-provider="${escapeHtml(providerLabel)}" data-psp-domain="${escapeHtml(externalCheck.hostname)}" data-psp-url="${escapeHtml(externalCheck.normalizedUrl)}" command="show-modal" commandfor="checkout-leave-dialog">${escapeHtml(copy.externalOpenDialogCta(externalCheck.hostname))}</button>`,
      `<a class="bt-btn bt-btn-secondary bt-btn-block" href="${escapeHtml(checkoutHomeHref)}">${escapeHtml(copy.externalFallbackWireCta)}</a>`,
      `</div>`,
      `</section>`,
      renderSettlementSummaryAsideHtml(input, copy, true),
      `</div>`,
      renderLeaveConfirmationDialogHtml({
        copy,
        piNumber: input.piNumber,
        versionLabel: input.versionLabel,
        amountDisplay: input.amountDisplay,
        providerName: providerLabel,
        targetDomain: externalCheck.hostname,
        confirmHref: externalCheck.normalizedUrl,
        confirmIsPrimaryAction: false,
      }),
      `</div>`,
    ].join('\n')

    return renderBuyerShellDocument({
      pageId,
      figmaNodeId: '237:125198',
      title: `${copy.externalTitle} · ${input.piNumber}`,
      description: copy.externalIntro,
      noindex: true,
      shell: safeShell,
      mainHtml: externalMainHtml,
      extraCss: CHECKOUT_AC_EXTRA_CSS,
      inlineJs: buildCheckoutAcInlineJs({
        hasLeaveDialog: true,
        hasWireProofForm: false,
        hasMismatchForm: false,
      }),
    })
  }

  // ============================================================================
  // 分支 C：externalreturn（从白名单支付机构回跳确认态）
  // ============================================================================
  if (effectiveState === 'externalreturn') {
    const returnRef = input.externalReturnRef ?? `RET-${input.piNumber}`
    const extReturnMainHtml = [
      `<div class="bt-checkout-ac-root" data-checkout-ac-root data-checkout-state="externalreturn">`,
      `<section class="bt-card" style="max-inline-size:44rem;margin-inline:auto">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowExternal)}</p>`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-warning">${escapeHtml(copy.externalReturnBadge)}</span>`,
      `<span class="bt-badge bt-mono">${escapeHtml(input.piNumber)} (${escapeHtml(input.versionLabel)})</span>`,
      `</div>`,
      `<h1 style="margin-block-start:0.65rem">${escapeHtml(copy.externalReturnTitle)}</h1>`,
      `<div class="bt-alert bt-alert-success" role="status">`,
      `<p style="margin:0">${escapeHtml(copy.externalReturnBody)}</p>`,
      `<p style="margin:0.45rem 0 0"><strong>${escapeHtml(copy.externalReturnRefLabel)}:</strong> <span class="bt-mono" data-external-return-ref="true">${escapeHtml(returnRef)}</span></p>`,
      `</div>`,
      `<div class="bt-actions">`,
      `<a class="bt-btn bt-btn-primary" href="${escapeHtml(paymentStatusHref)}" data-primary-action="check-payment-status">${escapeHtml(copy.externalCheckStatusCta)}</a>`,
      `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(checkoutHomeHref)}">${escapeHtml(copy.blockedReturnSafeCta)}</a>`,
      `</div>`,
      `</section>`,
      `</div>`,
    ].join('\n')

    return renderBuyerShellDocument({
      pageId,
      figmaNodeId: '237:125198',
      title: `${copy.externalReturnTitle} · ${input.piNumber}`,
      description: copy.externalReturnBody,
      noindex: true,
      shell: safeShell,
      mainHtml: extReturnMainHtml,
      extraCss: CHECKOUT_AC_EXTRA_CSS,
    })
  }

  // ============================================================================
  // 分支 D：防诈骗银行收款核验三态（verify / mismatch / flagged）
  // ============================================================================
  if (effectiveState === 'verify') {
    const lastLocked = input.bankWire.lastLockedLabel ?? '2FA + 24h'
    const verifyMainHtml = [
      `<div class="bt-checkout-ac-root" data-checkout-ac-root data-checkout-state="verify">`,
      `<section class="bt-card" style="max-inline-size:40rem;margin-inline:auto">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowVerify)}</p>`,
      `<span class="bt-badge bt-badge-success">${escapeHtml(copy.verifyAttestedBadge)}</span>`,
      `<h1 style="margin-block-start:0.65rem">${escapeHtml(copy.verifyTitle)}</h1>`,
      `<div class="bt-alert bt-alert-success" role="status">`,
      `<p style="margin:0">${escapeHtml(copy.verifyPassNotice(input.bankWire.tailDigits))}</p>`,
      `</div>`,
      `<dl class="bt-kv-list" style="margin-block:1.15rem">`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.piRefLabel)}</dt><dd class="bt-mono">${escapeHtml(input.piNumber)} (${escapeHtml(input.versionLabel)})</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.payableAmountLabel)}</dt><dd class="bt-mono">${escapeHtml(input.amountDisplay)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.beneficiaryLabel)}</dt><dd>${escapeHtml(input.legalEntityName)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.bankNameLabel)}</dt><dd>${escapeHtml(input.bankWire.bankName)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.swiftCodeLabel)}</dt><dd class="bt-mono">${escapeHtml(input.bankWire.swiftCode)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.lockedAccountLabel)}</dt><dd class="bt-mono">${escapeHtml(input.bankWire.maskedAccount)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.lastLockedLabel)}</dt><dd>${escapeHtml(lastLocked)}</dd></div>`,
      `</dl>`,
      `<div class="bt-actions">`,
      `<a class="bt-btn bt-btn-primary bt-btn-block" href="${escapeHtml(checkoutHomeHref)}" data-primary-action="confirm-verified-return">${escapeHtml(copy.verifyConfirmReturnCta)}</a>`,
      `<a class="bt-btn bt-btn-secondary bt-btn-block" href="${escapeHtml(reportMismatchHref)}" data-verify-report-mismatch="true">${escapeHtml(copy.verifySwitchMismatchCta)}</a>`,
      `</div>`,
      `</section>`,
      `</div>`,
    ].join('\n')

    return renderBuyerShellDocument({
      pageId,
      figmaNodeId: '237:124577',
      title: `${copy.verifyTitle} · ${input.piNumber}`,
      description: copy.verifyPassNotice(input.bankWire.tailDigits),
      noindex: true,
      shell: safeShell,
      mainHtml: verifyMainHtml,
      extraCss: CHECKOUT_AC_EXTRA_CSS,
    })
  }

  if (effectiveState === 'mismatch') {
    const mismatchAction = sanitizeInternalHref(input.mismatchReportAction, '/_api/report')
    const mismatchMainHtml = [
      `<div class="bt-checkout-ac-root" data-checkout-ac-root data-checkout-state="mismatch">`,
      `<section class="bt-card" style="max-inline-size:42rem;margin-inline:auto">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowVerify)}</p>`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-danger">${escapeHtml(copy.mismatchBadge)}</span>`,
      `<span class="bt-badge bt-mono">${escapeHtml(input.piNumber)} (${escapeHtml(input.versionLabel)})</span>`,
      `</div>`,
      `<h1 style="margin-block-start:0.65rem">${escapeHtml(copy.mismatchTitle)}</h1>`,
      `<div class="bt-alert bt-alert-danger" role="alert" data-stop-transfer-alert="true">`,
      `<strong>${escapeHtml(copy.mismatchStopAlertTitle)}</strong>`,
      `<p style="margin:0.35rem 0 0">${escapeHtml(copy.mismatchStopAlertBody(input.bankWire.tailDigits))}</p>`,
      `</div>`,
      `<form method="post" action="${escapeHtml(mismatchAction)}" data-mismatch-report-form="true" novalidate>`,
      `<div class="bt-field">`,
      `<label for="suspicious-account-note">${escapeHtml(copy.mismatchFormLabel)}</label>`,
      `<textarea id="suspicious-account-note" name="suspiciousAccountNote" rows="3" required placeholder="${escapeHtml(copy.mismatchFormPlaceholder)}" aria-invalid="false" data-error="suspicious-account-error"></textarea>`,
      `<p id="suspicious-account-error" class="bt-error-msg">${escapeHtml(copy.mismatchFormError)}</p>`,
      `</div>`,
      `<div id="checkout-live-region" class="bt-visually-hidden" aria-live="polite"></div>`,
      `<div class="bt-actions">`,
      `<button type="submit" class="bt-btn bt-btn-primary bt-btn-block" data-primary-action="report-bank-mismatch">${escapeHtml(copy.mismatchSubmitCta)}</button>`,
      `<a class="bt-btn bt-btn-secondary bt-btn-block" href="${escapeHtml(verifyHref)}">${escapeHtml(copy.mismatchBackSafeCta)}</a>`,
      `</div>`,
      `</form>`,
      `</section>`,
      `</div>`,
    ].join('\n')

    return renderBuyerShellDocument({
      pageId,
      figmaNodeId: '237:124647',
      title: `${copy.mismatchTitle} · ${input.piNumber}`,
      description: copy.mismatchStopAlertTitle,
      noindex: true,
      shell: safeShell,
      mainHtml: mismatchMainHtml,
      extraCss: CHECKOUT_AC_EXTRA_CSS,
      inlineJs: buildCheckoutAcInlineJs({
        hasLeaveDialog: false,
        hasWireProofForm: false,
        hasMismatchForm: true,
      }),
    })
  }

  if (effectiveState === 'flagged') {
    const flaggedCode = input.flaggedReceiptCode ?? `FRD-${input.piNumber}`
    // 红线：flagged 态必须展示已记录差异回执，并阻断继续汇款账号与任何在线/水单支付入口展示！
    const flaggedMainHtml = [
      `<div class="bt-checkout-ac-root" data-checkout-ac-root data-checkout-state="flagged">`,
      `<section class="bt-card" style="max-inline-size:42rem;margin-inline:auto">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowVerify)}</p>`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-warning">${escapeHtml(copy.flaggedBadge)}</span>`,
      `<span class="bt-badge bt-mono">${escapeHtml(input.piNumber)} (${escapeHtml(input.versionLabel)})</span>`,
      `</div>`,
      `<h1 style="margin-block-start:0.65rem">${escapeHtml(copy.flaggedTitle)}</h1>`,
      `<div class="bt-alert bt-alert-warning" role="status">`,
      `<p style="margin:0">${escapeHtml(copy.flaggedStatusBody)}</p>`,
      `<p style="margin:0.45rem 0 0"><strong>${escapeHtml(copy.flaggedReceiptLabel)}:</strong> <span class="bt-mono" data-flagged-receipt-code="true">${escapeHtml(flaggedCode)}</span></p>`,
      `</div>`,
      `<p class="bt-field-hint">${escapeHtml(copy.flaggedBlockedHint)}</p>`,
      `<div class="bt-actions">`,
      `<a class="bt-btn bt-btn-primary" href="${escapeHtml(contactSafeHref)}" data-primary-action="contact-safe-support">${escapeHtml(copy.contactSafeCta)}</a>`,
      `</div>`,
      `</section>`,
      `</div>`,
    ].join('\n')

    return renderBuyerShellDocument({
      pageId,
      figmaNodeId: '237:124647',
      title: `${copy.flaggedTitle} · ${input.piNumber}`,
      description: `${copy.flaggedReceiptLabel}: ${flaggedCode}`,
      noindex: true,
      shell: safeShell,
      mainHtml: flaggedMainHtml,
      extraCss: CHECKOUT_AC_EXTRA_CSS,
    })
  }

  // ============================================================================
  // 分支 E：银行电汇与水单上传四态（wire / proof / prooffail / pending）
  // ============================================================================
  if (effectiveState === 'pending') {
    const pendingCode = input.pendingReceiptCode ?? `WIR-${input.piNumber}`
    const submittedFile = input.proofDraft?.fileName ?? 'bank-wire-slip.pdf'
    const submittedMemo = input.wireMemo ?? input.bankWire.remittanceRef

    const pendingMainHtml = [
      `<div class="bt-checkout-ac-root" data-checkout-ac-root data-checkout-state="pending">`,
      `<section class="bt-card" style="max-inline-size:44rem;margin-inline:auto">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowWire)}</p>`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-warning">${escapeHtml(copy.pendingBadge)}</span>`,
      `<span class="bt-badge bt-mono">${escapeHtml(input.piNumber)} (${escapeHtml(input.versionLabel)})</span>`,
      `</div>`,
      `<h1 style="margin-block-start:0.65rem">${escapeHtml(copy.pendingTitle)}</h1>`,
      `<div class="bt-alert bt-alert-success" role="status">`,
      `<p style="margin:0">${escapeHtml(copy.pendingStatusBody)}</p>`,
      `<p style="margin:0.45rem 0 0"><strong>${escapeHtml(copy.pendingReceiptLabel)}:</strong> <span class="bt-mono" data-pending-receipt-code="true">${escapeHtml(pendingCode)}</span></p>`,
      `</div>`,
      `<dl class="bt-kv-list" style="margin-block:1rem">`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.payableAmountLabel)}</dt><dd class="bt-mono">${escapeHtml(input.amountDisplay)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.pendingUploadedFileLabel)}</dt><dd class="bt-mono">${escapeHtml(submittedFile)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.pendingSubmittedMemoLabel)}</dt><dd class="bt-mono" data-submitted-wire-memo="true">${escapeHtml(submittedMemo)}</dd></div>`,
      `</dl>`,
      `<div class="bt-actions">`,
      `<a class="bt-btn bt-btn-primary" href="${escapeHtml(paymentStatusHref)}" data-primary-action="view-pending-status">${escapeHtml(copy.pendingViewStatusCta)}</a>`,
      `</div>`,
      `</section>`,
      `</div>`,
    ].join('\n')

    return renderBuyerShellDocument({
      pageId,
      figmaNodeId: '237:124735',
      title: `${copy.pendingTitle} · ${input.piNumber}`,
      description: `${copy.pendingReceiptLabel}: ${pendingCode}`,
      noindex: true,
      shell: safeShell,
      mainHtml: pendingMainHtml,
      extraCss: CHECKOUT_AC_EXTRA_CSS,
    })
  }

  if (effectiveState === 'wire' || effectiveState === 'proof' || effectiveState === 'prooffail') {
    const wireHeading = effectiveState === 'prooffail' ? copy.prooffailTitle : effectiveState === 'proof' ? copy.proofTitle : copy.wireTitle

    const wireMainHtml = [
      `<div class="bt-checkout-ac-root" data-checkout-ac-root data-checkout-state="${escapeHtml(effectiveState)}">`,
      `<section class="bt-page-head">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowWire)}</p>`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      input.trustBadgeLabel ? `<span class="bt-badge bt-badge-success">${escapeHtml(input.trustBadgeLabel)}</span>` : '',
      `<span class="bt-badge bt-mono">${escapeHtml(input.piNumber)} (${escapeHtml(input.versionLabel)})</span>`,
      input.remainingValidityLabel ? `<span class="bt-badge bt-badge-warning">${escapeHtml(input.remainingValidityLabel)}</span>` : '',
      `</div>`,
      `<h1 style="margin-block-start:0.5rem">${escapeHtml(wireHeading)}</h1>`,
      `<p class="bt-subtitle">${escapeHtml([input.milestoneLabel, input.legalEntityName].filter(Boolean).join(' · '))}</p>`,
      `</section>`,
      `<div class="bt-layout-2col">`,
      `<section class="bt-card" aria-label="${escapeHtml(copy.bankTransferSectionTitle)}">`,
      `<h2>${escapeHtml(copy.bankTransferSectionTitle)}</h2>`,
      renderWireUploadSectionHtml({
        input,
        copy,
        mode: effectiveState,
        isPrimarySubmit: true,
      }),
      `</section>`,
      renderSettlementSummaryAsideHtml(input, copy, true),
      `</div>`,
      `</div>`,
    ]
      .filter(Boolean)
      .join('\n')

    return renderBuyerShellDocument({
      pageId,
      figmaNodeId: '237:124735',
      title: `${wireHeading} · ${input.piNumber}`,
      description: `${input.piNumber} · ${input.amountDisplay}`,
      noindex: true,
      shell: safeShell,
      mainHtml: wireMainHtml,
      extraCss: CHECKOUT_AC_EXTRA_CSS,
      inlineJs: buildCheckoutAcInlineJs({
        hasLeaveDialog: false,
        hasWireProofForm: true,
        hasMismatchForm: false,
      }),
    })
  }

  // ============================================================================
  // 分支 F：pay / air / paypal（主收银台、托管跳付离站确认 <dialog> 与 B-007 未连接诚实态）
  // ============================================================================
  const methods = input.enabledMethods ?? ['airwallex', 'paypal', 'bank_wire']
  const globalPspAllowed = input.pspConnected !== false
  const airChannel = parseTrustedPspHttpsUrl(input.airwallexHostedUrl, 'checkout.airwallex.com', globalPspAllowed && (input.airwallexConnected ?? true))
  const paypalChannel = parseTrustedPspHttpsUrl(input.paypalHostedUrl, 'www.paypal.com', globalPspAllowed && (input.paypalConnected ?? true))

  const anyHostedConnected = (methods.includes('airwallex') && airChannel.connected) || (methods.includes('paypal') && paypalChannel.connected)
  const checkoutHeading = effectiveState === 'air' ? copy.airTitle : effectiveState === 'paypal' ? copy.paypalTitle : copy.payTitle

  const defaultDialogChannel =
    effectiveState === 'paypal' && paypalChannel.connected
      ? { provider: 'PayPal', domain: paypalChannel.domain, href: paypalChannel.href }
      : airChannel.connected
        ? { provider: 'Airwallex', domain: airChannel.domain, href: airChannel.href }
        : paypalChannel.connected
          ? { provider: 'PayPal', domain: paypalChannel.domain, href: paypalChannel.href }
          : null

  const autoOpenInvokerId =
    effectiveState === 'air' && airChannel.connected
      ? 'psp-trigger-airwallex'
      : effectiveState === 'paypal' && paypalChannel.connected
        ? 'psp-trigger-paypal'
        : undefined

  const airPrimaryAttr = effectiveState === 'pay' && airChannel.connected ? ' data-primary-action="open-hosted-leave-dialog"' : ''
  const paypalPrimaryAttr =
    effectiveState === 'pay' && !airChannel.connected && paypalChannel.connected ? ' data-primary-action="open-hosted-leave-dialog"' : ''

  const wireFallbackHref = sanitizeInternalHref(input.checkoutHomeHref, '#bank-wire-section')
  const unconnectedWirePrimaryAttr = !anyHostedConnected ? ' data-primary-action="go-wire-transfer"' : ''

  const payMainHtml = [
    `<div class="bt-checkout-ac-root" data-checkout-ac-root data-checkout-state="${escapeHtml(effectiveState)}">`,
    `<section class="bt-page-head">`,
    `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowCheckout)}</p>`,
    `<div class="bt-chip-row" style="margin-block-start:0">`,
    input.trustBadgeLabel ? `<span class="bt-badge bt-badge-success">${escapeHtml(input.trustBadgeLabel)}</span>` : '',
    `<span class="bt-badge bt-mono">${escapeHtml(input.piNumber)} (${escapeHtml(input.versionLabel)})</span>`,
    input.remainingValidityLabel ? `<span class="bt-badge bt-badge-warning">${escapeHtml(input.remainingValidityLabel)}</span>` : '',
    `</div>`,
    `<h1 style="margin-block-start:0.5rem">${escapeHtml(checkoutHeading)}</h1>`,
    `<p class="bt-subtitle">${escapeHtml([input.milestoneLabel, input.legalEntityName].filter(Boolean).join(' · '))}</p>`,
    `</section>`,
    `<div class="bt-layout-2col">`,
    `<section class="bt-card" aria-label="${escapeHtml(copy.hostedChannelsSectionTitle)}">`,
    `<h2>${escapeHtml(copy.hostedChannelsSectionTitle)}</h2>`,
    !anyHostedConnected
      ? `<div class="bt-alert bt-alert-warning" role="status" data-b007-unconnected-banner="true"><p style="margin:0">${escapeHtml(copy.channelNotConnectedBanner)}</p></div>`
      : '',
    `<div class="bt-psp-grid">`,
    methods.includes('airwallex')
      ? [
          `<article class="bt-psp-card" data-selected="${effectiveState === 'air' ? 'true' : 'false'}">`,
          `<div>`,
          `<strong>${escapeHtml(copy.airwallexOptionTitle)}</strong>`,
          `<p class="bt-field-hint" style="margin-block-start:0.25rem">${escapeHtml(copy.airwallexOptionDesc)}</p>`,
          `</div>`,
          airChannel.connected
            ? `<button type="button" id="psp-trigger-airwallex" class="bt-btn bt-btn-primary bt-btn-block" data-leave-trigger="true" data-psp-provider="Airwallex" data-psp-domain="${escapeHtml(airChannel.domain)}" data-psp-url="${escapeHtml(airChannel.href)}" command="show-modal" commandfor="checkout-leave-dialog"${airPrimaryAttr}>${escapeHtml(copy.airwallexPayCta)} · ${escapeHtml(input.amountDisplay)}</button>`
            : `<button type="button" id="psp-trigger-airwallex" class="bt-btn bt-btn-secondary bt-btn-block" disabled aria-disabled="true" data-psp-unconnected="true">${escapeHtml(copy.airwallexOptionTitle)} · ${escapeHtml(copy.channelNotConnectedLabel)}</button>`,
          `</article>`,
        ].join('\n')
      : '',
    methods.includes('paypal')
      ? [
          `<article class="bt-psp-card" data-selected="${effectiveState === 'paypal' ? 'true' : 'false'}">`,
          `<div>`,
          `<strong>${escapeHtml(copy.paypalOptionTitle)}</strong>`,
          `<p class="bt-field-hint" style="margin-block-start:0.25rem">${escapeHtml(copy.paypalOptionDesc)}</p>`,
          `</div>`,
          paypalChannel.connected
            ? `<button type="button" id="psp-trigger-paypal" class="bt-btn bt-btn-secondary bt-btn-block" data-leave-trigger="true" data-psp-provider="PayPal" data-psp-domain="${escapeHtml(paypalChannel.domain)}" data-psp-url="${escapeHtml(paypalChannel.href)}" command="show-modal" commandfor="checkout-leave-dialog"${paypalPrimaryAttr}>${escapeHtml(copy.paypalPayCta)} · ${escapeHtml(input.amountDisplay)}</button>`
            : `<button type="button" id="psp-trigger-paypal" class="bt-btn bt-btn-secondary bt-btn-block" disabled aria-disabled="true" data-psp-unconnected="true">${escapeHtml(copy.paypalOptionTitle)} · ${escapeHtml(copy.channelNotConnectedLabel)}</button>`,
          `</article>`,
        ].join('\n')
      : '',
    `</div>`,
    !anyHostedConnected
      ? `<div class="bt-actions" style="margin-block-end:1rem"><a class="bt-btn bt-btn-primary bt-btn-block" href="${escapeHtml(wireFallbackHref)}"${unconnectedWirePrimaryAttr}>${escapeHtml(copy.goWireTransferCta)}</a></div>`
      : '',
    methods.includes('bank_wire')
      ? [
          `<div id="bank-wire-section" style="border-block-start:1px solid var(--bt-border);padding-block-start:1rem;margin-block-start:0.5rem">`,
          `<h3 style="margin-block-end:0.5rem">${escapeHtml(copy.bankTransferSectionTitle)}</h3>`,
          renderWireUploadSectionHtml({
            input,
            copy,
            mode: 'inline',
            isPrimarySubmit: false,
          }),
          `</div>`,
        ].join('\n')
      : '',
    `</section>`,
    renderSettlementSummaryAsideHtml(input, copy, true),
    `</div>`,
    defaultDialogChannel
      ? renderLeaveConfirmationDialogHtml({
          copy,
          piNumber: input.piNumber,
          versionLabel: input.versionLabel,
          amountDisplay: input.amountDisplay,
          providerName: defaultDialogChannel.provider,
          targetDomain: defaultDialogChannel.domain,
          confirmHref: defaultDialogChannel.href,
          confirmIsPrimaryAction: effectiveState === 'air' || effectiveState === 'paypal',
        })
      : '',
    `</div>`,
  ]
    .filter(Boolean)
    .join('\n')

  return renderBuyerShellDocument({
    pageId,
    figmaNodeId: effectiveState === 'air' || effectiveState === 'paypal' ? '237:124465' : '237:124379',
    title: `${checkoutHeading} · ${input.piNumber}`,
    description: `${input.piNumber} · ${input.amountDisplay}`,
    noindex: true,
    shell: safeShell,
    mainHtml: payMainHtml,
    extraCss: CHECKOUT_AC_EXTRA_CSS,
    inlineJs: buildCheckoutAcInlineJs({
      hasLeaveDialog: Boolean(defaultDialogChannel),
      autoOpenInvokerId,
      hasWireProofForm: methods.includes('bank_wire'),
      hasMismatchForm: false,
    }),
  })
}

/**
 * 防诈骗银行收款核验三态适配器（供 `renderAntiFraudBankVerifyPage` 传入 `verifyState` 时向后兼容调用）。
 */
export function renderBuyerBankVerifyAcPage(input: BuyerBankVerifyAcPageInput): RenderedBuyerPageArtifact {
  const mappedState: BuyerCheckoutAcState = input.verifyState === 'mismatch' ? 'mismatch' : input.verifyState === 'flagged' ? 'flagged' : 'verify'

  return renderBuyerCheckoutAcPage({
    ...input,
    amountDisplay: input.depositAmount,
    bankWire: {
      bankName: input.bankName,
      swiftCode: input.swiftCode,
      maskedAccount: input.maskedAccount,
      tailDigits: input.tailDigits,
      remittanceRef: input.piNumber,
      lastLockedLabel: input.lastLockedLabel,
    },
    returnToCheckoutHref: input.returnToCheckoutHref,
    reportMismatchHref: input.reportMismatchHref,
    mismatchReportAction: input.mismatchReportAction,
    flaggedReceiptCode: input.flaggedReceiptCode,
    contactSafeHref: input.contactSafeHref,
    state: mappedState,
  })
}
