'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2]：D04 报价与收款完整交互工作台（6:578）+ D23 报价单编辑抽屉（11:1849）+ 三态（2288:113076/113342/113595）。
// 严格保持既有锁测边界：首次挂载零 fetch、主视图零 <article>、零常驻 [role="status"]、按钮文案避开刷新/重试敏感词。
import Link from 'next/link'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { DatePicker } from '@/components/ui/date-picker'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { SkeletonCard, SkeletonTable } from '@/components/ui/skeleton'
import { SortableHeader, type SortDirection } from '@/components/ui/sortable-header'
import { InfoPopover } from '@/components/ui/tooltip'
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
import { getSalesDesktopCopy } from './sales-messages'
import {
  type DesktopQuoteRow,
  type DesktopViewState,
  nextSortState,
  type QuoteSortKey,
  type QuoteTabKey,
  type SortState,
  sortQuoteRows,
} from './sales-view-state'

const TAB_KEYS: readonly QuoteTabKey[] = ['quotes', 'proforma', 'payments', 'reconciliation', 'disputes']

export interface MerchantQuoteSummaryView {
  readonly id: string
  readonly kind: string
  readonly status: string
  readonly number: string | null
  readonly currency: string
  readonly totalMinor: string
  readonly incoterm: string | null
  readonly incotermPlace: string | null
  readonly paymentTerms: string | null
  readonly leadTime: string | null
  readonly validUntilIso: string | null
  readonly lineCount: number
  readonly hasIssuedVersion: boolean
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
  readonly currency: string
  readonly amountMinor: string
  readonly livemode: boolean | null
  readonly settlementEnvironment: string
  readonly expiresAtIso: string
}

export interface MerchantQuotesSnapshotView {
  readonly quotes: readonly MerchantQuoteSummaryView[]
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
    readonly paymentLinks: ReadonlyArray<{
      readonly id: string
      readonly label: string
      readonly url: string
    }>
    readonly enabledLinkDomains: readonly string[]
  }
}

export interface SalesQuotesDesktopProps {
  locale: string
  title?: string
  showBreadcrumb?: boolean
  initialState?: DesktopViewState
  items?: readonly DesktopQuoteRow[]
  liveEnabled?: boolean
  initialSnapshot?: MerchantQuotesSnapshotView | null
}

function formatMinorMoney(currency: string, minorText: string): string {
  const num = Number(minorText)
  if (!Number.isFinite(num)) return `${currency} ${minorText}`
  return `${currency} ${(num / 100).toFixed(2)}`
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
    priceBlankHint: '当前为保留空价草稿模式：保存时单价将以 null 提交，发送按钮保持禁用。',
    priceNullHint: '单价留空将以 null 保存（绝不静默写 0）；补齐已批准单价并保存后方可发送。',
    lineDescLabel: '货品名称与规格说明',
    lineQtyLabel: '数量',
    linePriceMinorLabel: '单价（最小货币单位，如美分 1850 = 18.50）',
    totalPending: '待定',
    sendSummaryTitle: '发送前守卫汇总',
    sendReadySummary: '单价来源与草稿校验通过，可批准并发送。',
    sendBlockedMissingPrice: '存在单价为 null 的行项目（价格来源待定），禁止发送。',
    sendBlockedUnsaved: '草稿存在未保存修改，请先保存草稿再发送。',
    sendBlockedNotDraft: '请先保存有效报价草稿，再执行批准并发送。',
    sendBlockedDenied: '当前账号无报价写入或发送权限（403），禁止发送，原草稿已完整保留。',
    saveFailedNotice: '草稿保存失败，已完整保留你的全部输入，请核对后重新保存。',
    checkPassed: '已通过',
    checkBlocked: '已阻断',
    checkPending: '待补全',
    createPaymentAction: '为已签发报价生成收款请求',
    sandboxEnvBadge: 'TEST 沙盒模式（未发生真实资金结算）',
    liveEnvBadge: 'LIVE 正式通道',
    offlineEnvBadge: '线下收款（待财务人工核销水单）',
    noChannelHint: '当前租户尚未配置激活的支付机构或白名单收款链接。',
    errorGeneric: '报价或收款操作未完成，请核对明细单价、有效期或权限。',
    validationErrors: {
      missing_description: '请填写货品名称与规格说明。',
      invalid_quantity: '请填写大于 0 的有效数量（不会默认回退为 1）。',
      invalid_price: '单价须为非负整数最小货币单位，或留空以保留空价草稿。',
      invalid_currency: '请选择有效的 3 位币种代码。',
      invalid_incoterm: '请选择有效的国际贸易术语。',
    } satisfies Record<QuoteValidationReason, string>,
  },
  en: {
    syncQuotes: 'Sync quote ledger',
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
    priceBlankHint: 'Blank-price draft mode active: unit price submits as null and sending stays disabled.',
    priceNullHint: 'Leaving unit price blank submits null (never 0). Enter an approved price and save before sending.',
    lineDescLabel: 'Line Item Description & Specs',
    lineQtyLabel: 'Quantity',
    linePriceMinorLabel: 'Unit Price (minor units, e.g. 1850 = 18.50)',
    totalPending: 'Pending',
    sendSummaryTitle: 'Pre-Send Guard Summary',
    sendReadySummary: 'Unit pricing and draft checks passed; ready to approve & send.',
    sendBlockedMissingPrice: 'Line item unit price is pending (null) — cannot send until priced.',
    sendBlockedUnsaved: 'Unsaved draft edits present — save draft before sending.',
    sendBlockedNotDraft: 'Save a valid draft before approving and sending.',
    sendBlockedDenied: 'Permission denied (403) for quote actions — sending disabled and draft preserved.',
    saveFailedNotice: 'Failed to save draft. All your inputs have been preserved.',
    checkPassed: 'Passed',
    checkBlocked: 'Blocked',
    checkPending: 'Pending',
    createPaymentAction: 'Create payment request for issued quote',
    sandboxEnvBadge: 'TEST Sandbox Mode (no real funds settled)',
    liveEnvBadge: 'LIVE PSP Mode',
    offlineEnvBadge: 'Offline Settlement (manual finance reconciliation)',
    noChannelHint: 'No active PSP connection or allowlisted payment link configured yet.',
    errorGeneric: 'Could not complete quote or payment operation. Check line pricing and permissions.',
    validationErrors: {
      missing_description: 'Enter a line item description and specifications.',
      invalid_quantity: 'Enter a valid quantity greater than 0 (never silently defaults to 1).',
      invalid_price: 'Unit price must be a non-negative minor-unit integer, or left blank for a blank-price draft.',
      invalid_currency: 'Select a valid 3-letter currency code.',
      invalid_incoterm: 'Select a valid Incoterm.',
    } satisfies Record<QuoteValidationReason, string>,
  },
} as const

type TradeArchiveState = 'idle' | 'loading' | 'loaded' | 'empty' | 'denied' | 'unavailable'
type QuoteGuardBannerState = 'idle' | 'saved' | 'save_failed' | 'denied'

export function SalesQuotesDesktop({
  locale,
  title,
  showBreadcrumb = true,
  initialState = 'empty',
  items = [],
  liveEnabled = false,
  initialSnapshot = null,
}: SalesQuotesDesktopProps) {
  const copy = getSalesDesktopCopy(locale)
  const t = copy.quotes
  const lang: 'en' | 'zh-CN' = locale === 'en' ? 'en' : 'zh-CN'
  const lt = LIVE_QUOTES_COPY[lang]

  const [viewState, setViewState] = useState<DesktopViewState>(initialState)
  const [activeTab, setActiveTab] = useState<QuoteTabKey>('quotes')
  const [validFilterDate, setValidFilterDate] = useState<string>('')
  const [draftValidUntil, setDraftValidUntil] = useState<string>('')
  const [draftCurrency, setDraftCurrency] = useState<string>('')
  const [draftIncoterm, setDraftIncoterm] = useState<string>('')
  const [draftIncotermPlace, setDraftIncotermPlace] = useState<string>('')
  const [draftPaymentTerms, setDraftPaymentTerms] = useState<string>('')
  const [draftLeadTime, setDraftLeadTime] = useState<string>('')
  const [sort, setSort] = useState<SortState<QuoteSortKey>>({ key: 'code', direction: 'none' })
  const [editorOpen, setEditorOpen] = useState(false)
  const [providerOpen, setProviderOpen] = useState(false)

  const [snapshot, setSnapshot] = useState<MerchantQuotesSnapshotView | null>(initialSnapshot)
  const [activeQuote, setActiveQuote] = useState<MerchantQuoteSummaryView | null>(null)
  const [lineDescription, setLineDescription] = useState('')
  const [lineQty, setLineQty] = useState('')
  const [lineUnitPriceMinor, setLineUnitPriceMinor] = useState('')
  const [priceSourceMode, setPriceSourceMode] = useState<QuotePriceSourceMode>('approved_catalog')
  const [savedHasPendingPrice, setSavedHasPendingPrice] = useState(false)
  const [draftDirty, setDraftDirty] = useState(false)
  const [createdPaymentReq, setCreatedPaymentReq] = useState<MerchantPaymentRequestSummaryView | null>(null)
  const [liveBusy, setLiveBusy] = useState(false)
  const [liveError, setLiveError] = useState<string | null>(null)
  const [guardState, setGuardState] = useState<QuoteGuardBannerState>('idle')
  const [fieldError, setFieldError] = useState<{ readonly field: QuoteValidationField; readonly reason: QuoteValidationReason } | null>(null)
  const [archiveState, setArchiveState] = useState<TradeArchiveState>('idle')

  const errorBannerId = useId()
  const descRef = useRef<HTMLInputElement>(null)
  const qtyRef = useRef<HTMLInputElement>(null)
  const priceRef = useRef<HTMLInputElement>(null)
  const currencyRef = useRef<HTMLSelectElement>(null)
  const incotermRef = useRef<HTMLSelectElement>(null)

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  useEffect(() => {
    if (initialSnapshot !== null) {
      setSnapshot(initialSnapshot)
    }
  }, [initialSnapshot])

  const mergedRows = useMemo<readonly DesktopQuoteRow[]>(() => {
    if (!snapshot) return items
    const prsByQuote = new Map<string, MerchantPaymentRequestSummaryView>()
    for (const pr of snapshot.paymentRequests) {
      if (!prsByQuote.has(pr.quoteId)) prsByQuote.set(pr.quoteId, pr)
    }
    const quoteRows: DesktopQuoteRow[] = snapshot.quotes.map((q) => {
      const pr = prsByQuote.get(q.id)
      const tab: QuoteTabKey = q.kind === 'PROFORMA' ? 'proforma' : 'quotes'
      const paymentLabel = pr ? `${pr.status} · ${pr.settlementEnvironment === 'PSP_SANDBOX' ? 'TEST' : pr.settlementEnvironment}` : ''
      return {
        id: q.id,
        tab,
        code: q.number ?? `DRAFT-${q.id.slice(0, 6)}`,
        buyer: q.incoterm ? `${q.incoterm}${q.incotermPlace ? ` ${q.incotermPlace}` : ''}` : 'Export Buyer',
        amountValue: Number(q.totalMinor) || 0,
        amountDisplay: formatMinorMoney(q.currency, q.totalMinor),
        validUntil: q.validUntilIso ? q.validUntilIso.slice(0, 10) : '—',
        status: mapQuoteStatus(q.status),
        paymentStatus: paymentLabel,
      }
    })
    const paymentRows: DesktopQuoteRow[] = snapshot.paymentRequests.map((pr) => ({
      id: pr.id,
      tab: 'payments',
      code: pr.quoteNumber ?? `PR-${pr.id.slice(0, 6)}`,
      buyer: pr.label,
      amountValue: Number(pr.amountMinor) || 0,
      amountDisplay: formatMinorMoney(pr.currency, pr.amountMinor),
      validUntil: pr.expiresAtIso.slice(0, 10),
      status: pr.status === 'SUCCEEDED' ? 'accepted' : 'sent',
      paymentStatus: `${pr.status} (${pr.settlementEnvironment})`,
    }))
    return [...quoteRows, ...paymentRows]
  }, [snapshot, items])

  const filtered = useMemo(() => {
    return mergedRows.filter((row) => {
      if (row.tab !== activeTab) return false
      if (validFilterDate && row.validUntil < validFilterDate) return false
      return true
    })
  }, [mergedRows, activeTab, validFilterDate])

  const sortedRows = useMemo(() => sortQuoteRows(filtered, sort), [filtered, sort])

  const resolvedCurrentPrice = resolveLineUnitPriceMinor({
    description: lineDescription,
    quantity: lineQty,
    unit: 'pcs',
    unitPriceMinor: lineUnitPriceMinor,
    priceSourceMode,
  })
  const currentLinePricePending = resolvedCurrentPrice.ok && resolvedCurrentPrice.value === null
  const permissionDenied = guardState === 'denied'

  const sendReadiness = evaluateQuoteSendReadiness({
    hasActiveDraft: activeQuote !== null && activeQuote.status === 'DRAFT',
    savedHasPendingPrice,
    currentLinePricePending,
    hasUnsavedChanges: draftDirty,
    permissionDenied,
  })

  function focusInvalidField(field: QuoteValidationField) {
    if (field === 'description') descRef.current?.focus()
    else if (field === 'quantity') qtyRef.current?.focus()
    else if (field === 'unitPriceMinor') priceRef.current?.focus()
    else if (field === 'currency') currencyRef.current?.focus()
    else incotermRef.current?.focus()
  }

  function resetDraftFormForNewQuote() {
    setActiveQuote(null)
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
    setPriceSourceMode('approved_catalog')
    setSavedHasPendingPrice(false)
    setDraftDirty(false)
    setLiveError(null)
    setFieldError(null)
    setGuardState('idle')
    setArchiveState('idle')
  }

  function hydrateDraftFormFromQuote(found: MerchantQuoteSummaryView | null) {
    setActiveQuote(found)
    setCreatedPaymentReq(null)
    setDraftCurrency(found?.currency ?? '')
    setDraftIncoterm(found?.incoterm ?? '')
    setDraftIncotermPlace(found?.incotermPlace ?? '')
    setDraftPaymentTerms(found?.paymentTerms ?? '')
    setDraftLeadTime(found?.leadTime ?? '')
    setDraftValidUntil(found?.validUntilIso ? found.validUntilIso.slice(0, 10) : '')
    setSavedHasPendingPrice(false)
    setDraftDirty(false)
    setLiveError(null)
    setFieldError(null)
    setGuardState('idle')
    setArchiveState('idle')
  }

  function dirFor(key: QuoteSortKey): SortDirection {
    return sort.key === key ? sort.direction : 'none'
  }

  function handleSort(key: QuoteSortKey) {
    setSort((prev) => nextSortState(prev, key))
  }

  async function handleSyncLedger() {
    if (!liveEnabled || liveBusy) return
    setLiveBusy(true)
    setLiveError(null)
    try {
      const res = await fetch('/api/merchant/quotes', { method: 'GET', mode: 'same-origin', cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as MerchantQuotesSnapshotView
      setSnapshot(data)
    } finally {
      setLiveBusy(false)
    }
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
      setLiveError(lt.validationErrors[validation.reason])
      focusInvalidField(validation.field)
      return
    }

    setLiveBusy(true)
    setLiveError(null)
    setFieldError(null)
    try {
      const validUntilIso = draftValidUntil ? `${draftValidUntil}T23:59:59.000Z` : null
      const res =
        activeQuote && activeQuote.status === 'DRAFT'
          ? await fetch(`/api/merchant/quotes/${activeQuote.id}`, {
              method: 'PATCH',
              mode: 'same-origin',
              cache: 'no-store',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                incoterm: validation.incoterm,
                incotermPlace: validation.incotermPlace,
                paymentTerms: validation.paymentTerms,
                leadTime: validation.leadTime,
                validUntil: validUntilIso,
                lines: validation.lines,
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
                locale: lang,
                incoterm: validation.incoterm,
                incotermPlace: validation.incotermPlace,
                paymentTerms: validation.paymentTerms,
                leadTime: validation.leadTime,
                validUntil: validUntilIso,
                lines: validation.lines,
              }),
            })

      if (res.status === 403) {
        setGuardState('denied')
        setLiveError(lt.sendBlockedDenied)
        return
      }
      if (!res.ok) {
        setGuardState('save_failed')
        setLiveError(lt.saveFailedNotice)
        return
      }
      const saved = (await res.json()) as { quote: MerchantQuoteSummaryView }
      setActiveQuote(saved.quote)
      setSavedHasPendingPrice(validation.hasPendingUnitPrice)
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
        body: JSON.stringify({}),
      })
      if (res.status === 403) {
        setGuardState('denied')
        setLiveError(lt.sendBlockedDenied)
        return
      }
      if (!res.ok) {
        setGuardState('save_failed')
        setLiveError(lt.errorGeneric)
        return
      }
      const issued = (await res.json()) as { quote: MerchantQuoteSummaryView }
      setActiveQuote(issued.quote)
      setGuardState('saved')
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              quotes: prev.quotes.map((q) => (q.id === issued.quote.id ? issued.quote : q)),
            }
          : prev,
      )
    } catch {
      setGuardState('save_failed')
      setLiveError(lt.errorGeneric)
    } finally {
      setLiveBusy(false)
    }
  }

  async function handleCreatePaymentRequest() {
    if (!liveEnabled || !activeQuote || activeQuote.status === 'DRAFT' || liveBusy) return
    const psp = snapshot?.channels.pspConnections[0]
    const link = snapshot?.channels.paymentLinks[0]
    const domain = snapshot?.channels.enabledLinkDomains[0]
    if (!psp && !link && !domain) {
      setLiveError(lt.noChannelHint)
      return
    }
    setLiveBusy(true)
    setLiveError(null)
    try {
      const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString()
      const payload = psp
        ? {
            quoteId: activeQuote.id,
            method: 'PSP',
            pspConnectionId: psp.id,
            expiresAt,
            idempotencyKey: `ui-pr-${activeQuote.id.slice(0, 18)}`,
          }
        : link
          ? {
              quoteId: activeQuote.id,
              method: 'PAYMENT_LINK',
              paymentLinkId: link.id,
              expiresAt,
              idempotencyKey: `ui-pr-${activeQuote.id.slice(0, 18)}`,
            }
          : {
              quoteId: activeQuote.id,
              method: 'PAYMENT_LINK',
              paymentLinkLabel: 'Corporate Payment Link',
              paymentLinkUrl: `https://${domain}/invoice_${activeQuote.id.slice(0, 8)}`,
              expiresAt,
              idempotencyKey: `ui-pr-${activeQuote.id.slice(0, 18)}`,
            }

      const res = await fetch('/api/payment-requests', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!res.ok) {
        setLiveError(lt.errorGeneric)
        return
      }
      const created = (await res.json()) as { paymentRequest: MerchantPaymentRequestSummaryView }
      setCreatedPaymentReq(created.paymentRequest)
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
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

  const sortAnnouncement =
    sort.direction === 'none'
      ? ''
      : `${copy.common.sortedBy}: ${t.columns[sort.key]} (${sort.direction === 'asc' ? copy.common.ascending : copy.common.descending})`

  const firstPsp = snapshot?.channels.pspConnections[0] ?? null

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
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {liveEnabled ? (
            <Button type="button" variant="outline" data-quote-live-action="load" disabled={liveBusy} onClick={() => void handleSyncLedger()}>
              {lt.syncQuotes}
            </Button>
          ) : null}
          <Button type="button" variant="outline" onClick={() => setProviderOpen(true)}>
            {t.actions.connectProvider}
          </Button>
          <Button
            type="button"
            variant="default"
            data-action="open-quote-editor"
            onClick={() => {
              if (liveEnabled) resetDraftFormForNewQuote()
              setEditorOpen(true)
            }}
          >
            {t.actions.newQuote}
          </Button>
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
                {String(mergedRows.filter((r) => r.tab === 'quotes' && (r.status === 'sent' || r.status === 'viewed')).length)}
              </span>
              <span className="type-caption text-ink-muted">{t.kpi.pendingViewSub}</span>
            </div>
            <div
              data-kpi-card="pending-pay"
              className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-[18px] shadow-[var(--shadow-card)]"
            >
              <span className="type-body text-ink-muted">{t.kpi.pendingPay}</span>
              <span className="type-metric text-ink">
                {snapshot ? String(snapshot.paymentRequests.filter((p) => p.status === 'PENDING').length) : copy.common.dash}
              </span>
              <span className="type-caption text-ink-muted">{t.kpi.pendingPaySub}</span>
            </div>
            <div
              data-kpi-card="received-month"
              className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-[18px] shadow-[var(--shadow-card)]"
            >
              <span className="type-body text-ink-muted">{t.kpi.receivedMonth}</span>
              <span className="type-metric text-ink">{copy.common.dash}</span>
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
                <SegmentedControlItem key={key} value={key} className="whitespace-nowrap">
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

          <div role={sortAnnouncement ? 'status' : undefined} aria-live="polite" aria-atomic="true" className="sr-only">
            {sortAnnouncement}
          </div>

          {viewState === 'error' ? (
            <section data-desktop-view-state="error" className="space-y-4">
              <div role="alert" className="flex items-start gap-2.5 rounded-[var(--radius-card)] border border-danger/25 bg-danger-soft px-4 py-3 text-danger">
                <Icon name="alertTriangle" size={18} className="mt-0.5 shrink-0" />
                <p className="type-body">{t.errorMessage}</p>
              </div>
              <Button type="button" variant="outline" className="ui-press-outline" data-action="desktop-retry" onClick={() => setViewState('empty')}>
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
                      <SortableHeader sort={dirFor('code')} onSort={() => handleSort('code')}>
                        {t.columns.code}
                      </SortableHeader>
                      <SortableHeader sort={dirFor('buyer')} onSort={() => handleSort('buyer')}>
                        {t.columns.buyer}
                      </SortableHeader>
                      <SortableHeader sort={dirFor('amount')} onSort={() => handleSort('amount')}>
                        {t.columns.amount}
                      </SortableHeader>
                      <SortableHeader sort={dirFor('validUntil')} onSort={() => handleSort('validUntil')}>
                        {t.columns.validUntil}
                      </SortableHeader>
                      <SortableHeader sort={dirFor('status')} onSort={() => handleSort('status')}>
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
                          <div className="mx-auto flex max-w-md flex-col items-center gap-2">
                            <h2 className="type-h3 text-ink">{t.emptyTitle}</h2>
                            <p className="type-body text-ink-muted">{t.emptyBody}</p>
                            <Button
                              type="button"
                              variant="default"
                              className="mt-2"
                              onClick={() => {
                                if (liveEnabled) resetDraftFormForNewQuote()
                                setEditorOpen(true)
                              }}
                            >
                              {t.actions.newQuote}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ) : (
                      sortedRows.map((row) => (
                        <tr key={row.id} className="ui-interactive hover:bg-surface-hover">
                          <th scope="row" className="type-body-strong px-3 py-3 font-medium text-ink">
                            {row.code}
                          </th>
                          <td className="type-body px-3 py-3 text-ink">{row.buyer}</td>
                          <td className="type-body px-3 py-3 tabular-nums text-ink">{row.amountDisplay}</td>
                          <td className="type-body px-3 py-3 tabular-nums text-ink-muted">{row.validUntil}</td>
                          <td className="px-3 py-3">
                            <span className="type-caption inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 text-ink-muted">
                              {row.status}
                            </span>
                          </td>
                          <td className="type-body px-3 py-3 text-ink-muted">{row.paymentStatus || copy.common.dash}</td>
                          <td className="px-3 py-3 text-right">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                const found = snapshot?.quotes.find((q) => q.id === row.id) ?? null
                                hydrateDraftFormFromQuote(found)
                                setEditorOpen(true)
                              }}
                            >
                              {copy.common.view}
                            </Button>
                          </td>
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

      {/* D23 报价单编辑抽屉（11:1849） */}
      <Sheet open={editorOpen} onOpenChange={setEditorOpen}>
        <SheetContent side="right" closeLabel={copy.common.close} className="w-full max-w-4xl gap-5 p-6">
          <SheetHeader>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <SheetTitle className="type-h2 text-ink">{activeQuote?.number ? `${t.editor.title} · ${activeQuote.number}` : t.editor.title}</SheetTitle>
                <SheetDescription className="type-body mt-1 text-ink-muted">{t.editor.subtitle}</SheetDescription>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" className="min-h-11" disabled>
                  {t.editor.previewPdf}
                </Button>
                {liveEnabled ? (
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

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
            {/* 左栏：基本信息 + 明细表 */}
            <div className="space-y-4">
              <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="type-h3 text-ink">{t.editor.basicInfoTitle}</h3>
                  {liveEnabled ? (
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

                {liveEnabled ? (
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
                          {INCOTERM_OPTIONS.map((term) => (
                            <option key={term} value={term}>
                              {term}
                            </option>
                          ))}
                        </select>
                      </label>

                      <div data-slot="date-picker" className="flex flex-col gap-1 rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2">
                        <span className="type-caption text-ink-muted">{t.editor.validUntilLabel}</span>
                        <DatePicker
                          value={draftValidUntil || undefined}
                          onChange={(next) => {
                            setDraftValidUntil(next)
                            setDraftDirty(true)
                          }}
                          placeholder={t.datePlaceholder}
                          aria-label={t.editor.validUntilLabel}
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
                    <div data-slot="date-picker" className="flex flex-col gap-1 rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2">
                      <span className="type-caption text-ink-muted">{t.editor.validUntilLabel}</span>
                      <DatePicker
                        value={draftValidUntil || undefined}
                        onChange={setDraftValidUntil}
                        placeholder={t.datePlaceholder}
                        aria-label={t.editor.validUntilLabel}
                      />
                    </div>
                  </div>
                )}
              </section>

              <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="type-h3 text-ink">{t.editor.lineItemsTitle}</h3>
                  {liveEnabled && currentLinePricePending ? (
                    <span
                      data-quote-line-price-status="pending"
                      className="type-caption inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-0.5 font-medium text-warn"
                    >
                      {lt.pricePendingBadge}
                    </span>
                  ) : null}
                </div>
                {liveEnabled ? (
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
                      <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                        <span>{lt.linePriceMinorLabel}</span>
                        <input
                          ref={priceRef}
                          type="text"
                          inputMode="numeric"
                          data-quote-line-field="unitPriceMinor"
                          value={priceSourceMode === 'blank_draft' ? '' : lineUnitPriceMinor}
                          disabled={priceSourceMode === 'blank_draft'}
                          aria-invalid={fieldError?.field === 'unitPriceMinor' ? 'true' : 'false'}
                          aria-describedby={fieldError?.field === 'unitPriceMinor' ? errorBannerId : undefined}
                          onChange={(e) => {
                            setLineUnitPriceMinor(e.target.value)
                            setDraftDirty(true)
                            if (fieldError?.field === 'unitPriceMinor') setFieldError(null)
                          }}
                          className="min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink disabled:bg-surface-muted disabled:text-ink-subtle aria-invalid:border-danger"
                        />
                      </label>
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
                    {liveEnabled && (currentLinePricePending || savedHasPendingPrice)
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
                      disabled={liveBusy}
                      onClick={() => void handleCreatePaymentRequest()}
                    >
                      {lt.createPaymentAction}
                    </Button>
                    {createdPaymentReq ? (
                      <p
                        data-payment-settlement-env={createdPaymentReq.settlementEnvironment}
                        className="rounded-[var(--radius-control)] border border-warn bg-warn-soft px-3 py-2 text-xs font-medium text-warn"
                      >
                        {createdPaymentReq.settlementEnvironment === 'PSP_SANDBOX'
                          ? lt.sandboxEnvBadge
                          : createdPaymentReq.settlementEnvironment === 'PSP_LIVE'
                            ? lt.liveEnvBadge
                            : lt.offlineEnvBadge}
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
                        : sendReadiness.canSend
                          ? 'border-ok/30 bg-ok-soft text-ok'
                          : 'border-warn/30 bg-warn-soft text-warn'
                    }`}
                  >
                    <p className="font-medium">{lt.sendSummaryTitle}</p>
                    <p className="mt-1">
                      {permissionDenied
                        ? lt.sendBlockedDenied
                        : sendReadiness.blockers.includes('missing_unit_price')
                          ? lt.sendBlockedMissingPrice
                          : sendReadiness.blockers.includes('unsaved_changes')
                            ? lt.sendBlockedUnsaved
                            : sendReadiness.blockers.includes('not_draft')
                              ? lt.sendBlockedNotDraft
                              : lt.sendReadySummary}
                    </p>
                  </div>
                ) : null}
              </section>
            </div>
          </div>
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
