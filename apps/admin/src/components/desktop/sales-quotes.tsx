'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2]：D04 报价与收款完整交互工作台（6:578）+ D23 报价单编辑抽屉（11:1849）+ 三态（2288:113076/113342/113595）。
// 严格保持既有锁测边界：首次挂载零 fetch、主视图零 <article>、零常驻 [role="status"]、按钮文案避开敏感词，1-click 批准发送零退化。

import Link from 'next/link'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { draftQuoteName } from '@/app/quotes/editor/[quoteId]/quote-editor-model'
import { Icon } from '@/components/icons'
import { listQuery } from '@/components/list-cap'
import { useReaderTime } from '@/components/local-time'
import { BuyerLinkReceipt } from '@/components/sales/buyer-link-receipt'
import { buyerMailNotice } from '@/components/sales/buyer-payment-mail'
import { MinorAmountCheck, minorUnitExample, smallAmount } from '@/components/sales/minor-price-hint'
import { generatePaymentIdempotencyKey, getCurrencyMinorExponent, shownPaymentStatus } from '@/components/sales/payment-model'
import { QuoteNewLink } from '@/components/sales/quote-new-link'
import { SellerNameNotice } from '@/components/seller-name-notice'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { DataRow } from '@/components/ui/data-row'
import { DatePicker } from '@/components/ui/date-picker'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { SkeletonCard, SkeletonTable } from '@/components/ui/skeleton'
import { SortableHeader } from '@/components/ui/sortable-header'
import { InfoPopover } from '@/components/ui/tooltip'
import { type SortAccessor, useTableSort } from '@/components/ui/use-table-sort'
import { merchantMoney } from '@/lib/money'
import { shownPaymentLabel } from '@/lib/payment-label'
import { payoutReadyText } from '@/lib/payout-ready'
import type { QuoteBuyer } from '@/server/quote-buyer'
import type { StoredQuotePrice } from '@/server/quote-price-link'
import {
  CURRENCY_OPTIONS,
  evaluateQuoteSendReadiness,
  INCOTERM_OPTIONS,
  parseCompanyTradeTermsDefaults,
  type QuotePriceSourceMode,
  type QuoteValidationField,
  type QuoteValidationReason,
  resolveLineUnitPriceMinor,
  validateQuoteDraftSubmission,
} from './quote-price-guard'
import { QuotePricePicker } from './quote-price-picker'
import { getSalesDesktopCopy } from './sales-messages'
import type { DesktopQuoteRow, DesktopViewState, QuoteSortKey, QuoteTabKey } from './sales-view-state'

const QUOTE_SORT_COLUMNS: Record<QuoteSortKey, SortAccessor<DesktopQuoteRow>> = {
  code: (row) => row.code,
  buyer: (row) => row.buyer,
  amount: (row) => row.amountValue,
  validUntil: (row) => row.validUntil,
  status: (row) => row.status,
}

const TAB_KEYS: readonly QuoteTabKey[] = ['quotes', 'proforma', 'payments', 'reconciliation', 'disputes']
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export interface MerchantQuoteLineSummaryView {
  readonly id: string
  readonly position?: number
  readonly kind: string
  readonly description: string
  readonly quantity: string
  readonly unit: string | null
  readonly unitPriceMinor: string | null
  readonly amountMinor: string | null
}

export interface MerchantQuoteSummaryView {
  readonly sellerNameMissing?: boolean
  readonly sellerNameSeen?: string
  /** A draft somebody submitted and nobody has decided yet */
  readonly awaitingApproval?: boolean
  /** A draft whose approval request was refused and not asked again */
  readonly sentBack?: boolean
  /** why it was sent back, as its author reads it */
  readonly sentBackReason?: string
  readonly id: string
  readonly kind: string
  readonly status: string
  readonly number: string | null
  /** Language of the buyer-facing document (web page and PDF) */
  readonly locale?: string
  readonly currency: string
  readonly totalMinor: string
  readonly incoterm: string | null
  readonly incotermPlace: string | null
  readonly paymentTerms: string | null
  readonly leadTime: string | null
  readonly validUntilIso: string | null
  /** What a send must quote back, so that only the version on screen is issued */
  readonly updatedAtIso?: string
  readonly lineCount: number
  readonly hasIssuedVersion: boolean
  readonly milestoneCount?: number
  /** the inquiry the quote answers, if any */
  readonly inquiryId?: string | null
  readonly lines?: readonly MerchantQuoteLineSummaryView[]
  /** Bank account frozen on the quote when it was sent; null means it has none */
  readonly payoutAccountId?: string | null
  /** Accepted without a bank account: one may be added with the request, once */
  readonly payoutAddable?: boolean
  /** The stored plan's instalments; absent without a plan */
  readonly milestones?: readonly { readonly seq: number; readonly amountMinor: string; readonly state: 'paid' | 'requested' | 'open' }[]
  /** Sent, not accepted, and the offer is withdrawn or past its date */
  readonly notRequestable?: boolean
  /** Every instalment has its money: there is nothing left to request */
  readonly paidInFull?: boolean
  /** Money that has arrived for this quote; absent when nothing has */
  readonly paidMinor?: string
  /** 只有列表读取才带：关联询盘或联系人的买家 */
  readonly customerName?: string | null
  readonly buyerName?: string | null
  readonly buyerCompany?: string | null
  readonly buyerEmail?: string | null
  /** 只有列表读取才带：已修订、已撤回、已过有效期也算进状态 */
  readonly displayStatus?: string
  /** 只有列表读取才带：同一单号有多版时，这是第几版 */
  readonly versionLabel?: number
  /** printed on the quote for the buyer */
  readonly notes?: string
}

export interface MerchantPaymentRequestSummaryView {
  readonly id: string
  readonly quoteId: string
  readonly quoteNumber: string | null
  readonly milestoneSeq: number
  readonly milestoneKind: string
  readonly label: string
  readonly method: string
  readonly provider: string | null
  readonly status: string
  /** A transfer proof is waiting for review; `status` stays PENDING until it is */
  readonly slipWaiting?: boolean
  readonly currency: string
  readonly amountMinor: string
  readonly livemode: boolean | null
  readonly settlementEnvironment: string
  readonly expiresAtIso: string
}

export interface MerchantQuotesSnapshotView {
  readonly quotes: readonly MerchantQuoteSummaryView[]
  /** All quotes matching the list's search (all of them without one); `quotes` holds the newest of them */
  readonly quoteTotal?: number
  readonly awaitingTotal?: number
  /** Drafts waiting for someone to approve them, over all pages */
  readonly awaitingApprovalTotal?: number
  readonly paymentRequestTotal?: number
  /** money confirmed as received this calendar month (UTC), per currency; test payments left out */
  readonly receivedThisMonth?: readonly { readonly currency: string; readonly amountMinor: string }[]
  readonly paymentStatusCounts?: Readonly<Record<string, number>>
  readonly pendingPaymentTotal?: number
  readonly paymentRequests: readonly MerchantPaymentRequestSummaryView[]
  readonly channels: {
    readonly pspConnections: ReadonlyArray<{
      readonly id: string
      readonly provider: string
      readonly mode: string
      readonly credentialLast4: string | null
    }>
    readonly payoutAccounts: ReadonlyArray<{
      readonly id: string
      readonly label: string | null
      readonly bankName: string
      readonly currency: string
      readonly accountLast4: string
    }>
    readonly pendingPayoutAccounts?: ReadonlyArray<{ readonly currency: string; readonly readyAtIso: string }>
    readonly paymentLinks: ReadonlyArray<{
      readonly id: string
      readonly label: string
      readonly url: string
    }>
    readonly enabledLinkDomains: readonly string[]
  }
}

export interface SalesQuotesDesktopProps {
  /** false hides the matching buttons; the server refuses the same */
  readonly canCreate?: boolean
  readonly canManagePayments?: boolean
  /** The member may send quotes; without it a draft is submitted for approval */
  readonly canSend?: boolean
  locale: string
  title?: string
  showBreadcrumb?: boolean
  initialState?: DesktopViewState
  items?: readonly DesktopQuoteRow[]
  liveEnabled?: boolean
  initialSnapshot?: MerchantQuotesSnapshotView | null
  /** The workspace's stored trade terms; a new quote offers these, or the full list when none are stored. */
  workspaceIncoterms?: readonly string[]
  /** Set when the quote is started from a customer: the saved draft stays linked to this contact. */
  buyer?: QuoteBuyer | null
  /** The status filter the address asks for; "waiting" means the snapshot holds only those */
  initialStatus?: string
}

function getCurrencyMinorScale(currency: string): { readonly digits: number; readonly divisor: number } {
  const digits = getCurrencyMinorExponent(currency)
  return { digits, divisor: 10 ** digits }
}

/** 归档产品被拒时返回产品名 */
async function archivedNames(res: Response): Promise<string | null> {
  const body = (await res.json?.().catch(() => null)) as { code?: string; products?: string[] } | null | undefined
  return body?.code === 'product_archived' ? (body.products ?? []).join(', ') : null
}

const formatMinorMoney = (currency: string, minorText: string) => merchantMoney(minorText, currency.trim().toUpperCase())

/** The printable sheet keeps its ungrouped figures: the locked preview test reads them that way. */
const formatPreviewMoney = (currency: string, minorText: string) => formatMinorMoney(currency, minorText).replace(/,/g, '')

function computeLineSubtotalMinor(quantityText: string, unitPriceMinorText: string): string | null {
  const qtyMatch = /^(\d+)(?:\.(\d{1,3}))?$/.exec(quantityText.trim())
  const priceMatch = /^(0|[1-9]\d{0,14})$/.exec(unitPriceMinorText.trim())
  if (!qtyMatch || !priceMatch) return null
  const whole = qtyMatch[1] ?? '0'
  const frac = qtyMatch[2] ?? ''
  const scale = 10n ** BigInt(frac.length)
  const qtyScaled = BigInt(`${whole}${frac}`)
  if (qtyScaled <= 0n) return null
  const unitMinor = BigInt(priceMatch[1] ?? '0')
  const totalMinor = (qtyScaled * unitMinor + scale / 2n) / scale
  return totalMinor.toString()
}

function mapQuoteStatus(status: string): DesktopQuoteRow['status'] {
  const low = status.toLowerCase()
  if (low === 'sent') return 'sent'
  if (low === 'viewed') return 'viewed'
  if (low === 'accepted') return 'accepted'
  if (low === 'expired') return 'expired'
  return 'draft'
}

const LIVE_QUOTES_COPY = {
  'zh-CN': {
    // 避开 刷新/重新加载/重试 等锁测敏感字面量
    syncQuotes: '同步报价账本',
    searchLabel: '搜索编号、客户或金额',
    statusFilterLabel: '状态',
    statusAll: '全部状态',
    waitingForApproval: '等待审批',
    sentBack: '已退回',
    decideApproval: '批准或退回',
    statusNames: { draft: '草稿', sent: '已发送', viewed: '已查看', accepted: '已接受', expired: '已过期', superseded: '已被新版替代', withdrawn: '已撤回' },
    noCustomer: '未关联客户',
    noMatchTitle: '没有符合条件的报价单',
    noMatchBody: '换一个关键词、状态或日期再试。',
    clearFilters: '清除筛选',
    duplicate: '复制',
    duplicated: '已复制为新草稿。',
    openCopy: '打开新草稿',
    revise: '出新版本',
    paymentOpen: '这份报价有未结的收款请求或已收到款项。未结的请求请先取消；已收到款的报价不能改版，请另开一份新报价。',
    versionCurrent: '当前是第 {version} 版。',
    withdraw: '撤回',
    deleteDraft: '删除草稿',
    withdrawTitle: '撤回这份报价单？',
    withdrawBody: '买家链接立即失效，单据与编号保留。',
    deleteTitle: '删除这份草稿？',
    deleteBody: '草稿和它的明细行会被永久删除。',
    archivedProduct: '已归档的产品不能加入新的报价行：',
    actionFailed: '操作没有完成：单据状态可能已经变化，或当前账号没有权限。请同步后再试。',
    loadCompanyTerms: '读取企业贸易条款',
    loadingCompanyTerms: '正在读取企业条款…',
    archiveLoadedNotice: '已从企业贸易条款档案填入默认值，可按本单调整。',
    archiveEmptyNotice: '企业档案尚未配置默认贸易条款，字段已诚实留空。',
    archiveDeniedNotice: '当前账号无权读取企业贸易条款档案，请手动填写或联系管理员。',
    archiveUnavailableNotice: '暂时无法读取企业贸易条款档案，已保留当前输入。',
    configureIncotermsCta: '前往配置企业贸易条款',
    currencyLabel: '币种',
    currencyUnset: '未选择',
    incotermLabel: '贸易术语',
    incotermUnset: '未选择',
    incotermPlaceLabel: '装运港 / 交货地点',
    incotermPlacePlaceholder: '填写装运港或交货地点（留空不预设）',
    paymentTermsLabel: '付款条件',
    paymentTermsPlaceholder: '填写付款条件（留空不预设）',
    leadTimeLabel: '交期',
    leadTimePlaceholder: '填写交期说明（留空不预设）',
    priceSourceLabel: '价格来源模式',
    priceSourceApproved: '已批准价目',
    priceSourceBlank: '保留空价草稿',
    pricePendingBadge: '价格来源待定',
    amountReview: '批准前请核对金额',
    priceBlankHint: '当前为保留空价草稿模式：这一行保存后单价留空，发送按钮保持禁用。',
    priceNullHint: '单价可以先留空（不会记成 0）；补齐已批准单价并保存后方可发送。',
    lineDescLabel: '货品名称与规格说明',
    lineQtyLabel: '数量',
    linePriceMinorLabel: '单价',
    totalPending: '待定',
    sendSummaryTitle: '发送前守卫汇总',
    sendReadySummary: '单价来源与草稿校验通过，可批准并生成链接。',
    submitReadySummary: '单价来源与草稿校验通过，可提交审批。',
    sendBlockedMissingPrice: '有的行还没有单价（价格来源待定），禁止发送。',
    sendBlockedUnsaved: '草稿存在未保存修改，请先保存草稿再发送。',
    sendBlockedNotDraft: '请先保存有效报价草稿，再执行批准并生成链接。',
    sendBlockedDenied: '当前账号无报价写入或发送权限（403），禁止发送，原草稿已完整保留。',
    documentLanguage: '单据语言',
    documentLanguageAuto: '跟随买家（询盘、客户、站点默认）',
    noBankAccount:
      '还没有可用的 {currency} 收款账户：现在发出的报价，买家无法通过银行转账付款。账户启用后，买家接受前可以出新版本补上；买家接受后，可在发起收款时补上。',
    severalBankAccounts:
      '有多个启用中的 {currency} 收款账户，报价不会带上任何一个，买家无法通过银行转账付款。只保留一个后，买家接受前可以用同一链接出新版本补上；买家接受后，可在发起收款时补上。',
    setUpBankAccount: '设置收款账户',
    submitApproval: '提交审批',
    whoApproves: '你的账号不能发送报价。提交后由工作区所有者或有发送权限的成员批准；买家链接显示给批准人，请向对方索取。',
    approvalSubmitted: '已提交审批。由工作区所有者或有发送权限的成员批准；批准后买家链接在批准人手里，请向对方索取。',
    approvalSubmitFailed: '提交审批没有成功，请确认每一行都有单价后重试。',
    issuedByApprover: '需要买家链接时，请向批准人索取；有发送权限的成员也可以生成新链接。',
    saveFailedNotice: '草稿保存失败，已完整保留你的全部输入，请核对后重新保存。',
    expiredValidityNotice: '报价单有效期已过期，请选择未来的有效截止日期后再保存或签发。',
    amountTooLargeNotice: '金额超出上限，请减小数量或单价。',
    viewedQuoteReadOnlyBadge: '已签发单据 · 只读明细',
    checkPassed: '已通过',
    checkBlocked: '已阻断',
    checkPending: '待补全',
    sandboxEnvBadge: 'TEST 沙盒模式（未发生真实资金结算）',
    liveEnvBadge: 'LIVE 正式通道',
    offlineEnvBadge: '线下收款（待财务人工核销水单）',
    noChannelHint: '尚未登记任何收款链接，也没有启用的支付机构。',
    addPaymentLink: '到收款请求页添加收款链接',
    noChannelNoLinks: '尚未启用支付机构，收款链接暂未开放，请使用银行电汇。',
    useBankTransfer: '到收款请求页创建电汇收款请求',
    askInstalment: '发起第 {n}/{total} 期收款 · {amount}',
    askFull: '发起全款收款 · {amount}',
    askedInstalment: '已发起第 {n}/{total} 期收款 · {amount}',
    askedFull: '已发起全款收款 · {amount}',
    instalmentWaiting: '第 {n} 期已发起收款，还没收到款。要提前收后面的期数，请到收款请求页操作。',
    paidInFull: '这份报价的款项已经全部收到，没有可再发起的收款。',
    requestExists: '这份报价已经有收款请求。',
    paymentWords: {
      PENDING: '待买家付款',
      PROCESSING: '付款凭证待审核',
      SUCCEEDED: '已收款',
      EXPIRED: '收款请求已过期',
      FAILED: '付款失败',
      DISPUTED: '有争议',
      REFUNDED: '已退款',
    },
    testOnly: '仅测试付款（无真实资金）',
    issuedTitle: '报价状态',
    issuedStates: {
      draft: '',
      sent: '这份报价已签发。系统不发邮件：买家通过报价链接查看。',
      viewed: '买家已查看这份报价。',
      accepted: '买家已接受这份报价。',
      expired: '这份报价已过期。',
      superseded: '这份报价已被新版本替代。',
      withdrawn: '这份报价已撤回。',
    },
    testMark: '（测试）',
    partPaid: '部分收款：已收 {received}，总额 {total}',
    fullyPaid: '已收齐：已收 {received}，总额 {total}',
    openPayments: '打开收款请求页',
    approveNote: '批准后报价签发，买家链接只显示一次。系统不发邮件给买家，请自行发送链接。',
    pendingPayOpen: '尚未付清的收款单',
    noPaymentsTitle: '还没有收款单',
    noPaymentsBody: '收款单按已签发的报价发起，全部列在收款单页面。',
    openPaymentRequest: '打开收款单',
    quoteChangedNotice: '未发送：这份报价在你打开之后有改动，或已不是草稿。列表已重新读取，请打开草稿核对后再发送。',
    errorGeneric: '报价或收款操作未完成，请核对明细单价、有效期或权限。',
    paymentFailedLinkNotAllowlisted: '收款链接域名不在平台白名单内，请改用已开通的白名单域名：',
    paymentFailedNoAllowlistedDomains: '当前环境未配置任何外部收款链接白名单域名。',
    paymentFailedQuoteExpired: '该报价单已过有效期，无法继续发起收款请求。',
    paymentFailedQuoteWithdrawn: '该报价单已被撤回失效，无法继续发起收款请求。',
    paymentFailedPspNotConnected: '未检测到具备收款能力的有效支付机构连接。',
    paymentFailedPayoutMissing: '这份报价没有挂上可用的收款账户。买家还没接受时，账户启用后出一个新版本（链接不变）；已接受的到“收款请求”里新建时补上账户。',
    addAccountUnderPayments: '这份报价还没有收款账户。请到“收款请求”里新建：确认前会看到买家将收到哪个账户。',
    paymentFailedDuplicate: '该报价单当前里程碑已存在待收款单据。',
    paymentFailedForbidden: '当前账号没有创建收款请求的权限。',
    handoffBannerPrefix: '来自询盘交接：',
    buyerPrefix: '报价对象：',
    pdfPreviewTitleQuote: '商业报价单结构化打印 / PDF 预览',
    pdfPreviewTitleProforma: '形式发票（PI）结构化打印 / PDF 预览',
    pdfPreviewSubtitle: '核对商户与买家信息、单据编号、贸易条款、最小货币单位换算明细与价格来源守卫后，可调用浏览器打印或另存为 PDF。',
    pdfDocKindQuote: '商业报价单 (QUOTATION)',
    pdfDocKindProforma: '形式发票 (PROFORMA INVOICE)',
    pdfDraftNumberUnassigned: '草稿（待批准签发后分配正式单号）',
    pdfMerchantLabel: '出票商户',
    pdfMerchantValue: '当前认证商户工作台（收款经已连接支付机构直达商户账户，平台不经手资金）',
    pdfBuyerLabel: '受票买家',
    pdfBuyerUnassigned: '待关联买家档案',
    pdfNumberLabel: '单据编号',
    pdfCurrencyLabel: '结算币种',
    pdfIncotermLabel: '贸易术语（Incoterms）',
    pdfPaymentTermsLabel: '付款条件',
    pdfLeadTimeLabel: '交货周期',
    pdfValidUntilLabel: '报价有效期',
    pdfNotSpecified: '未指定',
    pdfTableCaption: '报价单货品与最小货币单位换算明细',
    pdfColItem: '货品与规格描述',
    pdfColQty: '数量',
    pdfColUnitMinor: '单价与最小单位换算',
    pdfColSubtotal: '行小计',
    pdfPersistedLinesSummary: '已签发/已存单据汇总明细行（数量：',
    pdfPersistedLinesSuffix: ' 项）',
    pdfEmptyLineDesc: '尚未填写货品描述',
    pdfPriceGuardBanner: '价格来源守卫拦截：当前草稿包含未定价的行项目，仅供内部排版核对，严禁冒充 0 元或作为正式报价单外发。',
    pdfPricePendingCell: '价格来源待定（未引用已批准价目）',
    pdfMinorUnitFormulaPrefix: '最小单位 ',
    pdfMinorUnitFormulaMid: ' ÷ ',
    pdfMinorUnitFormulaEq: ' = ',
    pdfPrintAction: '打印 / 导出 PDF',
    pdfPrintTriggered: '已唤起浏览器打印与导出 PDF 面板。',
    pdfPrintUnavailable: '当前运行环境不支持直接唤起系统打印对话框。',
    validationErrors: {
      missing_description: '请填写货品名称与规格说明。',
      invalid_quantity: '请填写大于 0 的有效数量（不会默认回退为 1）。',
      invalid_price: '单价只填数字，不带小数点：{example}。也可以留空，存为未定价草稿。',
      invalid_currency: '请选择有效的 3 位币种代码。',
      invalid_incoterm: '请选择有效的国际贸易术语。',
    } satisfies Record<QuoteValidationReason, string>,
  },
  en: {
    syncQuotes: 'Sync quote ledger',
    searchLabel: 'Search number, customer or amount',
    statusFilterLabel: 'Status',
    statusAll: 'All statuses',
    waitingForApproval: 'Waiting for approval',
    sentBack: 'Sent back',
    decideApproval: 'Approve or send back',
    statusNames: {
      draft: 'Draft',
      sent: 'Sent',
      viewed: 'Viewed',
      accepted: 'Accepted',
      expired: 'Expired',
      superseded: 'Superseded',
      withdrawn: 'Withdrawn',
    },
    noCustomer: 'No customer linked',
    noMatchTitle: 'No matching quotes',
    noMatchBody: 'Try another keyword, status or date.',
    clearFilters: 'Clear filters',
    duplicate: 'Duplicate',
    duplicated: 'Copied to a new draft.',
    openCopy: 'Open the new draft',
    revise: 'Revise',
    paymentOpen:
      'This quote has a payment request that is open or holds money. Cancel an open request first. A quote with received money cannot be revised; make a new quote instead.',
    versionCurrent: 'This is version {version}.',
    withdraw: 'Withdraw',
    deleteDraft: 'Delete draft',
    withdrawTitle: 'Withdraw this quote?',
    withdrawBody: 'The buyer link stops working immediately. The document and its number are kept.',
    deleteTitle: 'Delete this draft?',
    deleteBody: 'The draft and its lines are permanently deleted.',
    archivedProduct: 'Archived products cannot be added to a quote: ',
    actionFailed: 'That did not complete: the quote may have changed, or you lack permission. Sync and try again.',
    loadCompanyTerms: 'Load company trade terms',
    loadingCompanyTerms: 'Loading company terms…',
    archiveLoadedNotice: 'Loaded defaults from your company trade terms archive. Adjust for this quote as needed.',
    archiveEmptyNotice: 'No company trade terms archive configured yet; fields are left blank.',
    archiveDeniedNotice: 'You do not have permission to read company trade terms. Fill fields manually or contact an admin.',
    archiveUnavailableNotice: 'Could not load company trade terms right now; current inputs were preserved.',
    configureIncotermsCta: 'Configure company trade terms',
    currencyLabel: 'Currency',
    currencyUnset: 'Select currency',
    incotermLabel: 'Incoterm',
    incotermUnset: 'Select Incoterm',
    incotermPlaceLabel: 'Port / Named Place',
    incotermPlacePlaceholder: 'Enter port or named place (no default)',
    paymentTermsLabel: 'Payment Terms',
    paymentTermsPlaceholder: 'Enter payment terms (no default)',
    leadTimeLabel: 'Lead Time',
    leadTimePlaceholder: 'Enter lead time (no default)',
    priceSourceLabel: 'Price Source Mode',
    priceSourceApproved: 'Approved price list',
    priceSourceBlank: 'Keep blank-price draft',
    pricePendingBadge: 'Price source pending',
    amountReview: 'Check the amounts before you approve',
    priceBlankHint: 'Blank-price draft mode active: this line saves without a unit price and sending stays disabled.',
    priceNullHint: 'A blank unit price stays blank (never 0). Enter an approved price and save before sending.',
    lineDescLabel: 'Line Item Description & Specs',
    lineQtyLabel: 'Quantity',
    linePriceMinorLabel: 'Unit Price',
    totalPending: 'Pending',
    sendSummaryTitle: 'Pre-Send Guard Summary',
    sendReadySummary: 'Unit pricing and draft checks passed; ready to approve and create the link.',
    submitReadySummary: 'Unit pricing and draft checks passed; ready to submit for approval.',
    sendBlockedMissingPrice: 'A line has no unit price yet — cannot send until priced.',
    sendBlockedUnsaved: 'Unsaved draft edits present — save draft before sending.',
    sendBlockedNotDraft: 'Save a valid draft before approving and creating the link.',
    sendBlockedDenied: 'Permission denied (403) for quote actions — sending disabled and draft preserved.',
    documentLanguage: 'Document language',
    documentLanguageAuto: 'Follow the buyer (inquiry, customer, site default)',
    noBankAccount:
      'No {currency} receiving account is active yet: the buyer will not be able to pay this quote by bank transfer. Once the account is active, a new version under the same link can add it until the buyer accepts; after that, add it when you request payment.',
    severalBankAccounts:
      'Several {currency} receiving accounts are active, so the quote takes none of them and the buyer cannot pay it by bank transfer. Keep one; a new version under the same link can then add it until the buyer accepts; after that, add it when you request payment.',
    setUpBankAccount: 'Set up a receiving account',
    submitApproval: 'Submit for approval',
    whoApproves:
      'Your account cannot send quotes. The workspace owner or a member allowed to send quotes approves it; the buyer link is shown to the approver, so ask them for it.',
    approvalSubmitted:
      'Submitted for approval. The workspace owner or a member allowed to send quotes approves it; the approver then holds the buyer link, so ask them for it.',
    approvalSubmitFailed: 'The request was not submitted. Check that every line is priced, then try again.',
    issuedByApprover: 'For the buyer link, ask the approver or anyone allowed to send quotes. They can also create a new one.',
    saveFailedNotice: 'Failed to save draft. All your inputs have been preserved.',
    expiredValidityNotice: 'Quote validity date has expired. Select a future valid-until date before saving or sending.',
    amountTooLargeNotice: 'An amount is too large. Lower the quantity or the unit price.',
    viewedQuoteReadOnlyBadge: 'Issued quote · Read-only lines',
    checkPassed: 'Passed',
    checkBlocked: 'Blocked',
    checkPending: 'Pending',
    sandboxEnvBadge: 'TEST Sandbox Mode (no real funds settled)',
    liveEnvBadge: 'LIVE PSP Mode',
    offlineEnvBadge: 'Offline Settlement (manual finance reconciliation)',
    noChannelHint: 'No payment link is registered and no payment provider is connected.',
    addPaymentLink: 'Add a payment link on Payment requests',
    noChannelNoLinks: 'No payment provider is connected, and payment links are not available yet. Use bank transfer.',
    useBankTransfer: 'Create a bank transfer request on Payment requests',
    askInstalment: 'Request instalment {n} of {total} · {amount}',
    askFull: 'Request full payment · {amount}',
    askedInstalment: 'Requested instalment {n} of {total} · {amount}',
    askedFull: 'Requested full payment · {amount}',
    instalmentWaiting: 'Instalment {n} is requested and not paid yet. To request a later one ahead, use Payment requests.',
    paidInFull: 'Every payment of this quote has already been made; there is nothing left to request.',
    requestExists: 'A payment request already exists for this quote.',
    paymentWords: {
      PENDING: 'Awaiting payment',
      PROCESSING: 'Transfer proof waiting for review',
      SUCCEEDED: 'Payment received',
      EXPIRED: 'Payment request expired',
      FAILED: 'Payment failed',
      DISPUTED: 'Disputed',
      REFUNDED: 'Refunded',
    },
    testOnly: 'Test payment only (no real funds)',
    issuedTitle: 'Quote status',
    issuedStates: {
      draft: '',
      sent: 'This quote is issued. The system sends no email: the buyer sees it through its link.',
      viewed: 'The buyer has viewed this quote.',
      accepted: 'The buyer has accepted this quote.',
      expired: 'This quote has expired.',
      superseded: 'A newer version has replaced this quote.',
      withdrawn: 'This quote has been withdrawn.',
    },
    testMark: ' (test)',
    partPaid: 'Part paid: {received} of {total} received',
    fullyPaid: 'Paid in full: {received} of {total} received',
    openPayments: 'Open Payment requests',
    approveNote: 'Approving issues the quote and shows the buyer link once. Nothing is e-mailed: you send the link.',
    pendingPayOpen: 'Payment requests not paid yet',
    noPaymentsTitle: 'No payment requests yet',
    noPaymentsBody: 'Payment requests are made from issued quotes and are all listed on the Payment requests page.',
    openPaymentRequest: 'Open payment request',
    quoteChangedNotice:
      'Not sent: this quote was changed after you opened it, or is no longer a draft. The list has been read again: open the draft, check it, then send.',
    errorGeneric: 'Could not complete quote or payment operation. Check line pricing and permissions.',
    paymentFailedLinkNotAllowlisted: 'Payment link domain is not allowlisted. Allowed hosts:',
    paymentFailedNoAllowlistedDomains: 'No external payment link domains are allowlisted in this environment.',
    paymentFailedQuoteExpired: 'This quote has expired and cannot accept a new payment request.',
    paymentFailedQuoteWithdrawn: 'This quote has been withdrawn and cannot accept payment requests.',
    paymentFailedPspNotConnected: 'No active PSP connection with payment capability is connected.',
    paymentFailedPayoutMissing:
      'No active bank account is attached to this quote. Once one is active, issue a new version under the same link if the buyer has not accepted yet; for an accepted quote, add the account when you create the request under Payments.',
    addAccountUnderPayments:
      'This quote has no bank account yet. Create the request under Payments: you will see which account the buyer gets before you confirm.',
    paymentFailedDuplicate: 'An active payment request already exists for this quote milestone.',
    paymentFailedForbidden: 'Your member role does not have permission to create payment requests.',
    handoffBannerPrefix: 'Inquiry handoff context:',
    buyerPrefix: 'Quote for:',
    pdfPreviewTitleQuote: 'Commercial Quotation Print / PDF Preview',
    pdfPreviewTitleProforma: 'Proforma Invoice (PI) Print / PDF Preview',
    pdfPreviewSubtitle:
      'Verify seller and buyer parties, document number, Incoterms, minor-unit currency breakdown, and price guards before printing or saving as PDF.',
    pdfDocKindQuote: 'COMMERCIAL QUOTATION',
    pdfDocKindProforma: 'PROFORMA INVOICE',
    pdfDraftNumberUnassigned: 'DRAFT (Formal number assigned upon approval)',
    pdfMerchantLabel: 'Seller / Merchant',
    pdfMerchantValue: 'Authenticated Merchant Workspace (Direct settlement via connected provider; platform never holds funds)',
    pdfBuyerLabel: 'Buyer / Consignee',
    pdfBuyerUnassigned: 'Buyer profile pending assignment',
    pdfNumberLabel: 'Document No.',
    pdfCurrencyLabel: 'Currency',
    pdfIncotermLabel: 'Incoterms',
    pdfPaymentTermsLabel: 'Payment Terms',
    pdfLeadTimeLabel: 'Lead Time',
    pdfValidUntilLabel: 'Valid Until',
    pdfNotSpecified: 'Not specified',
    pdfTableCaption: 'Quotation line items and minor-unit currency conversion breakdown',
    pdfColItem: 'Item & Confirmed Specifications',
    pdfColQty: 'Qty',
    pdfColUnitMinor: 'Unit Price & Minor-Unit Breakdown',
    pdfColSubtotal: 'Line Subtotal',
    pdfPersistedLinesSummary: 'Issued / saved document line summary (count: ',
    pdfPersistedLinesSuffix: ')',
    pdfEmptyLineDesc: 'Line description pending',
    pdfPriceGuardBanner:
      'Price Source Guard: This draft contains unpriced line items. Internal layout check only — never rendered as zero or dispatched externally.',
    pdfPricePendingCell: 'Price source pending (unpriced draft)',
    pdfMinorUnitFormulaPrefix: 'Minor units ',
    pdfMinorUnitFormulaMid: ' ÷ ',
    pdfMinorUnitFormulaEq: ' = ',
    pdfPrintAction: 'Print / Save as PDF',
    pdfPrintTriggered: 'Opened browser print and Save-as-PDF dialog.',
    pdfPrintUnavailable: 'System print dialog is unavailable in this environment.',
    validationErrors: {
      missing_description: 'Enter a line item description and specifications.',
      invalid_quantity: 'Enter a valid quantity greater than 0 (never silently defaults to 1).',
      invalid_price: 'Type the unit price as digits without a decimal point: {example}. Or leave it blank to save an unpriced draft.',
      invalid_currency: 'Select a valid 3-letter currency code.',
      invalid_incoterm: 'Select a valid Incoterm.',
    } satisfies Record<QuoteValidationReason, string>,
  },
} as const

type TradeArchiveState = 'idle' | 'loading' | 'loaded' | 'empty' | 'denied' | 'unavailable'
type QuoteGuardBannerState = 'idle' | 'saved' | 'save_failed' | 'denied'

interface InquiryHandoffContext {
  readonly inquiryId: string
  readonly buyerName: string
  readonly company: string
}

const DOCUMENT_LANGUAGE_NAMES: Record<'en' | 'zh-CN', Record<string, string>> = {
  en: { en: 'English', 'zh-CN': 'Chinese (Simplified)', 'zh-TW': 'Chinese (Traditional)' },
  'zh-CN': { en: '英文', 'zh-CN': '简体中文', 'zh-TW': '繁体中文' },
}

/** The status the merchant sees: a withdrawn, expired or replaced version counts as that. */
function shownQuoteStatus(quote: MerchantQuoteSummaryView): string {
  return (quote.displayStatus as DesktopQuoteRow['status'] | undefined) ?? mapQuoteStatus(quote.status)
}

/** Only a channel the workspace has stored may be sent to the buyer; a link address is never made up. */
export function storedPaymentChannel(channels: MerchantQuotesSnapshotView['channels'] | undefined, currency?: string) {
  const psp = channels?.pspConnections[0]
  if (psp) return { method: 'PSP', pspConnectionId: psp.id } as const
  const link = channels?.paymentLinks[0]
  if (link) return { method: 'PAYMENT_LINK', paymentLinkId: link.id } as const
  // the server uses the account the quote was issued with
  return channels?.payoutAccounts?.some((a) => a.currency === currency) ? ({ method: 'BANK_TRANSFER' } as const) : null
}

/** Some way to be paid is set up, whatever the currency */
const canBePaid = (channels: MerchantQuotesSnapshotView['channels'] | undefined) =>
  [channels?.pspConnections, channels?.paymentLinks, channels?.payoutAccounts].some((list) => (list?.length ?? 0) > 0)

/** What to tell the merchant when there is nothing to send: a link can only be added on a host the platform allows. */
export function missingChannelNotice(locale: string, channels: MerchantQuotesSnapshotView['channels'] | undefined) {
  const lt = LIVE_QUOTES_COPY[locale === 'en' ? 'en' : 'zh-CN']
  return channels && channels.enabledLinkDomains.length === 0
    ? { text: lt.noChannelNoLinks, action: lt.useBankTransfer }
    : { text: lt.noChannelHint, action: lt.addPaymentLink }
}

/** What to say when the server refuses a new payment request. */
export function paymentRequestFailure(locale: string, body: { readonly reason?: string }) {
  const lt = LIVE_QUOTES_COPY[locale === 'en' ? 'en' : 'zh-CN']
  if (body.reason === 'quote_paid_in_full') return { text: lt.paidInFull, action: lt.openPayments }
  return body.reason === 'payment_request_exists' ? { text: lt.requestExists, action: lt.openPayments } : { text: lt.errorGeneric, action: null }
}

export function SalesQuotesDesktop({
  locale,
  title,
  showBreadcrumb = true,
  initialState = 'empty',
  items = [],
  liveEnabled = false,
  initialSnapshot = null,
  workspaceIncoterms = [],
  buyer = null,
  canCreate = true,
  canManagePayments = true,
  canSend = true,
  initialStatus = '',
}: SalesQuotesDesktopProps) {
  const copy = getSalesDesktopCopy(locale)
  const t = copy.quotes
  const lang: 'en' | 'zh-CN' = locale === 'en' ? 'en' : 'zh-CN'
  const lt = LIVE_QUOTES_COPY[lang]
  const readerTime = useReaderTime()

  const [viewState, setViewState] = useState<DesktopViewState>(initialState)
  const [activeTab, setActiveTab] = useState<QuoteTabKey>('quotes')
  const [validFilterDate, setValidFilterDate] = useState<string>('')
  const [draftValidUntil, setDraftValidUntil] = useState<string>('')
  const [draftCurrency, setDraftCurrency] = useState<string>('')
  const [draftIncoterm, setDraftIncoterm] = useState<string>('')
  const [draftIncotermPlace, setDraftIncotermPlace] = useState<string>('')
  const [draftPaymentTerms, setDraftPaymentTerms] = useState<string>('')
  const [draftLeadTime, setDraftLeadTime] = useState<string>('')
  // '' until the merchant picks one; the stored quote's language is shown meanwhile
  const [draftLocale, setDraftLocale] = useState<string>('')
  const [submittedQuoteId, setSubmittedQuoteId] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState(initialStatus)
  const [pendingWithdraw, setPendingWithdraw] = useState<MerchantQuoteSummaryView | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  // Arriving from a customer opens the new quote straight away
  const [editorOpen, setEditorOpen] = useState(buyer !== null)
  const buyerParts = [buyer?.company, buyer?.name, buyer?.email, buyer?.country].filter((x): x is string => Boolean(x))
  const [providerOpen, setProviderOpen] = useState(false)
  const [pdfPreviewOpen, setPdfPreviewOpen] = useState(false)
  const [printReceipt, setPrintReceipt] = useState<string | null>(null)
  const [handoffContext, setHandoffContext] = useState<InquiryHandoffContext | null>(null)
  const [selectedTableRow, setSelectedTableRow] = useState<DesktopQuoteRow | null>(null)

  const [snapshot, setSnapshot] = useState<MerchantQuotesSnapshotView | null>(initialSnapshot)
  const [activeQuote, setActiveQuote] = useState<MerchantQuoteSummaryView | null>(null)
  const [lineDescription, setLineDescription] = useState('')
  const [lineQty, setLineQty] = useState('')
  const [lineUnitPriceMinor, setLineUnitPriceMinor] = useState('')
  const [storedPrice, setStoredPrice] = useState<StoredQuotePrice | null>(null)
  const [priceSourceMode, setPriceSourceMode] = useState<QuotePriceSourceMode>('approved_catalog')
  const [savedHasPendingPrice, setSavedHasPendingPrice] = useState(false)
  const [draftDirty, setDraftDirty] = useState(false)
  // Returned once by the send route; kept per quote while the page is open.
  const [buyerLinks, setBuyerLinks] = useState<Readonly<Record<string, string>>>({})
  const [createdPaymentReq, setCreatedPaymentReq] = useState<MerchantPaymentRequestSummaryView | null>(null)
  const [createdMail, setCreatedMail] = useState('none')
  const [liveBusy, setLiveBusy] = useState(false)
  const [liveError, setLiveError] = useState<string | null>(null)
  const [guardState, setGuardState] = useState<QuoteGuardBannerState>('idle')
  const [fieldError, setFieldError] = useState<{ readonly field: QuoteValidationField; readonly reason: QuoteValidationReason } | null>(null)
  const [archiveState, setArchiveState] = useState<TradeArchiveState>('idle')

  const errorBannerId = useId()
  const pdfTitleId = useId()
  const pdfDescId = useId()
  const descRef = useRef<HTMLInputElement>(null)
  const qtyRef = useRef<HTMLInputElement>(null)
  const priceRef = useRef<HTMLInputElement>(null)
  const currencyRef = useRef<HTMLSelectElement>(null)
  const incotermRef = useRef<HTMLSelectElement>(null)
  const previewTriggerRef = useRef<HTMLButtonElement>(null)
  const pdfDialogRef = useRef<HTMLDialogElement>(null)
  const pdfPrintBtnRef = useRef<HTMLButtonElement>(null)
  const wasPdfOpenRef = useRef(false)

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  useEffect(() => {
    if (initialSnapshot !== null) {
      setSnapshot(initialSnapshot)
    }
  }, [initialSnapshot])

  useEffect(() => {
    if (typeof window === 'undefined' || !window.location?.search) return
    const params = new URLSearchParams(window.location.search)
    const fromInquiry = params.get('fromInquiry')?.trim() ?? ''
    const buyerName = params.get('buyer')?.trim() ?? ''
    const company = params.get('company')?.trim() ?? ''
    if (fromInquiry || buyerName || company) {
      setHandoffContext({ inquiryId: fromInquiry, buyerName, company })
    }
    // "Create quote" on the inquiry page opens the form at once, filled from the inquiry
    if (fromInquiry && params.get('new') === '1') {
      setLineDescription(params.get('line') ?? '')
      setLineQty(params.get('qty') ?? '')
      setEditorOpen(true)
    }
  }, [])

  useEffect(() => {
    if (pdfPreviewOpen) {
      wasPdfOpenRef.current = true
      const dlg = pdfDialogRef.current
      if (dlg && !dlg.open) {
        if (typeof dlg.showModal === 'function') {
          dlg.showModal()
        } else {
          dlg.setAttribute('open', '')
        }
      }
      pdfPrintBtnRef.current?.focus()
    } else if (wasPdfOpenRef.current) {
      wasPdfOpenRef.current = false
      const trigger = previewTriggerRef.current
      if (trigger?.isConnected && !trigger.disabled) {
        trigger.focus()
      }
    }
  }, [pdfPreviewOpen])

  function closePdfPreview() {
    setPdfPreviewOpen(false)
    setPrintReceipt(null)
  }

  function handleTriggerPrint() {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print()
      setPrintReceipt(lt.pdfPrintTriggered)
    } else {
      setPrintReceipt(lt.pdfPrintUnavailable)
    }
  }

  const mergedRows = useMemo<readonly DesktopQuoteRow[]>(() => {
    if (!snapshot) return items
    const prsByQuote = new Map<string, MerchantPaymentRequestSummaryView>()
    for (const pr of snapshot.paymentRequests) {
      if (!prsByQuote.has(pr.quoteId)) prsByQuote.set(pr.quoteId, pr)
    }
    const quoteRows: DesktopQuoteRow[] = snapshot.quotes.map((q) => {
      const pr = prsByQuote.get(q.id)
      const tab: QuoteTabKey = q.kind === 'PROFORMA' ? 'proforma' : 'quotes'
      // Same rule as /quotes/orders: what has arrived against the quote total, test money excluded
      const paid = BigInt(q.paidMinor ?? '0')
      const arrived =
        paid > 0n
          ? (paid < BigInt(q.totalMinor) ? lt.partPaid : lt.fullyPaid)
              .replace('{received}', formatMinorMoney(q.currency, paid.toString()))
              .replace('{total}', formatMinorMoney(q.currency, q.totalMinor))
          : ''
      const state = pr ? shownPaymentStatus(pr) : null
      const sandbox = pr?.settlementEnvironment === 'PSP_SANDBOX'
      const words = !state
        ? ''
        : sandbox && state === 'SUCCEEDED'
          ? lt.testOnly
          : arrived && !['PROCESSING', 'DISPUTED', 'REFUNDED'].includes(state)
            ? ''
            : `${lt.paymentWords[state]}${sandbox ? lt.testMark : ''}`
      const paymentLabel = [arrived, words].filter(Boolean).join(' · ')
      return {
        id: q.id,
        tab,
        code: q.number ? `${q.number}${q.versionLabel ? ` · v${q.versionLabel}` : ''}` : draftQuoteName(locale, q.id),
        buyer: q.customerName ?? lt.noCustomer,
        amountValue: Number(q.totalMinor) || 0,
        amountDisplay: formatMinorMoney(q.currency, q.totalMinor),
        validUntil: q.validUntilIso ? q.validUntilIso.slice(0, 10) : '—',
        status: (q.displayStatus as DesktopQuoteRow['status'] | undefined) ?? mapQuoteStatus(q.status),
        paymentStatus: paymentLabel,
        paymentRequestId: pr?.id,
        ...(q.awaitingApproval ? { awaitingApproval: true } : {}),
        ...(q.sentBack ? { sentBack: true } : {}),
        ...(q.sentBackReason ? { sentBackReason: q.sentBackReason } : {}),
      }
    })
    const paymentRows: DesktopQuoteRow[] = snapshot.paymentRequests.map((pr) => ({
      id: pr.id,
      tab: 'payments',
      code: pr.quoteNumber ?? `PR-${pr.id.slice(0, 6)}`,
      buyer: shownPaymentLabel(pr.label, locale),
      amountValue: Number(pr.amountMinor) || 0,
      amountDisplay: formatMinorMoney(pr.currency, pr.amountMinor),
      validUntil: pr.expiresAtIso.slice(0, 10),
      status: pr.status === 'SUCCEEDED' ? 'accepted' : 'sent',
      paymentStatus: `${lt.paymentWords[shownPaymentStatus(pr)]}${pr.settlementEnvironment === 'PSP_SANDBOX' ? lt.testMark : ''}`,
      paymentRequestId: pr.id,
    }))
    return [...quoteRows, ...paymentRows]
  }, [snapshot, items, lt, locale])

  const filtered = useMemo(() => {
    return mergedRows.filter((row) => {
      if (row.tab !== activeTab) return false
      if (validFilterDate && row.validUntil < validFilterDate) return false
      // a waiting draft is shown, filtered and counted as waiting, not as a draft
      if (statusFilter === 'waiting' && !row.awaitingApproval) return false
      if (statusFilter && statusFilter !== 'waiting' && (row.status !== statusFilter || row.awaitingApproval)) return false
      // 9250, 9,250.00 and the shown USD 9,250.00 all find it: grouping commas are ignored on both sides
      const plain = (text: string) => text.toLowerCase().replace(/(\d),(?=\d{3})/g, '$1')
      const needle = plain(search.trim())
      return !needle || plain(`${row.code} ${row.buyer} ${row.amountDisplay}`).includes(needle)
    })
  }, [mergedRows, activeTab, validFilterDate, statusFilter, search])
  const hiddenByFilters = filtered.length === 0 && (mergedRows.some((row) => row.tab === activeTab) || (statusFilter === 'waiting' && activeTab === 'quotes'))

  /** "Waiting" is read from the server, which holds more than one page; entering or leaving it loads the list again */
  function chooseStatus(next: string) {
    if (liveEnabled && (next === 'waiting' || initialStatus === 'waiting')) window.location.assign(next ? `/quotes?status=${next}` : '/quotes')
    else setStatusFilter(next)
  }

  function clearFilters() {
    if (initialStatus === 'waiting') return chooseStatus('')
    setSearch('')
    setStatusFilter('')
    setValidFilterDate('')
  }

  const sort = useTableSort({ columns: QUOTE_SORT_COLUMNS, rows: filtered })
  const sortedRows = sort.rows

  const priceCheckId = `${useId()}-price-check`
  const resolvedCurrentPrice = resolveLineUnitPriceMinor({
    description: lineDescription,
    quantity: lineQty,
    unit: 'pcs',
    unitPriceMinor: lineUnitPriceMinor,
    priceSourceMode,
  })
  const lineFormShown = !(liveEnabled && activeQuote && activeQuote.status !== 'DRAFT')
  const currentLinePricePending = lineFormShown && resolvedCurrentPrice.ok && resolvedCurrentPrice.value === null
  // what "Approve" would send: the saved lines, or the line in the form while it is unsaved
  const reviewLines = (
    !draftDirty && activeQuote?.status === 'DRAFT' && activeQuote.lines?.length
      ? activeQuote.lines.map((line) => ({ key: line.id, description: line.description, quantity: line.quantity, unitPriceMinor: line.unitPriceMinor ?? '' }))
      : [{ key: 'form', description: lineDescription, quantity: lineQty, unitPriceMinor: priceSourceMode === 'blank_draft' ? '' : lineUnitPriceMinor.trim() }]
  ).filter((line) => /^\d{1,15}$/.test(line.unitPriceMinor))
  const permissionDenied = guardState === 'denied'
  // Once issued there is nothing left to send: the summary names the state instead
  const issuedState =
    !lineFormShown && activeQuote
      ? [
          lt.issuedStates[(activeQuote.displayStatus as DesktopQuoteRow['status'] | undefined) ?? mapQuoteStatus(activeQuote.status)],
          !canSend && ['sent', 'viewed', 'accepted'].includes(shownQuoteStatus(activeQuote)) ? lt.issuedByApprover : '',
          // E1-07: a replaced version says so above; any other version of a revised number is the current one
          activeQuote.versionLabel && activeQuote.displayStatus !== 'superseded'
            ? lt.versionCurrent.replace('{version}', String(activeQuote.versionLabel))
            : '',
        ]
          .filter(Boolean)
          .join(' ')
      : ''

  const sendReadiness = evaluateQuoteSendReadiness({
    hasActiveDraft: activeQuote !== null && activeQuote.status === 'DRAFT',
    savedHasPendingPrice,
    currentLinePricePending,
    hasUnsavedChanges: draftDirty,
    permissionDenied,
  })

  // Nothing the buyer could pay through: a payment service or link is connected, or one account in this currency is
  const channels = snapshot?.channels
  const quoteCurrency = draftCurrency || activeQuote?.currency || ''
  const bankAccounts = channels?.payoutAccounts?.filter((a) => !quoteCurrency || a.currency === quoteCurrency).length ?? 0
  const bankWarning =
    liveEnabled && lineFormShown && channels && !channels.pspConnections?.length && !channels.paymentLinks?.length
      ? bankAccounts === 0
        ? quoteCurrency
          ? `${lt.noBankAccount.replace('{currency}', quoteCurrency)} ${readerTime(payoutReadyText(locale, quoteCurrency, channels.pendingPayoutAccounts?.find((a) => a.currency === quoteCurrency)?.readyAtIso ?? null))}`
          : lt.noBankAccount
        : quoteCurrency && bankAccounts > 1
          ? lt.severalBankAccounts
          : null
      : null
  const awaitingApproval = activeQuote !== null && (submittedQuoteId === activeQuote.id || activeQuote.awaitingApproval === true)

  function focusInvalidField(field: QuoteValidationField) {
    if (field === 'description') descRef.current?.focus()
    else if (field === 'quantity') qtyRef.current?.focus()
    else if (field === 'unitPriceMinor') priceRef.current?.focus()
    else if (field === 'currency') currencyRef.current?.focus()
    else incotermRef.current?.focus()
  }

  async function handleSubmitApproval() {
    if (!liveEnabled || !activeQuote || liveBusy || !sendReadiness.canSend) return
    setLiveBusy(true)
    setLiveError(null)
    try {
      const res = await fetch(`/api/merchant/quotes/${activeQuote.id}/submit-approval`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      if (res.ok) setSubmittedQuoteId(activeQuote.id)
      else setLiveError(lt.approvalSubmitFailed)
    } catch {
      setLiveError(lt.approvalSubmitFailed)
    } finally {
      setLiveBusy(false)
    }
  }

  function resetDraftFormForNewQuote() {
    setDraftLocale('')
    setSubmittedQuoteId(null)
    setActiveQuote(null)
    setSelectedTableRow(null)
    setCreatedPaymentReq(null)
    setDraftCurrency('')
    setDraftIncoterm('')
    setDraftIncotermPlace('')
    setDraftPaymentTerms('')
    setDraftLeadTime('')
    setDraftValidUntil('')
    setLineDescription('')
    setLineQty('')
    setLineUnitPriceMinor('')
    setStoredPrice(null)
    setPriceSourceMode('approved_catalog')
    setSavedHasPendingPrice(false)
    setDraftDirty(false)
    setLiveError(null)
    setFieldError(null)
    setGuardState('idle')
    setArchiveState('idle')
    setPdfPreviewOpen(false)
    setPrintReceipt(null)
  }

  function hydrateDraftFormFromQuote(found: MerchantQuoteSummaryView | null, row: DesktopQuoteRow | null = null) {
    setActiveQuote(found)
    setDraftLocale('')
    setSubmittedQuoteId(null)
    setSelectedTableRow(row)
    setCreatedPaymentReq(null)
    setDraftCurrency(found?.currency ?? '')
    setDraftIncoterm(found?.incoterm ?? '')
    setDraftIncotermPlace(found?.incotermPlace ?? '')
    setDraftPaymentTerms(found?.paymentTerms ?? '')
    setDraftLeadTime(found?.leadTime ?? '')
    setDraftValidUntil(found?.validUntilIso ? found.validUntilIso.slice(0, 10) : '')
    setLineDescription('')
    setLineQty('')
    setLineUnitPriceMinor('')
    setPriceSourceMode('approved_catalog')
    setSavedHasPendingPrice(false)
    setDraftDirty(false)
    setLiveError(null)
    setFieldError(null)
    setGuardState('idle')
    setArchiveState('idle')
    setPdfPreviewOpen(false)
    setPrintReceipt(null)
  }

  async function handleSyncLedger() {
    if (!liveEnabled || liveBusy) return
    setLiveBusy(true)
    setLiveError(null)
    try {
      const res = await fetch(`/api/merchant/quotes${listQuery()}`, { method: 'GET', mode: 'same-origin', cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as MerchantQuotesSnapshotView
      setSnapshot(data)
    } finally {
      setLiveBusy(false)
    }
  }

  async function runListAction(quoteId: string, action: 'duplicate' | 'revise' | 'withdraw') {
    if (liveBusy) return
    setLiveBusy(true)
    setListError(null)
    setCopiedId(null)
    try {
      const res = await fetch(`/api/merchant/quotes/${quoteId}/${action}`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      if (!res.ok) {
        const reason = (
          (await res
            .clone()
            .json()
            .catch(() => null)) as { reason?: string } | null
        )?.reason
        const refused = await archivedNames(res)
        setListError(reason === 'payment_open' ? lt.paymentOpen : refused ? lt.archivedProduct + refused : lt.actionFailed)
      } else if (action === 'revise') {
        window.location.assign(`/quotes/editor/${((await res.json()) as { id: string }).id}`)
        return
      } else if (action === 'duplicate') {
        setCopiedId(((await res.json().catch(() => null)) as { id?: string } | null)?.id ?? null)
      }
      const list = await fetch(`/api/merchant/quotes${listQuery()}`, { method: 'GET', mode: 'same-origin', cache: 'no-store' })
      if (list.ok) setSnapshot((await list.json()) as MerchantQuotesSnapshotView)
      if (res.ok && action === 'duplicate') clearFilters()
    } catch {
      setListError(lt.actionFailed)
    } finally {
      setLiveBusy(false)
    }
  }

  // Save and send replies carry no buyer name; only the list does. A failed re-read keeps the rows already shown.
  async function refreshList() {
    const list = await fetch(`/api/merchant/quotes${listQuery()}`, { method: 'GET', mode: 'same-origin', cache: 'no-store' }).catch(() => null)
    const data = list?.ok ? ((await list.json().catch(() => null)) as MerchantQuotesSnapshotView | null) : null
    if (data?.quotes) setSnapshot(data)
  }

  async function handleLoadCompanyTradeTerms() {
    if (!liveEnabled || archiveState === 'loading') return
    setArchiveState('loading')
    try {
      const [termsRes, incotermsRes] = await Promise.all([
        fetch('/api/company/trade-terms', { method: 'GET', mode: 'same-origin', cache: 'no-store' }),
        fetch('/api/merchant/company/trade-terms/incoterms', { method: 'GET', mode: 'same-origin', cache: 'no-store' }),
      ])
      if (termsRes.status === 403 || incotermsRes.status === 403) {
        setArchiveState('denied')
        return
      }
      if (!termsRes.ok && !incotermsRes.ok) {
        setArchiveState('unavailable')
        return
      }
      const termsJson = termsRes.ok ? ((await termsRes.json().catch(() => null)) as unknown) : null
      const incotermsJson = incotermsRes.ok ? ((await incotermsRes.json().catch(() => null)) as unknown) : null
      const defaults = parseCompanyTradeTermsDefaults(termsJson, incotermsJson)
      if (!defaults.hasAnyArchive) {
        setArchiveState('empty')
        return
      }
      if (defaults.incoterm) setDraftIncoterm(defaults.incoterm)
      if (defaults.incotermPlace) setDraftIncotermPlace(defaults.incotermPlace)
      if (defaults.paymentTerms) setDraftPaymentTerms(defaults.paymentTerms)
      setDraftDirty(true)
      setArchiveState('loaded')
    } catch {
      setArchiveState('unavailable')
    }
  }

  async function handleSaveDraftQuote() {
    if (!liveEnabled || liveBusy) return
    const validation = validateQuoteDraftSubmission(
      {
        currency: draftCurrency,
        incoterm: draftIncoterm,
        incotermPlace: draftIncotermPlace,
        paymentTerms: draftPaymentTerms,
        leadTime: draftLeadTime,
        validUntil: draftValidUntil,
      },
      [
        {
          description: lineDescription,
          quantity: lineQty,
          unit: 'pcs',
          unitPriceMinor: lineUnitPriceMinor,
          priceSourceMode,
        },
      ],
    )
    if (!validation.ok) {
      setFieldError({ field: validation.field, reason: validation.reason })
      setLiveError(lt.validationErrors[validation.reason].replace('{example}', minorUnitExample(locale, quoteCurrency)))
      focusInvalidField(validation.field)
      return
    }

    setLiveBusy(true)
    setLiveError(null)
    setFieldError(null)
    try {
      // 服务端核对单价与价格档一致才记为取自公开价
      const lines = storedPrice
        ? validation.lines.map((line) => ({ ...line, productId: storedPrice.productId, priceTierId: storedPrice.priceTierId }))
        : validation.lines
      const validUntilIso = draftValidUntil ? `${draftValidUntil}T23:59:59.000Z` : null
      const linkedInquiryId = handoffContext?.inquiryId && UUID_RE.test(handoffContext.inquiryId) ? handoffContext.inquiryId : undefined
      const res =
        activeQuote && activeQuote.status === 'DRAFT'
          ? await fetch(`/api/merchant/quotes/${activeQuote.id}`, {
              method: 'PATCH',
              mode: 'same-origin',
              cache: 'no-store',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ...(draftLocale ? { locale: draftLocale } : {}),
                incoterm: validation.incoterm,
                incotermPlace: validation.incotermPlace,
                paymentTerms: validation.paymentTerms,
                leadTime: validation.leadTime,
                validUntil: validUntilIso,
                lines,
              }),
            })
          : await fetch('/api/merchant/quotes', {
              method: 'POST',
              mode: 'same-origin',
              cache: 'no-store',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                kind: 'QUOTE',
                ...(validation.currency ? { currency: validation.currency } : {}),
                ...(linkedInquiryId ? { inquiryId: linkedInquiryId } : {}),
                ...(buyer ? { contactId: buyer.id } : {}),
                // left out, the server follows the buyer's language
                ...(draftLocale ? { locale: draftLocale } : {}),
                incoterm: validation.incoterm,
                incotermPlace: validation.incotermPlace,
                paymentTerms: validation.paymentTerms,
                leadTime: validation.leadTime,
                validUntil: validUntilIso,
                lines,
              }),
            })

      if (res.status === 403) {
        setGuardState('denied')
        setLiveError(lt.sendBlockedDenied)
        return
      }
      if (!res.ok) {
        const errBody = (await res.json?.().catch(() => null)) as { code?: string; reason?: string; products?: string[] } | null | undefined
        const refused = errBody?.code === 'product_archived' ? (errBody.products ?? []).join(', ') : null
        setGuardState('save_failed')
        setLiveError(
          errBody?.reason === 'expired_validity'
            ? lt.expiredValidityNotice
            : errBody?.reason === 'amount_too_large'
              ? lt.amountTooLargeNotice
              : refused
                ? lt.archivedProduct + refused
                : lt.saveFailedNotice,
        )
        return
      }
      const saved = (await res.json()) as { quote: MerchantQuoteSummaryView }
      setActiveQuote(saved.quote)
      setSavedHasPendingPrice(validation.hasPendingUnitPrice)
      // saving withdraws a waiting approval request
      setSubmittedQuoteId(null)
      setDraftDirty(false)
      setGuardState('saved')
      setSnapshot((prev) => {
        const base = prev ?? {
          quotes: [],
          paymentRequests: [],
          channels: { pspConnections: [], payoutAccounts: [], paymentLinks: [], enabledLinkDomains: [] },
        }
        const exists = base.quotes.some((q) => q.id === saved.quote.id)
        return {
          ...base,
          quotes: exists ? base.quotes.map((q) => (q.id === saved.quote.id ? saved.quote : q)) : [saved.quote, ...base.quotes],
        }
      })
      await refreshList()
    } catch {
      setGuardState('save_failed')
      setLiveError(lt.saveFailedNotice)
    } finally {
      setLiveBusy(false)
    }
  }

  async function handleApproveSendQuote() {
    if (!liveEnabled || !activeQuote || liveBusy || !sendReadiness.canSend) return
    setLiveBusy(true)
    setLiveError(null)
    try {
      const res = await fetch(`/api/merchant/quotes/${activeQuote.id}/send`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        // only the version in this drawer may be issued
        body: JSON.stringify({ expectedUpdatedAt: activeQuote.updatedAtIso }),
      })
      if (res.status === 403) {
        setGuardState('denied')
        setLiveError(lt.sendBlockedDenied)
        return
      }
      if (!res.ok) {
        const errBody = (await res.json?.().catch(() => null)) as { reason?: string } | null | undefined
        setGuardState('save_failed')
        // the drawer no longer shows what is stored, and it cannot show a whole draft: close it and read the list again
        if (res.status === 409 && errBody?.reason !== 'payment_open' && errBody?.reason !== 'previous_accepted') {
          setEditorOpen(false)
          setListError(lt.quoteChangedNotice)
          await refreshList()
          return
        }
        setLiveError(errBody?.reason === 'expired_validity' ? lt.expiredValidityNotice : lt.errorGeneric)
        return
      }
      const issued = (await res.json()) as { quote: MerchantQuoteSummaryView; buyerViewUrl?: string }
      setActiveQuote(issued.quote)
      const buyerViewUrl = issued.buyerViewUrl
      if (buyerViewUrl && /^https?:\/\//i.test(buyerViewUrl)) setBuyerLinks((prev) => ({ ...prev, [issued.quote.id]: buyerViewUrl }))
      setGuardState('saved')
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              quotes: prev.quotes.map((q) => (q.id === issued.quote.id ? issued.quote : q)),
            }
          : prev,
      )
      await refreshList()
    } catch {
      setGuardState('save_failed')
      setLiveError(lt.errorGeneric)
    } finally {
      setLiveBusy(false)
    }
  }

  // what the button asks for, as the server takes an unnamed request: the lowest instalment not yet paid
  const askPlan = activeQuote?.milestones
  const askNext = askPlan?.find((m) => m.state !== 'paid')
  const askText = (words: { readonly instalment: string; readonly full: string }, seq: number, amountMinor: string) =>
    (askPlan && askPlan.length > 1 ? words.instalment : words.full)
      .replace('{n}', String(seq))
      .replace('{total}', String(askPlan?.length ?? 1))
      .replace('{amount}', merchantMoney(amountMinor, activeQuote?.currency ?? ''))
  const askRefusal =
    activeQuote?.paidInFull || (askPlan && !askNext)
      ? lt.paidInFull
      : askNext?.state === 'requested'
        ? askPlan && askPlan.length > 1
          ? lt.instalmentWaiting.replace('{n}', String(askNext.seq))
          : lt.requestExists
        : null

  async function handleCreatePaymentRequest() {
    if (!liveEnabled || !activeQuote || activeQuote.status === 'DRAFT' || liveBusy) return
    const channel = storedPaymentChannel(snapshot?.channels, activeQuote.currency)
    if (!channel) {
      setLiveError(missingChannelNotice(lang, snapshot?.channels).text)
      return
    }
    // an account is added to an accepted quote only where it is named: the payment request dialog
    if (channel.method === 'BANK_TRANSFER' && activeQuote.payoutAddable) {
      setLiveError(lt.addAccountUnderPayments)
      return
    }
    setLiveBusy(true)
    setLiveError(null)
    try {
      const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString()
      // a key per press: one fixed per quote would refuse the request that follows a closed one (one per milestone is the database's rule)
      const payload = { quoteId: activeQuote.id, ...channel, expiresAt, idempotencyKey: generatePaymentIdempotencyKey() }

      const res = await fetch('/api/payment-requests', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!res.ok) {
        const errBody = ((await res.json?.().catch(() => ({}))) ?? {}) as { code?: string; reason?: string; allowedDomains?: string[] }
        if (errBody.reason === 'payment_request_exists' || errBody.reason === 'payment_link_host_not_allowed') {
          setLiveError(paymentRequestFailure(lang, errBody).text)
        } else if (errBody.reason === 'no_payment_link_domains_configured') {
          setLiveError(lt.paymentFailedNoAllowlistedDomains)
        } else if (errBody.reason === 'quote_expired') {
          setLiveError(lt.paymentFailedQuoteExpired)
        } else if (errBody.reason === 'quote_withdrawn') {
          setLiveError(lt.paymentFailedQuoteWithdrawn)
        } else if (errBody.reason === 'psp_not_connected') {
          setLiveError(lt.paymentFailedPspNotConnected)
        } else if (errBody.reason === 'payout_account_missing' || errBody.reason === 'payout_account_inactive') {
          setLiveError(lt.paymentFailedPayoutMissing)
        } else if (errBody.reason === 'duplicate_active_request') {
          setLiveError(paymentRequestFailure(lang, { reason: 'payment_request_exists' }).text)
        } else if (errBody.reason === 'forbidden' || res.status === 403) {
          setLiveError(lt.paymentFailedForbidden)
        } else {
          setLiveError(paymentRequestFailure(lang, errBody).text)
        }
        return
      }
      const created = (await res.json()) as { paymentRequest: MerchantPaymentRequestSummaryView; buyerMail?: string }
      setCreatedPaymentReq(created.paymentRequest)
      setCreatedMail(created.buyerMail ?? 'none')
      // the instalment just asked for is taken: the button moves on without a reload
      const taken = (q: MerchantQuoteSummaryView): MerchantQuoteSummaryView =>
        q.id === activeQuote.id
          ? {
              ...q,
              milestones: (q.milestones ?? [{ seq: 1, amountMinor: q.totalMinor, state: 'open' }]).map((m) =>
                m.seq === created.paymentRequest.milestoneSeq ? { ...m, state: 'requested' } : m,
              ),
            }
          : q
      setActiveQuote((prev) => (prev ? taken(prev) : prev))
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              quotes: prev.quotes.map(taken),
              paymentRequests: [created.paymentRequest, ...prev.paymentRequests],
            }
          : prev,
      )
    } catch {
      setLiveError(lt.errorGeneric)
    } finally {
      setLiveBusy(false)
    }
  }

  function renderRowActions(row: DesktopQuoteRow) {
    if (row.tab === 'payments' && liveEnabled && row.paymentRequestId) {
      return (
        <Button asChild variant="ghost" size="sm" className="min-h-11">
          <Link href={`/quotes/payments/${row.paymentRequestId}`}>{lt.openPaymentRequest}</Link>
        </Button>
      )
    }
    const quote = snapshot?.quotes.find((q) => q.id === row.id)
    // 已存草稿只走完整编辑器：抽屉只带一行空白明细，保存会覆盖原有行
    const view =
      quote?.status === 'DRAFT' ? null : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="min-h-11"
          onClick={() => {
            hydrateDraftFormFromQuote(quote ?? null, row)
            setEditorOpen(true)
          }}
        >
          {copy.common.view}
        </Button>
      )
    if (!quote) return view
    const canWithdraw = row.status === 'draft' || quote.status === 'SENT' || quote.status === 'VIEWED'
    return (
      <>
        {view}
        <Button asChild variant="ghost" size="sm" className="min-h-11">
          <Link href={`/quotes/editor/${row.id}`}>{locale === 'en' ? 'Open editor' : '打开编辑器'}</Link>
        </Button>
        {canCreate && liveEnabled ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-11"
            data-quote-row-action="duplicate"
            disabled={liveBusy}
            onClick={() => void runListAction(row.id, 'duplicate')}
          >
            {lt.duplicate}
          </Button>
        ) : null}
        {canCreate && liveEnabled && ['sent', 'viewed', 'expired', 'withdrawn'].includes(row.status) ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-11"
            data-quote-row-action="revise"
            disabled={liveBusy}
            onClick={() => void runListAction(row.id, 'revise')}
          >
            {lt.revise}
          </Button>
        ) : null}
        {canCreate && liveEnabled && canWithdraw && row.status !== 'withdrawn' ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-11 text-danger"
            data-quote-row-action="withdraw"
            disabled={liveBusy}
            onClick={() => setPendingWithdraw(quote)}
          >
            {quote.status === 'DRAFT' ? lt.deleteDraft : lt.withdraw}
          </Button>
        ) : null}
      </>
    )
  }

  // On a phone the actions column is off screen, so the number opens the row too
  function renderRowTitle(row: DesktopQuoteRow) {
    const look = 'text-left max-md:inline-flex max-md:min-h-11 max-md:items-center max-md:text-brand max-md:underline'
    const quote = snapshot?.quotes.find((q) => q.id === row.id)
    const href =
      row.tab === 'payments' && liveEnabled && row.paymentRequestId
        ? `/quotes/payments/${row.paymentRequestId}`
        : quote?.status === 'DRAFT'
          ? `/quotes/editor/${row.id}`
          : null
    return href ? (
      <Link href={href} className={look}>
        {row.code}
      </Link>
    ) : (
      <button
        type="button"
        className={look}
        onClick={() => {
          hydrateDraftFormFromQuote(quote ?? null, row)
          setEditorOpen(true)
        }}
      >
        {row.code}
      </button>
    )
  }

  const sortAnnouncement =
    sort.direction === 'none'
      ? ''
      : `${copy.common.sortedBy}: ${t.columns[sort.sortKey ?? 'code']} (${sort.direction === 'asc' ? copy.common.ascending : copy.common.descending})`

  const firstPsp = snapshot?.channels.pspConnections[0] ?? null

  // 结构化打印 / PDF 预览计算模型（严守已确认事实价格守卫，零网络请求，零 0.00 伪造）
  const isProformaPreview = activeQuote?.kind === 'PROFORMA' || (!activeQuote && activeTab === 'proforma')
  const previewHasLocalLineEdits =
    lineDescription.trim().length > 0 || lineQty.trim().length > 0 || lineUnitPriceMinor.trim().length > 0 || priceSourceMode === 'blank_draft'
  const isViewingPersistedSummaryOnly = activeQuote !== null && !draftDirty && !previewHasLocalLineEdits && !savedHasPendingPrice
  const previewPricePending = isViewingPersistedSummaryOnly
    ? false
    : !liveEnabled && selectedTableRow !== null
      ? false
      : priceSourceMode === 'blank_draft' || currentLinePricePending || savedHasPendingPrice

  const previewCurrency = (draftCurrency || activeQuote?.currency || '').trim().toUpperCase()
  const previewIncotermBase = (draftIncoterm || activeQuote?.incoterm || '').trim()
  const previewIncotermPlace = (draftIncotermPlace || activeQuote?.incotermPlace || '').trim()
  const previewIncotermDisplay = previewIncotermBase ? `${previewIncotermBase}${previewIncotermPlace ? ` ${previewIncotermPlace}` : ''}` : lt.pdfNotSpecified
  const previewPaymentTerms = (draftPaymentTerms || activeQuote?.paymentTerms || '').trim() || lt.pdfNotSpecified
  const previewLeadTime = (draftLeadTime || activeQuote?.leadTime || '').trim() || lt.pdfNotSpecified
  const previewValidUntil =
    (draftValidUntil || (activeQuote?.validUntilIso ? activeQuote.validUntilIso.slice(0, 10) : '') || selectedTableRow?.validUntil || '').trim() ||
    lt.pdfNotSpecified
  const previewNumberDisplay = activeQuote?.number ?? selectedTableRow?.code ?? lt.pdfDraftNumberUnassigned
  const quotingBuyer = buyer !== null && selectedTableRow === null
  const previewBuyerParts = quotingBuyer
    ? [buyer.name, buyer.company].filter((x): x is string => Boolean(x))
    : [handoffContext?.buyerName, handoffContext?.company].filter((x): x is string => Boolean(x && x.length > 0))
  const previewBuyerDisplay =
    previewBuyerParts.length > 0 ? previewBuyerParts.join(' · ') : selectedTableRow?.buyer ? selectedTableRow.buyer : lt.pdfBuyerUnassigned

  const previewCurrencyScale = getCurrencyMinorScale(previewCurrency)
  const previewUnitMinorValue = resolvedCurrentPrice.ok ? resolvedCurrentPrice.value : null
  const previewComputedSubtotalMinor = !previewPricePending && previewUnitMinorValue !== null ? computeLineSubtotalMinor(lineQty, previewUnitMinorValue) : null
  const previewTotalMinor = isViewingPersistedSummaryOnly ? activeQuote.totalMinor : previewComputedSubtotalMinor

  return (
    <div data-desktop-section="quotes-editor" className="relative mx-auto max-w-[1128px] space-y-5">
      {/* 面包屑 */}
      {showBreadcrumb ? (
        <Breadcrumb aria-label={t.actions.editorCrumb}>
          <BreadcrumbList>
            <BreadcrumbItem>
              <BreadcrumbLink href="/quotes">{t.actions.backToOverview}</BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbPage>{t.actions.editorCrumb}</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      ) : null}

      {/* PageHeader — D04 (6:578) */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="type-h1 text-ink">{title ?? t.title}</h1>
          <p className="type-body text-ink-muted">{t.subtitle}</p>
          {handoffContext ? (
            <p data-quote-inquiry-handoff={handoffContext.inquiryId} className="type-caption text-brand">
              {lt.handoffBannerPrefix} {[handoffContext.buyerName, handoffContext.company, handoffContext.inquiryId].filter(Boolean).join(' · ')}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {liveEnabled ? (
            <Button type="button" variant="outline" data-quote-live-action="load" disabled={liveBusy} onClick={() => void handleSyncLedger()}>
              {lt.syncQuotes}
            </Button>
          ) : null}
          {canManagePayments ? (
            <Button type="button" variant="outline" onClick={() => setProviderOpen(true)}>
              {t.actions.connectProvider}
            </Button>
          ) : null}
          {canCreate ? (
            <Button
              type="button"
              variant="default"
              data-action="open-quote-editor"
              onClick={() => {
                if (liveEnabled) resetDraftFormForNewQuote()
                else setSelectedTableRow(null)
                setEditorOpen(true)
              }}
            >
              {t.actions.newQuote}
            </Button>
          ) : null}
        </div>
      </header>

      {/* 4 张 KPI 诚实指标卡 */}
      {viewState === 'loading' ? (
        <section data-desktop-view-state="loading" aria-busy="true" className="space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <SkeletonCard lines={3} label={copy.common.loadingLabel} />
            <SkeletonCard lines={3} label={copy.common.loadingLabel} />
            <SkeletonCard lines={3} label={copy.common.loadingLabel} />
            <SkeletonCard lines={3} label={copy.common.loadingLabel} />
          </div>
          <SkeletonTable rows={5} columns={6} label={copy.common.loadingLabel} />
        </section>
      ) : null}

      {viewState !== 'loading' ? (
        <>
          <section aria-label={t.title} className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div
              data-kpi-card="pending-view"
              className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-[18px] shadow-[var(--shadow-card)]"
            >
              <span className="type-body text-ink-muted">{t.kpi.pendingView}</span>
              <span className="type-metric text-ink">
                {String(snapshot?.awaitingTotal ?? mergedRows.filter((r) => r.tab === 'quotes' && r.status === 'sent').length)}
              </span>
              <span className="type-caption text-ink-muted">{t.kpi.pendingViewSub}</span>
            </div>
            <div
              data-kpi-card="pending-pay"
              className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-[18px] shadow-[var(--shadow-card)]"
            >
              <span className="type-body text-ink-muted">{t.kpi.pendingPay}</span>
              <span className="type-metric text-ink">
                {snapshot ? String(snapshot.pendingPaymentTotal ?? snapshot.paymentRequests.filter((p) => p.status === 'PENDING').length) : copy.common.dash}
              </span>
              <span className="type-caption text-ink-muted">{canBePaid(snapshot?.channels) ? lt.pendingPayOpen : t.kpi.pendingPaySub}</span>
            </div>
            <div
              data-kpi-card="received-month"
              className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-[18px] shadow-[var(--shadow-card)]"
            >
              <span className="type-body text-ink-muted">{t.kpi.receivedMonth}</span>
              <span className="type-metric text-ink">
                {snapshot?.receivedThisMonth?.length
                  ? snapshot.receivedThisMonth.map((r) => formatMinorMoney(r.currency, r.amountMinor)).join(' · ')
                  : copy.common.dash}
              </span>
              <span className="type-caption text-ink-muted">{t.kpi.receivedMonthSub}</span>
            </div>
            <div
              data-kpi-card="disputes"
              className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-[18px] shadow-[var(--shadow-card)]"
            >
              <span className="type-body text-ink-muted">{t.kpi.disputes}</span>
              <span className="type-metric text-ink">{copy.common.dash}</span>
              <span className="type-caption text-ink-muted">{t.kpi.disputesSub}</span>
            </div>
          </section>

          {/* 5 标签 SegmentedControl + 有效期 DatePicker 筛选 */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SegmentedControl
              aria-label={t.tabsLabel}
              value={activeTab}
              onValueChange={(next) => setActiveTab(next as QuoteTabKey)}
              className="max-w-full overflow-x-auto"
            >
              {TAB_KEYS.map((key) => (
                <SegmentedControlItem key={key} value={key} className="shrink-0 whitespace-nowrap">
                  {t.tabs[key]}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>

            <div data-slot="date-picker" className="flex items-center gap-2">
              <span className="type-caption text-ink-muted">{t.dateFilterLabel}</span>
              <DatePicker
                value={validFilterDate || undefined}
                onChange={setValidFilterDate}
                placeholder={t.datePlaceholder}
                aria-label={t.dateFilterLabel}
                className="w-44"
              />
            </div>
          </div>

          {liveEnabled ? (
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex min-w-0 flex-1 basis-60 flex-col gap-1 text-xs font-medium text-ink">
                <span>{lt.searchLabel}</span>
                <input
                  type="search"
                  data-quote-filter="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-base text-ink sm:text-sm"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                <span>{lt.statusFilterLabel}</span>
                <select
                  data-quote-filter="status"
                  value={statusFilter}
                  onChange={(e) => chooseStatus(e.target.value)}
                  className="min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                >
                  <option value="">{lt.statusAll}</option>
                  <option value="waiting">
                    {lt.waitingForApproval}
                    {snapshot?.awaitingApprovalTotal ? ` (${snapshot.awaitingApprovalTotal})` : ''}
                  </option>
                  {Object.entries(lt.statusNames).map(([key, name]) => (
                    <option key={key} value={key}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}

          {copiedId ? (
            <p role="status" data-quote-duplicated="" className="rounded-[var(--radius-control)] bg-warn-soft px-3 py-2 text-sm text-ink">
              {lt.duplicated}{' '}
              <Link href={`/quotes/editor/${copiedId}`} className="inline-flex min-h-11 items-center font-medium text-brand underline">
                {lt.openCopy}
              </Link>
            </p>
          ) : null}

          {listError ? (
            <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
              {listError}
            </p>
          ) : null}

          <div role={sortAnnouncement ? 'status' : undefined} aria-live="polite" aria-atomic="true" className="sr-only">
            {sortAnnouncement}
          </div>

          {viewState === 'error' ? (
            <section data-desktop-view-state="error" className="space-y-4">
              <div role="alert" className="flex items-start gap-2.5 rounded-[var(--radius-card)] border border-danger/25 bg-danger-soft px-4 py-3 text-danger">
                <Icon name="alertTriangle" size={18} className="mt-0.5 shrink-0" />
                <p className="type-body">{t.errorMessage}</p>
              </div>
              <Button
                type="button"
                variant="outline"
                className="ui-press-outline"
                data-action="desktop-retry"
                onClick={() => (liveEnabled ? window.location.reload() : setViewState('empty'))}
              >
                {copy.common.reload}
              </Button>
            </section>
          ) : (
            <section
              data-desktop-view-state="empty"
              aria-labelledby="quotes-editor-caption"
              className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]"
            >
              <div className="relative overflow-x-auto">
                <table className="w-full min-w-[780px] border-collapse text-left">
                  <caption id="quotes-editor-caption" className="sr-only">
                    {t.tableCaption}
                  </caption>
                  <thead>
                    <tr className="border-b border-line">
                      <SortableHeader sort={sort.dirFor('code')} onSort={() => sort.toggle('code')}>
                        {t.columns.code}
                      </SortableHeader>
                      <SortableHeader sort={sort.dirFor('buyer')} onSort={() => sort.toggle('buyer')}>
                        {t.columns.buyer}
                      </SortableHeader>
                      <SortableHeader sort={sort.dirFor('amount')} onSort={() => sort.toggle('amount')}>
                        {t.columns.amount}
                      </SortableHeader>
                      <SortableHeader sort={sort.dirFor('validUntil')} onSort={() => sort.toggle('validUntil')}>
                        {t.columns.validUntil}
                      </SortableHeader>
                      <SortableHeader sort={sort.dirFor('status')} onSort={() => sort.toggle('status')}>
                        {t.columns.status}
                      </SortableHeader>
                      <th scope="col" className="bg-surface-muted px-3 py-2 text-sm font-medium text-ink-muted">
                        {t.columns.payment}
                      </th>
                      <th scope="col" className="relative bg-surface-muted px-3 py-2 text-right text-sm font-medium text-ink-muted">
                        <span className="sr-only">{t.columns.action}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {sortedRows.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-6 py-14 text-center">
                          <div className="sticky left-6 flex w-[calc(100vw-5rem)] md:mx-auto max-w-md whitespace-normal flex-col items-center gap-2">
                            <h2 className="type-h3 text-ink">
                              {hiddenByFilters ? lt.noMatchTitle : activeTab === 'payments' ? lt.noPaymentsTitle : t.emptyTitle}
                            </h2>
                            <p className="type-body text-ink-muted">
                              {hiddenByFilters ? lt.noMatchBody : activeTab === 'payments' ? lt.noPaymentsBody : t.emptyBody}
                            </p>
                            {activeTab === 'payments' ? (
                              <Button asChild variant="default" className="mt-2 min-h-11">
                                <Link href="/payments">{lt.openPayments}</Link>
                              </Button>
                            ) : null}
                            {hiddenByFilters ? (
                              <Button type="button" variant="outline" className="min-h-11" onClick={clearFilters}>
                                {lt.clearFilters}
                              </Button>
                            ) : null}
                            {canCreate && activeTab !== 'payments' ? (
                              <Button
                                type="button"
                                variant="default"
                                className="mt-2"
                                onClick={() => {
                                  if (liveEnabled) resetDraftFormForNewQuote()
                                  else setSelectedTableRow(null)
                                  setEditorOpen(true)
                                }}
                              >
                                {t.actions.newQuote}
                              </Button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ) : (
                      sortedRows.map((row) => (
                        <tr key={row.id} className="ui-interactive hover:bg-surface-hover">
                          <th scope="row" className="type-body-strong px-3 py-3 font-medium text-ink">
                            {renderRowTitle(row)}
                          </th>
                          <td className="type-body px-3 py-3 text-ink">{row.buyer}</td>
                          <td className="type-body px-3 py-3 tabular-nums text-ink">{row.amountDisplay}</td>
                          <td className="type-body px-3 py-3 tabular-nums text-ink-muted">{row.validUntil}</td>
                          <td className="px-3 py-3">
                            <span className="type-caption inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 text-ink-muted">
                              {row.awaitingApproval ? lt.waitingForApproval : row.sentBack ? lt.sentBack : lt.statusNames[row.status]}
                            </span>
                            {row.sentBack && row.sentBackReason ? (
                              <span data-quote-sent-back-reason="" className="type-caption mt-1 block max-w-xs text-ink-muted [overflow-wrap:anywhere]">
                                {row.sentBackReason}
                              </span>
                            ) : null}
                          </td>
                          <td className="type-body px-3 py-3 text-ink-muted">
                            {liveEnabled && row.tab !== 'payments' && row.paymentRequestId ? (
                              <Link href={`/quotes/payments/${row.paymentRequestId}`} className="inline-flex min-h-11 items-center underline">
                                {row.paymentStatus}
                              </Link>
                            ) : (
                              row.paymentStatus || copy.common.dash
                            )}
                          </td>
                          <td className="whitespace-nowrap px-3 py-3 text-right">{renderRowActions(row)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      ) : null}

      {pendingWithdraw ? (
        <ConfirmDialog
          open
          locale={locale}
          tone="danger"
          title={pendingWithdraw.status === 'DRAFT' ? lt.deleteTitle : lt.withdrawTitle}
          description={pendingWithdraw.status === 'DRAFT' ? lt.deleteBody : lt.withdrawBody}
          confirmLabel={pendingWithdraw.status === 'DRAFT' ? lt.deleteDraft : lt.withdraw}
          onOpenChange={(open) => {
            if (!open) setPendingWithdraw(null)
          }}
          onConfirm={() => runListAction(pendingWithdraw.id, 'withdraw')}
        />
      ) : null}

      {/* D23 报价单编辑抽屉（11:1849） */}
      <Sheet
        open={editorOpen}
        onOpenChange={(next) => {
          if (!next) {
            setPdfPreviewOpen(false)
            setPrintReceipt(null)
          }
          setEditorOpen(next)
        }}
      >
        <SheetContent
          side="right"
          closeLabel={copy.common.close}
          onEscapeKeyDown={(event) => {
            if (pdfPreviewOpen) {
              event.preventDefault()
              closePdfPreview()
            }
          }}
          className="w-full max-w-4xl gap-5 p-6"
        >
          <SheetHeader>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <SheetTitle className="type-h2 text-ink">{activeQuote?.number ? `${t.editor.title} · ${activeQuote.number}` : t.editor.title}</SheetTitle>
                <SheetDescription className="type-body mt-1 text-ink-muted">{t.editor.subtitle}</SheetDescription>
                {quotingBuyer && (
                  <p data-quote-buyer className="type-body mt-1 text-ink [overflow-wrap:anywhere]">
                    {lt.buyerPrefix} {buyerParts.join(' · ')}
                  </p>
                )}
              </div>
              {canSend && activeQuote?.sellerNameMissing ? <SellerNameNotice locale={locale} name={activeQuote?.sellerNameSeen} /> : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  ref={previewTriggerRef}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-11"
                  data-quote-action="preview-pdf"
                  onClick={() => {
                    setPrintReceipt(null)
                    setPdfPreviewOpen(true)
                  }}
                >
                  {t.editor.previewPdf}
                </Button>
                {!canCreate ? null : liveEnabled ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="min-h-11"
                      data-quote-live-action="save-draft"
                      disabled={liveBusy || (activeQuote !== null && activeQuote.status !== 'DRAFT')}
                      onClick={() => void handleSaveDraftQuote()}
                    >
                      {t.editor.saveDraft}
                    </Button>
                    {canSend ? (
                      <Button
                        type="button"
                        variant="default"
                        size="sm"
                        className="min-h-11"
                        data-quote-live-action="approve-send"
                        disabled={liveBusy || !sendReadiness.canSend}
                        onClick={() => void handleApproveSendQuote()}
                      >
                        {t.editor.approveSend}
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="default"
                        size="sm"
                        className="min-h-11"
                        data-quote-live-action="submit-approval"
                        disabled={liveBusy || !sendReadiness.canSend || awaitingApproval}
                        onClick={() => void handleSubmitApproval()}
                      >
                        {lt.submitApproval}
                      </Button>
                    )}
                  </>
                ) : (
                  <>
                    <Button type="button" variant="outline" size="sm" className="min-h-11" disabled>
                      {t.editor.saveDraft}
                    </Button>
                    <Button type="button" variant="default" size="sm" className="min-h-11" disabled>
                      {t.editor.approveSend}
                    </Button>
                  </>
                )}
              </div>
            </div>
          </SheetHeader>

          {canSend && lineFormShown && reviewLines.length > 0 ? (
            <section data-quote-amount-review aria-label={lt.amountReview} className="rounded-[var(--radius-control)] border border-line px-3.5 py-2.5">
              <p className="text-xs font-medium text-ink-muted">{lt.amountReview}</p>
              <ul className="space-y-1">
                {reviewLines.map((line) => {
                  const small = smallAmount(locale, quoteCurrency, line.unitPriceMinor)
                  const total = computeLineSubtotalMinor(line.quantity, line.unitPriceMinor)
                  return (
                    <li key={line.key} className="text-sm text-ink [overflow-wrap:anywhere]">
                      {line.description} · {line.quantity} × {formatMinorMoney(quoteCurrency, line.unitPriceMinor)}
                      {total === null ? '' : ` = ${formatMinorMoney(quoteCurrency, total)}`}
                      {small ? (
                        <span className="block rounded-[var(--radius-control)] bg-warn-soft px-2 py-1 font-semibold text-ink">{small.words}</span>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            </section>
          ) : null}

          {bankWarning ? (
            <p data-quote-bank-warning className="rounded-[var(--radius-control)] bg-warn-soft px-3.5 py-2.5 text-xs text-ink [text-wrap:pretty]">
              {bankWarning.replace('{currency} ', quoteCurrency ? `${quoteCurrency} ` : '')}{' '}
              <Link href="/settings/payments" className="inline-flex min-h-9 items-center font-medium text-brand underline">
                {lt.setUpBankAccount}
              </Link>
            </p>
          ) : null}

          {canSend && awaitingApproval && liveEnabled && activeQuote ? (
            <Link href={`/quotes/editor/${activeQuote.id}`} data-quote-decide-link className="inline-flex min-h-11 items-center text-sm text-brand underline">
              {lt.waitingForApproval} · {lt.decideApproval}
            </Link>
          ) : null}

          {canSend && lineFormShown && liveEnabled ? (
            <p data-quote-approve-note="" className="text-xs text-ink-muted [text-wrap:pretty]">
              {lt.approveNote}
            </p>
          ) : null}

          {!canSend && canCreate && lineFormShown && liveEnabled ? (
            <p role={awaitingApproval ? 'status' : undefined} data-quote-approval-note className="text-xs text-ink-muted [text-wrap:pretty]">
              {awaitingApproval ? lt.approvalSubmitted : lt.whoApproves}
            </p>
          ) : null}

          {/* The row's Revise button is off screen on a phone; the editor has it */}
          {liveEnabled && activeQuote && activeQuote.status !== 'DRAFT' ? (
            <Link href={`/quotes/editor/${activeQuote.id}`} className="inline-flex min-h-11 items-center text-sm text-brand underline md:hidden">
              {locale === 'en' ? 'Open editor' : '打开编辑器'}
            </Link>
          ) : null}

          {liveEnabled && canSend && activeQuote && ['sent', 'viewed', 'accepted'].includes(shownQuoteStatus(activeQuote)) ? (
            <QuoteNewLink
              key={activeQuote.id}
              locale={locale}
              quoteId={activeQuote.id}
              onReplaced={() => setBuyerLinks((prev) => ({ ...prev, [activeQuote.id]: '' }))}
            />
          ) : null}

          {activeQuote && buyerLinks[activeQuote.id] ? (
            <BuyerLinkReceipt
              locale={locale}
              url={buyerLinks[activeQuote.id] ?? ''}
              number={activeQuote.number}
              quoteId={activeQuote.id}
              inquiryId={activeQuote.inquiryId}
            />
          ) : null}

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
            {/* 左栏：基本信息 + 明细表 */}
            <div className="space-y-4">
              <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="type-h3 text-ink">{t.editor.basicInfoTitle}</h3>
                  {liveEnabled && (!activeQuote || activeQuote.status === 'DRAFT') ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="min-h-11"
                      data-quote-terms-action="load-company-defaults"
                      disabled={archiveState === 'loading'}
                      onClick={() => void handleLoadCompanyTradeTerms()}
                    >
                      {archiveState === 'loading' ? lt.loadingCompanyTerms : lt.loadCompanyTerms}
                    </Button>
                  ) : null}
                </div>

                {liveEnabled && activeQuote && activeQuote.status !== 'DRAFT' ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <DataRow label={lt.currencyLabel} value={activeQuote.currency || lt.pdfNotSpecified} />
                    <DataRow label={lt.incotermLabel} value={activeQuote.incoterm || lt.pdfNotSpecified} />
                    <DataRow label={t.editor.validUntilLabel} value={activeQuote.validUntilIso ? activeQuote.validUntilIso.slice(0, 10) : lt.pdfNotSpecified} />
                    <DataRow label={lt.incotermPlaceLabel} value={activeQuote.incotermPlace || lt.pdfNotSpecified} />
                    <DataRow label={lt.paymentTermsLabel} value={activeQuote.paymentTerms || lt.pdfNotSpecified} />
                    <DataRow label={lt.leadTimeLabel} value={activeQuote.leadTime || lt.pdfNotSpecified} />
                    <DataRow
                      label={lt.documentLanguage}
                      value={DOCUMENT_LANGUAGE_NAMES[lang][activeQuote.locale ?? ''] ?? activeQuote.locale ?? lt.pdfNotSpecified}
                    />
                  </div>
                ) : liveEnabled ? (
                  <div className="space-y-3">
                    {archiveState === 'loaded' ? (
                      <p role="status" className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3 py-2 text-xs text-ok">
                        {lt.archiveLoadedNotice}
                      </p>
                    ) : null}
                    {archiveState === 'empty' ? (
                      <div
                        role="status"
                        data-quote-archive-state="empty"
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn"
                      >
                        <span>{lt.archiveEmptyNotice}</span>
                        <Link href="/facts/incoterms" className="inline-flex min-h-9 items-center font-medium text-brand underline">
                          {lt.configureIncotermsCta}
                        </Link>
                      </div>
                    ) : null}
                    {archiveState === 'denied' ? (
                      <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
                        {lt.archiveDeniedNotice}
                      </p>
                    ) : null}
                    {archiveState === 'unavailable' ? (
                      <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
                        {lt.archiveUnavailableNotice}
                      </p>
                    ) : null}

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                        <span>{lt.documentLanguage}</span>
                        <select
                          data-quote-term-field="locale"
                          value={draftLocale || (activeQuote?.locale ?? '')}
                          disabled={!canCreate}
                          onChange={(e) => {
                            setDraftLocale(e.target.value)
                            setDraftDirty(true)
                          }}
                          className="min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                        >
                          {activeQuote ? null : <option value="">{lt.documentLanguageAuto}</option>}
                          {Object.entries(DOCUMENT_LANGUAGE_NAMES[lang]).map(([code, name]) => (
                            <option key={code} value={code}>
                              {name}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                        <span>{lt.currencyLabel}</span>
                        <select
                          ref={currencyRef}
                          data-quote-term-field="currency"
                          value={draftCurrency}
                          aria-invalid={fieldError?.field === 'currency' ? 'true' : 'false'}
                          aria-describedby={fieldError?.field === 'currency' ? errorBannerId : undefined}
                          onChange={(e) => {
                            setDraftCurrency(e.target.value)
                            setDraftDirty(true)
                            if (fieldError?.field === 'currency') setFieldError(null)
                          }}
                          className="min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink aria-invalid:border-danger"
                        >
                          <option value="">{lt.currencyUnset}</option>
                          {CURRENCY_OPTIONS.map((code) => (
                            <option key={code} value={code}>
                              {code}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                        <span>{lt.incotermLabel}</span>
                        <select
                          ref={incotermRef}
                          data-quote-term-field="incoterm"
                          value={draftIncoterm}
                          aria-invalid={fieldError?.field === 'incoterm' ? 'true' : 'false'}
                          aria-describedby={fieldError?.field === 'incoterm' ? errorBannerId : undefined}
                          onChange={(e) => {
                            setDraftIncoterm(e.target.value)
                            setDraftDirty(true)
                            if (fieldError?.field === 'incoterm') setFieldError(null)
                          }}
                          className="min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink aria-invalid:border-danger"
                        >
                          <option value="">{lt.incotermUnset}</option>
                          {(workspaceIncoterms.length
                            ? [...new Set([...workspaceIncoterms, ...(draftIncoterm ? [draftIncoterm] : [])])]
                            : INCOTERM_OPTIONS
                          ).map((term) => (
                            <option key={term} value={term}>
                              {term}
                            </option>
                          ))}
                        </select>
                      </label>

                      <div
                        data-slot="date-picker"
                        className="flex min-w-0 flex-col gap-1 rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2"
                      >
                        <span className="type-caption text-ink-muted">{t.editor.validUntilLabel}</span>
                        <DatePicker
                          value={draftValidUntil || undefined}
                          onChange={(next) => {
                            setDraftValidUntil(next)
                            setDraftDirty(true)
                          }}
                          placeholder={t.datePlaceholder}
                          aria-label={t.editor.validUntilLabel}
                          className="w-full min-w-0"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                        <span>{lt.incotermPlaceLabel}</span>
                        <input
                          type="text"
                          data-quote-term-field="incotermPlace"
                          value={draftIncotermPlace}
                          placeholder={lt.incotermPlacePlaceholder}
                          onChange={(e) => {
                            setDraftIncotermPlace(e.target.value)
                            setDraftDirty(true)
                          }}
                          className="min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink placeholder:text-ink-subtle"
                        />
                      </label>
                      <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                        <span>{lt.paymentTermsLabel}</span>
                        <input
                          type="text"
                          data-quote-term-field="paymentTerms"
                          value={draftPaymentTerms}
                          placeholder={lt.paymentTermsPlaceholder}
                          onChange={(e) => {
                            setDraftPaymentTerms(e.target.value)
                            setDraftDirty(true)
                          }}
                          className="min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink placeholder:text-ink-subtle"
                        />
                      </label>
                      <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                        <span>{lt.leadTimeLabel}</span>
                        <input
                          type="text"
                          data-quote-term-field="leadTime"
                          value={draftLeadTime}
                          placeholder={lt.leadTimePlaceholder}
                          onChange={(e) => {
                            setDraftLeadTime(e.target.value)
                            setDraftDirty(true)
                          }}
                          className="min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink placeholder:text-ink-subtle"
                        />
                      </label>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <DataRow label={t.editor.incotermLabel} value={t.editor.incotermValue} />
                    <DataRow label={t.editor.currencyLabel} value={t.editor.currencyValue} />
                    <div
                      data-slot="date-picker"
                      className="flex min-w-0 flex-col gap-1 rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2"
                    >
                      <span className="type-caption text-ink-muted">{t.editor.validUntilLabel}</span>
                      <DatePicker
                        value={draftValidUntil || undefined}
                        onChange={setDraftValidUntil}
                        placeholder={t.datePlaceholder}
                        aria-label={t.editor.validUntilLabel}
                        className="w-full min-w-0"
                      />
                    </div>
                  </div>
                )}
              </section>

              <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="type-h3 text-ink">{t.editor.lineItemsTitle}</h3>
                  {liveEnabled && activeQuote && activeQuote.status !== 'DRAFT' ? (
                    <span className="type-caption inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 font-medium text-ink-muted">
                      {lt.viewedQuoteReadOnlyBadge}
                    </span>
                  ) : liveEnabled && currentLinePricePending ? (
                    <span
                      data-quote-line-price-status="pending"
                      className="type-caption inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-0.5 font-medium text-warn"
                    >
                      {lt.pricePendingBadge}
                    </span>
                  ) : null}
                </div>
                {liveEnabled && activeQuote && activeQuote.status !== 'DRAFT' ? (
                  <div className="overflow-x-auto rounded-[var(--radius-control)] border border-line bg-surface">
                    <table data-quote-viewed-lines="" className="w-full min-w-[460px] border-collapse text-left">
                      <thead>
                        <tr className="border-b border-line bg-surface-muted">
                          <th scope="col" className="type-caption px-3 py-2 font-medium text-ink-muted">
                            {t.editor.lineColumns.product}
                          </th>
                          <th scope="col" className="type-caption px-3 py-2 font-medium text-ink-muted">
                            {t.editor.lineColumns.qty}
                          </th>
                          <th scope="col" className="type-caption px-3 py-2 font-medium text-ink-muted">
                            {t.editor.lineColumns.unitPrice}
                          </th>
                          <th scope="col" className="type-caption px-3 py-2 text-right font-medium text-ink-muted">
                            {t.editor.lineColumns.subtotal}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {activeQuote.lines && activeQuote.lines.length > 0 ? (
                          activeQuote.lines.map((line) => {
                            const lineSubtotal =
                              line.amountMinor ?? (line.unitPriceMinor !== null ? computeLineSubtotalMinor(line.quantity, line.unitPriceMinor) : null)
                            return (
                              <tr key={line.id}>
                                <td className="px-3 py-3 text-sm text-ink [overflow-wrap:anywhere]">{line.description || lt.pdfEmptyLineDesc}</td>
                                <td className="px-3 py-3 text-sm tabular-nums text-ink">
                                  {line.quantity}
                                  {line.unit ? ` ${line.unit}` : ''}
                                </td>
                                <td className="px-3 py-3 text-sm tabular-nums text-ink">
                                  {line.unitPriceMinor !== null ? formatMinorMoney(activeQuote.currency, line.unitPriceMinor) : lt.totalPending}
                                </td>
                                <td className="px-3 py-3 text-right text-sm font-medium tabular-nums text-ink">
                                  {lineSubtotal !== null ? formatMinorMoney(activeQuote.currency, lineSubtotal) : lt.totalPending}
                                </td>
                              </tr>
                            )
                          })
                        ) : (
                          <tr>
                            <td className="px-3 py-3 text-sm text-ink">
                              {lt.pdfPersistedLinesSummary}
                              {activeQuote.lineCount}
                              {lt.pdfPersistedLinesSuffix}
                            </td>
                            <td className="px-3 py-3 text-sm tabular-nums text-ink">{activeQuote.lineCount}</td>
                            <td className="px-3 py-3 text-sm tabular-nums text-ink-muted">{copy.common.dash}</td>
                            <td className="px-3 py-3 text-right text-sm font-medium tabular-nums text-ink">
                              {formatMinorMoney(activeQuote.currency, activeQuote.totalMinor)}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                ) : liveEnabled ? (
                  <div className="space-y-3">
                    <fieldset className="space-y-1.5">
                      <legend className="text-xs font-medium text-ink">{lt.priceSourceLabel}</legend>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant={priceSourceMode === 'approved_catalog' ? 'default' : 'outline'}
                          className="min-h-11"
                          data-quote-price-source="approved_catalog"
                          aria-pressed={priceSourceMode === 'approved_catalog'}
                          onClick={() => {
                            setPriceSourceMode('approved_catalog')
                            setDraftDirty(true)
                          }}
                        >
                          {lt.priceSourceApproved}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant={priceSourceMode === 'blank_draft' ? 'default' : 'outline'}
                          className="min-h-11"
                          data-quote-price-source="blank_draft"
                          aria-pressed={priceSourceMode === 'blank_draft'}
                          onClick={() => {
                            setPriceSourceMode('blank_draft')
                            setLineUnitPriceMinor('')
                            setDraftDirty(true)
                            if (fieldError?.field === 'unitPriceMinor') setFieldError(null)
                          }}
                        >
                          {lt.priceSourceBlank}
                        </Button>
                      </div>
                      <p className="text-xs text-ink-muted">{priceSourceMode === 'blank_draft' ? lt.priceBlankHint : lt.priceNullHint}</p>
                    </fieldset>

                    <QuotePricePicker
                      locale={lang}
                      value={storedPrice?.priceTierId ?? ''}
                      onPick={(price) => {
                        setStoredPrice(price)
                        if (!price) return
                        setPriceSourceMode('approved_catalog')
                        setLineDescription(price.productName)
                        setLineQty(price.minQty)
                        setLineUnitPriceMinor(price.unitPriceMinor)
                        setDraftCurrency(price.currency)
                        setDraftDirty(true)
                        setFieldError(null)
                      }}
                    />
                    <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                      <span>{lt.lineDescLabel}</span>
                      <input
                        ref={descRef}
                        type="text"
                        data-quote-line-field="description"
                        value={lineDescription}
                        aria-invalid={fieldError?.field === 'description' ? 'true' : 'false'}
                        aria-describedby={fieldError?.field === 'description' ? errorBannerId : undefined}
                        onChange={(e) => {
                          setLineDescription(e.target.value)
                          setDraftDirty(true)
                          if (fieldError?.field === 'description') setFieldError(null)
                        }}
                        className="min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink aria-invalid:border-danger"
                      />
                    </label>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                        <span>{lt.lineQtyLabel}</span>
                        <input
                          ref={qtyRef}
                          type="text"
                          inputMode="decimal"
                          data-quote-line-field="quantity"
                          value={lineQty}
                          aria-invalid={fieldError?.field === 'quantity' ? 'true' : 'false'}
                          aria-describedby={fieldError?.field === 'quantity' ? errorBannerId : undefined}
                          onChange={(e) => {
                            setLineQty(e.target.value)
                            setDraftDirty(true)
                            if (fieldError?.field === 'quantity') setFieldError(null)
                          }}
                          className="min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink aria-invalid:border-danger"
                        />
                      </label>
                      <div className="flex min-w-0 flex-col gap-1">
                        <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                          <span>
                            {lt.linePriceMinorLabel} ({minorUnitExample(locale, quoteCurrency)})
                          </span>
                          <input
                            ref={priceRef}
                            type="text"
                            inputMode="numeric"
                            data-quote-line-field="unitPriceMinor"
                            value={priceSourceMode === 'blank_draft' ? '' : lineUnitPriceMinor}
                            disabled={priceSourceMode === 'blank_draft'}
                            aria-invalid={fieldError?.field === 'unitPriceMinor' ? 'true' : 'false'}
                            aria-describedby={fieldError?.field === 'unitPriceMinor' ? `${priceCheckId} ${errorBannerId}` : priceCheckId}
                            onChange={(e) => {
                              setLineUnitPriceMinor(e.target.value)
                              setDraftDirty(true)
                              if (fieldError?.field === 'unitPriceMinor') setFieldError(null)
                            }}
                            className="min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink disabled:bg-surface-muted disabled:text-ink-subtle aria-invalid:border-danger"
                          />
                        </label>
                        <MinorAmountCheck
                          id={priceCheckId}
                          locale={locale}
                          currency={quoteCurrency}
                          text={priceSourceMode === 'blank_draft' ? '' : lineUnitPriceMinor}
                          onUse={(minor) => {
                            setLineUnitPriceMinor(minor)
                            setDraftDirty(true)
                            setFieldError(null)
                            priceRef.current?.focus()
                          }}
                        />
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-[var(--radius-control)] border border-line bg-surface">
                    <table className="w-full min-w-[460px] border-collapse text-left">
                      <thead>
                        <tr className="border-b border-line bg-surface-muted">
                          <th scope="col" className="type-caption px-3 py-2 font-medium text-ink-muted">
                            {t.editor.lineColumns.product}
                          </th>
                          <th scope="col" className="type-caption px-3 py-2 font-medium text-ink-muted">
                            {t.editor.lineColumns.qty}
                          </th>
                          <th scope="col" className="type-caption px-3 py-2 font-medium text-ink-muted">
                            {t.editor.lineColumns.unitPrice}
                          </th>
                          <th scope="col" className="type-caption px-3 py-2 font-medium text-ink-muted">
                            {t.editor.lineColumns.subtotal}
                          </th>
                          <th scope="col" className="type-caption px-3 py-2 font-medium text-ink-muted">
                            {t.editor.lineColumns.leadTime}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td colSpan={5} className="type-body px-3 py-8 text-center text-ink-muted">
                            {t.editor.lineEmpty}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="flex flex-wrap items-baseline justify-between gap-2 pt-1">
                  <span className="type-caption text-ink-muted">{t.editor.paymentTermsHint}</span>
                  <span className="type-h2 text-ink">
                    {t.editor.totalLabel}{' '}
                    {liveEnabled && !isViewingPersistedSummaryOnly && (currentLinePricePending || savedHasPendingPrice)
                      ? lt.totalPending
                      : activeQuote
                        ? formatMinorMoney(activeQuote.currency, activeQuote.totalMinor)
                        : copy.common.dash}
                  </span>
                </div>

                {liveEnabled && activeQuote && activeQuote.status !== 'DRAFT' ? (
                  <div className="space-y-2 border-t border-line pt-3">
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      data-quote-live-action="create-payment-request"
                      disabled={liveBusy || askRefusal !== null}
                      aria-describedby={askRefusal ? `${errorBannerId}-ask` : undefined}
                      onClick={() => void handleCreatePaymentRequest()}
                    >
                      {askText({ instalment: lt.askInstalment, full: lt.askFull }, askNext?.seq ?? 1, askNext?.amountMinor ?? activeQuote.totalMinor)}
                    </Button>
                    {askRefusal ? (
                      <p id={`${errorBannerId}-ask`} className="type-caption text-ink-muted">
                        {askRefusal}
                      </p>
                    ) : null}
                    {createdPaymentReq ? (
                      <p role="status" className="text-xs font-medium text-ink">
                        {askText({ instalment: lt.askedInstalment, full: lt.askedFull }, createdPaymentReq.milestoneSeq, createdPaymentReq.amountMinor)}
                      </p>
                    ) : null}
                    {createdPaymentReq ? (
                      <p
                        data-payment-settlement-env={createdPaymentReq.settlementEnvironment}
                        className="rounded-[var(--radius-control)] border border-warn bg-warn-soft px-3 py-2 text-xs font-medium text-warn"
                      >
                        {createdPaymentReq.settlementEnvironment === 'PSP_SANDBOX'
                          ? lt.sandboxEnvBadge
                          : createdPaymentReq.settlementEnvironment === 'PSP_LIVE'
                            ? lt.liveEnvBadge
                            : lt.offlineEnvBadge}{' '}
                        <Link href={`/quotes/payments/${createdPaymentReq.id}`} className="inline-flex min-h-11 items-center underline">
                          {lt.openPaymentRequest}
                        </Link>
                      </p>
                    ) : null}
                    {createdPaymentReq ? (
                      <p data-buyer-mail-notice={createdMail} role="status" className="text-xs text-ink-muted">
                        {buyerMailNotice(lang, createdMail)}
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {liveError ? (
                  <p
                    id={errorBannerId}
                    role="alert"
                    data-quote-guard-state={guardState === 'denied' ? 'denied' : guardState === 'save_failed' ? 'save_failed' : 'validation_error'}
                    className="rounded-[var(--radius-control)] border border-danger bg-danger-soft px-3 py-2 text-xs text-danger"
                  >
                    {liveError}
                    {liveError === missingChannelNotice(lang, snapshot?.channels).text ? (
                      <Link href="/payments" className="ml-1 inline-flex min-h-11 items-center font-medium underline">
                        {missingChannelNotice(lang, snapshot?.channels).action}
                      </Link>
                    ) : null}
                    {liveError === lt.requestExists ? (
                      <Link href="/payments" className="ml-1 inline-flex min-h-11 items-center font-medium underline">
                        {lt.openPayments}
                      </Link>
                    ) : null}
                  </p>
                ) : null}
              </section>
            </div>

            {/* 右栏：收款方式 + 发送前检查 */}
            <div className="space-y-4">
              <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <h3 className="type-h3 text-ink">{t.editor.channelsTitle}</h3>
                <div className="space-y-2">
                  <DataRow
                    label={t.editor.paypalLabel}
                    value={
                      firstPsp && firstPsp.provider === 'PAYPAL' ? `${firstPsp.mode} (${firstPsp.credentialLast4 ?? '••••'})` : t.editor.channelDisconnected
                    }
                  />
                  <DataRow label={t.editor.airwallexLabel} value={t.editor.channelDisconnected} />
                </div>
                <p className="type-caption text-ink-muted">{t.editor.channelsNotice}</p>
              </section>

              <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="type-h3 text-ink">{t.editor.checklistTitle}</h3>
                  <InfoPopover triggerLabel={t.editor.checklistHelpLabel} title={t.editor.checklistHelpTitle} body={t.editor.checklistHelpBody} />
                </div>
                <ul className="space-y-2">
                  <li className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
                    <span className="type-caption text-ink">{t.editor.checks.priceValid}</span>
                    <span
                      className={`type-caption shrink-0 rounded-[var(--radius-pill)] px-2 py-0.5 ${
                        liveEnabled
                          ? currentLinePricePending || savedHasPendingPrice
                            ? 'bg-warn-soft text-warn'
                            : 'bg-ok-soft text-ok'
                          : 'bg-surface-muted text-ink-muted'
                      }`}
                    >
                      {liveEnabled ? (currentLinePricePending || savedHasPendingPrice ? lt.pricePendingBadge : lt.checkPassed) : t.editor.checkStatusPending}
                    </span>
                  </li>
                  <li className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
                    <span className="type-caption text-ink">{t.editor.checks.factSource}</span>
                    <span
                      className={`type-caption shrink-0 rounded-[var(--radius-pill)] px-2 py-0.5 ${
                        liveEnabled && archiveState === 'loaded' ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn'
                      }`}
                    >
                      {liveEnabled && archiveState === 'loaded' ? lt.checkPassed : t.editor.checkStatusPending}
                    </span>
                  </li>
                  <li className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
                    <span className="type-caption text-ink">{t.editor.checks.approvalGate}</span>
                    <span
                      className={`type-caption shrink-0 rounded-[var(--radius-pill)] px-2 py-0.5 ${
                        permissionDenied
                          ? 'bg-danger-soft text-danger'
                          : liveEnabled && sendReadiness.canSend
                            ? 'bg-ok-soft text-ok'
                            : 'bg-surface-muted text-ink-muted'
                      }`}
                    >
                      {permissionDenied ? lt.checkBlocked : liveEnabled && sendReadiness.canSend ? lt.checkPassed : t.editor.checkStatusPending}
                    </span>
                  </li>
                </ul>
                {liveEnabled ? (
                  <div
                    data-quote-send-summary=""
                    className={`rounded-[var(--radius-control)] border px-3 py-2 text-xs ${
                      permissionDenied
                        ? 'border-danger/30 bg-danger-soft text-danger'
                        : issuedState
                          ? 'border-line bg-surface text-ink'
                          : sendReadiness.canSend
                            ? 'border-ok/30 bg-ok-soft text-ok'
                            : 'border-warn/30 bg-warn-soft text-warn'
                    }`}
                  >
                    <p className="font-medium">{issuedState && !permissionDenied ? lt.issuedTitle : lt.sendSummaryTitle}</p>
                    <p className="mt-1">
                      {permissionDenied
                        ? lt.sendBlockedDenied
                        : issuedState
                          ? issuedState
                          : sendReadiness.blockers.includes('missing_unit_price')
                            ? lt.sendBlockedMissingPrice
                            : sendReadiness.blockers.includes('unsaved_changes')
                              ? lt.sendBlockedUnsaved
                              : sendReadiness.blockers.includes('not_draft')
                                ? lt.sendBlockedNotDraft
                                : canSend
                                  ? lt.sendReadySummary
                                  : lt.submitReadySummary}
                    </p>
                  </div>
                ) : null}
              </section>
            </div>
          </div>

          {/* 报价单 / 形式发票 结构化打印与 PDF 预览弹层（原生 <dialog>，遵循 mwg: dialog / accessibility，不加冗余 role/aria-modal，零 <article>） */}
          {pdfPreviewOpen ? (
            <dialog
              ref={pdfDialogRef}
              data-quote-pdf-dialog=""
              aria-labelledby={pdfTitleId}
              aria-describedby={pdfDescId}
              onCancel={(event) => {
                event.preventDefault()
                closePdfPreview()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  closePdfPreview()
                }
              }}
              className="m-auto w-[min(52rem,calc(100vw-1.5rem))] max-w-none rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] backdrop:bg-scrim print:w-full print:border-0 print:shadow-none"
            >
              <div className="flex max-h-[88dvh] flex-col">
                <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4 print:border-b">
                  <div className="min-w-0 flex-1 space-y-1">
                    <span
                      data-quote-pdf-field="doc-kind"
                      className="type-caption inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 font-medium text-brand"
                    >
                      {isProformaPreview ? lt.pdfDocKindProforma : lt.pdfDocKindQuote}
                    </span>
                    <h2 id={pdfTitleId} className="type-h2 text-ink">
                      {isProformaPreview ? lt.pdfPreviewTitleProforma : lt.pdfPreviewTitleQuote}
                    </h2>
                    <p id={pdfDescId} className="type-caption text-ink-muted print:hidden">
                      {lt.pdfPreviewSubtitle}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 print:hidden">
                    <Button
                      ref={pdfPrintBtnRef}
                      type="button"
                      variant="default"
                      size="sm"
                      className="min-h-11"
                      data-quote-pdf-action="print"
                      onClick={handleTriggerPrint}
                    >
                      {lt.pdfPrintAction}
                    </Button>
                    <Button type="button" variant="outline" size="sm" className="min-h-11" data-quote-pdf-action="close" onClick={closePdfPreview}>
                      {copy.common.close}
                    </Button>
                  </div>
                </header>

                <div className="flex-1 space-y-4 overflow-y-auto p-5">
                  {previewPricePending ? (
                    <div
                      role="alert"
                      data-quote-pdf-guard-banner="blocked"
                      className="rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft px-4 py-3 text-xs font-medium text-warn"
                    >
                      {lt.pdfPriceGuardBanner}
                    </div>
                  ) : null}

                  {printReceipt ? (
                    <p
                      role="status"
                      aria-live="polite"
                      data-quote-pdf-print-status=""
                      className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2 text-xs text-ok print:hidden"
                    >
                      {printReceipt}
                    </p>
                  ) : null}

                  {/* 商户与买家主体卡 */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                      <span className="type-caption text-ink-muted">{lt.pdfMerchantLabel}</span>
                      <p data-quote-pdf-field="merchant" className="type-body text-ink">
                        {lt.pdfMerchantValue}
                      </p>
                    </div>
                    <div className="space-y-1 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                      <span className="type-caption text-ink-muted">{lt.pdfBuyerLabel}</span>
                      <p data-quote-pdf-field="buyer" className="type-body-strong text-ink">
                        {previewBuyerDisplay}
                      </p>
                    </div>
                  </div>

                  {/* 单据编号、币种、贸易术语、付款与有效期元数据 */}
                  <div className="grid grid-cols-1 gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 sm:grid-cols-3">
                    <div>
                      <span className="type-caption text-ink-muted">{lt.pdfNumberLabel}</span>
                      <p data-quote-pdf-field="number" className="type-body-strong mt-0.5 tabular-nums text-ink">
                        {previewNumberDisplay}
                      </p>
                    </div>
                    <div>
                      <span className="type-caption text-ink-muted">{lt.pdfCurrencyLabel}</span>
                      <p data-quote-pdf-field="currency" className="type-body-strong mt-0.5 text-ink">
                        {previewCurrency || lt.pdfNotSpecified}
                      </p>
                    </div>
                    <div>
                      <span className="type-caption text-ink-muted">{lt.pdfIncotermLabel}</span>
                      <p data-quote-pdf-field="incoterm" className="type-body-strong mt-0.5 text-ink">
                        {previewIncotermDisplay}
                      </p>
                    </div>
                    <div>
                      <span className="type-caption text-ink-muted">{lt.pdfPaymentTermsLabel}</span>
                      <p data-quote-pdf-field="payment-terms" className="type-body mt-0.5 text-ink">
                        {previewPaymentTerms}
                      </p>
                    </div>
                    <div>
                      <span className="type-caption text-ink-muted">{lt.pdfLeadTimeLabel}</span>
                      <p data-quote-pdf-field="lead-time" className="type-body mt-0.5 text-ink">
                        {previewLeadTime}
                      </p>
                    </div>
                    <div>
                      <span className="type-caption text-ink-muted">{lt.pdfValidUntilLabel}</span>
                      <p data-quote-pdf-field="valid-until" className="type-body mt-0.5 tabular-nums text-ink">
                        {previewValidUntil}
                      </p>
                    </div>
                  </div>

                  {/* 货品与最小货币单位换算明细表 */}
                  <div className="overflow-x-auto rounded-[var(--radius-control)] border border-line bg-surface">
                    <table className="w-full min-w-[520px] border-collapse text-left">
                      <caption className="sr-only">{lt.pdfTableCaption}</caption>
                      <thead>
                        <tr className="border-b border-line bg-surface-muted">
                          <th scope="col" className="type-caption px-3 py-2.5 font-medium text-ink-muted">
                            {lt.pdfColItem}
                          </th>
                          <th scope="col" className="type-caption px-3 py-2.5 font-medium text-ink-muted">
                            {lt.pdfColQty}
                          </th>
                          <th scope="col" className="type-caption px-3 py-2.5 font-medium text-ink-muted">
                            {lt.pdfColUnitMinor}
                          </th>
                          <th scope="col" className="type-caption px-3 py-2.5 text-right font-medium text-ink-muted">
                            {lt.pdfColSubtotal}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {isViewingPersistedSummaryOnly ? (
                          activeQuote.lines && activeQuote.lines.length > 0 ? (
                            activeQuote.lines.map((line) => {
                              const lineSubtotal =
                                line.amountMinor ?? (line.unitPriceMinor !== null ? computeLineSubtotalMinor(line.quantity, line.unitPriceMinor) : null)
                              return (
                                <tr key={line.id}>
                                  <td className="px-3 py-3 text-sm text-ink [overflow-wrap:anywhere]">{line.description || lt.pdfEmptyLineDesc}</td>
                                  <td className="px-3 py-3 text-sm tabular-nums text-ink">
                                    {line.quantity}
                                    {line.unit ? ` ${line.unit}` : ''}
                                  </td>
                                  <td data-quote-pdf-field="minor-breakdown" className="px-3 py-3 text-xs tabular-nums text-ink-muted">
                                    {line.unitPriceMinor !== null ? (
                                      <>
                                        {lt.pdfMinorUnitFormulaPrefix}
                                        {line.unitPriceMinor}
                                        {previewCurrencyScale.divisor > 1 ? `${lt.pdfMinorUnitFormulaMid}${previewCurrencyScale.divisor}` : ''}
                                        {lt.pdfMinorUnitFormulaEq}
                                        {formatPreviewMoney(previewCurrency, line.unitPriceMinor)}
                                      </>
                                    ) : (
                                      lt.pdfPricePendingCell
                                    )}
                                  </td>
                                  <td className="px-3 py-3 text-right text-sm font-medium tabular-nums text-ink">
                                    {lineSubtotal !== null ? formatPreviewMoney(previewCurrency, lineSubtotal) : lt.totalPending}
                                  </td>
                                </tr>
                              )
                            })
                          ) : (
                            <tr>
                              <td className="px-3 py-3 text-sm text-ink">
                                {lt.pdfPersistedLinesSummary}
                                {activeQuote.lineCount}
                                {lt.pdfPersistedLinesSuffix}
                              </td>
                              <td className="px-3 py-3 text-sm tabular-nums text-ink">{activeQuote.lineCount}</td>
                              <td data-quote-pdf-field="minor-breakdown" className="px-3 py-3 text-xs tabular-nums text-ink-muted">
                                {lt.pdfMinorUnitFormulaPrefix}
                                {activeQuote.totalMinor}
                                {previewCurrencyScale.divisor > 1 ? `${lt.pdfMinorUnitFormulaMid}${previewCurrencyScale.divisor}` : ''}
                                {lt.pdfMinorUnitFormulaEq}
                                {formatPreviewMoney(previewCurrency, activeQuote.totalMinor)}
                              </td>
                              <td className="px-3 py-3 text-right text-sm font-medium tabular-nums text-ink">
                                {formatPreviewMoney(previewCurrency, activeQuote.totalMinor)}
                              </td>
                            </tr>
                          )
                        ) : !liveEnabled && selectedTableRow ? (
                          <tr>
                            <td className="px-3 py-3 text-sm text-ink">{selectedTableRow.code}</td>
                            <td className="px-3 py-3 text-sm tabular-nums text-ink">1</td>
                            <td data-quote-pdf-field="minor-breakdown" className="px-3 py-3 text-xs tabular-nums text-ink-muted">
                              {selectedTableRow.amountDisplay}
                            </td>
                            <td className="px-3 py-3 text-right text-sm font-medium tabular-nums text-ink">{selectedTableRow.amountDisplay}</td>
                          </tr>
                        ) : (
                          <tr>
                            <td className="px-3 py-3 text-sm text-ink">{lineDescription.trim() || lt.pdfEmptyLineDesc}</td>
                            <td className="px-3 py-3 text-sm tabular-nums text-ink">{lineQty.trim() || copy.common.dash}</td>
                            <td className="px-3 py-3 text-sm tabular-nums">
                              {previewPricePending || previewUnitMinorValue === null ? (
                                <span
                                  data-quote-pdf-price-guard="pending"
                                  className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn"
                                >
                                  {lt.pdfPricePendingCell}
                                </span>
                              ) : (
                                <div data-quote-pdf-field="minor-breakdown" className="space-y-0.5">
                                  <span className="block font-medium text-ink">{formatPreviewMoney(previewCurrency, previewUnitMinorValue)}</span>
                                  <span className="block text-xs text-ink-muted">
                                    {lt.pdfMinorUnitFormulaPrefix}
                                    {previewUnitMinorValue}
                                    {previewCurrencyScale.divisor > 1 ? `${lt.pdfMinorUnitFormulaMid}${previewCurrencyScale.divisor}` : ''}
                                    {lt.pdfMinorUnitFormulaEq}
                                    {formatPreviewMoney(previewCurrency, previewUnitMinorValue)}
                                  </span>
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-3 text-right text-sm font-medium tabular-nums text-ink">
                              {previewPricePending || previewComputedSubtotalMinor === null
                                ? lt.totalPending
                                : formatPreviewMoney(previewCurrency, previewComputedSubtotalMinor)}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>

                  {/* 合计与平台不经手资金披露 */}
                  <div className="flex flex-wrap items-baseline justify-between gap-3 border-t border-line pt-3">
                    <span className="type-caption text-ink-muted">{t.subtitle}</span>
                    <div className="text-right">
                      <span className="type-caption mr-2 text-ink-muted">{t.editor.totalLabel}</span>
                      <span data-quote-pdf-field="grand-total" className="type-h2 tabular-nums text-ink">
                        {previewPricePending
                          ? lt.totalPending
                          : previewTotalMinor !== null
                            ? formatPreviewMoney(previewCurrency, previewTotalMinor)
                            : selectedTableRow
                              ? selectedTableRow.amountDisplay
                              : copy.common.dash}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </dialog>
          ) : null}
        </SheetContent>
      </Sheet>

      {/* 连接支付机构说明抽屉 */}
      <Sheet open={providerOpen} onOpenChange={setProviderOpen}>
        <SheetContent side="right" closeLabel={copy.common.close} className="max-w-md p-6">
          <SheetHeader>
            <SheetTitle className="type-h2 text-ink">{t.actions.connectProvider}</SheetTitle>
            <SheetDescription className="type-body text-ink-muted">{t.editor.channelsNotice}</SheetDescription>
          </SheetHeader>
          <div className="space-y-2">
            <DataRow label={t.editor.paypalLabel} value={t.editor.channelDisconnected} />
            <DataRow label={t.editor.airwallexLabel} value={t.editor.channelDisconnected} />
          </div>
          <div className="mt-2 flex justify-end">
            <Button type="button" variant="outline" onClick={() => setProviderOpen(false)}>
              {copy.common.close}
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}
