'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:3] · M09 手机报价单移动审批与快捷样品收款单（57:250）。
// 实连 /api/merchant/quotes（GET）、/api/merchant/quotes/[quoteId]（GET/PATCH）、/api/merchant/quotes/[quoteId]/send（POST）；
// 默认 autoLoad=false 保持既有样品单预览零请求锁测 100% 兼容，页面级路由默认开启 autoLoad；
// 零假业务数据，所有交互控件 min-h-11（>=44px），390×844 min-w-0 + [overflow-wrap:anywhere] 零横向溢出。
import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ListCap, listQuery, pageNumber } from '@/components/list-cap'
import type { MobileViewState } from '@/components/mobile/view-state'
import { BuyerLinkReceipt } from '@/components/sales/buyer-link-receipt'
import { Button } from '@/components/ui/button'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { QuoteRevisionDraftDialog, QuoteSendConfirmDialog, type StoredNote } from './quote-send-dialogs'
import {
  evaluateMobileQuoteGuards,
  formatIsoDateShort,
  formatMinorCurrency,
  formatRecipientDisplay,
  formatTradeTerms,
  type MobilePayoutAccountItem,
  type MobileQuoteLineItem,
  type MobileQuoteSummaryItem,
  type PriceExpiryRiskKind,
  parseMobileQuoteDetailPayload,
  parseMobileQuotesSnapshot,
  parseQuoteSummaryItem,
} from './quote-send-model'

type SampleCurrency = 'USD' | 'EUR' | 'MYR'

interface QuoteDetailState {
  readonly loading: boolean
  readonly error: boolean
  readonly lines: readonly MobileQuoteLineItem[] | null
  readonly approvalId?: string | null
  readonly waiting?: boolean
}

export interface MobileQuotesViewProps {
  readonly locale: string
  readonly initialState?: MobileViewState
  readonly autoLoad?: boolean
  readonly canSendQuote?: boolean
  /** false hides revising and the sample order form (quote.create); the server refuses the same */
  readonly canCreate?: boolean
  /** false hides approve-and-send (quote.send) */
  readonly canApprove?: boolean
  readonly roleLabel?: string
}

export function MobileQuotesView({
  locale,
  initialState = 'empty',
  autoLoad = false,
  canSendQuote = true,
  canCreate = true,
  canApprove = true,
  roleLabel,
}: MobileQuotesViewProps) {
  const copy = locale === 'en' ? en : zhCN
  const [viewState, setViewState] = useState<MobileViewState>(initialState)

  // 真实待审报价队列与明细状态
  const [pendingQuotes, setPendingQuotes] = useState<readonly MobileQuoteSummaryItem[]>([])
  const [listInfo, setListInfo] = useState({ shown: 0, total: 0, page: 1, query: '' })
  const [payoutAccounts, setPayoutAccounts] = useState<readonly MobilePayoutAccountItem[]>([])
  const [selectedQuoteId, setSelectedQuoteId] = useState<string | null>(null)
  const [detailsById, setDetailsById] = useState<Readonly<Record<string, QuoteDetailState>>>({})
  const [syncingList, setSyncingList] = useState(false)
  const [apiForbiddenForContext, setApiForbiddenForContext] = useState<string | null>(null)

  const authContextKey = `${locale}:${String(canSendQuote)}`

  // 发送确认弹层与退回修订草稿弹层状态
  const [sendDialogOpen, setSendDialogOpen] = useState(false)
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)
  const [sentQuoteNumber, setSentQuoteNumber] = useState<string | null>(null)
  // Each link is returned only once, so all of them stay until the page is left.
  const [buyerLinks, setBuyerLinks] = useState<readonly { readonly number: string; readonly url: string }[]>([])

  const [revisionDialogOpen, setRevisionDialogOpen] = useState(false)
  const [savingRevision, setSavingRevision] = useState(false)
  const [revisionError, setRevisionError] = useState<string | null>(null)
  const [storedNote, setStoredNote] = useState<StoredNote | null>(null)
  const [revisionSavedQuoteId, setRevisionSavedQuoteId] = useState<string | null>(null)
  const [sentBackQuoteId, setSentBackQuoteId] = useState<string | null>(null)

  // 同步互斥锁：防快速连点幂等保护 + 请求世代号防竞态
  const inFlightRef = useRef<Set<string>>(new Set())
  const listReqSeqRef = useRef(0)
  const hasAttemptedFetchRef = useRef(false)
  const hasLoadedQueueRef = useRef(false)

  // 快捷样品收款单草稿计算状态（100% 保持既有锁测行为）
  const [currency, setCurrency] = useState<SampleCurrency>('USD')
  const [sampleItem, setSampleItem] = useState('')
  const [sampleFee, setSampleFee] = useState('0')
  const [courierFee, setCourierFee] = useState('0')
  const [itemError, setItemError] = useState<string | null>(null)
  const [feeError, setFeeError] = useState<string | null>(null)
  const [draftSummary, setDraftSummary] = useState<{ item: string; total: string } | null>(null)

  useEffect(() => {
    if (!autoLoad) {
      setViewState(initialState)
    }
  }, [autoLoad, initialState])

  const loadQuoteDetail = useCallback(
    async (quoteId: string) => {
      const lockKey = `detail:${quoteId}`
      if (inFlightRef.current.has(lockKey)) return
      inFlightRef.current.add(lockKey)

      setDetailsById((prev) => ({
        ...prev,
        [quoteId]: { ...prev[quoteId], loading: true, error: false, lines: prev[quoteId]?.lines ?? null },
      }))

      try {
        const res = await fetch(`/api/merchant/quotes/${quoteId}`, {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
        })
        if (res.status === 403) {
          setApiForbiddenForContext(authContextKey)
          setDetailsById((prev) => ({
            ...prev,
            [quoteId]: { loading: false, error: false, lines: prev[quoteId]?.lines ?? [] },
          }))
          return
        }
        if (!res.ok) {
          setDetailsById((prev) => ({
            ...prev,
            [quoteId]: { loading: false, error: true, lines: null },
          }))
          return
        }
        const parsed = parseMobileQuoteDetailPayload(await res.json())
        if (!parsed) {
          setDetailsById((prev) => ({
            ...prev,
            [quoteId]: { loading: false, error: true, lines: null },
          }))
          return
        }
        if (parsed.quote) {
          const detailedQuote = parsed.quote
          // a note just saved stays on screen when a reading comes back without one
          setPendingQuotes((prev) =>
            prev.map((q) =>
              // a stored quote says when it has no note any more
              q.id === quoteId ? { ...q, ...detailedQuote, notes: detailedQuote.updatedAtIso ? detailedQuote.notes : (detailedQuote.notes ?? q.notes) } : q,
            ),
          )
        }
        setDetailsById((prev) => ({
          ...prev,
          [quoteId]: { loading: false, error: false, lines: parsed.lines, approvalId: parsed.approvalId, waiting: parsed.waiting },
        }))
      } catch {
        setDetailsById((prev) => ({
          ...prev,
          [quoteId]: { loading: false, error: true, lines: null },
        }))
      } finally {
        inFlightRef.current.delete(lockKey)
      }
    },
    [authContextKey],
  )

  const loadQuotes = useCallback(async () => {
    hasAttemptedFetchRef.current = true
    listReqSeqRef.current += 1
    const seq = listReqSeqRef.current
    setSyncingList(true)
    if (!hasLoadedQueueRef.current) {
      setViewState('loading')
    }

    try {
      const asked = listQuery()
      const res = await fetch(`/api/merchant/quotes${asked}`, {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (seq !== listReqSeqRef.current) return
      if (res.status === 403) {
        setApiForbiddenForContext(authContextKey)
        hasLoadedQueueRef.current = true
        setPendingQuotes([])
        setPayoutAccounts([])
        setSelectedQuoteId(null)
        setViewState('empty')
        return
      }
      if (!res.ok) {
        hasLoadedQueueRef.current = false
        setPendingQuotes([])
        setSelectedQuoteId(null)
        setViewState('error')
        return
      }
      const payload: unknown = await res.json()
      const snapshot = parseMobileQuotesSnapshot(payload)
      if (seq !== listReqSeqRef.current) return
      if (!snapshot) {
        hasLoadedQueueRef.current = false
        setPendingQuotes([])
        setSelectedQuoteId(null)
        setViewState('error')
        return
      }

      hasLoadedQueueRef.current = true
      setPendingQuotes(snapshot.pendingQuotes)
      setPayoutAccounts(snapshot.payoutAccounts)
      const list = payload as { quotes: unknown[]; quoteTotal?: number }
      const address = new URLSearchParams(asked)
      setListInfo({
        shown: list.quotes.length,
        total: list.quoteTotal ?? list.quotes.length,
        page: pageNumber(address.get('page')),
        query: address.get('q') ?? '',
      })
      setDetailsById({})
      setViewState('empty')

      const firstQuote = snapshot.pendingQuotes[0] ?? null
      setSelectedQuoteId(firstQuote ? firstQuote.id : null)
      if (firstQuote) {
        void loadQuoteDetail(firstQuote.id)
      }
    } catch {
      if (seq !== listReqSeqRef.current) return
      hasLoadedQueueRef.current = false
      setPendingQuotes([])
      setSelectedQuoteId(null)
      setViewState('error')
    } finally {
      if (seq === listReqSeqRef.current) {
        setSyncingList(false)
      }
    }
  }, [authContextKey, loadQuoteDetail])

  useEffect(() => {
    if (!autoLoad) return
    hasLoadedQueueRef.current = false
    setSentQuoteNumber(null)
    setRevisionSavedQuoteId(null)
    setSentBackQuoteId(null)
    setSendDialogOpen(false)
    setRevisionDialogOpen(false)
    setSendError(null)
    setRevisionError(null)
    void loadQuotes()
  }, [autoLoad, loadQuotes])

  // a quote that was sent back waits for nobody
  const waitingCount = pendingQuotes.filter((item) => !item.sentBack).length

  const activeQuote = useMemo(() => {
    if (pendingQuotes.length === 0) return null
    return pendingQuotes.find((q) => q.id === selectedQuoteId) ?? pendingQuotes[0] ?? null
  }, [pendingQuotes, selectedQuoteId])

  const activeDetail = activeQuote ? detailsById[activeQuote.id] : undefined
  const activeLines = activeDetail?.lines ?? null
  // a request waits for this member: both buttons answer it, through the same endpoint as the desktop
  const approvalId = activeDetail?.approvalId ?? null
  const apiForbidden = apiForbiddenForContext === authContextKey
  const permissionDenied = !canSendQuote || apiForbidden

  const guards = useMemo(
    () =>
      evaluateMobileQuoteGuards({
        quote: activeQuote,
        lines: activeLines,
        permissionDenied,
      }),
    [activeLines, activeQuote, permissionDenied],
  )

  function resolvePriceExpiryMessage(risk: PriceExpiryRiskKind): string | null {
    if (risk === 'combined') return copy.guards.priceExpiryCombined
    if (risk === 'expired') return copy.guards.priceExpiryExpired
    if (risk === 'variant') return copy.guards.priceExpiryVariant
    return null
  }

  const priceExpiryMessage = resolvePriceExpiryMessage(guards.priceExpiryRisk)

  function resolveKindLabel(kind: string): string {
    const upper = kind.toUpperCase()
    if (upper === 'PROFORMA') return copy.kindLabels.proforma
    if (upper === 'SAMPLE') return copy.kindLabels.sample
    return copy.kindLabels.quote
  }

  const primaryPayoutAccount = useMemo(() => {
    // Sending attaches an account only when exactly one active account has the quote currency.
    const matches = payoutAccounts.filter((a) => a.currency === activeQuote?.currency)
    return matches.length === 1 ? (matches[0] ?? null) : null
  }, [activeQuote, payoutAccounts])

  function handleSelectQuote(quoteId: string) {
    setSelectedQuoteId(quoteId)
    setSendError(null)
    setRevisionError(null)
    const existing = detailsById[quoteId]
    if (!existing || (existing.lines === null && !existing.loading)) {
      void loadQuoteDetail(quoteId)
    }
  }

  function handleOpenSendConfirm() {
    if (!activeQuote || !guards.canSend || sending || savingRevision) return
    setSendError(null)
    setSendDialogOpen(true)
  }

  const decide = (id: string, body: { readonly decision: 'APPROVE' } | { readonly decision: 'REJECT'; readonly reason: string }) =>
    fetch(`/api/merchant/workflows/approvals/${encodeURIComponent(id)}`, {
      method: 'POST',
      mode: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })

  async function handleConfirmSendQuote() {
    if (!activeQuote || !guards.canSend || activeDetail?.loading) return
    const quoteId = activeQuote.id
    const lockKey = `send:${quoteId}`
    if (inFlightRef.current.has(lockKey)) return
    inFlightRef.current.add(lockKey)
    setSending(true)
    setSendError(null)

    try {
      const res = approvalId
        ? await decide(approvalId, { decision: 'APPROVE' })
        : await fetch(`/api/merchant/quotes/${quoteId}/send`, {
            method: 'POST',
            mode: 'same-origin',
            cache: 'no-store',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ expectedUpdatedAt: activeQuote.updatedAtIso ?? undefined }),
          })
      if (res.status === 403) {
        setApiForbiddenForContext(authContextKey)
        setSendDialogOpen(false)
        return
      }
      const payload = (await res.json().catch(() => null)) as { quote?: unknown; buyerViewUrl?: string; reason?: string } | null
      if (!res.ok) {
        setSendError(
          payload?.reason === 'expired_validity'
            ? copy.guards.sendExpiredValidityError
            : payload?.reason === 'payment_open'
              ? copy.guards.sendPaymentOpenError
              : res.status === 409
                ? copy.guards.sendChangedError
                : copy.guards.sendActionError,
        )
        // changed, decided or withdrawn in the meantime: read again what is there now
        if (approvalId || res.status === 409) void loadQuoteDetail(quoteId)
        return
      }
      // the approval answer carries the link only: the issued number is read from the quote
      if (approvalId && payload) {
        const read = await fetch(`/api/merchant/quotes/${quoteId}`, { mode: 'same-origin', cache: 'no-store' }).catch(() => null)
        payload.quote = read?.ok ? ((await read.json().catch(() => null)) as { quote?: unknown } | null)?.quote : undefined
      }
      const issued = payload?.quote ? parseQuoteSummaryItem(payload.quote) : null
      const assignedNumber = issued?.number ?? activeQuote.number ?? quoteId
      setSendDialogOpen(false)
      setSentQuoteNumber(assignedNumber)
      const buyerViewUrl = payload?.buyerViewUrl
      if (buyerViewUrl && /^https?:\/\//i.test(buyerViewUrl)) setBuyerLinks((prev) => [{ number: assignedNumber, url: buyerViewUrl }, ...prev])
      setRevisionSavedQuoteId((prev) => (prev === quoteId ? null : prev))
      setPendingQuotes((prev) => {
        const remaining = prev.filter((item) => item.id !== quoteId)
        const nextQuote = remaining[0] ?? null
        setSelectedQuoteId(nextQuote ? nextQuote.id : null)
        if (nextQuote && !detailsById[nextQuote.id]) {
          void loadQuoteDetail(nextQuote.id)
        }
        return remaining
      })
    } catch {
      setSendError(copy.guards.sendActionError)
    } finally {
      inFlightRef.current.delete(lockKey)
      setSending(false)
    }
  }

  function handleOpenRevisionDialog() {
    if (!activeQuote || !guards.canSaveRevision || sending || savingRevision) return
    setRevisionError(null)
    setStoredNote(null)
    setRevisionDialogOpen(true)
  }

  async function handleSendBack(quoteId: string, id: string, reason: string) {
    const lockKey = `revision:${quoteId}`
    if (inFlightRef.current.has(lockKey)) return
    inFlightRef.current.add(lockKey)
    setSavingRevision(true)
    setRevisionError(null)
    try {
      const res = await decide(id, { decision: 'REJECT', reason })
      if (res.status === 403) {
        setApiForbiddenForContext(authContextKey)
        setRevisionDialogOpen(false)
        return
      }
      if (!res.ok) {
        setRevisionError(copy.sendBackDialog.actionError)
        if (res.status === 409) void loadQuoteDetail(quoteId)
        return
      }
      setRevisionDialogOpen(false)
      setSentBackQuoteId(quoteId)
      void loadQuoteDetail(quoteId)
    } catch {
      setRevisionError(copy.sendBackDialog.actionError)
    } finally {
      inFlightRef.current.delete(lockKey)
      setSavingRevision(false)
    }
  }

  /** The quote's note and version as stored now; null when it cannot be read */
  async function readStoredNote(quoteId: string): Promise<StoredNote | null> {
    const res = await fetch(`/api/merchant/quotes/${quoteId}`, { mode: 'same-origin', cache: 'no-store' }).catch(() => null)
    const quote = res?.ok ? parseMobileQuoteDetailPayload(await res.json().catch(() => null))?.quote : null
    return quote ? { note: quote.notes ?? '', version: quote.updatedAtIso ?? undefined } : null
  }

  /** Show what is stored beside what was typed; the next press saves over exactly that version */
  async function showStoredNote(quoteId: string, stored: StoredNote | null) {
    if (stored) setStoredNote(stored)
    setRevisionError(stored ? copy.revisionDialog.changedError : copy.revisionDialog.readError)
    if (stored) await loadQuoteDetail(quoteId)
  }

  async function handleSaveRevisionDraft(combinedNotes: string, read: StoredNote) {
    if (!activeQuote || !guards.canSaveRevision) return
    if (approvalId) return handleSendBack(activeQuote.id, approvalId, combinedNotes)
    const quoteId = activeQuote.id
    const lockKey = `revision:${quoteId}`
    if (inFlightRef.current.has(lockKey)) return
    inFlightRef.current.add(lockKey)
    setSavingRevision(true)
    setRevisionError(null)

    try {
      // never save over a note that was not on screen: a quote whose reading failed is read again first
      if (!activeDetail || activeDetail.loading || activeDetail.error) {
        const stored = await readStoredNote(quoteId)
        if (!stored || stored.note !== read.note) return await showStoredNote(quoteId, stored)
      }
      const res = await fetch(`/api/merchant/quotes/${quoteId}`, {
        method: 'PATCH',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notes: combinedNotes || null, expectedUpdatedAt: read.version }),
      })
      if (res.status === 403) {
        setApiForbiddenForContext(authContextKey)
        setRevisionDialogOpen(false)
        return
      }
      const payload = (await res.json().catch(() => null)) as { quote?: unknown } | null
      if (!res.ok) {
        const waiting = res.status === 409 && (payload as { reason?: string } | null)?.reason === 'approval_waiting'
        // the dialog stays open with what was typed; the next press answers the request if this member may
        if (res.status === 409 && !waiting) return await showStoredNote(quoteId, await readStoredNote(quoteId))
        setRevisionError(waiting ? copy.revisionDialog.waitingError : copy.revisionDialog.actionError)
        if (res.status === 409) void loadQuoteDetail(quoteId)
        return
      }
      const updated = payload?.quote ? parseQuoteSummaryItem(payload.quote) : null
      setPendingQuotes((prev) =>
        prev.map((item) =>
          item.id === quoteId
            ? {
                ...item,
                ...(updated ?? {}),
                notes: updated?.notes ?? combinedNotes,
              }
            : item,
        ),
      )
      setRevisionDialogOpen(false)
      setRevisionSavedQuoteId(quoteId)
      // the total came back with the answer; the lines beside it have to be as new
      void loadQuoteDetail(quoteId)
    } catch {
      setRevisionError(copy.revisionDialog.actionError)
    } finally {
      inFlightRef.current.delete(lockKey)
      setSavingRevision(false)
    }
  }

  function handleRetryFromError() {
    if (autoLoad || hasAttemptedFetchRef.current) {
      void loadQuotes()
    } else {
      setViewState('empty')
    }
  }

  const parsedSample = Number(sampleFee)
  const parsedCourier = Number(courierFee)
  const feesValid = Number.isFinite(parsedSample) && parsedSample >= 0 && Number.isFinite(parsedCourier) && parsedCourier >= 0
  const formattedTotal = feesValid ? (parsedSample + parsedCourier).toFixed(2) : '—'

  function handleSampleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const trimmedItem = sampleItem.trim()
    const nextItemErr = trimmedItem.length === 0 ? copy.itemError : null
    const nextFeeErr = !feesValid ? copy.feeError : null
    setItemError(nextItemErr)
    setFeeError(nextFeeErr)
    if (nextItemErr || nextFeeErr) {
      setDraftSummary(null)
      return
    }
    setDraftSummary({ item: trimmedItem, total: `${currency} ${formattedTotal}` })
  }

  return (
    <div data-mobile-page="quotes" className="mx-auto w-full min-w-0 max-w-2xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Link
            href="/more"
            className="ui-interactive inline-flex min-h-11 shrink-0 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            ‹ {copy.backToMore}
          </Link>
          <h1 className="min-w-0 text-lg font-bold text-ink [overflow-wrap:anywhere]">{copy.title}</h1>
        </div>
        <Link href="/quotes" className="ui-interactive inline-flex min-h-11 items-center text-xs font-medium text-brand hover:text-brand-strong">
          {copy.desktopViewLink}
        </Link>
      </div>

      {viewState === 'loading' ? (
        <section data-view-state="loading" aria-busy="true" className="space-y-3">
          <div className="flex items-center gap-2 text-xs text-ink-muted">
            <progress aria-label={copy.loadingLabel} className="h-2 w-24 accent-brand" />
            <span>{copy.loadingLabel}</span>
          </div>
          {[0, 1].map((idx) => (
            <div key={idx} aria-hidden="true" className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
              <div className="h-4 w-2/3 rounded bg-surface-muted motion-safe:animate-pulse" />
              <div className="mt-3 h-3 w-full rounded bg-surface-muted motion-safe:animate-pulse" />
            </div>
          ))}
        </section>
      ) : null}

      {viewState === 'error' ? (
        <section data-view-state="error" className="rounded-[var(--radius-card)] border border-danger/25 bg-surface p-5 shadow-[var(--shadow-card)]">
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-3 text-sm text-danger [overflow-wrap:anywhere]">
            {copy.errorMessage}
          </p>
          <Button type="button" variant="outline" data-action="retry" className="mt-4 min-h-11" onClick={handleRetryFromError}>
            {copy.reload}
          </Button>
        </section>
      ) : null}

      {viewState === 'empty' ? (
        <div data-view-state="empty" className="space-y-4">
          <ListCap locale={locale} {...listInfo} action="/mobile/quotes" />
          {/* Sent quotes are revised, and buyer messages read, from the full quote list and its editor */}
          <Link href="/quotes" data-quotes-sent-link="" className="inline-flex min-h-11 items-center text-sm font-medium text-brand underline">
            {copy.sentQuotesLink}
          </Link>
          {/* Card 1: 报价发送人工审批 */}
          <section className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h2 className="type-h3 text-ink">{copy.approvalTitle}</h2>
                <span data-quotes-count="" className="rounded-full bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                  {waitingCount > 0 ? `${waitingCount}${copy.approvalBadgeCountSuffix}` : copy.approvalBadge}
                </span>
              </div>
              <Button type="button" variant="outline" data-quotes-action="load" disabled={syncingList} className="min-h-11" onClick={() => void loadQuotes()}>
                {syncingList ? copy.syncingQueueAction : copy.loadQueueAction}
              </Button>
            </div>

            {permissionDenied ? (
              <div
                data-quotes-guard="permission-denied"
                className="rounded-[var(--radius-control)] border border-warn/35 bg-warn-soft px-3.5 py-2.5 text-xs leading-relaxed text-warn [overflow-wrap:anywhere]"
              >
                {roleLabel ? (
                  <p className="font-semibold">
                    {copy.guards.permissionDeniedRolePrefix}
                    {roleLabel}
                  </p>
                ) : null}
                <p>{copy.guards.permissionDenied}</p>
              </div>
            ) : null}

            {sentQuoteNumber ? (
              <p
                data-quotes-status="sent"
                role="status"
                className="rounded-[var(--radius-control)] bg-ok-soft px-3.5 py-2.5 text-xs font-medium text-ok [overflow-wrap:anywhere]"
              >
                {copy.receipts.sentPrefix}
                {sentQuoteNumber}
                {copy.receipts.sentSuffix}
              </p>
            ) : null}

            {buyerLinks.map((link) => (
              <BuyerLinkReceipt key={link.url} locale={locale} url={link.url} number={link.number} />
            ))}

            {sentBackQuoteId ? (
              <p
                data-quotes-status="sent-back"
                role="status"
                className="rounded-[var(--radius-control)] bg-ok-soft px-3.5 py-2.5 text-xs font-medium text-ok [overflow-wrap:anywhere]"
              >
                {copy.receipts.sentBack}
              </p>
            ) : null}

            {revisionSavedQuoteId ? (
              <p
                data-quotes-status="revision-saved"
                role="status"
                className="rounded-[var(--radius-control)] bg-ok-soft px-3.5 py-2.5 text-xs font-medium text-ok [overflow-wrap:anywhere]"
              >
                {copy.receipts.revisionSaved}
              </p>
            ) : null}

            {pendingQuotes.length > 1 ? (
              <fieldset className="min-w-0">
                <legend className="sr-only">{copy.selectQuoteGroupLabel}</legend>
                <div className="flex flex-wrap gap-2">
                  {pendingQuotes.map((q) => {
                    const selected = activeQuote?.id === q.id
                    return (
                      <button
                        key={q.id}
                        type="button"
                        data-quote-select={q.id}
                        aria-pressed={selected}
                        onClick={() => handleSelectQuote(q.id)}
                        className={`ui-interactive min-h-11 min-w-0 rounded-[var(--radius-control)] border px-3 py-2 text-left text-xs font-medium [overflow-wrap:anywhere] ${
                          selected ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-canvas text-ink hover:bg-surface-hover'
                        }`}
                      >
                        {resolveKindLabel(q.kind)} · {formatMinorCurrency(q.currency, q.totalMinor)}
                      </button>
                    )
                  })}
                </div>
              </fieldset>
            ) : null}

            {activeQuote ? (
              <div data-quotes-queue="ready" data-quotes-detail={activeQuote.id} className="min-w-0 space-y-3">
                {priceExpiryMessage ? (
                  <p
                    data-quotes-risk="price-expiry"
                    className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3.5 py-2.5 text-xs leading-relaxed text-warn [overflow-wrap:anywhere]"
                  >
                    {priceExpiryMessage}
                  </p>
                ) : null}

                {guards.linesLoaded && guards.hasMissingUnitPrice ? (
                  <p
                    data-quotes-guard="missing-price"
                    className="rounded-[var(--radius-control)] border border-danger/25 bg-danger-soft px-3.5 py-2.5 text-xs leading-relaxed text-danger [overflow-wrap:anywhere]"
                  >
                    {copy.guards.missingPrice}
                  </p>
                ) : null}

                <div className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 text-xs">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="min-w-0 font-semibold text-ink [overflow-wrap:anywhere]">
                      {resolveKindLabel(activeQuote.kind)} · {activeQuote.number ?? copy.draftUnassignedCode}
                    </span>
                    <span className="text-sm font-bold tabular-nums text-ink">{formatMinorCurrency(activeQuote.currency, activeQuote.totalMinor)}</span>
                  </div>
                  {activeQuote.sentBack ? (
                    <p data-quotes-sent-back-badge="" className="rounded bg-warn-soft px-2 py-1 font-medium text-warn [overflow-wrap:anywhere]">
                      {copy.sentBackBadge}
                      {activeQuote.sentBackReason ? <span className="block whitespace-pre-line font-normal">{activeQuote.sentBackReason}</span> : null}
                    </p>
                  ) : null}

                  <dl className="space-y-1.5 border-t border-line pt-2">
                    <div className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-2">
                      <dt className="text-ink-muted">{copy.fields.recipient}</dt>
                      <dd className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">
                        {formatRecipientDisplay(activeQuote, copy.fields.recipientFallback)}
                      </dd>
                    </div>
                    <div className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-2">
                      <dt className="text-ink-muted">{copy.fields.incoterm}</dt>
                      <dd className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">
                        {formatTradeTerms(activeQuote.incoterm, activeQuote.incotermPlace, copy.fields.incotermUnset)}
                      </dd>
                    </div>
                    <div className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-2">
                      <dt className="text-ink-muted">{copy.fields.paymentTerms}</dt>
                      <dd className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">{activeQuote.paymentTerms ?? copy.fields.paymentTermsUnset}</dd>
                    </div>
                    <div className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-2">
                      <dt className="text-ink-muted">{copy.fields.validUntil}</dt>
                      <dd className="min-w-0 font-medium tabular-nums text-ink [overflow-wrap:anywhere]">
                        {formatIsoDateShort(activeQuote.validUntilIso) ?? copy.fields.validUntilUnset}
                      </dd>
                    </div>
                    <div className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-2">
                      <dt className="text-ink-muted">{copy.fields.payoutAccount}</dt>
                      <dd className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">
                        {primaryPayoutAccount
                          ? `${primaryPayoutAccount.bankName} (${primaryPayoutAccount.currency}${primaryPayoutAccount.accountLast4 ? ` · ****${primaryPayoutAccount.accountLast4}` : ''})`
                          : copy.fields.payoutAccountUnset}
                      </dd>
                    </div>
                  </dl>
                </div>

                {activeQuote.notes ? (
                  <div
                    data-quotes-saved-note=""
                    className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-2.5 text-xs"
                  >
                    <p className="font-semibold text-ink">{copy.fields.savedRevisionNote}</p>
                    <p className="text-ink-muted [overflow-wrap:anywhere]">{activeQuote.notes}</p>
                  </div>
                ) : null}

                <div className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 text-xs">
                  <p className="font-semibold text-ink">{copy.fields.linesHeading}</p>
                  {activeDetail?.loading ? (
                    <div className="flex items-center gap-2 text-ink-muted">
                      <progress aria-label={copy.detailLoadingLabel} className="h-2 w-20 accent-brand" />
                      <span>{copy.detailLoadingLabel}</span>
                    </div>
                  ) : activeDetail?.error ? (
                    <div className="space-y-2">
                      <p role="alert" className="text-danger [overflow-wrap:anywhere]">
                        {copy.detailErrorMessage}
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        data-quotes-action="retry-detail"
                        className="min-h-11"
                        onClick={() => void loadQuoteDetail(activeQuote.id)}
                      >
                        {copy.detailRetryAction}
                      </Button>
                    </div>
                  ) : activeLines && activeLines.length > 0 ? (
                    <ul className="space-y-2">
                      {activeLines.map((line) => (
                        <li
                          key={line.id}
                          data-quote-line={line.id}
                          className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line/60 pb-2 last:border-b-0 last:pb-0"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="font-medium text-ink [overflow-wrap:anywhere]">{line.description}</p>
                            <p className="text-ink-muted">
                              {line.quantity}
                              {line.unit ? ` ${line.unit}` : ''}
                            </p>
                          </div>
                          <div className="shrink-0 text-right tabular-nums">
                            {line.unitPriceMinor === null ? (
                              <span className="rounded bg-danger-soft px-2 py-0.5 font-medium text-danger">{copy.fields.unitPricePending}</span>
                            ) : (
                              <span className="font-semibold text-ink">
                                {formatMinorCurrency(activeQuote.currency, line.amountMinor ?? line.unitPriceMinor)}
                              </span>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-ink-muted">{copy.fields.linesEmpty}</p>
                  )}
                </div>
              </div>
            ) : (
              <div data-quotes-queue="empty" className="space-y-3">
                <div className="rounded-[var(--radius-control)] border border-dashed border-line bg-canvas p-3.5">
                  <p className="text-sm font-medium text-ink">{copy.approvalEmptyTitle}</p>
                  <p className="mt-1 text-xs text-ink-muted [overflow-wrap:anywhere]">{copy.approvalEmptyBody}</p>
                </div>
                <ul className="space-y-1 text-xs text-ink-muted">
                  <li>• {copy.approvalChecklist.tier}</li>
                  <li>• {copy.approvalChecklist.terms}</li>
                  <li>• {copy.approvalChecklist.bank}</li>
                </ul>
              </div>
            )}

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {(approvalId ? canApprove : canCreate && (canApprove || !activeDetail?.waiting)) ? (
                <Button
                  type="button"
                  variant="outline"
                  data-quotes-action="reject"
                  disabled={!guards.canSaveRevision || sending || savingRevision}
                  className="min-h-11 w-full"
                  onClick={handleOpenRevisionDialog}
                >
                  {approvalId ? copy.sendBackAction : copy.rejectAction}
                </Button>
              ) : null}
              {canApprove && !activeQuote?.sentBack ? (
                <Button
                  type="button"
                  data-quotes-action="approve"
                  disabled={!guards.canSend || sending || savingRevision}
                  className="min-h-11 w-full"
                  onClick={handleOpenSendConfirm}
                >
                  {copy.approveAction}
                </Button>
              ) : null}
            </div>
          </section>

          {/* Card 2: 简化样品单极速开单（100% 保留既有锁测计算与预览撤回语义） */}
          {canCreate ? (
            <form
              data-quotes-form="sample"
              noValidate
              onSubmit={handleSampleSubmit}
              className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
            >
              <div className="space-y-1">
                <h2 className="type-h3 text-ink">{copy.sampleTitle}</h2>
                <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{copy.sampleSubtitle}</p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink">{copy.currencyLabel}</span>
                <SegmentedControl
                  aria-label={copy.currencyLabel}
                  value={currency}
                  onValueChange={(v) => {
                    if (v !== currency) setDraftSummary(null)
                    setCurrency(v as SampleCurrency)
                  }}
                >
                  <SegmentedControlItem value="USD" className="min-h-11">
                    USD
                  </SegmentedControlItem>
                  <SegmentedControlItem value="EUR" className="min-h-11">
                    EUR
                  </SegmentedControlItem>
                  <SegmentedControlItem value="MYR" className="min-h-11">
                    MYR
                  </SegmentedControlItem>
                </SegmentedControl>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="mobile-sample-item" className="block text-xs font-medium text-ink">
                  {copy.itemLabel}
                </label>
                <input
                  id="mobile-sample-item"
                  data-quotes-field="sample-item"
                  type="text"
                  required
                  placeholder={copy.itemPlaceholder}
                  value={sampleItem}
                  onChange={(e) => {
                    if (e.target.value !== sampleItem) setDraftSummary(null)
                    setSampleItem(e.target.value)
                    if (itemError) setItemError(null)
                  }}
                  aria-invalid={itemError ? 'true' : 'false'}
                  aria-describedby={itemError ? 'mobile-sample-item-error' : undefined}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink aria-invalid:border-danger"
                />
                {itemError ? (
                  <p id="mobile-sample-item-error" data-quotes-error="sample-item" role="alert" className="text-xs text-danger">
                    {itemError}
                  </p>
                ) : null}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="min-w-0 space-y-1.5">
                  <label htmlFor="mobile-sample-fee" className="block text-xs font-medium text-ink">
                    {copy.sampleFeeLabel} ({currency})
                  </label>
                  <input
                    id="mobile-sample-fee"
                    data-quotes-field="sample-fee"
                    type="number"
                    min="0"
                    step="0.01"
                    value={sampleFee}
                    onChange={(e) => {
                      if (e.target.value !== sampleFee) setDraftSummary(null)
                      setSampleFee(e.target.value)
                      if (feeError) setFeeError(null)
                    }}
                    aria-invalid={feeError ? 'true' : 'false'}
                    className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm tabular-nums text-ink"
                  />
                </div>
                <div className="min-w-0 space-y-1.5">
                  <label htmlFor="mobile-courier-fee" className="block text-xs font-medium text-ink">
                    {copy.courierFeeLabel} ({currency})
                  </label>
                  <input
                    id="mobile-courier-fee"
                    data-quotes-field="courier-fee"
                    type="number"
                    min="0"
                    step="0.01"
                    value={courierFee}
                    onChange={(e) => {
                      if (e.target.value !== courierFee) setDraftSummary(null)
                      setCourierFee(e.target.value)
                      if (feeError) setFeeError(null)
                    }}
                    aria-invalid={feeError ? 'true' : 'false'}
                    className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm tabular-nums text-ink"
                  />
                </div>
              </div>

              {feeError ? (
                <p role="alert" className="text-xs text-danger">
                  {feeError}
                </p>
              ) : null}

              <div data-quotes-total="" className="flex items-center justify-between rounded-[var(--radius-control)] bg-canvas px-3.5 py-2.5 text-sm">
                <span className="text-ink-muted">{copy.totalLabel}</span>
                <span className="font-semibold tabular-nums text-ink">
                  {currency} {formattedTotal}
                </span>
              </div>

              <Button type="submit" className="min-h-11 w-full">
                {copy.generateAction}
              </Button>

              {draftSummary ? (
                <p data-quotes-status="sample-draft" role="status" className="rounded-[var(--radius-control)] bg-ok-soft px-3 py-2 text-xs text-ok">
                  {copy.draftStatus} ({draftSummary.item} · {draftSummary.total})
                </p>
              ) : null}
            </form>
          ) : null}
        </div>
      ) : null}

      <QuoteSendConfirmDialog
        open={sendDialogOpen}
        onOpenChange={setSendDialogOpen}
        locale={locale}
        copy={copy}
        quote={activeQuote}
        lines={activeLines ?? []}
        priceExpiryMessage={priceExpiryMessage}
        sending={sending}
        reloading={activeDetail?.loading === true}
        sendError={sendError}
        onConfirmSend={() => void handleConfirmSendQuote()}
      />

      <QuoteRevisionDraftDialog
        open={revisionDialogOpen}
        onOpenChange={setRevisionDialogOpen}
        copy={copy}
        quote={activeQuote}
        lines={activeLines ?? []}
        saving={savingRevision}
        actionError={revisionError}
        sendBack={approvalId !== null}
        stored={storedNote}
        onSaveRevision={(notes, read) => void handleSaveRevisionDraft(notes, read)}
      />
    </div>
  )
}
