'use client'

import { shownFactValue } from '@/lib/fact-value-text'
import { currencyExponent, money, toMajorString } from '@platform/core'
import Link from 'next/link'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import approvalsEn from '@/app/automation/approvals/messages.en.json'
import approvalsZh from '@/app/automation/approvals/messages.zh-CN.json'
import { draftQuoteName } from '@/app/quotes/editor/[quoteId]/quote-editor-model'
import { DraftNoticeList, useDraftNotices } from '@/components/publish-draft-notices'
import { BuyerLinkReceipt } from '@/components/sales/buyer-link-receipt'
import { SellerNameNotice } from '@/components/seller-name-notice'
import { ActionSheet } from '@/components/ui/action-sheet'
import { Button } from '@/components/ui/button'
import { evidenceHref } from '@/lib/fact-evidence-rule'
import enCopy from './messages/approval-auth.en.json'
import zhCopy from './messages/approval-auth.zh-CN.json'
import { MobileSessionExpiredBanner, MobileSessionExpiredSheet } from './mobile-auth-loop'

export type ApprovalTabKey = 'all' | 'quotes' | 'facts' | 'site'

export const QUOTE_REJECT_REASON_CODES = ['price_margin', 'payment_terms', 'missing_spec'] as const
export type QuoteRejectReasonCode = (typeof QUOTE_REJECT_REASON_CODES)[number]

export const FACT_REJECT_REASON_CODES = ['unverified_source', 'holder_mismatch', 'expired_document', 'scope_exceeded'] as const
export type FactRejectReasonCode = (typeof FACT_REJECT_REASON_CODES)[number]

interface PendingQuoteItem {
  readonly id: string
  readonly kind: string
  readonly status: string
  readonly number: string | null
  readonly quoteNumber: string | null
  readonly buyerName: string | null
  readonly buyerCompany: string | null
  readonly buyerEmail: string | null
  readonly currency: string
  readonly totalMinor: string
  readonly incoterm: string | null
  readonly incotermPlace: string | null
  readonly paymentTerms: string | null
  readonly leadTime: string | null
  readonly validUntilIso: string | null
  readonly updatedAtIso: string | null
  readonly awaitingApproval: boolean
  readonly sentBack: boolean
  readonly sentBackReason: string
  /** printed on the quote for the buyer */
  readonly notes: string
  readonly lineCount: number
  readonly sellerNameMissing?: boolean
}

interface QuoteLineDetailItem {
  readonly id: string
  readonly description: string
  readonly quantity: string
  readonly unit: string | null
  readonly unitPriceMinor: string | null
  readonly amountMinor: string | null
}

interface PendingFactItem {
  readonly id: string
  readonly subjectType: string
  readonly subjectLabel: string | null
  readonly attributeKey: string
  readonly valueDisplay: string
  readonly riskLevel: string
  readonly status: string
  readonly effectiveStatus: string
  readonly validUntil: string | null
}

interface SiteReleaseItem {
  readonly id: string
  readonly version: number
  readonly status: string
  readonly qaStatus: string | null
  readonly blockingCount: number
  readonly warningCount: number
  readonly publishedAt: string | null
}

interface SiteStatusData {
  readonly site: {
    readonly id: string
    readonly defaultLocale: string
    readonly locales: readonly string[]
    readonly currentReleaseId: string | null
    readonly draftPageCount: number
  } | null
  readonly releases: readonly SiteReleaseItem[]
}

interface QaFindingItem {
  readonly id: string
  readonly severity: string
  readonly code: string
  readonly message: string
  readonly fixUrl?: string
}

type SectionLoadState<T> =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly data: T }
  | { readonly status: 'error' }
  | { readonly status: 'forbidden' }

/** What /api/automation/status says about the stop switch. */
interface AutomationSwitch {
  readonly paused: boolean
  readonly platformPaused: boolean
  readonly canManage: boolean
}

const PENDING_QUOTE_STATUS_SET = new Set(['DRAFT', 'PENDING', 'PENDING_APPROVAL', 'NEEDS_REVIEW'])
const AUTOMATION_SCOPE_KEYS = ['social', 'inquiry', 'chat', 'weekly'] as const

function isRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

export function formatMinorMoney(currency: string, minorText: string): string {
  if (!/^-?\d+$/.test(minorText)) return `${currency} —`
  const digits = currencyExponent(currency)
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Number(toMajorString(money(minorText, currency))))
  return `${currency} ${formatted}`
}

function formatUtcTimestamp(iso: string | null, locale: string): string | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return null
  try {
    return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'UTC',
    }).format(new Date(ms))
  } catch {
    return iso.slice(0, 16).replace('T', ' ')
  }
}

function trimNonEmpty(val: unknown): string | null {
  if (typeof val !== 'string') return null
  const trimmed = val.trim()
  return trimmed ? trimmed : null
}

export function parsePendingQuotes(payload: unknown): PendingQuoteItem[] | null {
  if (!isRecord(payload) || !Array.isArray(payload.quotes)) return null
  const items: PendingQuoteItem[] = []
  for (const row of payload.quotes) {
    if (!isRecord(row) || typeof row.id !== 'string' || typeof row.status !== 'string') continue
    if (!PENDING_QUOTE_STATUS_SET.has(row.status.trim().toUpperCase())) continue
    const number = trimNonEmpty(row.number)
    const explicitBuyerName = trimNonEmpty(row.buyerName) ?? trimNonEmpty(row.contactName)
    const buyerCompany = trimNonEmpty(row.buyerCompany) ?? trimNonEmpty(row.companyName)
    const rawBuyerEmail = trimNonEmpty(row.buyerEmail) ?? trimNonEmpty(row.contactEmail)
    const customerName = trimNonEmpty(row.customerName)
    const buyerName = explicitBuyerName ?? (buyerCompany === null ? customerName : null)
    const buyerEmail = rawBuyerEmail && rawBuyerEmail !== buyerName ? rawBuyerEmail : null
    items.push({
      id: row.id,
      kind: typeof row.kind === 'string' ? row.kind : 'QUOTE',
      status: row.status,
      number,
      quoteNumber: trimNonEmpty(row.quoteNumber) ?? number,
      buyerName,
      buyerCompany,
      buyerEmail,
      currency: typeof row.currency === 'string' ? row.currency : 'USD',
      totalMinor: typeof row.totalMinor === 'string' ? row.totalMinor : '0',
      incoterm: typeof row.incoterm === 'string' ? row.incoterm : null,
      incotermPlace: typeof row.incotermPlace === 'string' ? row.incotermPlace : null,
      updatedAtIso: trimNonEmpty(row.updatedAtIso),
      awaitingApproval: row.awaitingApproval === true,
      sentBack: row.sentBack === true,
      sentBackReason: typeof row.sentBackReason === 'string' ? row.sentBackReason : '',
      notes: typeof row.notes === 'string' ? row.notes : '',
      paymentTerms: typeof row.paymentTerms === 'string' ? row.paymentTerms : null,
      leadTime: typeof row.leadTime === 'string' ? row.leadTime : null,
      validUntilIso: typeof row.validUntilIso === 'string' ? row.validUntilIso : null,
      lineCount: typeof row.lineCount === 'number' && Number.isFinite(row.lineCount) ? row.lineCount : 0,
    })
  }
  return items
}

function parseQuoteLines(payload: unknown): QuoteLineDetailItem[] | null {
  if (!isRecord(payload) || !Array.isArray(payload.lines)) return null
  return payload.lines.filter(isRecord).map((line, idx) => ({
    id: typeof line.id === 'string' ? line.id : `line-${idx}`,
    description: typeof line.description === 'string' ? line.description : '—',
    quantity: typeof line.quantity === 'string' ? line.quantity : '0',
    unit: typeof line.unit === 'string' ? line.unit : null,
    unitPriceMinor: typeof line.unitPriceMinor === 'string' ? line.unitPriceMinor : null,
    amountMinor: typeof line.amountMinor === 'string' ? line.amountMinor : null,
  }))
}

function parsePendingFacts(payload: unknown): PendingFactItem[] | null {
  if (!isRecord(payload) || !Array.isArray(payload.items)) return null
  const out: PendingFactItem[] = []
  for (const row of payload.items) {
    if (!isRecord(row) || typeof row.id !== 'string') continue
    const status = typeof row.status === 'string' ? row.status : ''
    const effectiveStatus = typeof row.effectiveStatus === 'string' ? row.effectiveStatus : ''
    if (status !== 'DRAFT' && effectiveStatus !== 'pending') continue
    out.push({
      id: row.id,
      subjectType: typeof row.subjectType === 'string' ? row.subjectType : 'PRODUCT',
      subjectLabel: typeof row.subjectLabel === 'string' ? row.subjectLabel : null,
      attributeKey: typeof row.attributeKey === 'string' ? row.attributeKey : '—',
      valueDisplay: typeof row.valueDisplay === 'string' ? row.valueDisplay : '—',
      riskLevel: typeof row.riskLevel === 'string' ? row.riskLevel : 'MEDIUM',
      status,
      effectiveStatus,
      validUntil: typeof row.validUntil === 'string' ? row.validUntil : null,
    })
  }
  return out
}

function parseSiteStatus(payload: unknown): SiteStatusData | null {
  if (!isRecord(payload) || !Array.isArray(payload.releases)) return null
  const siteRaw = isRecord(payload.site) ? payload.site : null
  const site = siteRaw
    ? {
        id: typeof siteRaw.id === 'string' ? siteRaw.id : 'site',
        defaultLocale: typeof siteRaw.defaultLocale === 'string' ? siteRaw.defaultLocale : 'en',
        locales: Array.isArray(siteRaw.locales) ? siteRaw.locales.filter((x): x is string => typeof x === 'string') : [],
        currentReleaseId: typeof siteRaw.currentReleaseId === 'string' ? siteRaw.currentReleaseId : null,
        draftPageCount:
          typeof siteRaw.draftPageCount === 'number' && Number.isFinite(siteRaw.draftPageCount) ? Math.max(0, Math.floor(siteRaw.draftPageCount)) : 0,
      }
    : null
  const releases: SiteReleaseItem[] = payload.releases.filter(isRecord).map((r, idx) => ({
    id: typeof r.id === 'string' ? r.id : `rel-${idx}`,
    version: typeof r.version === 'number' && Number.isFinite(r.version) ? Math.floor(r.version) : 1,
    status: typeof r.status === 'string' ? r.status : 'DRAFT',
    qaStatus: typeof r.qaStatus === 'string' ? r.qaStatus : null,
    blockingCount: typeof r.blockingCount === 'number' && Number.isFinite(r.blockingCount) ? Math.max(0, Math.floor(r.blockingCount)) : 0,
    warningCount: typeof r.warningCount === 'number' && Number.isFinite(r.warningCount) ? Math.max(0, Math.floor(r.warningCount)) : 0,
    publishedAt: typeof r.publishedAt === 'string' ? r.publishedAt : null,
  }))
  return { site, releases }
}

export interface MobileApprovalWorkbenchProps {
  readonly locale: string
  readonly currentPath?: string
  readonly initialTab?: ApprovalTabKey
  readonly autoLoad?: boolean
  /** set by the page: the publish sheet reads what the publish will say */
  readonly askDraftNotices?: boolean
  /** The pages pass this: pause and resume write the stored stop switch. Without it the card is a preview that stores nothing. */
  readonly persistAutomation?: boolean
  /** What the member's role reaches: a section it cannot read is neither loaded nor shown */
  readonly may?: { readonly quotes: boolean; readonly sendQuote: boolean; readonly facts: boolean; readonly site: boolean }
  readonly fetchClient?: typeof fetch
}

const MAY_ALL = { quotes: true, sendQuote: true, facts: true, site: true } as const

export function MobileApprovalWorkbench({
  askDraftNotices = false,
  locale,
  currentPath = '/mobile/approvals',
  initialTab = 'all',
  autoLoad = false,
  persistAutomation = false,
  may = MAY_ALL,
  fetchClient,
}: MobileApprovalWorkbenchProps) {
  const copy = locale === 'en' ? enCopy : zhCopy
  const rejectNoteInputId = useId()
  const rejectHintId = useId()

  const [activeTab, setActiveTab] = useState<ApprovalTabKey>(initialTab)
  const [quotesState, setQuotesState] = useState<SectionLoadState<readonly PendingQuoteItem[]>>({ status: 'idle' })
  const [factsState, setFactsState] = useState<SectionLoadState<readonly PendingFactItem[]>>({ status: 'idle' })
  const [siteState, setSiteState] = useState<SectionLoadState<SiteStatusData>>({ status: 'idle' })

  const [sessionExpired, setSessionExpired] = useState(false)
  const [sessionSheetOpen, setSessionSheetOpen] = useState(false)

  // 同步互斥锁：彻底拦截快速连点重发
  const inFlightRef = useRef<Set<string>>(new Set())
  const [activeLocks, setActiveLocks] = useState<Readonly<Record<string, boolean>>>({})

  // 报价审批明细与动作回执
  const [inspectedQuotes, setInspectedQuotes] = useState<
    Readonly<Record<string, { readonly open: boolean; readonly loading: boolean; readonly lines: readonly QuoteLineDetailItem[] | null }>>
  >({})
  const [quoteErrors, setQuoteErrors] = useState<Readonly<Record<string, string>>>({})
  const [quoteApprovedReceipt, setQuoteApprovedReceipt] = useState<string | null>(null)
  // Each link is returned only once, so all of them stay until the page is left.
  const [buyerLinks, setBuyerLinks] = useState<readonly { readonly number: string; readonly url: string }[]>([])
  const [quoteRejectedReceipt, setQuoteRejectedReceipt] = useState<string | null>(null)

  const [quoteRejectTargetId, setQuoteRejectTargetId] = useState<string | null>(null)
  const [quoteRejectReason, setQuoteRejectReason] = useState<QuoteRejectReasonCode | null>(null)
  /** set when nobody waits for an answer: the box then holds the note printed for the buyer, as it was on opening */
  const [buyerNote, setBuyerNote] = useState<string | null>(null)
  /** the version of the quote the box was filled from, and the stored note once a save was refused */
  const [noteVersion, setNoteVersion] = useState<string | undefined>(undefined)
  const [storedNote, setStoredNote] = useState<string | null>(null)
  const [quoteRejectNote, setQuoteRejectNote] = useState('')

  // 事实确认与标记复核
  const [factErrors, setFactErrors] = useState<Readonly<Record<string, string>>>({})
  const [evidenceFactIds, setEvidenceFactIds] = useState<Readonly<Record<string, boolean>>>({})
  const [flaggedFactIds, setFlaggedFactIds] = useState<Readonly<Record<string, boolean>>>({})
  const [factConfirmedReceipt, setFactConfirmedReceipt] = useState<string | null>(null)
  const [factRejectedReceipt, setFactRejectedReceipt] = useState<string | null>(null)

  const [factRejectTargetId, setFactRejectTargetId] = useState<string | null>(null)
  const [factRejectReason, setFactRejectReason] = useState<FactRejectReasonCode | null>(null)

  // 站点快捷动作状态
  const [publishSheetOpen, setPublishSheetOpen] = useState(false)
  const [automationSheetOpen, setAutomationSheetOpen] = useState(false)
  const [automationPaused, setAutomationPaused] = useState(false)
  const [automationReceiptShown, setAutomationReceiptShown] = useState(false)
  const [automationSwitch, setAutomationSwitch] = useState<AutomationSwitch | null>(null)
  const [automationError, setAutomationError] = useState(false)
  const [preflightReport, setPreflightReport] = useState<{
    readonly status: string
    readonly blockingCount: number
    readonly warningCount: number
    readonly findings: readonly QaFindingItem[]
  } | null>(null)
  const [qaBlockers, setQaBlockers] = useState<readonly QaFindingItem[]>([])
  const translationsMissing = qaBlockers.some((finding) => finding.fixUrl === '/site/languages')
  const [publishReceipt, setPublishReceipt] = useState<string | null>(null)
  const [siteError, setSiteError] = useState<string | null>(null)

  const acquireLock = useCallback((key: string): boolean => {
    if (inFlightRef.current.has(key)) return false
    inFlightRef.current.add(key)
    setActiveLocks((prev) => ({ ...prev, [key]: true }))
    return true
  }, [])

  const releaseLock = useCallback((key: string) => {
    inFlightRef.current.delete(key)
    setActiveLocks((prev) => {
      const next = { ...prev }
      delete next[key]
      return next
    })
  }, [])

  const markSessionExpired = useCallback(() => {
    setSessionExpired(true)
    setSessionSheetOpen(true)
  }, [])

  const requestFetch = useCallback((input: RequestInfo | URL, init?: RequestInit) => (fetchClient ?? fetch)(input, init), [fetchClient])

  const loadQuotes = useCallback(async () => {
    if (!may.quotes || !acquireLock('load:quotes')) return
    setQuotesState((prev) => (prev.status === 'ready' ? prev : { status: 'loading' }))
    try {
      const res = await requestFetch('/api/merchant/quotes', { method: 'GET', mode: 'same-origin', cache: 'no-store' })
      if (res.status === 401) {
        markSessionExpired()
        setQuotesState((prev) => (prev.status === 'ready' ? prev : { status: 'idle' }))
        return
      }
      if (res.status === 403) {
        setQuotesState({ status: 'forbidden' })
        return
      }
      if (!res.ok) {
        setQuotesState((prev) => (prev.status === 'ready' ? prev : { status: 'error' }))
        return
      }
      const parsed = parsePendingQuotes(await res.json())
      setQuotesState(parsed === null ? { status: 'error' } : { status: 'ready', data: parsed })
      // lines opened earlier may no longer add up to the totals just read
      setInspectedQuotes({})
    } catch {
      setQuotesState((prev) => (prev.status === 'ready' ? prev : { status: 'error' }))
    } finally {
      releaseLock('load:quotes')
    }
  }, [may.quotes, acquireLock, markSessionExpired, releaseLock, requestFetch])

  const loadFacts = useCallback(async () => {
    if (!may.facts || !acquireLock('load:facts')) return
    setFactsState((prev) => (prev.status === 'ready' ? prev : { status: 'loading' }))
    try {
      const res = await requestFetch('/api/merchant/facts', { method: 'GET', mode: 'same-origin', cache: 'no-store' })
      if (res.status === 401) {
        markSessionExpired()
        setFactsState((prev) => (prev.status === 'ready' ? prev : { status: 'idle' }))
        return
      }
      if (res.status === 403) {
        setFactsState({ status: 'forbidden' })
        return
      }
      if (!res.ok) {
        setFactsState((prev) => (prev.status === 'ready' ? prev : { status: 'error' }))
        return
      }
      const parsed = parsePendingFacts(await res.json())
      setFactsState(parsed === null ? { status: 'error' } : { status: 'ready', data: parsed })
    } catch {
      setFactsState((prev) => (prev.status === 'ready' ? prev : { status: 'error' }))
    } finally {
      releaseLock('load:facts')
    }
  }, [may.facts, acquireLock, markSessionExpired, releaseLock, requestFetch])

  const loadSite = useCallback(async () => {
    if (!may.site || !acquireLock('load:site')) return
    setSiteState((prev) => (prev.status === 'ready' ? prev : { status: 'loading' }))
    try {
      const res = await requestFetch('/api/releases', { method: 'GET', mode: 'same-origin', cache: 'no-store' })
      if (res.status === 401) {
        markSessionExpired()
        setSiteState((prev) => (prev.status === 'ready' ? prev : { status: 'idle' }))
        return
      }
      if (res.status === 403) {
        setSiteState({ status: 'forbidden' })
        return
      }
      if (!res.ok) {
        setSiteState((prev) => (prev.status === 'ready' ? prev : { status: 'error' }))
        return
      }
      const parsed = parseSiteStatus(await res.json())
      setSiteState(parsed === null ? { status: 'error' } : { status: 'ready', data: parsed })
    } catch {
      setSiteState((prev) => (prev.status === 'ready' ? prev : { status: 'error' }))
    } finally {
      releaseLock('load:site')
    }
  }, [may.site, acquireLock, markSessionExpired, releaseLock, requestFetch])

  const applyAutomation = useCallback(async (res: Response) => {
    const body = (await res.json()) as AutomationSwitch & { tenantPaused?: boolean }
    setAutomationSwitch({ paused: body.paused, platformPaused: body.platformPaused, canManage: body.canManage })
    setAutomationPaused(body.paused)
  }, [])

  const loadAutomation = useCallback(async () => {
    if (!persistAutomation) return
    try {
      const res = await requestFetch('/api/automation/status', { method: 'GET', mode: 'same-origin', cache: 'no-store' })
      if (res.status === 401) markSessionExpired()
      else if (res.ok) await applyAutomation(res)
      else setAutomationError(true)
    } catch {
      setAutomationError(true)
    }
  }, [applyAutomation, markSessionExpired, persistAutomation, requestFetch])

  async function handleAutomation(paused: boolean) {
    if (!persistAutomation) {
      setAutomationPaused(paused)
      setAutomationReceiptShown(paused)
      setAutomationSheetOpen(false)
      return
    }
    if (!acquireLock('automation')) return
    setAutomationError(false)
    try {
      const res = await requestFetch(`/api/automation/${paused ? 'pause' : 'resume'}`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'all_automation' }),
      })
      if (res.status === 401) markSessionExpired()
      else if (res.ok) {
        await applyAutomation(res)
        setAutomationReceiptShown(paused)
      } else setAutomationError(true)
    } catch {
      setAutomationError(true)
    } finally {
      setAutomationSheetOpen(false)
      releaseLock('automation')
    }
  }

  const loadAll = useCallback(() => {
    setSessionExpired(false)
    void Promise.allSettled([loadQuotes(), loadFacts(), loadSite(), loadAutomation()])
  }, [loadAutomation, loadFacts, loadQuotes, loadSite])

  useEffect(() => {
    if (autoLoad) {
      loadAll()
    }
  }, [autoLoad, loadAll])

  async function handleInspectQuote(quoteId: string) {
    const existing = inspectedQuotes[quoteId]
    if (existing?.lines) {
      setInspectedQuotes((prev) => ({
        ...prev,
        [quoteId]: { ...existing, open: !existing.open },
      }))
      return
    }
    const lockKey = `quote-inspect:${quoteId}`
    if (!acquireLock(lockKey)) return
    setInspectedQuotes((prev) => ({ ...prev, [quoteId]: { open: true, loading: true, lines: null } }))
    try {
      const res = await requestFetch(`/api/merchant/quotes/${quoteId}`, { method: 'GET', mode: 'same-origin', cache: 'no-store' })
      if (res.status === 401) {
        markSessionExpired()
        setInspectedQuotes((prev) => ({ ...prev, [quoteId]: { open: false, loading: false, lines: null } }))
        return
      }
      if (!res.ok) {
        setQuoteErrors((prev) => ({ ...prev, [quoteId]: copy.quotes.actionError }))
        setInspectedQuotes((prev) => ({ ...prev, [quoteId]: { open: false, loading: false, lines: null } }))
        return
      }
      const lines = parseQuoteLines(await res.json())
      setInspectedQuotes((prev) => ({ ...prev, [quoteId]: { open: true, loading: false, lines: lines ?? [] } }))
    } catch {
      setQuoteErrors((prev) => ({ ...prev, [quoteId]: copy.quotes.actionError }))
      setInspectedQuotes((prev) => ({ ...prev, [quoteId]: { open: false, loading: false, lines: null } }))
    } finally {
      releaseLock(lockKey)
    }
  }

  async function handleApproveQuote(quote: PendingQuoteItem) {
    const lockKey = `quote-approve:${quote.id}`
    if (!acquireLock(lockKey)) return
    setQuoteErrors((prev) => {
      const next = { ...prev }
      delete next[quote.id]
      return next
    })
    try {
      const res = await requestFetch(`/api/merchant/quotes/${quote.id}/send`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        // only the version on this card may be issued
        body: JSON.stringify({ expectedUpdatedAt: quote.updatedAtIso ?? undefined }),
      })
      if (res.status === 401) {
        markSessionExpired()
        return
      }
      const payload = (await res.json().catch(() => null)) as {
        quote?: { number?: string | null }
        buyerViewUrl?: string
        code?: string
        reason?: string
      } | null
      if (!res.ok) {
        const message =
          payload?.reason === 'unpriced_lines'
            ? copy.quotes.unpricedError
            : payload?.code === 'forbidden'
              ? copy.quotes.forbiddenError
              : payload?.reason === 'expired_validity'
                ? copy.quotes.expiredValidityError
                : payload?.code === 'conflict'
                  ? copy.quotes.changedError
                  : copy.quotes.actionError
        setQuoteErrors((prev) => ({ ...prev, [quote.id]: message }))
        if (res.status === 409) await loadQuotes()
        return
      }
      const assignedNumber = typeof payload?.quote?.number === 'string' && payload.quote.number.trim() ? payload.quote.number : quote.id
      setQuotesState((prev) => (prev.status === 'ready' ? { status: 'ready', data: prev.data.filter((item) => item.id !== quote.id) } : prev))
      setQuoteApprovedReceipt(`${copy.quotes.approvedReceiptPrefix}${assignedNumber}`)
      const buyerViewUrl = payload?.buyerViewUrl
      if (buyerViewUrl && /^https?:\/\//i.test(buyerViewUrl)) setBuyerLinks((prev) => [{ number: assignedNumber, url: buyerViewUrl }, ...prev])
    } catch {
      setQuoteErrors((prev) => ({ ...prev, [quote.id]: copy.quotes.actionError }))
    } finally {
      releaseLock(lockKey)
    }
  }

  async function handleSubmitQuoteReject() {
    // a send-back needs the words; the tag only helps to sort them
    if (!quoteRejectTargetId || (buyerNote === null && !quoteRejectNote.trim())) return
    const targetId = quoteRejectTargetId
    const lockKey = `quote-reject:${targetId}`
    if (!acquireLock(lockKey)) return

    const trimmedNote = quoteRejectNote.trim()
    // an internal reason goes to the author only; the note for the buyer is exactly what the box shows
    let combinedNotes = trimmedNote
    if (buyerNote === null && quoteRejectReason) {
      const tagged = `[${quoteRejectReason}] ${copy.quotes.rejectSheet.reasons[quoteRejectReason]}`
      combinedNotes = trimmedNote ? `${tagged} — ${trimmedNote}` : tagged
    }

    try {
      // A waiting request is rejected, so its author is told. Saving a note on the draft would only withdraw it.
      const detail = await requestFetch(`/api/merchant/quotes/${targetId}`, { method: 'GET', mode: 'same-origin', cache: 'no-store' })
      if (detail.status === 401) {
        markSessionExpired()
        return
      }
      type Detail = {
        quote?: { updatedAtIso?: string; notes?: string }
        approval?: { approvalId?: string | null; canDecide?: boolean }
      }
      const current = detail.ok ? ((await detail.json().catch(() => null)) as Detail | null) : undefined
      const waiting = current?.approval
      // shows the stored note beside the typed one; the next press saves over exactly that version
      const showStored = async (stored: Detail['quote']) => {
        if (stored) {
          setStoredNote(stored.notes ?? '')
          setNoteVersion(stored.updatedAtIso)
        }
        setQuoteErrors((prev) => ({ ...prev, [targetId]: stored ? copy.quotes.noteChangedError : copy.quotes.noteReadError }))
        if (stored) await loadQuotes()
      }
      if (buyerNote !== null) {
        // never save over a note that could not be read (a quote that is not found, the save refuses by itself)
        if (!current && detail.status !== 404) return await showStored(undefined)
        if (noteVersion && current?.quote?.updatedAtIso && current.quote.updatedAtIso !== noteVersion) return await showStored(current.quote)
      } else {
        // the card may be out of date (price changed and submitted again): refuse and read it again, as approving does
        const shown = quotesState.status === 'ready' ? quotesState.data.find((item) => item.id === targetId)?.updatedAtIso : null
        if (shown && current?.quote?.updatedAtIso && current.quote.updatedAtIso !== shown) {
          setQuoteErrors((prev) => ({ ...prev, [targetId]: copy.quotes.sendBackChangedError }))
          await loadQuotes()
          return
        }
      }
      const approvalId = waiting?.canDecide ? waiting.approvalId : null
      // what was written for the buyer is never sent as a reason, and a reason is never written for the buyer
      if (buyerNote === null ? !approvalId : Boolean(waiting?.approvalId)) {
        const message = buyerNote !== null ? copy.quotes.waitingError : detail.ok ? copy.quotes.sendBackChangedError : copy.quotes.actionError
        setQuoteErrors((prev) => ({ ...prev, [targetId]: message }))
        await loadQuotes()
        return
      }
      const res = await requestFetch(approvalId ? `/api/merchant/workflows/approvals/${encodeURIComponent(approvalId)}` : `/api/merchant/quotes/${targetId}`, {
        method: approvalId ? 'POST' : 'PATCH',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(approvalId ? { decision: 'REJECT', reason: combinedNotes } : { notes: combinedNotes || null, expectedUpdatedAt: noteVersion }),
      })
      if (res.status === 401) {
        // 401 保留现场：不关闭或清空已填退回原因与备注
        markSessionExpired()
        return
      }
      if (!res.ok) {
        const refused = res.status === 409 ? ((await res.json().catch(() => null)) as { reason?: string } | null) : null
        if (buyerNote !== null && res.status === 409 && refused?.reason !== 'approval_waiting') {
          const again = await requestFetch(`/api/merchant/quotes/${targetId}`, { method: 'GET', mode: 'same-origin', cache: 'no-store' })
          return await showStored(again.ok ? ((await again.json().catch(() => null)) as Detail | null)?.quote : undefined)
        }
        const message =
          res.status !== 409 ? copy.quotes.actionError : refused?.reason === 'approval_waiting' ? copy.quotes.waitingError : copy.quotes.sendBackChangedError
        setQuoteErrors((prev) => ({ ...prev, [targetId]: message }))
        // the sheet stays open with the reason and note
        if (res.status === 409) await loadQuotes()
        return
      }
      setQuoteRejectTargetId(null)
      setQuoteRejectReason(null)
      setQuoteRejectNote('')
      setQuoteErrors(({ [targetId]: _done, ...rest }) => rest)
      setQuoteRejectedReceipt(approvalId ? copy.quotes.sentBackReceipt : copy.quotes.rejectedReceipt)
      // the saved note or the decision changed what the card stands for
      await loadQuotes()
    } catch {
      setQuoteErrors((prev) => ({ ...prev, [targetId]: copy.quotes.actionError }))
    } finally {
      releaseLock(lockKey)
    }
  }

  async function handleConfirmFact(fact: PendingFactItem) {
    const lockKey = `fact-confirm:${fact.id}`
    if (!acquireLock(lockKey)) return
    setFactErrors((prev) => {
      const next = { ...prev }
      delete next[fact.id]
      return next
    })
    try {
      const res = await requestFetch(`/api/merchant/facts/${fact.id}/confirm`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      if (res.status === 401) {
        markSessionExpired()
        return
      }
      if (res.status === 409) {
        let reason: unknown
        try {
          reason = ((await res.json()) as { reason?: unknown }).reason
        } catch {}
        const evidence = typeof reason === 'string' && reason.startsWith('evidence_')
        if (evidence) setEvidenceFactIds((prev) => ({ ...prev, [fact.id]: true }))
        setFactErrors((prev) => ({ ...prev, [fact.id]: evidence ? copy.facts.evidenceError : copy.facts.conflictError }))
        return
      }
      if (!res.ok) {
        setFactErrors((prev) => ({ ...prev, [fact.id]: copy.facts.actionError }))
        return
      }
      setFactsState((prev) => (prev.status === 'ready' ? { status: 'ready', data: prev.data.filter((item) => item.id !== fact.id) } : prev))
      setFactConfirmedReceipt(`${copy.facts.confirmedReceiptPrefix}${fact.attributeKey}`)
    } catch {
      setFactErrors((prev) => ({ ...prev, [fact.id]: copy.facts.actionError }))
    } finally {
      releaseLock(lockKey)
    }
  }

  async function handleSubmitFactReject() {
    if (!factRejectTargetId || !factRejectReason) return
    const targetId = factRejectTargetId
    const lockKey = `fact-reject:${targetId}`
    if (!acquireLock(lockKey)) return
    setFactErrors((prev) => {
      const next = { ...prev }
      delete next[targetId]
      return next
    })
    try {
      const res = await requestFetch(`/api/merchant/facts/${targetId}/reject`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: factRejectReason }),
      })
      if (res.status === 401) {
        markSessionExpired()
        return
      }
      setFactRejectTargetId(null)
      setFactRejectReason(null)
      if (res.ok) {
        setFactsState((prev) => (prev.status === 'ready' ? { status: 'ready', data: prev.data.filter((item) => item.id !== targetId) } : prev))
        setFactRejectedReceipt(copy.facts.rejectedSavedReceipt)
      } else if (res.status === 404) {
        // Nothing was stored: keep the card, marked for this visit only.
        setFlaggedFactIds((prev) => ({ ...prev, [targetId]: true }))
        setFactRejectedReceipt(copy.facts.rejectedReceipt)
      } else {
        setFactErrors((prev) => ({ ...prev, [targetId]: copy.facts.actionError }))
      }
    } catch {
      setFactErrors((prev) => ({ ...prev, [targetId]: copy.facts.actionError }))
    } finally {
      releaseLock(lockKey)
    }
  }

  async function handleSitePreflight(releaseId: string) {
    const lockKey = 'site-preflight'
    if (!acquireLock(lockKey)) return
    setSiteError(null)
    try {
      const res = await requestFetch(`/api/releases/${releaseId}/qa-report`, {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (res.status === 401) {
        markSessionExpired()
        return
      }
      if (!res.ok) {
        setSiteError(copy.site.siteActionError)
        return
      }
      const data = (await res.json()) as {
        report?: {
          status?: string
          blockingCount?: number
          warningCount?: number
          findings?: QaFindingItem[]
        } | null
      }
      setPreflightReport({
        status: data.report?.status ?? 'PASSED',
        blockingCount: data.report?.blockingCount ?? 0,
        warningCount: data.report?.warningCount ?? 0,
        findings: data.report?.findings ?? [],
      })
    } catch {
      setSiteError(copy.site.siteActionError)
    } finally {
      releaseLock(lockKey)
    }
  }

  async function handleConfirmPublish() {
    const lockKey = 'site-publish'
    if (!acquireLock(lockKey)) return
    setSiteError(null)
    setQaBlockers([])
    try {
      const res = await requestFetch('/api/releases', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ locale: locale === 'en' ? 'en' : 'zh-CN' }),
      })
      if (res.status === 401) {
        markSessionExpired()
        return
      }
      const payload = (await res.json().catch(() => null)) as { ok: true; release: SiteReleaseItem } | { ok: false; findings?: QaFindingItem[] } | null
      if (res.status === 422 && payload && payload.ok === false) {
        setPublishSheetOpen(false)
        setQaBlockers(payload.findings ?? [])
        return
      }
      if (!res.ok || !payload || payload.ok !== true) {
        setPublishSheetOpen(false)
        setSiteError(copy.site.siteActionError)
        return
      }
      const promoted = payload.release
      setPublishSheetOpen(false)
      setSiteState((prev) => {
        const prevData = prev.status === 'ready' ? prev.data : { site: null, releases: [] }
        const nextReleases = [
          promoted,
          ...prevData.releases.filter((r) => r.id !== promoted.id).map((r) => (r.status === 'LIVE' ? { ...r, status: 'SUPERSEDED' } : r)),
        ]
        return {
          status: 'ready',
          data: {
            site: prevData.site
              ? { ...prevData.site, currentReleaseId: promoted.id }
              : {
                  id: 'site',
                  defaultLocale: locale === 'en' ? 'en' : 'zh-CN',
                  locales: [locale === 'en' ? 'en' : 'zh-CN'],
                  currentReleaseId: promoted.id,
                  draftPageCount: 0,
                },
            releases: nextReleases,
          },
        }
      })
      setPublishReceipt(`${copy.site.publishReceiptPrefix}v${promoted.version}`)
    } catch {
      setPublishSheetOpen(false)
      setSiteError(copy.site.siteActionError)
    } finally {
      releaseLock(lockKey)
    }
  }

  const isAnySyncing = Boolean(activeLocks['load:quotes'] || activeLocks['load:facts'] || activeLocks['load:site'])
  const tabs: readonly [ApprovalTabKey, string][] = [
    ['all', copy.tabs.all],
    ['quotes', copy.tabs.quotes],
    ['facts', copy.tabs.facts],
    ['site', copy.tabs.site],
  ]

  const showQuotes = may.quotes && (activeTab === 'all' || activeTab === 'quotes')
  const showFacts = may.facts && (activeTab === 'all' || activeTab === 'facts')
  const showSite = may.site && (activeTab === 'all' || activeTab === 'site')

  const siteData = siteState.status === 'ready' ? siteState.data : null
  const liveRelease =
    (siteData?.site?.currentReleaseId ? siteData.releases.find((r) => r.id === siteData.site?.currentReleaseId) : undefined) ??
    siteData?.releases.find((r) => ['LIVE', 'PUBLISHED'].includes(r.status.toUpperCase())) ??
    null
  const latestRelease = siteData?.releases[0] ?? null
  const preflightTarget = liveRelease ?? latestRelease
  const publishedTimeText = formatUtcTimestamp(liveRelease?.publishedAt ?? null, locale)

  const riskBadgeClass = (riskLevel: string) => {
    const upper = riskLevel.toUpperCase()
    if (upper === 'HIGH' || upper === 'CRITICAL') return 'bg-danger-soft text-danger'
    if (upper === 'MEDIUM') return 'bg-warn-soft text-warn'
    return 'bg-surface-muted text-ink-muted'
  }

  const riskBadgeText = (riskLevel: string) => {
    const upper = riskLevel.toUpperCase()
    if (upper === 'HIGH' || upper === 'CRITICAL') return copy.facts.riskLabels.HIGH
    if (upper === 'MEDIUM') return copy.facts.riskLabels.MEDIUM
    return copy.facts.riskLabels.LOW
  }

  const quoteKindText = (kind: string) => {
    const upper = kind.toUpperCase()
    if (upper === 'PROFORMA') return copy.quotes.kindLabels.PROFORMA
    if (upper === 'SAMPLE') return copy.quotes.kindLabels.SAMPLE
    return copy.quotes.kindLabels.QUOTE
  }

  const rejectSheet = buyerNote === null ? copy.quotes.rejectSheet : copy.quotes.buyerNoteSheet

  return (
    <div data-mobile-approval-workbench="" className="mx-auto w-full max-w-2xl min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Link
            href="/more"
            className="ui-interactive inline-flex min-h-11 shrink-0 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            ‹ {copy.backToMore}
          </Link>
          <h1 className="min-w-0 text-lg font-bold text-ink">{copy.workbenchTitle}</h1>
        </div>
        <Button type="button" data-approval-action="refresh" disabled={isAnySyncing} onClick={loadAll} className="min-h-11 shrink-0">
          {isAnySyncing ? copy.refreshingAction : copy.refreshAction}
        </Button>
      </div>

      <p className="text-xs leading-relaxed text-ink-muted">{copy.workbenchSubtitle}</p>

      {sessionExpired ? <MobileSessionExpiredBanner locale={locale} returnPath={currentPath} onOpenSheet={() => setSessionSheetOpen(true)} /> : null}

      <div
        role="tablist"
        aria-label={copy.tabsLabel}
        className="grid grid-cols-2 gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface p-1.5 sm:grid-cols-4"
      >
        {tabs
          .filter(([tabKey]) => tabKey === 'all' || may[tabKey])
          .map(([tabKey, label]) => {
            const selected = activeTab === tabKey
            return (
              <button
                key={tabKey}
                type="button"
                role="tab"
                data-approval-tab={tabKey}
                aria-selected={selected}
                onClick={() => setActiveTab(tabKey)}
                className={`ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] px-3 text-xs font-medium ${
                  selected ? 'bg-brand text-on-brand' : 'bg-canvas text-ink-muted hover:bg-surface-hover hover:text-ink'
                }`}
              >
                {label}
              </button>
            )
          })}
      </div>

      {/* 模块一：待审批报价与形式发票 */}
      {showQuotes ? (
        <section
          data-approval-section="quotes"
          aria-busy={quotesState.status === 'loading' ? 'true' : undefined}
          className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-0.5">
              <h2 className="text-base font-semibold text-ink">{copy.quotes.sectionTitle}</h2>
              <p className="text-xs leading-relaxed text-ink-muted">{copy.quotes.sectionSubtitle}</p>
            </div>
            <Link
              href="/quotes"
              className="ui-interactive inline-flex min-h-11 shrink-0 items-center rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-xs font-medium text-brand hover:bg-surface-hover hover:text-brand-strong"
            >
              {copy.desktopQuotesLink}
            </Link>
          </div>

          {quoteApprovedReceipt ? (
            <p
              data-approval-receipt="quote-approved"
              role="status"
              aria-live="polite"
              className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 text-xs font-medium text-ok"
            >
              {quoteApprovedReceipt}
            </p>
          ) : null}

          {buyerLinks.map((link) => (
            <BuyerLinkReceipt
              key={link.url}
              locale={locale}
              url={link.url}
              number={link.number}
              note={(locale === 'en' ? approvalsEn : approvalsZh).receipts.buyerLinkPassOn}
            />
          ))}

          {quoteRejectedReceipt ? (
            <p
              data-approval-receipt="quote-rejected"
              role="status"
              aria-live="polite"
              className="rounded-[var(--radius-control)] border border-info/30 bg-info-soft px-3.5 py-2.5 text-xs font-medium text-info"
            >
              {quoteRejectedReceipt}
            </p>
          ) : null}

          {quotesState.status === 'idle' ? (
            <p className="rounded-[var(--radius-control)] border border-dashed border-line bg-canvas px-3.5 py-4 text-xs text-ink-muted">{copy.idleHint}</p>
          ) : quotesState.status === 'loading' ? (
            <div className="space-y-2.5">
              <progress className="sr-only" aria-label={copy.loadingLabel} />
              <div className="h-24 animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" aria-hidden="true" />
            </div>
          ) : quotesState.status === 'forbidden' ? (
            <p
              data-section-forbidden="quotes"
              role="status"
              className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-4 text-xs text-ink-muted"
            >
              {copy.forbiddenNotice}
            </p>
          ) : quotesState.status === 'error' ? (
            <div className="space-y-2.5 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5">
              <p role="alert" className="text-xs text-danger">
                {copy.loadErrorNotice}
              </p>
              <Button type="button" variant="outline" data-retry-section="quotes" className="min-h-11" onClick={() => void loadQuotes()}>
                {copy.retrySectionAction}
              </Button>
            </div>
          ) : quotesState.data.length === 0 ? (
            <div data-quotes-empty="" className="rounded-[var(--radius-control)] border border-dashed border-line bg-canvas p-4">
              <p className="text-sm font-medium text-ink">{copy.quotes.emptyTitle}</p>
              <p className="mt-1 text-xs text-ink-muted">{copy.quotes.emptyBody}</p>
            </div>
          ) : (
            <div className="space-y-3">
              {quotesState.data.map((quote) => {
                const inspected = inspectedQuotes[quote.id]
                const hasUnpricedLine = Boolean(inspected?.lines?.some((line) => line.unitPriceMinor === null))
                const approving = Boolean(activeLocks[`quote-approve:${quote.id}`])
                const inspecting = Boolean(activeLocks[`quote-inspect:${quote.id}`])
                const quoteError = quoteErrors[quote.id]
                const incotermDisplay = quote.incoterm ? `${quote.incoterm}${quote.incotermPlace ? ` ${quote.incotermPlace}` : ''}` : copy.quotes.unsetValue
                const quoteRefDisplay = quote.number ?? quote.quoteNumber ?? draftQuoteName(locale, quote.id)
                const buyerTitle = [quote.buyerName, quote.buyerCompany].filter(Boolean).join(' · ')

                return (
                  <article
                    key={quote.id}
                    data-quote-approval-card={quote.id}
                    className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">
                        {quoteKindText(quote.kind)} · <span className="font-mono text-xs font-medium text-ink-muted">{quoteRefDisplay}</span>
                      </span>
                      <span className="rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">
                        {quote.sentBack ? copy.quotes.sentBackBadge : copy.quotes.draftBadge}
                      </span>
                    </div>
                    {quote.sentBack && quote.sentBackReason ? (
                      <p data-quote-sent-back-reason={quote.id} className="whitespace-pre-line text-xs text-warn [overflow-wrap:anywhere]">
                        {quote.sentBackReason}
                      </p>
                    ) : null}

                    <dl className="grid grid-cols-2 gap-2 text-xs">
                      <div data-quote-buyer={quote.id} className="col-span-2 min-w-0 rounded-[var(--radius-control)] bg-surface p-2.5">
                        <dt className="text-ink-muted">{copy.quotes.buyerLabel}</dt>
                        <dd className="mt-0.5 font-semibold text-ink [overflow-wrap:anywhere]">
                          {buyerTitle || quote.buyerEmail || copy.quotes.buyerUnlinked}
                          {buyerTitle && quote.buyerEmail ? <span className="mt-0.5 block font-normal text-ink-muted">{quote.buyerEmail}</span> : null}
                        </dd>
                      </div>
                      <div className="min-w-0 rounded-[var(--radius-control)] bg-surface p-2.5">
                        <dt className="text-ink-muted">{copy.quotes.amountLabel}</dt>
                        <dd className="mt-0.5 font-semibold tabular-nums text-ink">{formatMinorMoney(quote.currency, quote.totalMinor)}</dd>
                      </div>
                      <div className="min-w-0 rounded-[var(--radius-control)] bg-surface p-2.5">
                        <dt className="text-ink-muted">{copy.quotes.linesCountLabel}</dt>
                        <dd className="mt-0.5 font-semibold tabular-nums text-ink">{quote.lineCount}</dd>
                      </div>
                      <div className="min-w-0 rounded-[var(--radius-control)] bg-surface p-2.5">
                        <dt className="text-ink-muted">{copy.quotes.incotermLabel}</dt>
                        <dd className="mt-0.5 font-medium text-ink [overflow-wrap:anywhere]">{incotermDisplay}</dd>
                      </div>
                      <div className="min-w-0 rounded-[var(--radius-control)] bg-surface p-2.5">
                        <dt className="text-ink-muted">{copy.quotes.leadTimeLabel}</dt>
                        <dd className="mt-0.5 font-medium text-ink [overflow-wrap:anywhere]">{quote.leadTime ?? copy.quotes.unsetValue}</dd>
                      </div>
                      <div className="col-span-2 min-w-0 rounded-[var(--radius-control)] bg-surface p-2.5">
                        <dt className="text-ink-muted">{copy.quotes.paymentTermsLabel}</dt>
                        <dd className="mt-0.5 font-medium text-ink [overflow-wrap:anywhere]">{quote.paymentTerms ?? copy.quotes.unsetValue}</dd>
                      </div>
                    </dl>

                    {quote.notes ? (
                      <div data-quote-buyer-note={quote.id} className="rounded-[var(--radius-control)] bg-surface p-2.5 text-xs">
                        <p className="text-ink-muted">{copy.quotes.buyerNoteLabel}</p>
                        <p className="mt-0.5 whitespace-pre-line text-ink [overflow-wrap:anywhere]">{quote.notes}</p>
                      </div>
                    ) : null}

                    {inspected?.open ? (
                      <div data-quote-lines={quote.id} className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface p-3 text-xs">
                        {inspected.loading ? (
                          <p className="text-ink-muted">{copy.quotes.loadingLines}</p>
                        ) : (
                          <ul className="divide-y divide-line">
                            {(inspected.lines ?? []).map((line) => (
                              <li key={line.id} className="flex flex-wrap items-baseline justify-between gap-2 py-1.5 first:pt-0 last:pb-0">
                                <span className="min-w-0 flex-1 font-medium text-ink [overflow-wrap:anywhere]">
                                  {line.description} × {line.quantity} {line.unit ?? ''}
                                </span>
                                {line.unitPriceMinor === null ? (
                                  <span className="rounded bg-warn-soft px-2 py-0.5 font-medium text-warn">{copy.quotes.unpricedLineBadge}</span>
                                ) : (
                                  <span className="tabular-nums text-ink-muted">{formatMinorMoney(quote.currency, line.unitPriceMinor)}</span>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    ) : null}

                    {quoteError ? (
                      <p data-quote-error={quote.id} role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
                        {quoteError}
                      </p>
                    ) : null}

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <Button
                        type="button"
                        variant="outline"
                        data-quote-action="inspect"
                        data-quote-id={quote.id}
                        disabled={inspecting}
                        onClick={() => void handleInspectQuote(quote.id)}
                        className="min-h-11 w-full"
                      >
                        {inspected?.open ? copy.quotes.hideLinesAction : copy.quotes.inspectLinesAction}
                      </Button>
                      {quote.awaitingApproval && !may.sendQuote ? null : (
                        <Button
                          type="button"
                          variant="outline"
                          data-quote-action="reject"
                          data-quote-id={quote.id}
                          onClick={() => {
                            setQuoteRejectTargetId(quote.id)
                            setQuoteRejectReason(null)
                            const forBuyer = quote.awaitingApproval ? null : quote.notes
                            setBuyerNote(forBuyer)
                            setNoteVersion(quote.updatedAtIso ?? undefined)
                            setStoredNote(null)
                            setQuoteErrors(({ [quote.id]: _old, ...rest }) => rest)
                            setQuoteRejectNote(forBuyer ?? '')
                          }}
                          className="min-h-11 w-full"
                        >
                          {quote.awaitingApproval ? copy.quotes.rejectAction : copy.quotes.buyerNoteAction}
                        </Button>
                      )}
                      {may.sendQuote && quote.sellerNameMissing ? <SellerNameNotice locale={locale} /> : null}
                      {may.sendQuote && !quote.sentBack ? (
                        <Button
                          type="button"
                          data-quote-action="approve"
                          data-quote-id={quote.id}
                          disabled={approving || hasUnpricedLine}
                          aria-busy={approving ? 'true' : undefined}
                          onClick={() => void handleApproveQuote(quote)}
                          className="min-h-11 w-full"
                        >
                          {approving ? copy.quotes.approvingAction : copy.quotes.approveAction}
                        </Button>
                      ) : null}
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </section>
      ) : null}

      {/* 模块二：待确认发布事实 */}
      {showFacts ? (
        <section
          data-approval-section="facts"
          aria-busy={factsState.status === 'loading' ? 'true' : undefined}
          className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-0.5">
            <h2 className="text-base font-semibold text-ink">{copy.facts.sectionTitle}</h2>
            <p className="text-xs leading-relaxed text-ink-muted">{copy.facts.sectionSubtitle}</p>
          </div>

          {factConfirmedReceipt ? (
            <p
              data-approval-receipt="fact-confirmed"
              role="status"
              aria-live="polite"
              className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 text-xs font-medium text-ok"
            >
              {factConfirmedReceipt}
            </p>
          ) : null}

          {factRejectedReceipt ? (
            <p
              data-approval-receipt="fact-rejected"
              role="status"
              aria-live="polite"
              className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3.5 py-2.5 text-xs font-medium text-warn"
            >
              {factRejectedReceipt}
            </p>
          ) : null}

          {factsState.status === 'idle' ? (
            <p className="rounded-[var(--radius-control)] border border-dashed border-line bg-canvas px-3.5 py-4 text-xs text-ink-muted">{copy.idleHint}</p>
          ) : factsState.status === 'loading' ? (
            <div className="space-y-2.5">
              <progress className="sr-only" aria-label={copy.loadingLabel} />
              <div className="h-20 animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" aria-hidden="true" />
            </div>
          ) : factsState.status === 'forbidden' ? (
            <p
              data-section-forbidden="facts"
              role="status"
              className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-4 text-xs text-ink-muted"
            >
              {copy.forbiddenNotice}
            </p>
          ) : factsState.status === 'error' ? (
            <div className="space-y-2.5 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5">
              <p role="alert" className="text-xs text-danger">
                {copy.loadErrorNotice}
              </p>
              <Button type="button" variant="outline" data-retry-section="facts" className="min-h-11" onClick={() => void loadFacts()}>
                {copy.retrySectionAction}
              </Button>
            </div>
          ) : factsState.data.length === 0 ? (
            <div data-facts-empty="" className="rounded-[var(--radius-control)] border border-dashed border-line bg-canvas p-4">
              <p className="text-sm font-medium text-ink">{copy.facts.emptyTitle}</p>
              <p className="mt-1 text-xs text-ink-muted">{copy.facts.emptyBody}</p>
            </div>
          ) : (
            <div className="space-y-3">
              {factsState.data.map((fact) => {
                const confirming = Boolean(activeLocks[`fact-confirm:${fact.id}`])
                const flagged = Boolean(flaggedFactIds[fact.id])
                const factError = factErrors[fact.id]
                const subjectText = fact.subjectLabel ?? (fact.subjectType === 'COMPANY' ? copy.facts.companySubject : fact.subjectType)

                return (
                  <article
                    key={fact.id}
                    data-fact-approval-card={fact.id}
                    data-fact-flagged={flagged ? 'true' : undefined}
                    className="min-w-0 space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-ink [overflow-wrap:anywhere]">{fact.attributeKey}</span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {flagged ? (
                          <span className="rounded-[var(--radius-pill)] bg-warn-soft px-2 py-0.5 text-xs font-medium text-warn">{copy.facts.flaggedBadge}</span>
                        ) : null}
                        <span className={`rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${riskBadgeClass(fact.riskLevel)}`}>
                          {riskBadgeText(fact.riskLevel)}
                        </span>
                      </div>
                    </div>

                    <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{shownFactValue(fact.valueDisplay, locale)}</p>
                    <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                      {subjectText} · {fact.validUntil ? `${copy.facts.validUntilPrefix}${fact.validUntil}` : copy.facts.longTermValid}
                    </p>

                    {factError ? (
                      <p data-fact-error={fact.id} role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
                        {factError}
                      </p>
                    ) : null}
                    {evidenceFactIds[fact.id] ? (
                      <Link href={evidenceHref(fact.id)} className="inline-flex min-h-11 items-center text-xs font-medium text-brand underline">
                        {copy.facts.addEvidence}
                      </Link>
                    ) : null}

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <Button
                        type="button"
                        variant="outline"
                        data-fact-action="reject"
                        data-fact-id={fact.id}
                        onClick={() => {
                          setFactRejectTargetId(fact.id)
                          setFactRejectReason(null)
                        }}
                        className="min-h-11 w-full"
                      >
                        {copy.facts.rejectAction}
                      </Button>
                      <Button
                        type="button"
                        data-fact-action="confirm"
                        data-fact-id={fact.id}
                        disabled={confirming}
                        aria-busy={confirming ? 'true' : undefined}
                        onClick={() => void handleConfirmFact(fact)}
                        className="min-h-11 w-full"
                      >
                        {confirming ? copy.facts.confirmingAction : copy.facts.confirmAction}
                      </Button>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </section>
      ) : null}

      {/* 模块三：站点线上状态与快捷动作 */}
      {showSite ? (
        <section
          data-approval-section="site"
          data-site-automation-state={automationPaused ? (persistAutomation ? 'paused' : 'paused_preview') : 'running'}
          aria-busy={siteState.status === 'loading' ? 'true' : undefined}
          className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-ink">{copy.site.sectionTitle}</h2>
                <span
                  hidden={persistAutomation && automationSwitch === null}
                  className={`rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${
                    automationPaused ? 'bg-warn-soft text-warn' : 'bg-ok-soft text-ok'
                  }`}
                >
                  {automationPaused
                    ? persistAutomation
                      ? copy.site.automationStoppedBadge
                      : copy.site.automationPausedBadge
                    : copy.site.automationRunningBadge}
                </span>
              </div>
              <p className="text-xs leading-relaxed text-ink-muted">{copy.site.sectionSubtitle}</p>
            </div>
          </div>

          {siteState.status === 'idle' ? (
            <p className="rounded-[var(--radius-control)] border border-dashed border-line bg-canvas px-3.5 py-4 text-xs text-ink-muted">{copy.idleHint}</p>
          ) : siteState.status === 'loading' ? (
            <div className="space-y-2.5">
              <progress className="sr-only" aria-label={copy.loadingLabel} />
              <div className="h-24 animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" aria-hidden="true" />
            </div>
          ) : siteState.status === 'forbidden' ? (
            <p
              data-section-forbidden="site"
              role="status"
              className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-4 text-xs text-ink-muted"
            >
              {copy.forbiddenNotice}
            </p>
          ) : siteState.status === 'error' ? (
            <div className="space-y-2.5 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5">
              <p role="alert" className="text-xs text-danger">
                {copy.loadErrorNotice}
              </p>
              <Button type="button" variant="outline" data-retry-section="site" className="min-h-11" onClick={() => void loadSite()}>
                {copy.retrySectionAction}
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              <dl className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
                  <dt className="text-ink-muted">{copy.site.liveVersionLabel}</dt>
                  <dd data-site-live-version="" className="mt-1 text-base font-semibold text-ink">
                    {liveRelease ? `v${liveRelease.version}` : copy.site.notPublished}
                  </dd>
                  {publishedTimeText ? (
                    <p className="mt-0.5 text-ink-muted">
                      {copy.site.publishedAtLabel}
                      {publishedTimeText}
                    </p>
                  ) : null}
                </div>
                <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
                  <dt className="text-ink-muted">{copy.site.draftPagesLabel}</dt>
                  <dd data-site-draft-count="" className="mt-1 text-base font-semibold tabular-nums text-ink">
                    {siteData?.site?.draftPageCount ?? 0}
                  </dd>
                  <p data-site-blocker-count="" className="mt-0.5 text-ink-muted">
                    {copy.site.blockersLabel}: {latestRelease?.blockingCount ?? 0}
                  </p>
                </div>
                <div className="col-span-2 min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
                  <dt className="text-ink-muted">{copy.site.localesLabel}</dt>
                  <dd className="mt-0.5 font-medium text-ink">{siteData?.site?.locales.join(', ') || '—'}</dd>
                </div>
              </dl>

              {preflightReport ? (
                <div
                  data-site-receipt="preflight"
                  role="status"
                  aria-live="polite"
                  className="space-y-1.5 rounded-[var(--radius-control)] border border-info/30 bg-info-soft p-3 text-xs text-ink"
                >
                  <p className="font-semibold text-info">
                    {copy.site.preflightReceiptPrefix}
                    {preflightReport.status}
                  </p>
                  {preflightReport.findings.length === 0 ? (
                    <p className="text-ink-muted">{copy.site.preflightZeroFindings}</p>
                  ) : (
                    <ul className="space-y-1">
                      {preflightReport.findings.map((f) => (
                        <li key={f.id} className="[overflow-wrap:anywhere]">
                          [{f.severity}] {f.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : null}

              {publishReceipt ? (
                <p
                  data-site-receipt="publish"
                  role="status"
                  aria-live="polite"
                  className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 text-xs font-medium text-ok"
                >
                  {publishReceipt}
                </p>
              ) : null}

              {qaBlockers.length > 0 ? (
                <div
                  data-site-qa-blocked=""
                  role="alert"
                  className="space-y-2 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft p-3.5 text-xs text-ink"
                >
                  <p className="font-semibold text-danger">{copy.site.qaBlockedTitle}</p>
                  <ul className="space-y-1">
                    {qaBlockers.map((finding) => (
                      <li key={finding.id} className="[overflow-wrap:anywhere]">
                        • {finding.message}
                      </li>
                    ))}
                  </ul>
                  <Link
                    href={translationsMissing ? '/site/languages' : '/facts'}
                    className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-brand hover:bg-surface-hover"
                  >
                    {translationsMissing ? copy.site.openLanguagesFixLink : copy.site.openFactsFixLink}
                  </Link>
                </div>
              ) : null}

              {siteError ? (
                <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
                  {siteError}
                </p>
              ) : null}

              {automationPaused && automationReceiptShown ? (
                <div
                  data-site-receipt="automation"
                  role="status"
                  aria-live="polite"
                  className="space-y-2 rounded-[var(--radius-control)] border border-warn/35 bg-warn-soft p-3 text-xs text-ink"
                >
                  <p className="leading-relaxed">{persistAutomation ? copy.site.automationSheet.storedReceipt : copy.site.automationSheet.pausedReceipt}</p>
                  <Link
                    href="/automation"
                    className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-brand hover:bg-surface-hover"
                  >
                    {copy.site.automationSheet.openAutomationLink}
                  </Link>
                </div>
              ) : null}

              {automationError ? (
                <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
                  {copy.site.automationError}
                </p>
              ) : null}

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Button
                  type="button"
                  variant="outline"
                  data-site-action="preflight"
                  disabled={!preflightTarget || Boolean(activeLocks['site-preflight'])}
                  onClick={() => {
                    if (preflightTarget) void handleSitePreflight(preflightTarget.id)
                  }}
                  className="min-h-11 w-full"
                >
                  {activeLocks['site-preflight'] ? copy.site.preflightingAction : copy.site.preflightAction}
                </Button>
                <Button
                  type="button"
                  data-site-action="open-publish"
                  disabled={Boolean(activeLocks['site-publish'])}
                  onClick={() => setPublishSheetOpen(true)}
                  className="min-h-11 w-full"
                >
                  {activeLocks['site-publish'] ? copy.site.publishingAction : copy.site.publishAction}
                </Button>
                {persistAutomation && automationSwitch?.canManage === false ? (
                  <p data-automation-readonly="" className="flex min-h-11 items-center text-xs text-ink-muted">
                    {copy.site.automationReadOnly}
                  </p>
                ) : automationPaused ? (
                  <Button
                    type="button"
                    variant="outline"
                    data-site-action="resume-automation"
                    disabled={Boolean(activeLocks.automation) || automationSwitch?.platformPaused}
                    onClick={() => void handleAutomation(false)}
                    className="min-h-11 w-full"
                  >
                    {copy.site.resumeAutomationAction}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="danger"
                    data-site-action="pause-automation"
                    disabled={persistAutomation && automationSwitch === null}
                    onClick={() => setAutomationSheetOpen(true)}
                    className="min-h-11 w-full"
                  >
                    {copy.site.pauseAutomationAction}
                  </Button>
                )}
                <Link
                  href="/site/releases"
                  className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 text-xs font-medium text-brand hover:bg-surface-hover hover:text-brand-strong"
                >
                  {copy.desktopReleasesLink}
                </Link>
              </div>
            </div>
          )}
        </section>
      ) : null}

      {/* 底部弹层 1：退回报价草稿调整 */}
      <ActionSheet
        open={quoteRejectTargetId !== null}
        onOpenChange={(open) => {
          if (!open) setQuoteRejectTargetId(null)
        }}
        title={rejectSheet.title}
        description={rejectSheet.description}
        closeLabel={rejectSheet.closeLabel}
        cancelLabel={rejectSheet.cancelLabel}
      >
        <div data-reject-sheet="quote" className="space-y-3">
          {quoteRejectTargetId && quoteErrors[quoteRejectTargetId] ? (
            <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
              {quoteErrors[quoteRejectTargetId]}
            </p>
          ) : null}
          <div role="radiogroup" aria-label={rejectSheet.reasonGroupLabel} className="space-y-2">
            {QUOTE_REJECT_REASON_CODES.map((code) => {
              const checked = quoteRejectReason === code
              return (
                // biome-ignore lint/a11y/useSemanticElements: 保持 >=44px 卡片式单选按钮触控目标与高对比度选中态
                <button
                  key={code}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  data-quote-reject-reason={code}
                  onClick={() => {
                    setQuoteRejectReason(code)
                    // for the buyer's note a choice is a ready sentence, put into an empty box only
                    if (buyerNote !== null) setQuoteRejectNote((text) => text || rejectSheet.reasons[code])
                  }}
                  className={`ui-interactive flex min-h-11 w-full items-center rounded-[var(--radius-control)] border px-3 py-2 text-left text-xs font-medium ${
                    checked ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-canvas text-ink hover:bg-surface-hover'
                  }`}
                >
                  {rejectSheet.reasons[code]}
                </button>
              )
            })}
          </div>

          {buyerNote !== null && storedNote !== null ? (
            <div data-note-stored="" className="space-y-1 rounded-[var(--radius-control)] border border-warn/35 bg-warn-soft px-3 py-2 text-xs text-ink">
              <p className="font-semibold">{copy.quotes.noteStoredLabel}</p>
              <p className="whitespace-pre-line [overflow-wrap:anywhere]">{storedNote || copy.quotes.noteStoredEmpty}</p>
            </div>
          ) : null}
          {buyerNote !== null && quoteRejectTargetId && quoteErrors[quoteRejectTargetId] ? (
            <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger [overflow-wrap:anywhere]">
              {quoteErrors[quoteRejectTargetId]}
            </p>
          ) : null}

          <div className="space-y-1.5">
            <label htmlFor={rejectNoteInputId} className="block text-xs font-medium text-ink">
              {rejectSheet.noteLabel}
            </label>
            <textarea
              id={rejectNoteInputId}
              data-quote-reject-note=""
              rows={2}
              required={buyerNote === null}
              value={quoteRejectNote}
              placeholder={rejectSheet.notePlaceholder}
              onChange={(event) => setQuoteRejectNote(event.target.value)}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-canvas px-3 py-2 text-sm text-ink"
            />
          </div>

          {buyerNote === null && !quoteRejectNote.trim() ? (
            <p id={rejectHintId} data-quote-reject-hint="" className="text-xs text-ink-muted">
              {copy.quotes.rejectSheet.noteRequiredHint}
            </p>
          ) : null}
          <Button
            type="button"
            data-quote-reject-submit=""
            aria-describedby={buyerNote === null && !quoteRejectNote.trim() ? rejectHintId : undefined}
            disabled={
              (buyerNote === null ? !quoteRejectNote.trim() : quoteRejectNote.trim() === buyerNote.trim()) ||
              Boolean(quoteRejectTargetId && activeLocks[`quote-reject:${quoteRejectTargetId}`])
            }
            onClick={() => void handleSubmitQuoteReject()}
            className="min-h-11 w-full"
          >
            {quoteRejectTargetId && activeLocks[`quote-reject:${quoteRejectTargetId}`] ? rejectSheet.submittingAction : rejectSheet.submitAction}
          </Button>
        </div>
      </ActionSheet>

      {/* 底部弹层 2：标记待审事实问题 */}
      <ActionSheet
        open={factRejectTargetId !== null}
        onOpenChange={(open) => {
          if (!open) setFactRejectTargetId(null)
        }}
        title={copy.facts.rejectSheet.title}
        description={copy.facts.rejectSheet.description}
        closeLabel={copy.facts.rejectSheet.closeLabel}
        cancelLabel={copy.facts.rejectSheet.cancelLabel}
      >
        <div className="space-y-3">
          <div role="radiogroup" aria-label={copy.facts.rejectSheet.reasonGroupLabel} className="space-y-2">
            {FACT_REJECT_REASON_CODES.map((code) => {
              const checked = factRejectReason === code
              return (
                // biome-ignore lint/a11y/useSemanticElements: 保持 >=44px 卡片式单选按钮触控目标与高对比度选中态
                <button
                  key={code}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  data-fact-reject-reason={code}
                  onClick={() => setFactRejectReason(code)}
                  className={`ui-interactive flex min-h-11 w-full items-center rounded-[var(--radius-control)] border px-3 py-2 text-left text-xs font-medium ${
                    checked ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-canvas text-ink hover:bg-surface-hover'
                  }`}
                >
                  {copy.facts.rejectSheet.reasons[code]}
                </button>
              )
            })}
          </div>

          <Button type="button" data-fact-reject-submit="" disabled={!factRejectReason} onClick={handleSubmitFactReject} className="min-h-11 w-full">
            {copy.facts.rejectSheet.submitAction}
          </Button>
        </div>
      </ActionSheet>

      {/* 底部弹层 3：受控站点发布二次确认 */}
      <ActionSheet
        open={publishSheetOpen}
        onOpenChange={setPublishSheetOpen}
        title={copy.site.publishSheet.title}
        description={copy.site.publishSheet.description}
        closeLabel={copy.site.publishSheet.closeLabel}
        cancelLabel={copy.site.publishSheet.cancelLabel}
      >
        {askDraftNotices && publishSheetOpen ? <MobileDraftNotices locale={locale} /> : null}
        <Button
          type="button"
          data-site-action="confirm-publish"
          disabled={Boolean(activeLocks['site-publish'])}
          onClick={() => void handleConfirmPublish()}
          className="min-h-11 w-full"
        >
          {activeLocks['site-publish'] ? copy.site.publishingAction : copy.site.publishSheet.confirmAction}
        </Button>
      </ActionSheet>

      {/* 底部弹层 4：暂停自动化安全二次确认 */}
      <ActionSheet
        open={automationSheetOpen}
        onOpenChange={setAutomationSheetOpen}
        title={copy.site.automationSheet.title}
        description={persistAutomation ? copy.site.automationSheet.storedDescription : copy.site.automationSheet.description}
        closeLabel={copy.site.automationSheet.closeLabel}
        cancelLabel={copy.site.automationSheet.cancelLabel}
      >
        <ul className="list-disc space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas py-2.5 pr-3 pl-7 text-xs text-ink">
          {AUTOMATION_SCOPE_KEYS.map((scopeKey) => (
            <li key={scopeKey}>{copy.site.automationSheet.scopes[scopeKey]}</li>
          ))}
        </ul>
        <Button
          type="button"
          variant="danger"
          data-automation-action="confirm-pause"
          disabled={Boolean(activeLocks.automation)}
          onClick={() => void handleAutomation(true)}
          className="min-h-11 w-full"
        >
          {copy.site.automationSheet.confirmAction}
        </Button>
      </ActionSheet>

      {/* 底部弹层 5：401 会话过期重登提示弹层 */}
      <MobileSessionExpiredSheet open={sessionSheetOpen} onOpenChange={setSessionSheetOpen} locale={locale} returnPath={currentPath} />
    </div>
  )
}

/** Read when the sheet opens, not with the whole screen. */
function MobileDraftNotices({ locale }: { readonly locale: string }) {
  return <DraftNoticeList locale={locale} state={useDraftNotices(locale)} />
}
