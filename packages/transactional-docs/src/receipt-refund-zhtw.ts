// 交易单据三语（en / zh-CN / zh-TW）可打印语义 HTML 与纯文本渲染器：支持报价单（QT-）、形式发票（PI-）、付款收据（RC-）与退款确认单（RF-）。

import { createHash } from 'node:crypto'
import { AppError, currencyExponent } from '@platform/core'
import type { IncotermCode, QuoteStatus } from '@platform/trade-payments'
import { buildInvoiceVerificationUrl, escapeHtml, formatIntegerWithCommas } from './sanitize.ts'

export const TRANSACTIONAL_DOC_LOCALES = ['en', 'zh-CN', 'zh-TW'] as const
export type TransactionalDocLocale = (typeof TRANSACTIONAL_DOC_LOCALES)[number]

export const TRANSACTIONAL_DOC_KINDS = ['quote', 'invoice', 'receipt', 'refund'] as const
export type TransactionalDocKind = (typeof TRANSACTIONAL_DOC_KINDS)[number]

export type MinorAmountInput = bigint | number | string

export interface TransactionalDocLineItem {
  readonly sku: string
  readonly description: string
  readonly quantity: bigint | number
  readonly unitPriceMinor: MinorAmountInput
  readonly unit?: string | null
}

export interface PaymentReceiptRenderInput {
  readonly receiptNumber: string
  readonly relatedInvoiceNumber: string
  readonly sellerLegalName: string
  readonly sellerAddress?: string
  readonly buyerCompanyName: string
  readonly buyerContactName?: string
  readonly currency: string
  readonly paidAmountMinor: MinorAmountInput
  readonly paymentMethod: string
  readonly transactionReference: string
  readonly paidAtIso: string
  readonly incoterm: IncotermCode
  readonly taxResponsibilityHint?: string
  readonly verificationBaseUrl: string
  readonly verificationQrToken: string
  readonly locale: TransactionalDocLocale
  readonly lines?: readonly TransactionalDocLineItem[]
  readonly notes?: string
}

export interface RefundConfirmationRenderInput {
  readonly refundNumber: string
  readonly originalReceiptNumber: string
  readonly relatedInvoiceNumber?: string
  readonly sellerLegalName: string
  readonly sellerAddress?: string
  readonly buyerCompanyName: string
  readonly buyerContactName?: string
  readonly currency: string
  readonly refundAmountMinor: MinorAmountInput
  readonly originalPaymentMethod: string
  readonly refundReference: string
  readonly refundReason: string
  readonly refundedAtIso: string
  readonly incoterm: IncotermCode
  readonly taxResponsibilityHint?: string
  readonly verificationBaseUrl: string
  readonly verificationQrToken: string
  readonly locale: TransactionalDocLocale
  readonly notes?: string
}

export interface LocalizedQuoteOrInvoiceRenderInput {
  readonly docKind: 'quote' | 'invoice'
  readonly documentNumber: string
  readonly version?: number
  readonly validUntilIso: string
  readonly status?: QuoteStatus
  readonly approvedByUserId?: string | null
  readonly nowIso?: string
  readonly sellerLegalName: string
  readonly sellerAddress: string
  readonly buyerCompanyName: string
  readonly buyerContactName: string
  readonly currency: string
  readonly incoterm: IncotermCode
  readonly taxResponsibilityHint?: string
  readonly lines: readonly TransactionalDocLineItem[]
  readonly totalAmountMinor?: MinorAmountInput
  readonly beneficiaryBankName: string
  readonly maskedBeneficiaryAccount: string
  readonly payoutAccountInCooldown?: boolean
  readonly verificationBaseUrl: string
  readonly verificationQrToken: string
  readonly locale: TransactionalDocLocale
  readonly notes?: string
}

export type LocalizedTransactionalDocInput =
  | LocalizedQuoteOrInvoiceRenderInput
  | ({ readonly docKind: 'receipt' } & PaymentReceiptRenderInput)
  | ({ readonly docKind: 'refund' } & RefundConfirmationRenderInput)

export type LocalizedDocStatusBanner = 'OFFICIAL_ACTIVE' | 'DRAFT_NOT_VALID_FOR_PAYMENT' | 'EXPIRED_QUOTE' | 'PAYMENT_RECEIVED' | 'REFUND_CONFIRMED'

export interface RenderedLocalizedTransactionalDocument {
  readonly docKind: TransactionalDocKind
  readonly locale: TransactionalDocLocale
  readonly documentNumber: string
  readonly statusBanner: LocalizedDocStatusBanner
  readonly formattedTotalMajor: string
  readonly verificationUrl: string
  readonly html: string
  readonly plainText: string
  readonly contentSha256: string
}

interface LocalizedDocDictionary {
  readonly titles: Readonly<Record<TransactionalDocKind, string>>
  readonly captions: Readonly<Record<TransactionalDocKind, string>>
  readonly docNumberLabels: Readonly<Record<TransactionalDocKind, string>>
  readonly versionLabel: string
  readonly relatedInvoiceLabel: string
  readonly originalReceiptLabel: string
  readonly currencyLabel: string
  readonly incotermLabel: string
  readonly validUntilLabel: string
  readonly paidAtLabel: string
  readonly refundedAtLabel: string
  readonly sellerSectionTitle: string
  readonly buyerSectionTitle: string
  readonly contactLabel: string
  readonly colSku: string
  readonly colDescription: string
  readonly colQuantity: string
  readonly colUnitPrice: string
  readonly colSubtotal: string
  readonly colSettlementItem: string
  readonly colPaymentMethod: string
  readonly colTransactionRef: string
  readonly colPaidAmount: string
  readonly colRefundAmount: string
  readonly defaultReceiptItemDesc: string
  readonly defaultRefundItemDesc: string
  readonly grandTotalLabel: string
  readonly paidTotalLabel: string
  readonly refundTotalLabel: string
  readonly originalRouteTitle: string
  readonly originalRouteBody: string
  readonly refundReasonLabel: string
  readonly notesLabel: string
  readonly taxNoticeTitle: string
  readonly paymentSectionTitle: string
  readonly bankNameLabel: string
  readonly beneficiaryAccountLabel: string
  readonly draftAccountHiddenNotice: string
  readonly verificationTitle: string
  readonly verificationLinkLabel: string
  readonly verificationHint: string
  readonly banners: Readonly<Record<LocalizedDocStatusBanner, string>>
}

const DICTIONARY_BY_LOCALE: Readonly<Record<TransactionalDocLocale, LocalizedDocDictionary>> = {
  en: {
    titles: {
      quote: 'Quotation',
      invoice: 'Proforma Invoice',
      receipt: 'Payment Receipt',
      refund: 'Refund Confirmation',
    },
    captions: {
      quote: 'Quotation Line Items',
      invoice: 'Proforma Invoice Line Items',
      receipt: 'Payment Receipt Settlement Details',
      refund: 'Refund Confirmation Settlement Details',
    },
    docNumberLabels: {
      quote: 'Quotation No.',
      invoice: 'Proforma Invoice No.',
      receipt: 'Receipt No.',
      refund: 'Refund No.',
    },
    versionLabel: 'Version',
    relatedInvoiceLabel: 'Related Contract / Proforma Invoice No.',
    originalReceiptLabel: 'Original Payment Receipt No.',
    currencyLabel: 'Currency',
    incotermLabel: 'Incoterm',
    validUntilLabel: 'Valid Until',
    paidAtLabel: 'Paid At',
    refundedAtLabel: 'Refunded At',
    sellerSectionTitle: 'Merchant Legal Entity',
    buyerSectionTitle: 'Buyer / Payer',
    contactLabel: 'Contact',
    colSku: 'SKU',
    colDescription: 'Description',
    colQuantity: 'Qty',
    colUnitPrice: 'Unit Price',
    colSubtotal: 'Subtotal',
    colSettlementItem: 'Settlement Item',
    colPaymentMethod: 'Payment Channel',
    colTransactionRef: 'Transaction Reference',
    colPaidAmount: 'Paid Amount',
    colRefundAmount: 'Refund Amount',
    defaultReceiptItemDesc: 'Confirmed Trade Payment Receipt',
    defaultRefundItemDesc: 'Confirmed Original-Route Trade Refund',
    grandTotalLabel: 'Grand Total',
    paidTotalLabel: 'Amount Received',
    refundTotalLabel: 'Refunded Amount',
    originalRouteTitle: 'Original Payment Route Return Notice',
    originalRouteBody:
      'Refunded funds are returned strictly through the original payment channel to the original payer account without cross-channel or third-party transfer.',
    refundReasonLabel: 'Refund Reason',
    notesLabel: 'Remarks',
    taxNoticeTitle: 'Trade Terms & Tax Responsibility',
    paymentSectionTitle: 'Locked Beneficiary Remittance Instructions',
    bankNameLabel: 'Beneficiary Bank',
    beneficiaryAccountLabel: 'Locked Beneficiary Account',
    draftAccountHiddenNotice: 'Draft preview only (not valid for payment). Beneficiary bank account details remain hidden until formal approval.',
    verificationTitle: 'Platform Anti-Fraud QR Verification',
    verificationLinkLabel: 'Verification URL',
    verificationHint: 'Scan the platform verification QR code or open the official verification link to confirm merchant identity and document authenticity:',
    banners: {
      OFFICIAL_ACTIVE: 'OFFICIAL ACTIVE TRADE DOCUMENT',
      DRAFT_NOT_VALID_FOR_PAYMENT: 'DRAFT PREVIEW — NOT VALID FOR PAYMENT / DO NOT PAY',
      EXPIRED_QUOTE: 'EXPIRED DOCUMENT — DO NOT PAY WITHOUT MERCHANT RENEWAL',
      PAYMENT_RECEIVED: 'OFFICIAL PAYMENT RECEIPT — FUNDS CONFIRMED',
      REFUND_CONFIRMED: 'OFFICIAL REFUND CONFIRMATION — ORIGINAL-ROUTE RETURN',
    },
  },
  'zh-CN': {
    titles: {
      quote: '报价单',
      invoice: '形式发票',
      receipt: '付款收据',
      refund: '退款确认单',
    },
    captions: {
      quote: '报价单商品明细表',
      invoice: '形式发票商品明细表',
      receipt: '付款收据结算明细表',
      refund: '退款确认单结算明细表',
    },
    docNumberLabels: {
      quote: '报价单编号',
      invoice: '形式发票编号',
      receipt: '收据编号',
      refund: '退款单编号',
    },
    versionLabel: '版本',
    relatedInvoiceLabel: '关联合同 / 形式发票号',
    originalReceiptLabel: '原收款单号',
    currencyLabel: '结算币种',
    incotermLabel: '贸易术语',
    validUntilLabel: '有效期至',
    paidAtLabel: '收款确认时间',
    refundedAtLabel: '退款确认时间',
    sellerSectionTitle: '商户法定名称与信息',
    buyerSectionTitle: '买方 / 付款方',
    contactLabel: '联系人',
    colSku: '商品编码',
    colDescription: '项目与规格说明',
    colQuantity: '数量',
    colUnitPrice: '单价',
    colSubtotal: '小计金额',
    colSettlementItem: '结算款项说明',
    colPaymentMethod: '付款方式',
    colTransactionRef: '交易流水号',
    colPaidAmount: '已收金额',
    colRefundAmount: '退款金额',
    defaultReceiptItemDesc: '外贸订单已确认收款项',
    defaultRefundItemDesc: '外贸订单原路退回款项',
    grandTotalLabel: '总计',
    paidTotalLabel: '已收金额',
    refundTotalLabel: '退款金额',
    originalRouteTitle: '原路退回说明',
    originalRouteBody: '退款资金严格按原支付渠道原路退回至买方原付款账户，不作跨渠道或第三方账户划转。',
    refundReasonLabel: '退款原因',
    notesLabel: '备注',
    taxNoticeTitle: '税费说明与贸易条款责任提示',
    paymentSectionTitle: '锁定收款账户汇款指引',
    bankNameLabel: '收款开户行',
    beneficiaryAccountLabel: '锁定收款账号',
    draftAccountHiddenNotice: '当前单据为未批准草稿，不可作为付款依据；正式审核通过前已隐藏汇款账号信息。',
    verificationTitle: '平台防伪核验二维码与核验链接',
    verificationLinkLabel: '核验链接',
    verificationHint: '请扫描平台核验二维码或访问以下官方核验链接核对商户法定名称与单据真伪：',
    banners: {
      OFFICIAL_ACTIVE: '正式生效单据（已审核锁定收款账户）',
      DRAFT_NOT_VALID_FOR_PAYMENT: '草稿预览 — 不可作为付款凭证，请勿付款',
      EXPIRED_QUOTE: '单据已过期 — 请勿直接付款，请联系卖方重新确认报价',
      PAYMENT_RECEIVED: '官方电子收据 — 款项已确认收讫',
      REFUND_CONFIRMED: '官方退款确认单 — 款项已确认原路退回',
    },
  },
  'zh-TW': {
    titles: {
      quote: '報價單',
      invoice: '形式發票',
      receipt: '付款收據',
      refund: '退款確認單',
    },
    captions: {
      quote: '報價單商品明細表',
      invoice: '形式發票商品明細表',
      receipt: '付款收據結算明細表',
      refund: '退款確認單結算明細表',
    },
    docNumberLabels: {
      quote: '報價單編號',
      invoice: '形式發票編號',
      receipt: '收據編號',
      refund: '退款單編號',
    },
    versionLabel: '版本',
    relatedInvoiceLabel: '關聯合同 / 形式發票號',
    originalReceiptLabel: '原收款單號',
    currencyLabel: '結算幣別',
    incotermLabel: '貿易術語',
    validUntilLabel: '有效期限至',
    paidAtLabel: '收款確認時間',
    refundedAtLabel: '退款確認時間',
    sellerSectionTitle: '商戶法定名稱與資訊',
    buyerSectionTitle: '買方 / 付款方',
    contactLabel: '聯絡人',
    colSku: '商品編碼',
    colDescription: '項目與規格說明',
    colQuantity: '數量',
    colUnitPrice: '單價',
    colSubtotal: '小計金額',
    colSettlementItem: '結算款項說明',
    colPaymentMethod: '付款方式',
    colTransactionRef: '交易流水號',
    colPaidAmount: '已收金額',
    colRefundAmount: '退款金額',
    defaultReceiptItemDesc: '外貿訂單已確認收款項',
    defaultRefundItemDesc: '外貿訂單原路退回款項',
    grandTotalLabel: '總計',
    paidTotalLabel: '已收金額',
    refundTotalLabel: '退款金額',
    originalRouteTitle: '原路退回說明',
    originalRouteBody: '退款資金嚴格依原支付管道原路退回至買方原付款帳戶，不進行跨管道或第三方帳戶劃轉。',
    refundReasonLabel: '退款原因',
    notesLabel: '備註',
    taxNoticeTitle: '稅費說明與貿易條款責任提示',
    paymentSectionTitle: '鎖定收款帳戶匯款指引',
    bankNameLabel: '收款開戶銀行',
    beneficiaryAccountLabel: '鎖定收款帳號',
    draftAccountHiddenNotice: '目前單據為未核准草稿，不可作為付款依據；正式審核通過前已隱藏匯款帳號資訊。',
    verificationTitle: '平台防偽核驗二維碼與核驗連結',
    verificationLinkLabel: '核驗連結',
    verificationHint: '請掃描平台核驗二維碼或開啟以下官方核驗連結核對商戶法定名稱與單據真偽：',
    banners: {
      OFFICIAL_ACTIVE: '正式生效單據（已審核鎖定收款帳戶）',
      DRAFT_NOT_VALID_FOR_PAYMENT: '草稿預覽 — 不可作為付款憑證，請勿付款',
      EXPIRED_QUOTE: '報價已過期 — 請勿直接付款，請聯繫賣方重新確認報價',
      PAYMENT_RECEIVED: '付款已確認收訖（官方電子收據）',
      REFUND_CONFIRMED: '退款已確認原路退回（官方退款確認單）',
    },
  },
}

function makeStandardImportTaxHint(code: IncotermCode): Readonly<Record<TransactionalDocLocale, string>> {
  const waterOnly = code === 'FAS' || code === 'CFR'
  return {
    en: `${code}${waterOnly ? ' (sea or inland waterway transport only)' : ''}: In general, the seller handles export clearance. The buyer handles import clearance and pays any applicable import duties. The platform does not calculate import duties or taxes.`,
    'zh-CN': `${code}${waterOnly ? '（仅适用于海运或内河运输）' : ''}：一般由卖方办理出口清关，买方办理进口清关并承担适用的进口关税。平台不代算进口税费。`,
    'zh-TW': `${code}${waterOnly ? '（僅適用於海運或內河運輸）' : ''}：一般由賣方辦理出口清關，買方辦理進口清關並承擔適用的進口關稅與稅費；平台不代算進口稅費，亦不代開法定稅務發票。`,
  }
}

const LEGACY_DDP_ZH_CN = 'DDP（完税后交货）：卖家承担运至指定目的地并完成目的国进口清关、进口关税与税费的责任；平台仅汇总货款，不代算进口税费。'

const DEFAULT_TAX_HINTS_LOCALIZED: Readonly<Record<IncotermCode, Readonly<Record<TransactionalDocLocale, string>>>> = {
  FCA: makeStandardImportTaxHint('FCA'),
  CPT: makeStandardImportTaxHint('CPT'),
  CIP: makeStandardImportTaxHint('CIP'),
  DPU: makeStandardImportTaxHint('DPU'),
  FAS: makeStandardImportTaxHint('FAS'),
  CFR: makeStandardImportTaxHint('CFR'),
  EXW: {
    en: 'EXW (Ex Works): The buyer is responsible for all export customs clearance, international transport, and import duties and taxes in the destination country. The platform does not calculate import duties or taxes.',
    'zh-CN': 'EXW（工厂交货）：买家承担全部出口清关、国际运输及目的国进口关税与税费；平台不代算进口税费。',
    'zh-TW': 'EXW（工廠交貨）：買方承擔全部出口清關、國際運輸及目的國進口關稅與稅費；平台不代算進口稅費，亦不代開法定稅務發票。',
  },
  FOB: {
    en: 'FOB (Free On Board): The seller handles export customs clearance before shipment and pays for loading. The buyer pays for ocean freight and import duties and taxes in the destination country. The platform does not calculate import duties or taxes.',
    'zh-CN': 'FOB（装运港船上交货）：卖家承担装运前出口清关及装船费用，买家承担海运费及目的国进口关税与税费；平台不代算进口税费。',
    'zh-TW': 'FOB（裝運港船上交貨）：賣方承擔裝運前出口清關及裝船費用，買方承擔海運費及目的國進口關稅與稅費；平台不代算進口稅費，亦不代開法定稅務發票。',
  },
  CIF: {
    en: 'CIF (Cost, Insurance and Freight): The seller pays for freight and insurance to the destination port. The buyer is responsible for customs clearance at that port, import duties, and local taxes. The platform does not calculate import duties or taxes.',
    'zh-CN': 'CIF（成本加保险费加运费）：卖家承担运费与保险至目的港，买家承担目的港清关、进口关税及当地税费；平台不代算进口税费。',
    'zh-TW': 'CIF（成本加保險費加運費）：賣方承擔運費與保險至目的港，買方承擔目的港清關、進口關稅及當地稅費；平台不代算進口稅費，亦不代開法定稅務發票。',
  },
  DAP: {
    en: 'DAP (Delivered at Place): The seller bears the freight costs and risk of transport to the named destination. The buyer is responsible for import customs clearance, import duties, and local taxes in the destination country. The platform does not calculate import duties or taxes.',
    'zh-CN': 'DAP（目的地交货）：卖家承担运至指定目的地的运费与风险，买家承担目的国进口清关、进口关税及当地税费；平台不代算进口税费。',
    'zh-TW': 'DAP（目的地交貨）：賣方承擔運至指定目的地的運費與風險，買方承擔目的國進口清關、進口關稅及當地稅費；平台不代算進口稅費，亦不代開法定稅務發票。',
  },
  DDP: {
    en: 'DDP (Delivered Duty Paid): The seller is responsible for delivery to the named destination, import customs clearance, and import duties and taxes in the destination country. The platform only totals the price of the goods and does not calculate import duties or taxes.',
    'zh-CN': 'DDP（完税后交货）：卖家承担运至指定目的地并完成目的国进口清关、进口关税与税费的责任；平台仅汇总货款，平台不代算进口税费。',
    'zh-TW': 'DDP（完稅後交貨）：賣方承擔運至指定目的地並完成目的國進口清關、進口關稅與稅費之責任；平台僅彙總貨款，平台不代算進口稅費，亦不代開法定稅務發票。',
  },
}

const VALID_INCOTERMS: ReadonlySet<string> = new Set<IncotermCode>(['EXW', 'FCA', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP', 'FAS', 'FOB', 'CFR', 'CIF'])

function assertLocale(locale: string): TransactionalDocLocale {
  if (locale === 'en' || locale === 'zh-CN' || locale === 'zh-TW') {
    return locale
  }
  throw new AppError('invalid_input', `unsupported transactional document locale: ${String(locale)}`)
}

function assertIncoterm(incoterm: string): IncotermCode {
  if (typeof incoterm === 'string' && VALID_INCOTERMS.has(incoterm)) {
    return incoterm as IncotermCode
  }
  throw new AppError('invalid_input', `invalid incoterm code: ${String(incoterm)}`)
}

function assertNonEmptyText(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError('invalid_input', `${fieldName} must be a non-empty string`)
  }
  return value.trim()
}

function assertDocumentNumberPrefix(rawNumber: string, expectedPrefix: 'QT-' | 'PI-' | 'RC-' | 'RF-', fieldName: string): string {
  if (typeof rawNumber !== 'string') {
    throw new AppError('invalid_input', `${fieldName} must be a string starting with ${expectedPrefix}`)
  }
  const pattern = new RegExp(`^${expectedPrefix}[A-Za-z0-9][A-Za-z0-9._-]*$`)
  if (!pattern.test(rawNumber)) {
    throw new AppError('invalid_input', `${fieldName} must start with ${expectedPrefix} followed by a valid sequential identifier`)
  }
  return rawNumber
}

function toStrictMinorBigInt(value: MinorAmountInput, fieldName: string): bigint {
  if (typeof value === 'bigint') {
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || !Number.isSafeInteger(value)) {
      throw new AppError('invalid_input', `${fieldName} must be a safe integer or bigint without floating-point decimals`)
    }
    return BigInt(value)
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!/^-?\d+$/.test(trimmed)) {
      throw new AppError('invalid_input', `${fieldName} must be an integer string without decimal points`)
    }
    return BigInt(trimmed)
  }
  throw new AppError('invalid_input', `${fieldName} must be a bigint, safe integer, or integer string`)
}

/**
 * 基于无损 BigInt 将最小货币单位（如美分、日元、科威特第纳尔千分位）格式化为千分位主单位金额字符串，零浮点运算。
 */
export function formatBigIntMinorAmount(minorAmount: MinorAmountInput, currency: string): string {
  const scale = currencyExponent(currency)
  const minor = toStrictMinorBigInt(minorAmount, 'minorAmount')
  const isNeg = minor < 0n
  const absMinor = isNeg ? -minor : minor
  const padded = absMinor.toString().padStart(scale + 1, '0')
  const intDigits = padded.slice(0, padded.length - scale)
  const fracDigits = scale > 0 ? padded.slice(padded.length - scale) : ''
  const groupedInt = formatIntegerWithCommas(BigInt(intDigits))
  return `${isNeg ? '-' : ''}${groupedInt}${scale > 0 ? `.${fracDigits}` : ''}`
}

function buildSafeVerificationUrl(verificationBaseUrl: string, verificationQrToken: string): string {
  if (typeof verificationBaseUrl !== 'string' || verificationBaseUrl.trim().length === 0) {
    throw new AppError('invalid_input', 'verificationBaseUrl must be a non-empty http or https URL')
  }
  const trimmedBase = verificationBaseUrl.trim()
  if (/[\s\p{Cc}\p{Zl}\p{Zp}]/u.test(trimmedBase)) {
    throw new AppError('invalid_input', 'verificationBaseUrl must not contain whitespace or control characters')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmedBase)
  } catch {
    throw new AppError('invalid_input', 'verificationBaseUrl is not a valid URL')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new AppError('invalid_input', 'verificationBaseUrl must use http or https protocol')
  }
  if (parsed.username || parsed.password) {
    throw new AppError('invalid_input', 'verificationBaseUrl must not contain embedded credentials')
  }
  if (typeof verificationQrToken !== 'string' || verificationQrToken.trim().length === 0 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(verificationQrToken)) {
    throw new AppError('invalid_input', 'verificationQrToken must be a non-empty single-line token')
  }
  return buildInvoiceVerificationUrl(trimmedBase, verificationQrToken.trim())
}

function resolveTaxResponsibilityHint(incoterm: IncotermCode, locale: TransactionalDocLocale, customHint: string | undefined): string {
  const defaults = DEFAULT_TAX_HINTS_LOCALIZED[incoterm]
  if (customHint === undefined) {
    return defaults[locale]
  }
  if (
    customHint === defaults.en ||
    customHint === defaults['zh-CN'] ||
    customHint === defaults['zh-TW'] ||
    (incoterm === 'DDP' && customHint === LEGACY_DDP_ZH_CN)
  ) {
    return defaults[locale]
  }
  return customHint
}

function formatLineQuantityBigInt(line: TransactionalDocLineItem): { readonly qtyBigInt: bigint; readonly formattedQty: string } {
  const qtyBigInt = toStrictMinorBigInt(line.quantity, 'line.quantity')
  if (qtyBigInt <= 0n) {
    throw new AppError('invalid_input', 'line.quantity must be a positive integer')
  }
  const count = formatIntegerWithCommas(qtyBigInt)
  if (line.unit === undefined || line.unit === null) {
    return { qtyBigInt, formattedQty: count }
  }
  if (typeof line.unit !== 'string' || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(line.unit)) {
    throw new AppError('invalid_input', 'line.unit must be single-line text')
  }
  const trimmedUnit = line.unit.trim()
  return { qtyBigInt, formattedQty: trimmedUnit.length > 0 ? `${count} ${trimmedUnit}` : count }
}

function resolveQuoteStatusBanner(
  status: QuoteStatus | undefined,
  approvedByUserId: string | null | undefined,
  validUntilIso: string,
  nowIso: string | undefined,
): 'OFFICIAL_ACTIVE' | 'DRAFT_NOT_VALID_FOR_PAYMENT' | 'EXPIRED_QUOTE' {
  const effectiveStatus = status ?? 'SENT'
  if (effectiveStatus === 'DRAFT' || approvedByUserId === null) {
    return 'DRAFT_NOT_VALID_FOR_PAYMENT'
  }
  if (effectiveStatus === 'EXPIRED' || effectiveStatus === 'SUPERSEDED') {
    return 'EXPIRED_QUOTE'
  }
  const refNowMs = Date.parse(nowIso ?? new Date().toISOString())
  const validMs = Date.parse(validUntilIso)
  const atDeadline = (effectiveStatus === 'SENT' || effectiveStatus === 'VIEWED') && validMs === refNowMs
  if (Number.isFinite(refNowMs) && Number.isFinite(validMs) && (validMs < refNowMs || atDeadline)) {
    return 'EXPIRED_QUOTE'
  }
  return 'OFFICIAL_ACTIVE'
}

interface DocumentShellOptions {
  readonly locale: TransactionalDocLocale
  readonly docTitle: string
  readonly documentNumber: string
  readonly statusBanner: LocalizedDocStatusBanner
  readonly bannerText: string
  readonly metaItems: readonly { readonly label: string; readonly value: string }[]
  readonly sellerSectionTitle: string
  readonly sellerLegalName: string
  readonly sellerAddress?: string
  readonly buyerSectionTitle: string
  readonly buyerCompanyName: string
  readonly contactLabel: string
  readonly buyerContactName?: string
  readonly captionId: string
  readonly captionText: string
  readonly columnHeaders: readonly { readonly label: string; readonly numeric?: boolean }[]
  readonly rows: readonly (readonly { readonly value: string; readonly numeric?: boolean; readonly isRowHeader?: boolean }[])[]
  readonly totalLineLabel: string
  readonly secondaryTotalLabel?: string
  readonly currency: string
  readonly formattedTotalMajor: string
  readonly taxSectionTitle: string
  readonly incoterm: IncotermCode
  readonly taxHint: string
  readonly extraSections: readonly { readonly title: string; readonly lines: readonly { readonly label?: string; readonly value: string }[] }[]
  readonly verificationTitle: string
  readonly verificationHint: string
  readonly verificationLinkLabel: string
  readonly verificationUrl?: string
}

function renderDocumentShell(opts: DocumentShellOptions): { readonly html: string; readonly plainText: string; readonly contentSha256: string } {
  const bannerModifier =
    opts.statusBanner === 'DRAFT_NOT_VALID_FOR_PAYMENT'
      ? 'status-draft'
      : opts.statusBanner === 'EXPIRED_QUOTE'
        ? 'status-expired'
        : opts.statusBanner === 'REFUND_CONFIRMED'
          ? 'status-info'
          : 'status-active'

  const colVarDecls = opts.columnHeaders
    .slice(1)
    .map((col, idx) => `--col-label-${idx + 2}: "${escapeHtml(col.label)}";`)
    .join(' ')

  const colBeforeRules = opts.columnHeaders
    .slice(1)
    .map((_, idx) => `      td:nth-child(${idx + 2})::before { content: var(--col-label-${idx + 2}) ": "; font-weight: 600; }`)
    .join('\n')

  const metaHtml = opts.metaItems.map((item) => `<strong>${escapeHtml(item.label)}:</strong> ${escapeHtml(item.value)}`).join(' | ')

  const theadHtml = opts.columnHeaders
    .map((col) =>
      col.numeric ? `            <th scope="col" class="num">${escapeHtml(col.label)}</th>` : `            <th scope="col">${escapeHtml(col.label)}</th>`,
    )
    .join('\n')

  const tbodyHtml = opts.rows
    .map((cells) => {
      const cellsHtml = cells
        .map((cell) => {
          const cls = cell.numeric ? ' class="num"' : ''
          if (cell.isRowHeader) {
            return `            <th scope="row"${cls}>${escapeHtml(cell.value)}</th>`
          }
          return `            <td${cls}>${escapeHtml(cell.value)}</td>`
        })
        .join('\n')
      return ['          <tr>', cellsHtml, '          </tr>'].join('\n')
    })
    .join('\n')

  const totalDisplay = `${opts.currency} ${opts.formattedTotalMajor}`
  const secondarySummaryHtml = opts.secondaryTotalLabel
    ? `    <p class="grand-total"><span>${escapeHtml(opts.secondaryTotalLabel)}: ${escapeHtml(totalDisplay)}</span> | <span>${escapeHtml(opts.totalLineLabel)}: ${escapeHtml(totalDisplay)}</span></p>`
    : `    <p class="grand-total">${escapeHtml(opts.totalLineLabel)}: ${escapeHtml(totalDisplay)}</p>`

  const extraSectionsHtml = opts.extraSections
    .map((sec) => {
      const pLines = sec.lines
        .map((line) =>
          line.label ? `      <p><strong>${escapeHtml(line.label)}:</strong> ${escapeHtml(line.value)}</p>` : `      <p>${escapeHtml(line.value)}</p>`,
        )
        .join('\n')
      return ['    <section class="info-box">', `      <h2>${escapeHtml(sec.title)}</h2>`, pLines, '    </section>'].join('\n')
    })
    .join('\n')

  const verificationSectionHtml = opts.verificationUrl
    ? [
        '    <section class="verify-box">',
        `      <h2>${escapeHtml(opts.verificationTitle)}</h2>`,
        `      <p>${escapeHtml(opts.verificationHint)}</p>`,
        `      <p><strong>${escapeHtml(opts.verificationLinkLabel)}:</strong> <a href="${escapeHtml(opts.verificationUrl)}">${escapeHtml(opts.verificationUrl)}</a></p>`,
        '    </section>',
      ].join('\n')
    : ''

  const htmlLines = [
    '<!DOCTYPE html>',
    `<html lang="${escapeHtml(opts.locale)}">`,
    '<head>',
    '  <meta charset="utf-8">',
    `  <title>${escapeHtml(opts.docTitle)} - ${escapeHtml(opts.documentNumber)}</title>`,
    '  <style>',
    '    :root {',
    '      color-scheme: light;',
    '      --font-sans: "Inter", ui-sans-serif, system-ui, -apple-system, sans-serif;',
    '      --color-surface: rgb(255 255 255);',
    '      --color-surface-muted: rgb(241 245 249);',
    '      --color-line: rgb(15 23 42 / 0.12);',
    '      --color-line-strong: rgb(15 23 42 / 0.22);',
    '      --color-ink: rgb(15 23 42);',
    '      --color-ink-muted: rgb(71 85 105);',
    '      --color-brand: rgb(79 70 229);',
    '      --color-ok: rgb(5 150 105);',
    '      --color-ok-soft: rgb(5 150 105 / 0.11);',
    '      --color-warn: rgb(180 83 9);',
    '      --color-warn-soft: rgb(217 119 6 / 0.12);',
    '      --color-danger: rgb(220 38 38);',
    '      --color-danger-soft: rgb(220 38 38 / 0.1);',
    '      --color-info: rgb(37 99 235);',
    '      --color-info-soft: rgb(37 99 235 / 0.1);',
    '      --radius-card: 0.75rem;',
    '      --radius-control: 0.5rem;',
    '    }',
    '    .txdoc-main { font-family: var(--font-sans); color: var(--color-ink); background: var(--color-surface); max-inline-size: 960px; margin-inline: auto; padding: 1.5rem; line-height: 1.55; }',
    '    .status-banner { padding: 0.75rem 1rem; margin-block-end: 1.25rem; font-weight: 700; border-radius: var(--radius-control); }',
    '    .status-active { background: var(--color-ok-soft); color: var(--color-ok); border: 1px solid var(--color-ok); }',
    '    .status-draft { background: var(--color-danger-soft); color: var(--color-danger); border: 2px solid var(--color-danger); }',
    '    .status-expired { background: var(--color-warn-soft); color: var(--color-warn); border: 2px solid var(--color-warn); }',
    '    .status-info { background: var(--color-info-soft); color: var(--color-info); border: 1px solid var(--color-info); }',
    '    .parties-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 1rem; margin-block: 1rem; }',
    '    .party-card, .info-box, .tax-box, .verify-box { border: 1px solid var(--color-line-strong); border-radius: var(--radius-card); padding: 1rem; margin-block-end: 1rem; background: var(--color-surface); }',
    '    .meta-line { color: var(--color-ink-muted); }',
    '    .table-wrapper { overflow: auto; max-inline-size: 100%; max-block-size: min(560px, 80vh); container-type: inline-size; margin-block: 1rem; border: 1px solid var(--color-line-strong); border-radius: var(--radius-control); }',
    '    table { inline-size: 100%; border-collapse: separate; border-spacing: 0; }',
    '    caption { text-align: start; font-weight: 600; padding: 0.75rem; background: var(--color-surface-muted); color: var(--color-ink); }',
    '    thead { position: sticky; inset-block-start: 0; z-index: 1; background: var(--color-surface-muted); }',
    '    th, td { padding: 0.625rem 0.75rem; border-block-end: 1px solid var(--color-line); text-align: start; white-space: nowrap; }',
    '    tbody th { position: sticky; inset-inline-start: 0; background: var(--color-surface); font-weight: 600; }',
    '    .num { text-align: end; font-variant-numeric: tabular-nums; }',
    '    .grand-total { font-size: 1.125rem; font-weight: 700; text-align: end; margin-block: 0.875rem; font-variant-numeric: tabular-nums; }',
    '    a { color: var(--color-brand); word-break: break-all; }',
    '    @container (width < 600px) {',
    '      table, thead, tbody, tr, th, td { display: block; white-space: normal; }',
    '      thead { display: none; }',
    '      tr { margin-block-end: 1rem; border: 1px solid var(--color-line-strong); }',
    '      tbody th { position: sticky; inset-block-start: 0; z-index: 2; background: var(--color-surface-muted); }',
    `      table { ${colVarDecls} }`,
    colBeforeRules,
    '    }',
    '    @media print {',
    '      .txdoc-main { max-inline-size: 100%; padding: 0; }',
    '      .table-wrapper { overflow: visible; max-block-size: none; border: none; }',
    '      thead, tbody th { position: static; }',
    '      tr, .party-card, .info-box, .tax-box, .verify-box { break-inside: avoid; }',
    '    }',
    '  </style>',
    '</head>',
    '<body>',
    '  <main class="txdoc-main">',
    `    <div class="status-banner ${bannerModifier}">${escapeHtml(opts.bannerText)}</div>`,
    '    <header>',
    `      <h1>${escapeHtml(opts.docTitle)}</h1>`,
    `      <p class="meta-line">${metaHtml}</p>`,
    '    </header>',
    '    <div class="parties-grid">',
    '      <section class="party-card">',
    `        <h2>${escapeHtml(opts.sellerSectionTitle)}</h2>`,
    `        <p><strong>${escapeHtml(opts.sellerLegalName)}</strong></p>`,
    ...(opts.sellerAddress ? [`        <p>${escapeHtml(opts.sellerAddress)}</p>`] : []),
    '      </section>',
    '      <section class="party-card">',
    `        <h2>${escapeHtml(opts.buyerSectionTitle)}</h2>`,
    `        <p><strong>${escapeHtml(opts.buyerCompanyName)}</strong></p>`,
    ...(opts.buyerContactName ? [`        <p>${escapeHtml(opts.contactLabel)}: ${escapeHtml(opts.buyerContactName)}</p>`] : []),
    '      </section>',
    '    </div>',
    `    <div tabindex="0" role="region" aria-labelledby="${opts.captionId}" class="table-wrapper">`,
    '      <table>',
    `        <caption id="${opts.captionId}">${escapeHtml(opts.captionText)} (${escapeHtml(opts.documentNumber)})</caption>`,
    '        <thead>',
    '          <tr>',
    theadHtml,
    '          </tr>',
    '        </thead>',
    '        <tbody>',
    tbodyHtml,
    '        </tbody>',
    '      </table>',
    '    </div>',
    secondarySummaryHtml,
    ...(extraSectionsHtml ? [extraSectionsHtml] : []),
    '    <section class="tax-box">',
    `      <h2>${escapeHtml(opts.taxSectionTitle)} (${escapeHtml(opts.incoterm)})</h2>`,
    `      <p>${escapeHtml(opts.taxHint)}</p>`,
    '    </section>',
    ...(verificationSectionHtml ? [verificationSectionHtml] : []),
    '  </main>',
    '</body>',
    '</html>',
  ]

  const html = htmlLines.join('\n')

  const plainMeta = opts.metaItems.map((m) => `${m.label}: ${m.value}`).join(' | ')
  const plainRows = opts.rows.map((cells, idx) => {
    const parts = cells.map((cell, cIdx) => `${opts.columnHeaders[cIdx]?.label ?? ''}: ${cell.value}`)
    return `${idx + 1}. ${parts.join(' | ')}`
  })
  const plainExtra = opts.extraSections.flatMap((sec) => [
    `${sec.title}:`,
    ...sec.lines.map((line) => (line.label ? `${line.label}: ${line.value}` : line.value)),
  ])
  const plainVerify = opts.verificationUrl ? [`${opts.verificationTitle}:`, `${opts.verificationLinkLabel}: ${opts.verificationUrl}`] : []

  const plainText = [
    `[${opts.bannerText}]`,
    `${opts.docTitle} — ${opts.documentNumber}`,
    plainMeta,
    '',
    `${opts.sellerSectionTitle}: ${opts.sellerLegalName}`,
    ...(opts.sellerAddress ? [opts.sellerAddress] : []),
    opts.buyerContactName
      ? `${opts.buyerSectionTitle}: ${opts.buyerCompanyName} (${opts.contactLabel}: ${opts.buyerContactName})`
      : `${opts.buyerSectionTitle}: ${opts.buyerCompanyName}`,
    '',
    ...plainRows,
    '',
    ...(opts.secondaryTotalLabel ? [`${opts.secondaryTotalLabel}: ${totalDisplay}`] : []),
    `${opts.totalLineLabel}: ${totalDisplay}`,
    ...plainExtra,
    `${opts.taxSectionTitle} (${opts.incoterm}): ${opts.taxHint}`,
    ...plainVerify,
  ].join('\n')

  const contentSha256 = createHash('sha256').update(html, 'utf8').digest('hex')
  return { html, plainText, contentSha256 }
}

/**
 * 渲染付款收据（强制 `RC-` 连续编号前缀，基于无损 BigInt 千分位金额，含平台核验二维码 URL 与贸易术语税费提示）。
 */
export function renderPaymentReceiptDocument(input: PaymentReceiptRenderInput): RenderedLocalizedTransactionalDocument {
  const locale = assertLocale(input.locale)
  const dict = DICTIONARY_BY_LOCALE[locale]
  const receiptNumber = assertDocumentNumberPrefix(input.receiptNumber, 'RC-', 'receiptNumber')
  const relatedInvoiceNumber = assertNonEmptyText(input.relatedInvoiceNumber, 'relatedInvoiceNumber')
  const sellerLegalName = assertNonEmptyText(input.sellerLegalName, 'sellerLegalName')
  const buyerCompanyName = assertNonEmptyText(input.buyerCompanyName, 'buyerCompanyName')
  const paymentMethod = assertNonEmptyText(input.paymentMethod, 'paymentMethod')
  const transactionReference = assertNonEmptyText(input.transactionReference, 'transactionReference')
  const paidAtIso = assertNonEmptyText(input.paidAtIso, 'paidAtIso')
  const incoterm = assertIncoterm(input.incoterm)

  const paidMinor = toStrictMinorBigInt(input.paidAmountMinor, 'paidAmountMinor')
  if (paidMinor <= 0n) {
    throw new AppError('invalid_input', 'paidAmountMinor must be greater than zero')
  }
  const formattedTotalMajor = formatBigIntMinorAmount(paidMinor, input.currency)
  const verificationUrl = buildSafeVerificationUrl(input.verificationBaseUrl, input.verificationQrToken)
  const taxHint = resolveTaxResponsibilityHint(incoterm, locale, input.taxResponsibilityHint)

  let columnHeaders: readonly { readonly label: string; readonly numeric?: boolean }[]
  let rows: readonly (readonly { readonly value: string; readonly numeric?: boolean; readonly isRowHeader?: boolean }[])[]

  if (input.lines && input.lines.length > 0) {
    let sumMinor = 0n
    const computedRows: (readonly { readonly value: string; readonly numeric?: boolean; readonly isRowHeader?: boolean }[])[] = []
    for (const line of input.lines) {
      const sku = assertNonEmptyText(line.sku, 'line.sku')
      const desc = assertNonEmptyText(line.description, 'line.description')
      const { qtyBigInt, formattedQty } = formatLineQuantityBigInt(line)
      const unitMinor = toStrictMinorBigInt(line.unitPriceMinor, 'line.unitPriceMinor')
      if (unitMinor < 0n) {
        throw new AppError('invalid_input', 'line.unitPriceMinor must not be negative')
      }
      const subtotalMinor = qtyBigInt * unitMinor
      sumMinor += subtotalMinor
      computedRows.push([
        { value: sku, isRowHeader: true },
        { value: desc },
        { value: formattedQty, numeric: true },
        { value: `${input.currency} ${formatBigIntMinorAmount(unitMinor, input.currency)}`, numeric: true },
        { value: `${input.currency} ${formatBigIntMinorAmount(subtotalMinor, input.currency)}`, numeric: true },
      ])
    }
    if (sumMinor !== paidMinor) {
      throw new AppError('invalid_input', 'paidAmountMinor does not match the sum of receipt line subtotals')
    }
    columnHeaders = [
      { label: dict.colSku },
      { label: dict.colDescription },
      { label: dict.colQuantity, numeric: true },
      { label: dict.colUnitPrice, numeric: true },
      { label: dict.colPaidAmount, numeric: true },
    ]
    rows = computedRows
  } else {
    columnHeaders = [
      { label: dict.relatedInvoiceLabel },
      { label: dict.colSettlementItem },
      { label: dict.colPaymentMethod },
      { label: dict.colTransactionRef },
      { label: dict.colPaidAmount, numeric: true },
    ]
    rows = [
      [
        { value: relatedInvoiceNumber, isRowHeader: true },
        { value: dict.defaultReceiptItemDesc },
        { value: paymentMethod },
        { value: transactionReference },
        { value: `${input.currency} ${formattedTotalMajor}`, numeric: true },
      ],
    ]
  }

  const extraSections: { readonly title: string; readonly lines: readonly { readonly label?: string; readonly value: string }[] }[] = [
    {
      title: dict.captions.receipt,
      lines: [
        { label: dict.relatedInvoiceLabel, value: relatedInvoiceNumber },
        { label: dict.colPaymentMethod, value: paymentMethod },
        { label: dict.colTransactionRef, value: transactionReference },
        { label: dict.paidAtLabel, value: paidAtIso },
        ...(input.notes && input.notes.trim().length > 0 ? [{ label: dict.notesLabel, value: input.notes.trim() }] : []),
      ],
    },
  ]

  const statusBanner: LocalizedDocStatusBanner = 'PAYMENT_RECEIVED'
  const { html, plainText, contentSha256 } = renderDocumentShell({
    locale,
    docTitle: dict.titles.receipt,
    documentNumber: receiptNumber,
    statusBanner,
    bannerText: dict.banners[statusBanner],
    metaItems: [
      { label: dict.docNumberLabels.receipt, value: receiptNumber },
      { label: dict.relatedInvoiceLabel, value: relatedInvoiceNumber },
      { label: dict.currencyLabel, value: input.currency },
      { label: dict.incotermLabel, value: incoterm },
      { label: dict.paidAtLabel, value: paidAtIso },
    ],
    sellerSectionTitle: dict.sellerSectionTitle,
    sellerLegalName,
    sellerAddress: input.sellerAddress?.trim() || undefined,
    buyerSectionTitle: dict.buyerSectionTitle,
    buyerCompanyName,
    contactLabel: dict.contactLabel,
    buyerContactName: input.buyerContactName?.trim() || undefined,
    captionId: 'txdoc-receipt-table-caption',
    captionText: dict.captions.receipt,
    columnHeaders,
    rows,
    totalLineLabel: dict.grandTotalLabel,
    secondaryTotalLabel: dict.paidTotalLabel,
    currency: input.currency,
    formattedTotalMajor,
    taxSectionTitle: dict.taxNoticeTitle,
    incoterm,
    taxHint,
    extraSections,
    verificationTitle: dict.verificationTitle,
    verificationHint: dict.verificationHint,
    verificationLinkLabel: dict.verificationLinkLabel,
    verificationUrl,
  })

  return {
    docKind: 'receipt',
    locale,
    documentNumber: receiptNumber,
    statusBanner,
    formattedTotalMajor,
    verificationUrl,
    html,
    plainText,
    contentSha256,
  }
}

/**
 * 渲染退款确认单（强制 `RF-` 连续编号前缀与 `RC-` 原收款单号校验，含原路退回说明、退款原因、核验二维码 URL 与贸易术语税费提示）。
 */
export function renderRefundConfirmationDocument(input: RefundConfirmationRenderInput): RenderedLocalizedTransactionalDocument {
  const locale = assertLocale(input.locale)
  const dict = DICTIONARY_BY_LOCALE[locale]
  const refundNumber = assertDocumentNumberPrefix(input.refundNumber, 'RF-', 'refundNumber')
  const originalReceiptNumber = assertDocumentNumberPrefix(input.originalReceiptNumber, 'RC-', 'originalReceiptNumber')
  const sellerLegalName = assertNonEmptyText(input.sellerLegalName, 'sellerLegalName')
  const buyerCompanyName = assertNonEmptyText(input.buyerCompanyName, 'buyerCompanyName')
  const originalPaymentMethod = assertNonEmptyText(input.originalPaymentMethod, 'originalPaymentMethod')
  const refundReference = assertNonEmptyText(input.refundReference, 'refundReference')
  const refundReason = assertNonEmptyText(input.refundReason, 'refundReason')
  const refundedAtIso = assertNonEmptyText(input.refundedAtIso, 'refundedAtIso')
  const incoterm = assertIncoterm(input.incoterm)

  const refundMinor = toStrictMinorBigInt(input.refundAmountMinor, 'refundAmountMinor')
  if (refundMinor <= 0n) {
    throw new AppError('invalid_input', 'refundAmountMinor must be greater than zero')
  }
  const formattedTotalMajor = formatBigIntMinorAmount(refundMinor, input.currency)
  const verificationUrl = buildSafeVerificationUrl(input.verificationBaseUrl, input.verificationQrToken)
  const taxHint = resolveTaxResponsibilityHint(incoterm, locale, input.taxResponsibilityHint)

  const metaItems = [
    { label: dict.docNumberLabels.refund, value: refundNumber },
    { label: dict.originalReceiptLabel, value: originalReceiptNumber },
    ...(input.relatedInvoiceNumber && input.relatedInvoiceNumber.trim().length > 0
      ? [{ label: dict.relatedInvoiceLabel, value: input.relatedInvoiceNumber.trim() }]
      : []),
    { label: dict.currencyLabel, value: input.currency },
    { label: dict.incotermLabel, value: incoterm },
    { label: dict.refundedAtLabel, value: refundedAtIso },
  ]

  const columnHeaders: readonly { readonly label: string; readonly numeric?: boolean }[] = [
    { label: dict.originalReceiptLabel },
    { label: dict.colSettlementItem },
    { label: dict.colPaymentMethod },
    { label: dict.colTransactionRef },
    { label: dict.colRefundAmount, numeric: true },
  ]

  const rows: readonly (readonly { readonly value: string; readonly numeric?: boolean; readonly isRowHeader?: boolean }[])[] = [
    [
      { value: originalReceiptNumber, isRowHeader: true },
      { value: dict.defaultRefundItemDesc },
      { value: originalPaymentMethod },
      { value: refundReference },
      { value: `${input.currency} ${formattedTotalMajor}`, numeric: true },
    ],
  ]

  const extraSections: { readonly title: string; readonly lines: readonly { readonly label?: string; readonly value: string }[] }[] = [
    {
      title: dict.originalRouteTitle,
      lines: [
        { value: dict.originalRouteBody },
        { label: dict.originalReceiptLabel, value: originalReceiptNumber },
        { label: dict.colPaymentMethod, value: originalPaymentMethod },
        { label: dict.colTransactionRef, value: refundReference },
        { label: dict.refundReasonLabel, value: refundReason },
        ...(input.notes && input.notes.trim().length > 0 ? [{ label: dict.notesLabel, value: input.notes.trim() }] : []),
      ],
    },
  ]

  const statusBanner: LocalizedDocStatusBanner = 'REFUND_CONFIRMED'
  const { html, plainText, contentSha256 } = renderDocumentShell({
    locale,
    docTitle: dict.titles.refund,
    documentNumber: refundNumber,
    statusBanner,
    bannerText: dict.banners[statusBanner],
    metaItems,
    sellerSectionTitle: dict.sellerSectionTitle,
    sellerLegalName,
    sellerAddress: input.sellerAddress?.trim() || undefined,
    buyerSectionTitle: dict.buyerSectionTitle,
    buyerCompanyName,
    contactLabel: dict.contactLabel,
    buyerContactName: input.buyerContactName?.trim() || undefined,
    captionId: 'txdoc-refund-table-caption',
    captionText: dict.captions.refund,
    columnHeaders,
    rows,
    totalLineLabel: dict.grandTotalLabel,
    secondaryTotalLabel: dict.refundTotalLabel,
    currency: input.currency,
    formattedTotalMajor,
    taxSectionTitle: dict.taxNoticeTitle,
    incoterm,
    taxHint,
    extraSections,
    verificationTitle: dict.verificationTitle,
    verificationHint: dict.verificationHint,
    verificationLinkLabel: dict.verificationLinkLabel,
    verificationUrl,
  })

  return {
    docKind: 'refund',
    locale,
    documentNumber: refundNumber,
    statusBanner,
    formattedTotalMajor,
    verificationUrl,
    html,
    plainText,
    contentSha256,
  }
}

function renderLocalizedQuoteOrInvoice(input: LocalizedQuoteOrInvoiceRenderInput): RenderedLocalizedTransactionalDocument {
  const locale = assertLocale(input.locale)
  const dict = DICTIONARY_BY_LOCALE[locale]
  const expectedPrefix = input.docKind === 'quote' ? 'QT-' : 'PI-'
  const baseNumber = assertDocumentNumberPrefix(input.documentNumber, expectedPrefix, 'documentNumber')
  const version = input.version ?? 1
  if (!Number.isInteger(version) || version < 1) {
    throw new AppError('invalid_input', 'version must be a positive integer')
  }
  const documentNumber = version > 1 && !baseNumber.endsWith(`-v${version}`) ? `${baseNumber}-v${version}` : baseNumber

  const validUntilIso = assertNonEmptyText(input.validUntilIso, 'validUntilIso')
  const sellerLegalName = assertNonEmptyText(input.sellerLegalName, 'sellerLegalName')
  const sellerAddress = assertNonEmptyText(input.sellerAddress, 'sellerAddress')
  const buyerCompanyName = assertNonEmptyText(input.buyerCompanyName, 'buyerCompanyName')
  const buyerContactName = assertNonEmptyText(input.buyerContactName, 'buyerContactName')
  const incoterm = assertIncoterm(input.incoterm)

  const statusBanner = resolveQuoteStatusBanner(input.status, input.approvedByUserId, validUntilIso, input.nowIso)

  if (input.payoutAccountInCooldown === true && statusBanner !== 'DRAFT_NOT_VALID_FOR_PAYMENT') {
    throw new AppError('precondition_failed', 'payout account is in 24h security cooling-off period')
  }
  if (statusBanner !== 'DRAFT_NOT_VALID_FOR_PAYMENT' && input.lines.length === 0) {
    throw new AppError('invalid_input', 'approved document must contain at least one line item')
  }

  currencyExponent(input.currency)

  let sumMinor = 0n
  const rows: (readonly { readonly value: string; readonly numeric?: boolean; readonly isRowHeader?: boolean }[])[] = []
  for (const line of input.lines) {
    const sku = assertNonEmptyText(line.sku, 'line.sku')
    const desc = assertNonEmptyText(line.description, 'line.description')
    const { qtyBigInt, formattedQty } = formatLineQuantityBigInt(line)
    const unitMinor = toStrictMinorBigInt(line.unitPriceMinor, 'line.unitPriceMinor')
    if (unitMinor < 0n) {
      throw new AppError('invalid_input', 'line.unitPriceMinor must not be negative')
    }
    const subtotalMinor = qtyBigInt * unitMinor
    sumMinor += subtotalMinor
    rows.push([
      { value: sku, isRowHeader: true },
      { value: desc },
      { value: formattedQty, numeric: true },
      { value: `${input.currency} ${formatBigIntMinorAmount(unitMinor, input.currency)}`, numeric: true },
      { value: `${input.currency} ${formatBigIntMinorAmount(subtotalMinor, input.currency)}`, numeric: true },
    ])
  }

  if (input.totalAmountMinor !== undefined) {
    const declaredMinor = toStrictMinorBigInt(input.totalAmountMinor, 'totalAmountMinor')
    if (declaredMinor !== sumMinor) {
      throw new AppError('invalid_input', 'totalAmountMinor does not match the sum of line item subtotals')
    }
  }

  const formattedTotalMajor = formatBigIntMinorAmount(sumMinor, input.currency)
  const verificationUrl = buildSafeVerificationUrl(input.verificationBaseUrl, input.verificationQrToken)
  const taxHint = resolveTaxResponsibilityHint(incoterm, locale, input.taxResponsibilityHint)

  const extraSections: { readonly title: string; readonly lines: readonly { readonly label?: string; readonly value: string }[] }[] =
    statusBanner === 'DRAFT_NOT_VALID_FOR_PAYMENT'
      ? [
          {
            title: dict.paymentSectionTitle,
            lines: [
              { value: dict.draftAccountHiddenNotice },
              ...(input.notes && input.notes.trim().length > 0 ? [{ label: dict.notesLabel, value: input.notes.trim() }] : []),
            ],
          },
        ]
      : [
          {
            title: dict.paymentSectionTitle,
            lines: [
              { label: dict.bankNameLabel, value: assertNonEmptyText(input.beneficiaryBankName, 'beneficiaryBankName') },
              { label: dict.beneficiaryAccountLabel, value: assertNonEmptyText(input.maskedBeneficiaryAccount, 'maskedBeneficiaryAccount') },
              ...(input.notes && input.notes.trim().length > 0 ? [{ label: dict.notesLabel, value: input.notes.trim() }] : []),
            ],
          },
        ]

  const isDraft = statusBanner === 'DRAFT_NOT_VALID_FOR_PAYMENT'
  const { html, plainText, contentSha256 } = renderDocumentShell({
    locale,
    docTitle: dict.titles[input.docKind],
    documentNumber,
    statusBanner,
    bannerText: dict.banners[statusBanner],
    metaItems: [
      { label: dict.docNumberLabels[input.docKind], value: documentNumber },
      { label: dict.versionLabel, value: `v${version}` },
      { label: dict.currencyLabel, value: input.currency },
      { label: dict.incotermLabel, value: incoterm },
      { label: dict.validUntilLabel, value: validUntilIso },
    ],
    sellerSectionTitle: dict.sellerSectionTitle,
    sellerLegalName,
    sellerAddress,
    buyerSectionTitle: dict.buyerSectionTitle,
    buyerCompanyName,
    contactLabel: dict.contactLabel,
    buyerContactName,
    captionId: `txdoc-${input.docKind}-table-caption`,
    captionText: dict.captions[input.docKind],
    columnHeaders: [
      { label: dict.colSku },
      { label: dict.colDescription },
      { label: dict.colQuantity, numeric: true },
      { label: dict.colUnitPrice, numeric: true },
      { label: dict.colSubtotal, numeric: true },
    ],
    rows,
    totalLineLabel: dict.grandTotalLabel,
    currency: input.currency,
    formattedTotalMajor,
    taxSectionTitle: dict.taxNoticeTitle,
    incoterm,
    taxHint,
    extraSections,
    verificationTitle: dict.verificationTitle,
    verificationHint: dict.verificationHint,
    verificationLinkLabel: dict.verificationLinkLabel,
    verificationUrl: isDraft ? undefined : verificationUrl,
  })

  return {
    docKind: input.docKind,
    locale,
    documentNumber,
    statusBanner,
    formattedTotalMajor,
    verificationUrl,
    html,
    plainText,
    contentSha256,
  }
}

/**
 * 统一三语（en / zh-CN / zh-TW）× 四类交易单据（quote / invoice / receipt / refund）打印 HTML 渲染入口。
 */
export function renderTransactionalDocLocalized(input: LocalizedTransactionalDocInput): RenderedLocalizedTransactionalDocument {
  switch (input.docKind) {
    case 'receipt':
      return renderPaymentReceiptDocument(input)
    case 'refund':
      return renderRefundConfirmationDocument(input)
    case 'quote':
    case 'invoice':
      return renderLocalizedQuoteOrInvoice(input)
    default: {
      const exhaustiveCheck: never = input
      throw new AppError('invalid_input', `unsupported document kind: ${String((exhaustiveCheck as { docKind?: unknown })?.docKind)}`)
    }
  }
}

/**
 * 支持三语（en / zh-CN / zh-TW）的形式发票及全量四类交易单据本地化打印渲染函数。
 */
export function renderProformaInvoiceDocumentLocalized(input: LocalizedTransactionalDocInput): RenderedLocalizedTransactionalDocument {
  return renderTransactionalDocLocalized(input)
}
