'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { LocalTime, ReaderTime, useReaderTime } from '@/components/local-time'
import { BuyerLinkActions } from '@/components/sales/buyer-link-receipt'
import { MinorAmountCheck, minorUnitExample, smallAmount } from '@/components/sales/minor-price-hint'
import { QuoteNewLink } from '@/components/sales/quote-new-link'
import { SellerNameNotice } from '@/components/seller-name-notice'
import { Button } from '@/components/ui/button'
import { SkeletonCard, SkeletonLine, SkeletonTable } from '@/components/ui/skeleton'
import { payoutReadyText } from '@/lib/payout-ready'
import { cn } from '@/lib/utils'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { QuoteDecision } from './quote-decision'
import {
  calculateQuoteTotals,
  draftQuoteName,
  evaluateQuotePermissions,
  formatMinorMoney,
  freightLineLabel,
  type NormalizedQuoteLineItem,
  type NormalizedQuoteRevisionRecord,
  type NormalizedQuoteSnapshot,
  normalizeQuoteSnapshot,
  parseTaxBpsInput,
  QUOTE_INCOTERMS,
  type QuoteEditorSnapshotInput,
  type QuoteIncoterm,
  type QuoteLifecycleStatus,
  redactRawUuids,
  SUPPORTED_QUOTE_CURRENCIES,
  toMinorBigInt,
  toShortQuoteRef,
} from './quote-editor-model'
import { QuoteEditorOverlay } from './quote-editor-overlay'

export interface QuoteEditorWorkbenchProps {
  readonly quoteId: string
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: QuoteEditorSnapshotInput | null
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
}

type PdfKind = 'quote' | 'pi'
type PdfPreviewState = 'idle' | 'loading' | 'ready' | 'error' | 'unconnected'

interface PdfPreviewSlot {
  readonly state: PdfPreviewState
  readonly fileName: string | null
  readonly pdfUrl: string | null
  readonly generatedAtDisplay: string | null
}

interface VersionConflictState {
  readonly open: boolean
  readonly serverVersion: number
  readonly updatedByDisplay: string
  readonly serverGrandTotalMinor: bigint | null
  readonly loadingLatest: boolean
}

type DeliveryReceiptKind = 'none' | 'email-dispatched' | 'share-link-only' | 'link-kept'

function sanitizeSafeHref(rawUrl: string | null | undefined): string | null {
  const trimmed = (rawUrl ?? '').trim()
  if (!trimmed) return null
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString()
    }
  } catch {
    return null
  }
  return null
}

function sanitizeInternalQuotePath(targetQuoteId: string | null): string | null {
  const cleaned = (targetQuoteId ?? '').trim()
  if (!cleaned || !/^[A-Za-z0-9_-]{3,64}$/.test(cleaned)) {
    return null
  }
  return `/quotes/editor/${encodeURIComponent(cleaned)}`
}

/** 日期框给的是日期，接口要时刻：取当天末尾（UTC） */
function toValidUntilIso(date: string): string | undefined {
  return date ? `${date}T23:59:59.000Z` : undefined
}

const INITIAL_PDF_SLOT: PdfPreviewSlot = {
  state: 'idle',
  fileName: null,
  pdfUrl: null,
  generatedAtDisplay: null,
}

export function QuoteEditorWorkbench({ quoteId, locale, initialSnapshot, autoFetch, viewportMode = 'auto' }: QuoteEditorWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const readerTime = useReaderTime()
  const baseId = useId()
  const nextLineSeqRef = useRef(1)

  const shouldAutoFetch = autoFetch ?? !initialSnapshot
  const activeFetchImpl = typeof fetch === 'function' ? fetch : null

  const initialNormalized = useMemo<NormalizedQuoteSnapshot | null>(
    () => (initialSnapshot ? normalizeQuoteSnapshot(initialSnapshot, quoteId) : null),
    [initialSnapshot, quoteId],
  )

  const [fetchPhase, setFetchPhase] = useState<'loading' | 'ready' | 'error' | 'unconnected' | 'forbidden'>(
    initialNormalized ? 'ready' : shouldAutoFetch ? 'loading' : 'unconnected',
  )
  const [forbidden403, setForbidden403] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)

  // 核心可编辑工作台状态（与初始快照同步，PDF 渲染或保存失败时绝不重置，保证零数据丢失）
  const [snapshotMeta, setSnapshotMeta] = useState<NormalizedQuoteSnapshot>(
    () => initialNormalized ?? normalizeQuoteSnapshot({ quote: { id: quoteId, status: 'DRAFT', currency: 'USD', lines: [] } }, quoteId),
  )
  const [version, setVersion] = useState<number>(() => initialNormalized?.version ?? 1)
  const [status, setStatus] = useState<QuoteLifecycleStatus>(() => initialNormalized?.status ?? 'DRAFT')
  const [currency, setCurrency] = useState<string>(() => initialNormalized?.currency ?? 'USD')
  const [incoterm, setIncoterm] = useState<QuoteIncoterm | ''>(() => initialNormalized?.incoterm ?? 'FOB')
  const [incotermPlace, setIncotermPlace] = useState<string>(() => initialNormalized?.incotermPlace ?? '')
  const [freightMinorText, setFreightMinorText] = useState<string>(() => initialNormalized?.freightMinorText ?? '0')
  const [discountMinorText, setDiscountMinorText] = useState<string>(() => initialNormalized?.discountMinorText ?? '0')
  const [paymentTerms, setPaymentTerms] = useState<string>(() => initialNormalized?.paymentTerms ?? '')
  const [leadTime, setLeadTime] = useState<string>(() => initialNormalized?.leadTime ?? '')
  const [validUntilDate, setValidUntilDate] = useState<string>(() => initialNormalized?.validUntilDate ?? '')
  const [notes, setNotes] = useState<string>(() => initialNormalized?.notes ?? '')
  const [lines, setLines] = useState<readonly NormalizedQuoteLineItem[]>(() => initialNormalized?.lines ?? [])
  const [revisions, setRevisions] = useState<readonly NormalizedQuoteRevisionRecord[]>(() => initialNormalized?.revisions ?? [])
  // '' until the merchant picks another document language
  const [docLocale, setDocLocale] = useState('')
  const [shareUrlDisplay, setShareUrlDisplay] = useState<string | null>(() => initialNormalized?.shareUrlDisplay ?? null)

  // 操作反馈状态
  const [savingDraft, setSavingDraft] = useState(false)
  const [saveFeedback, setSaveFeedback] = useState<'none' | 'saved' | 'failed' | 'too_large'>('none')
  const [approvalRequested, setApprovalRequested] = useState(false)
  const [approval, setApproval] = useState(() => initialNormalized?.approval ?? null)
  const [submitPhase, setSubmitPhase] = useState<'idle' | 'sending' | 'failed'>('idle')
  const [updatedAtIso, setUpdatedAtIso] = useState<string | null>(() => initialNormalized?.updatedAtIso ?? null)
  const [dirty, setDirty] = useState(false)
  const [sendFailed, setSendFailed] = useState(false)
  const [expiredValidityError, setExpiredValidityError] = useState(false)
  const [revisePhase, setRevisePhase] = useState<'idle' | 'opening' | 'failed'>('idle')
  const [previousAccepted, setPreviousAccepted] = useState(false)
  const [refusedForPayment, setRefusedForPayment] = useState(false)

  // 发送确认弹窗状态
  const [sendDialogOpen, setSendDialogOpen] = useState(false)
  const [sendingQuote, setSendingQuote] = useState(false)
  const [deliveryReceipt, setDeliveryReceipt] = useState<DeliveryReceiptKind>('none')

  // 409 版本冲突弹窗状态
  const [conflictState, setConflictState] = useState<VersionConflictState>({
    open: false,
    serverVersion: 1,
    updatedByDisplay: '',
    serverGrandTotalMinor: null,
    loadingLatest: false,
  })

  // PDF 双类预览独立状态（正式报价单 quote 与形式发票 pi）
  const [pdfSlots, setPdfSlots] = useState<Record<PdfKind, PdfPreviewSlot>>({
    quote: INITIAL_PDF_SLOT,
    pi: INITIAL_PDF_SLOT,
  })

  const hydrateFromNormalized = useCallback((norm: NormalizedQuoteSnapshot) => {
    setSnapshotMeta(norm)
    setApproval(norm.approval)
    setSubmitPhase('idle')
    setUpdatedAtIso(norm.updatedAtIso)
    setDirty(false)
    setSendFailed(false)
    setExpiredValidityError(false)
    setVersion(norm.version)
    setStatus(norm.status)
    setCurrency(norm.currency)
    setIncoterm(norm.incoterm)
    setIncotermPlace(norm.incotermPlace)
    setFreightMinorText(norm.freightMinorText)
    setDiscountMinorText(norm.discountMinorText)
    setPaymentTerms(norm.paymentTerms)
    setLeadTime(norm.leadTime)
    setValidUntilDate(norm.validUntilDate)
    setNotes(norm.notes)
    setDocLocale('')
    setLines(norm.lines)
    setRevisions(norm.revisions)
    setShareUrlDisplay(norm.shareUrlDisplay)
  }, [])

  // 当父级传入新的 initialSnapshot 引用时同步（例如受控重挂载）
  const prevInitialRef = useRef<QuoteEditorSnapshotInput | null | undefined>(initialSnapshot)
  useEffect(() => {
    if (prevInitialRef.current !== initialSnapshot) {
      prevInitialRef.current = initialSnapshot
      setReloadToken(0)
      if (!initialSnapshot) return
      const norm = normalizeQuoteSnapshot(initialSnapshot, quoteId)
      hydrateFromNormalized(norm)
      setForbidden403(false)
      setFetchPhase('ready')
      setDeliveryReceipt('none')
      setSaveFeedback('none')
    }
  }, [hydrateFromNormalized, initialSnapshot, quoteId])

  useEffect(() => {
    if (!shouldAutoFetch && (initialSnapshot !== undefined || reloadToken === 0)) return
    const controller = new AbortController()
    const { signal } = controller
    setFetchPhase('loading')

    void (async () => {
      try {
        if (!activeFetchImpl) {
          setFetchPhase('error')
          return
        }
        const res = await activeFetchImpl(`/api/merchant/quotes/${encodeURIComponent(quoteId)}`, {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal,
        })
        if (signal.aborted) return

        if (res.status === 404 || res.status === 501) {
          setFetchPhase('unconnected')
          return
        }
        if (res.status === 403) {
          setFetchPhase('forbidden')
          return
        }
        if (!res.ok) {
          setFetchPhase('error')
          return
        }

        const payload = (await res.json()) as QuoteEditorSnapshotInput
        if (signal.aborted) return
        const norm = normalizeQuoteSnapshot(payload, quoteId)
        hydrateFromNormalized(norm)
        setForbidden403(false)
        setFetchPhase('ready')
      } catch {
        if (!signal.aborted) {
          setFetchPhase('error')
        }
      }
    })()

    return () => controller.abort()
  }, [activeFetchImpl, hydrateFromNormalized, initialSnapshot, quoteId, reloadToken, shouldAutoFetch])

  // 无损 BigInt 汇总核算
  const totals = useMemo(() => {
    return calculateQuoteTotals({
      lines: lines.map((line) => {
        const parsedTax = parseTaxBpsInput(line.taxPercentText)
        return {
          id: line.id,
          sku: line.sku,
          description: line.description,
          quantity: line.quantity,
          unit: line.unit,
          unitPriceMinor: line.unitPriceMinorText,
          taxBps: parsedTax.ok ? parsedTax.bps : -1,
        }
      }),
      freightMinor: freightMinorText,
      discountMinor: discountMinorText,
    })
  }, [discountMinorText, freightMinorText, lines])

  // 权限与状态锁定推导
  const permissions = useMemo(
    () =>
      evaluateQuotePermissions({
        status,
        actorRole: snapshotMeta.actorRole,
        forbidden403,
        grandTotalMinor: totals.grandTotalMinor,
        salesLimitMinor: snapshotMeta.salesLimitMinor,
        discountMinor: totals.discountMinor,
        itemsSubtotalMinor: totals.itemsSubtotalMinor,
        maxSelfApproveDiscountBps: snapshotMeta.maxSelfApproveDiscountBps,
        canDirectSend: snapshotMeta.canDirectSend,
      }),
    [
      forbidden403,
      snapshotMeta.actorRole,
      snapshotMeta.canDirectSend,
      snapshotMeta.maxSelfApproveDiscountBps,
      snapshotMeta.salesLimitMinor,
      status,
      totals.discountMinor,
      totals.grandTotalMinor,
      totals.itemsSubtotalMinor,
    ],
  )

  const isReadOnly = !permissions.canEdit
  const workbenchState: 'loading' | 'ready' | 'empty' | 'error' | 'unconnected' | 'forbidden' =
    fetchPhase !== 'ready' ? fetchPhase : lines.length === 0 && !forbidden403 ? 'empty' : 'ready'

  const currencyChoices = useMemo(() => {
    const base = [...SUPPORTED_QUOTE_CURRENCIES]
    if (!base.includes(currency as (typeof SUPPORTED_QUOTE_CURRENCIES)[number])) {
      base.unshift(currency as (typeof SUPPORTED_QUOTE_CURRENCIES)[number])
    }
    return base
  }, [currency])

  const handleAddLine = () => {
    if (isReadOnly) return
    const seq = nextLineSeqRef.current
    nextLineSeqRef.current += 1
    const newId = `draft-line-${seq}`
    const nextItem: NormalizedQuoteLineItem = {
      id: newId,
      shortRef: toShortQuoteRef(newId, 'LIN'),
      sku: '',
      description: '',
      quantity: '1',
      unit: 'pcs',
      unitPriceMinorText: '0',
      taxPercentText: '0',
    }
    setLines((prev) => [...prev, nextItem])
    setDirty(true)
    setSaveFeedback('none')
  }

  const handleRemoveLine = (lineId: string) => {
    if (isReadOnly) return
    setLines((prev) => prev.filter((item) => item.id !== lineId))
    setDirty(true)
    setSaveFeedback('none')
  }

  const handleUpdateLine = (lineId: string, field: keyof NormalizedQuoteLineItem, rawValue: string) => {
    if (isReadOnly) return
    const safeVal = field === 'sku' || field === 'description' || field === 'unit' ? redactRawUuids(rawValue, 'ITM') : rawValue
    setLines((prev) => prev.map((item) => (item.id === lineId ? { ...item, [field]: safeVal } : item)))
    setSaveFeedback('none')
  }

  const openConflictDialogFromPayload = (payload: Record<string, unknown>) => {
    const rawVer = Number(payload.currentVersion ?? payload.currentRevision ?? version + 1)
    const serverVersion = Number.isInteger(rawVer) && rawVer > 0 ? rawVer : version + 1
    const updatedByRaw = typeof payload.updatedBy === 'string' ? redactRawUuids(payload.updatedBy.trim(), 'USR') : ''
    const serverTotalRaw = payload.serverGrandTotalMinor
    const serverGrandTotalMinor = serverTotalRaw !== undefined && serverTotalRaw !== null ? toMinorBigInt(serverTotalRaw as string | number) : null

    setConflictState({
      open: true,
      serverVersion,
      updatedByDisplay: updatedByRaw || copy.conflictDialog.updatedByFallback,
      serverGrandTotalMinor,
      loadingLatest: false,
    })
  }

  // 真实接口的 409 只给错误码，回读一次拿服务端的版本与金额
  const openConflict = async (response: Response) => {
    let payload = ((await response.json().catch(() => ({}))) ?? {}) as Record<string, unknown>
    if (snapshotMeta.storedQuote) {
      const latest = await fetch(`/api/merchant/quotes/${encodeURIComponent(quoteId)}`, { mode: 'same-origin', cache: 'no-store' })
      if (latest.ok) {
        const { quote } = (await latest.json()) as { quote?: { version?: number; totalMinor?: string } }
        payload = { currentVersion: quote?.version, serverGrandTotalMinor: quote?.totalMinor }
      }
    }
    openConflictDialogFromPayload(payload)
  }

  const paymentOpen = snapshotMeta.paymentOpen || refusedForPayment

  /** E1-07: the server returns the existing draft when there is one, so pressing twice is harmless. */
  const handleRevise = async () => {
    setRevisePhase('opening')
    try {
      const response = await fetch(`/api/merchant/quotes/${encodeURIComponent(quoteId)}/revise`, {
        method: 'POST',
        mode: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: '{}',
      })
      const body = (await response.json()) as { id?: string; reason?: string }
      const path = response.ok ? sanitizeInternalQuotePath(body.id ?? null) : null
      if (path) window.location.assign(path)
      else if (body.reason === 'payment_open') {
        setRefusedForPayment(true)
        setRevisePhase('idle')
      } else setRevisePhase('failed')
    } catch {
      setRevisePhase('failed')
    }
  }

  const handleSaveDraft = async () => {
    if (!permissions.canSaveDraft || savingDraft) return
    setSavingDraft(true)
    setSaveFeedback('none')
    setExpiredValidityError(false)
    try {
      const response = await fetch(`/api/merchant/quotes/${encodeURIComponent(quoteId)}`, {
        method: 'PATCH',
        mode: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          expectedVersion: version,
          expectedUpdatedAt: updatedAtIso ?? undefined,
          incoterm: incoterm || null,
          incotermPlace: incotermPlace.trim() || null,
          paymentTerms: paymentTerms.trim() || null,
          leadTime: leadTime.trim() || null,
          validUntil: toValidUntilIso(validUntilDate) ?? null,
          notes: notes.trim() || null,
          ...(docLocale ? { locale: docLocale } : {}),
          lines: [
            ...lines.map((line) => ({
              kind: line.kind ?? 'ITEM',
              productId: line.productId ?? null,
              description: line.description.trim(),
              quantity: line.quantity.trim(),
              unit: line.unit.trim() || 'pcs',
              unitPriceMinor: toMinorBigInt(line.unitPriceMinorText).toString(),
            })),
            // 运费存成一条运费行
            ...(totals.freightMinor > 0n
              ? [
                  {
                    kind: 'SHIPPING',
                    description: freightLineLabel(snapshotMeta.freightLabel, docLocale || snapshotMeta.locale),
                    quantity: '1',
                    unitPriceMinor: totals.freightMinor.toString(),
                  },
                ]
              : []),
          ],
        }),
      })

      if (response.status === 403) {
        setForbidden403(true)
        return
      }

      if (response.status === 409) {
        await openConflict(response)
        return
      }

      if (!response.ok) {
        const errPayload = (await response.json().catch(() => null)) as { reason?: string } | null
        if (errPayload?.reason === 'expired_validity') {
          setExpiredValidityError(true)
          return
        }
        setSaveFeedback(errPayload?.reason === 'amount_too_large' ? 'too_large' : 'failed')
        return
      }

      const data = ((await response.json().catch(() => ({}))) ?? {}) as { quote?: { version?: number; revision?: number; updatedAtIso?: string } }
      setUpdatedAtIso(data.quote?.updatedAtIso ?? null)
      setDirty(false)
      // 保存即撤回待审请求
      setApproval((prev) => (prev ? { ...prev, state: null, reason: null } : prev))
      const nextVer = data.quote?.version ?? data.quote?.revision ?? version + 1
      setVersion(Number.isInteger(nextVer) && nextVer > 0 ? nextVer : version + 1)
      setSaveFeedback('saved')
    } catch {
      setSaveFeedback('failed')
    } finally {
      setSavingDraft(false)
    }
  }

  const handleSubmitApproval = async () => {
    setSubmitPhase('sending')
    try {
      const response = await fetch(`/api/merchant/quotes/${encodeURIComponent(quoteId)}/submit-approval`, {
        method: 'POST',
        mode: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: '{}',
      })
      if (!response.ok) {
        setSubmitPhase('failed')
        return
      }
      setApproval((prev) => (prev ? { ...prev, state: 'PENDING', reason: null } : prev))
      setSubmitPhase('idle')
    } catch {
      setSubmitPhase('failed')
    }
  }

  const handleLoadServerLatest = async () => {
    setConflictState((prev) => ({ ...prev, loadingLatest: true }))
    try {
      const response = await fetch(`/api/merchant/quotes/${encodeURIComponent(quoteId)}`, {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      })
      if (response.ok) {
        const payload = (await response.json()) as QuoteEditorSnapshotInput
        const norm = normalizeQuoteSnapshot(payload, quoteId)
        hydrateFromNormalized(norm)
        setSaveFeedback('none')
      } else {
        setVersion(conflictState.serverVersion)
      }
      setConflictState((prev) => ({ ...prev, open: false, loadingLatest: false }))
    } catch {
      setConflictState((prev) => ({ ...prev, loadingLatest: false }))
    }
  }

  /** The form shows what was issued; the request stays in state so that the buyer link, given once, stays on screen */
  const handleApproved = async () => {
    setStatus('SENT')
    setDirty(false)
    try {
      const response = await fetch(`/api/merchant/quotes/${encodeURIComponent(quoteId)}`, { mode: 'same-origin', cache: 'no-store' })
      if (response.ok) hydrateFromNormalized({ ...normalizeQuoteSnapshot((await response.json()) as QuoteEditorSnapshotInput, quoteId), approval })
    } catch {
      // the status above already says it was issued; a reload of the page reads the rest
    }
  }

  const handleConfirmSend = async () => {
    if (!permissions.canSendDirectly || sendingQuote) return
    setSendingQuote(true)
    setExpiredValidityError(false)
    try {
      const deliveryChannel = snapshotMeta.emailConfigured ? 'EMAIL_AND_PORTAL' : 'SHARE_LINK_ONLY'
      const response = await fetch(`/api/merchant/quotes/${encodeURIComponent(quoteId)}/send`, {
        method: 'POST',
        mode: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          expectedVersion: version,
          expectedUpdatedAt: updatedAtIso ?? undefined,
          validUntil: toValidUntilIso(validUntilDate),
          deliveryChannel,
        }),
      })

      if (response.status === 403) {
        setSendDialogOpen(false)
        setForbidden403(true)
        return
      }

      if (response.status === 409) {
        setSendDialogOpen(false)
        const refused = (await response
          .clone?.()
          .json()
          .catch(() => null)) as { reason?: string } | null | undefined
        if (refused?.reason === 'previous_accepted') {
          setPreviousAccepted(true)
          return
        }
        if (refused?.reason === 'payment_open') {
          setRefusedForPayment(true)
          return
        }
        await openConflict(response)
        return
      }

      if (!response.ok) {
        const errPayload = (await response.json().catch(() => null)) as { reason?: string } | null
        if (errPayload?.reason === 'expired_validity') {
          setExpiredValidityError(true)
          setSendFailed(false)
          setSendDialogOpen(false)
          return
        }
        if (errPayload?.reason === 'amount_too_large') setSaveFeedback('too_large')
        else setSendFailed(true)
        setSendDialogOpen(false)
        return
      }

      const payload = ((await response.json().catch(() => ({}))) ?? {}) as {
        quote?: { version?: number; revision?: number; status?: string; shareUrl?: string | null; number?: string | null }
        emailDispatched?: boolean
        buyerViewUrl?: string
        keptBuyerLink?: boolean
      }
      const nextVer = payload.quote?.version ?? payload.quote?.revision ?? version
      setVersion(Number.isInteger(nextVer) && nextVer > 0 ? nextVer : version)
      setStatus('SENT')
      // issuing gives the number the buyer sees
      const issued = redactRawUuids((payload.quote?.number ?? '').trim(), 'QTE')
      if (issued) setSnapshotMeta((prev) => ({ ...prev, quoteNumberDisplay: issued }))
      setSendFailed(false)
      const shareUrl = sanitizeSafeHref(payload.buyerViewUrl ?? payload.quote?.shareUrl)
      if (shareUrl) {
        setShareUrlDisplay(shareUrl)
      }
      setSendDialogOpen(false)
      const dispatchedByEmail = snapshotMeta.emailConfigured && payload.emailDispatched !== false
      setDeliveryReceipt(payload.keptBuyerLink ? 'link-kept' : dispatchedByEmail ? 'email-dispatched' : 'share-link-only')
    } catch {
      setSendFailed(true)
      setSendDialogOpen(false)
    } finally {
      setSendingQuote(false)
    }
  }

  const handleGeneratePdf = async (kind: PdfKind) => {
    setPdfSlots((prev) => ({
      ...prev,
      [kind]: { ...prev[kind], state: 'loading' },
    }))

    try {
      const response = await fetch(`/api/merchant/quotes/${encodeURIComponent(quoteId)}/pdf?kind=${kind}`, {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json, application/pdf' },
      })

      if (response.status === 404 || response.status === 501) {
        setPdfSlots((prev) => ({
          ...prev,
          [kind]: { state: 'unconnected', fileName: null, pdfUrl: null, generatedAtDisplay: null },
        }))
        return
      }

      if (!response.ok) {
        setPdfSlots((prev) => ({
          ...prev,
          [kind]: { ...prev[kind], state: 'error' },
        }))
        return
      }

      const data = ((await response.json().catch(() => ({}))) ?? {}) as {
        fileName?: string
        pdfUrl?: string
        generatedAtIso?: string
      }
      const safePdfUrl = sanitizeSafeHref(data.pdfUrl) ?? `/api/merchant/quotes/${encodeURIComponent(snapshotMeta.quoteShortRef)}/pdf?kind=${kind}`
      const cleanName = redactRawUuids((data.fileName ?? `${snapshotMeta.quoteNumberDisplay}-${kind}.pdf`).trim(), 'PDF')
      const genTime = data.generatedAtIso ? data.generatedAtIso.slice(0, 16).replace('T', ' ') : null

      setPdfSlots((prev) => ({
        ...prev,
        [kind]: {
          state: 'ready',
          fileName: cleanName,
          pdfUrl: safePdfUrl,
          generatedAtDisplay: genTime,
        },
      }))
    } catch {
      setPdfSlots((prev) => ({
        ...prev,
        [kind]: { ...prev[kind], state: 'error' },
      }))
    }
  }

  // 1) 加载骨架屏态
  if (fetchPhase === 'loading') {
    return (
      <section
        data-quote-editor-workbench=""
        data-quote-state="loading"
        aria-busy="true"
        aria-label={copy.states.loadingTitle}
        className="w-full min-w-0 space-y-4"
      >
        <p role="status" className="sr-only">
          {copy.states.loadingTitle}
        </p>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SkeletonLine className="h-7 w-56 max-w-full motion-reduce:animate-none" />
          <SkeletonLine className="h-11 w-36 rounded-[var(--radius-control)] motion-reduce:animate-none" />
        </div>
        <SkeletonCard lines={4} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
        <SkeletonTable rows={3} columns={5} label={copy.states.loadingDescription} className="min-w-0 motion-reduce:animate-none" />
      </section>
    )
  }

  // A refused read has no quote to show: say so instead of an empty draft
  if (fetchPhase === 'forbidden') {
    return (
      <section data-quote-editor-workbench="" data-quote-state="forbidden" className="w-full min-w-0">
        <div data-permission-banner="readonly" className="space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
          <p className="type-caption font-medium text-warn">{copy.states.forbiddenBadge}</p>
          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.states.forbiddenTitle}</h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.forbiddenDescription}</p>
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/quotes">{copy.states.backToQuotes}</Link>
          </Button>
        </div>
      </section>
    )
  }

  // 2) 500 错误可重试态
  if (fetchPhase === 'error') {
    return (
      <section data-quote-editor-workbench="" data-quote-state="error" className="w-full min-w-0">
        <div role="alert" className="space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]">
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
              <Icon name="alertTriangle" size={20} />
            </span>
            <div className="min-w-0 flex-1 space-y-1.5">
              <p className="type-caption font-medium text-danger">{copy.states.errorBadge}</p>
              <h2 className="type-h2 text-ink [overflow-wrap:anywhere] [text-wrap:balance]">{copy.states.errorTitle}</h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere] [text-wrap:pretty]">{copy.states.errorDescription}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
            <Button
              type="button"
              variant="default"
              data-quote-action="retry-load"
              onClick={() => setReloadToken((n) => n + 1)}
              className="ui-press-primary min-h-11"
            >
              {copy.states.retryLoad}
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/quotes" className="min-h-11">
                {copy.states.backToQuotes}
              </Link>
            </Button>
          </div>
        </div>
      </section>
    )
  }

  // 3) 404 / 501 接口未接入诚实态
  if (fetchPhase === 'unconnected') {
    return (
      <section data-quote-editor-workbench="" data-quote-state="unconnected" className="w-full min-w-0">
        <div className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
          <div className="min-w-0 space-y-1.5">
            <span className="inline-flex items-center rounded-full bg-warn-soft px-2.5 py-1 text-xs font-medium text-warn">{copy.states.unconnectedBadge}</span>
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere] [text-wrap:balance]">{copy.states.unconnectedTitle}</h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere] [text-wrap:pretty]">{copy.states.unconnectedDescription}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/quotes" className="min-h-11">
                {copy.states.backToQuotes}
              </Link>
            </Button>
          </div>
        </div>
      </section>
    )
  }

  const latestSupersededHref = sanitizeInternalQuotePath(snapshotMeta.supersededByQuoteId)
  const isMobileLayout = viewportMode === 'mobile'
  const isDesktopLayout = viewportMode === 'desktop'

  // A new version takes over the link the buyer already has, unless that link was withdrawn
  const keepsBuyerLink = version > 1 && snapshotMeta.previousStatus !== null && !snapshotMeta.previousWithdrawn

  return (
    <div
      data-quote-editor-workbench=""
      data-quote-state={workbenchState}
      data-quote-status={status}
      data-quote-readonly={isReadOnly ? 'true' : 'false'}
      data-viewport-mode={viewportMode}
      className="w-full min-w-0 space-y-6"
    >
      {/* 旧版已替代台账顶栏 */}
      {status === 'SUPERSEDED' ? (
        <section
          data-quote-superseded-banner="true"
          aria-labelledby={`${baseId}-superseded-heading`}
          className="flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius-card)] border border-warn/40 bg-warn-soft p-4 text-ink shadow-[var(--shadow-card)] md:p-5"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded-full bg-surface px-2.5 py-0.5 text-xs font-semibold text-warn">
                {copy.banners.supersededBadge}
              </span>
              {snapshotMeta.supersededByShortRef ? (
                <span className="type-caption font-mono text-ink-muted">
                  →{' '}
                  {snapshotMeta.revisions.find((r) => r.quoteShortRef === snapshotMeta.supersededByShortRef)?.numberDisplay ??
                    snapshotMeta.supersededByShortRef}
                  {snapshotMeta.supersededByVersion ? ` (v${snapshotMeta.supersededByVersion})` : ''}
                </span>
              ) : null}
            </div>
            <h2 id={`${baseId}-superseded-heading`} className="type-h2 text-ink [overflow-wrap:anywhere] [text-wrap:balance]">
              {copy.banners.supersededTitle}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere] [text-wrap:pretty]">{copy.banners.supersededDescription}</p>
          </div>

          {latestSupersededHref ? (
            <Button asChild variant="default" className="min-h-11 shrink-0">
              <Link href={latestSupersededHref} data-superseded-latest-link="true" className="inline-flex min-h-11 items-center gap-1.5">
                <span>{copy.banners.jumpToLatest}</span>
                {snapshotMeta.supersededByVersion ? <span>(v{snapshotMeta.supersededByVersion})</span> : null}
                <Icon name="arrowRight" size={16} />
              </Link>
            </Button>
          ) : null}
        </section>
      ) : null}

      {/* VIEWER 或 403 只读权限拦截横幅 */}
      {permissions.lockReason === 'ROLE_VIEWER' || permissions.lockReason === 'FORBIDDEN_403' ? (
        <section
          data-permission-banner="readonly"
          aria-labelledby={`${baseId}-readonly-heading`}
          className="rounded-[var(--radius-card)] border border-line-strong bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
        >
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-warn-soft text-warn">
              <Icon name="alertTriangle" size={18} />
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <h2 id={`${baseId}-readonly-heading`} className="type-h2 text-ink [overflow-wrap:anywhere] [text-wrap:balance]">
                {copy.banners.readonlyViewerTitle}
              </h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere] [text-wrap:pretty]">{copy.banners.readonlyViewerDescription}</p>
            </div>
          </div>
        </section>
      ) : permissions.lockReason === 'STATUS_LOCKED' ? (
        <section data-permission-banner="status-locked" className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <div className="min-w-0 space-y-1">
            <h2 className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{copy.banners.readonlyStatusTitle}</h2>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.banners.readonlyStatusDescription}</p>
          </div>
        </section>
      ) : null}

      {/* E1-07: change a sent quote by issuing a new version */}
      {snapshotMeta.canRevise && status !== 'DRAFT' ? (
        <section data-quote-revise="" className="space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.revise.body}</p>
          <Button
            type="button"
            variant="default"
            data-quote-action="revise"
            disabled={revisePhase === 'opening' || paymentOpen}
            onClick={() => void handleRevise()}
            className="min-h-11"
          >
            {snapshotMeta.draftRevision ? copy.revise.openDraft.replace('{version}', String(snapshotMeta.draftRevision.version)) : copy.revise.action}
          </Button>
          {paymentOpen ? (
            <p data-quote-payment-open="" className="type-caption text-ink [overflow-wrap:anywhere]">
              {copy.revise.paymentOpen}
            </p>
          ) : null}
          {revisePhase === 'failed' ? (
            <p role="alert" className="type-caption text-danger">
              {copy.revise.failed}
            </p>
          ) : null}
        </section>
      ) : null}

      {status === 'DRAFT' && version > 1 ? (
        <section data-quote-revision-draft="" className="rounded-[var(--radius-card)] border border-warn/40 bg-warn-soft p-4">
          <p role={previousAccepted ? 'alert' : undefined} className="type-body text-ink [overflow-wrap:anywhere]">
            {(previousAccepted || snapshotMeta.previousStatus === 'ACCEPTED'
              ? copy.revise.previousAccepted
              : snapshotMeta.previousWithdrawn || snapshotMeta.previousStatus === 'EXPIRED'
                ? copy.revise.draftNoticeClosed
                : copy.revise.draftNotice
            )
              .replace('{version}', String(version))
              .replace('{previous}', String(version - 1))}
          </p>
          {paymentOpen ? (
            <p data-quote-payment-open="" role={refusedForPayment ? 'alert' : undefined} className="type-body mt-2 text-ink [overflow-wrap:anywhere]">
              {copy.revise.paymentOpen}
            </p>
          ) : null}
        </section>
      ) : null}

      {/* E1-06: what the buyer wrote on the quote page */}
      {snapshotMeta.buyerMessages.length > 0 ? (
        <section
          data-quote-buyer-messages=""
          className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
        >
          <h2 className="type-h2 text-ink">{copy.buyerMessages.title}</h2>
          <ul className="divide-y divide-line">
            {snapshotMeta.buyerMessages.map((message) => (
              <li key={message.id} className="space-y-1 py-3 first:pt-0 last:pb-0">
                <p className="type-caption text-ink-muted">
                  <LocalTime iso={message.createdAtIso} /> · v{message.version} ·{' '}
                  {message.acceptance ? copy.buyerMessages.acceptance : copy.buyerMessages.written}
                </p>
                <p dir="auto" className="type-body whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">
                  {message.body}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {snapshotMeta.linkLive && snapshotMeta.canDirectSend ? (
        <QuoteNewLink key={quoteId} locale={locale} quoteId={quoteId} onReplaced={() => setDeliveryReceipt('none')} />
      ) : null}

      {deliveryReceipt === 'link-kept' ? (
        <section data-send-receipt="link-kept" role="status" className="rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-4 text-ink">
          <p className="type-body [overflow-wrap:anywhere]">{copy.revise.linkKept}</p>
        </section>
      ) : null}

      {approval?.state === 'REJECTED' && status === 'DRAFT' ? (
        <p
          data-quote-sent-back=""
          className="rounded-[var(--radius-card)] border border-warn/40 bg-warn-soft p-4 type-body-strong text-ink [overflow-wrap:anywhere]"
        >
          {copy.summary.approvalRejected}
          {approval.reason ?? ''}
        </p>
      ) : null}

      {approval?.state === 'PENDING' && approval.canDecide && approval.approvalId ? (
        <QuoteDecision
          key={approval.approvalId}
          locale={locale}
          quoteId={quoteId}
          approvalId={approval.approvalId}
          requestedBy={approval.requestedBy ?? ''}
          dirty={dirty}
          onApproved={() => void handleApproved()}
        />
      ) : null}

      {/* 超出销售限额 / 折扣阈值 / 角色审批门禁提示 */}
      {permissions.requiresApproval ? (
        <section
          data-permission-banner="approval-required"
          aria-labelledby={`${baseId}-approval-heading`}
          className="rounded-[var(--radius-card)] border border-warn/40 bg-warn-soft p-4 shadow-[var(--shadow-card)] md:p-5"
        >
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded-full bg-surface px-2.5 py-0.5 text-xs font-semibold text-warn">
                {copy.banners.approvalRequiredBadge}
              </span>
              {snapshotMeta.approverDisplay ? (
                <span className="type-caption text-ink-muted">
                  {copy.banners.approverLabel}: {snapshotMeta.approverDisplay}
                </span>
              ) : null}
            </div>
            <h2 id={`${baseId}-approval-heading`} className="type-h2 text-ink [overflow-wrap:anywhere] [text-wrap:balance]">
              {copy.banners.approvalRequiredTitle}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere] [text-wrap:pretty]">
              {permissions.approvalReason === 'AMOUNT_LIMIT_EXCEEDED'
                ? copy.banners.approvalAmountReason
                : permissions.approvalReason === 'DISCOUNT_THRESHOLD_EXCEEDED'
                  ? copy.banners.approvalDiscountReason
                  : copy.banners.approvalRoleReason}
            </p>
          </div>
        </section>
      ) : null}

      {/* 签发交付回执卡（严格区分真实邮件投递与发信未接入站内安全分享链接交付） */}
      {deliveryReceipt === 'share-link-only' ? (
        <section
          data-send-receipt="share-link-only"
          className="space-y-2 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-4 text-ink shadow-[var(--shadow-card)] md:p-5"
        >
          <div className="flex items-center gap-2">
            <Icon name="check" size={18} />
            <h2 className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{copy.summary.shareLinkReceiptTitle}</h2>
          </div>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere] [text-wrap:pretty]">{copy.summary.shareLinkReceiptBody}</p>
          {shareUrlDisplay ? (
            <p className="type-caption font-mono text-ink [overflow-wrap:anywhere]">
              {copy.summary.shareLinkLabel}:{' '}
              <a href={shareUrlDisplay} target="_blank" rel="noreferrer" data-share-link="" className="underline">
                {shareUrlDisplay}
              </a>
            </p>
          ) : null}
          {shareUrlDisplay ? <BuyerLinkActions locale={locale} url={shareUrlDisplay} quoteId={quoteId} inquiryId={snapshotMeta.inquiryId} /> : null}
        </section>
      ) : deliveryReceipt === 'email-dispatched' ? (
        <section
          data-send-receipt="email-dispatched"
          className="space-y-1.5 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-4 text-ink shadow-[var(--shadow-card)] md:p-5"
        >
          <div className="flex items-center gap-2">
            <Icon name="mail" size={18} />
            <h2 className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{copy.summary.emailReceiptTitle}</h2>
          </div>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere] [text-wrap:pretty]">{copy.summary.emailReceiptBody}</p>
        </section>
      ) : null}

      {/* 单据元信息概览条 */}
      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0 space-y-1">
            <p className="type-caption text-ink-subtle">{copy.header.quoteNumberLabel}</p>
            <p className="text-base font-semibold text-ink [overflow-wrap:anywhere]">
              {snapshotMeta.quoteNumberDisplay === snapshotMeta.quoteShortRef ? draftQuoteName(locale) : snapshotMeta.quoteNumberDisplay}
            </p>
            <p className="type-caption font-mono text-ink-muted">
              {/* the short code only stands in until the quote has a number */}
              {snapshotMeta.quoteNumberDisplay === snapshotMeta.quoteShortRef ? `${copy.header.referenceLabel}: ${snapshotMeta.quoteShortRef.slice(4)} · ` : ''}
              {copy.header.versionPrefix} v{version}
            </p>
          </div>

          <div className="min-w-0 space-y-1">
            <p className="type-caption text-ink-subtle">{copy.header.buyerLabel}</p>
            <p className="text-sm font-medium text-ink [overflow-wrap:anywhere]">{snapshotMeta.buyerCompanyDisplay || copy.header.buyerFallback}</p>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
              {copy.header.buyerEmailLabel}: {snapshotMeta.hasBuyerEmail ? snapshotMeta.buyerEmailMasked : copy.header.buyerEmailUnset}
            </p>
          </div>

          <div className="min-w-0 space-y-1">
            <p className="type-caption text-ink-subtle">{copy.terms.incotermLabel}</p>
            <p className="text-sm font-medium text-ink [overflow-wrap:anywhere]">
              {incoterm}
              {incotermPlace.trim() ? ` · ${incotermPlace.trim()}` : ''}
            </p>
            <p className="type-caption text-ink-muted">{currency}</p>
          </div>

          <div className="min-w-0 space-y-1">
            <p className="type-caption text-ink-subtle">{copy.summary.grandTotal}</p>
            <p className="text-lg font-semibold text-ink [overflow-wrap:anywhere]">{formatMinorMoney(totals.grandTotalMinor, currency, locale)}</p>
            <span className="inline-flex items-center rounded-full bg-canvas px-2.5 py-0.5 text-xs font-medium text-ink-muted">
              {copy.header.statusLabels[status]}
            </span>
          </div>
        </div>
      </section>

      {/* 主体两栏工作台（桌面双栏，窄屏单栏自适应） */}
      <div
        className={cn(
          'grid grid-cols-1 gap-6',
          isMobileLayout ? 'grid-cols-1' : isDesktopLayout ? 'grid-cols-[minmax(0,2fr)_minmax(0,1fr)]' : 'lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]',
        )}
      >
        {/* 左侧：贸易条款表单 + 行项目增删改列表 */}
        <div className="min-w-0 space-y-6">
          <form
            aria-labelledby={`${baseId}-editor-form-title`}
            onChange={() => setDirty(true)}
            onSubmit={(event) => {
              event.preventDefault()
              void handleSaveDraft()
            }}
            className="space-y-6"
          >
            {/* 币种、Incoterms 与商务条款 */}
            <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5">
              <h2 id={`${baseId}-editor-form-title`} className="type-h2 text-ink [overflow-wrap:anywhere] [text-wrap:balance]">
                {copy.terms.sectionTitle}
              </h2>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={`${baseId}-currency`} className="block text-sm font-medium text-ink">
                    {copy.terms.currencyLabel}
                  </label>
                  <select
                    id={`${baseId}-currency`}
                    name="currency"
                    data-quote-field="currency"
                    value={currency}
                    disabled={isReadOnly || snapshotMeta.storedQuote}
                    aria-invalid="false"
                    onChange={(e) => {
                      setCurrency(e.target.value)
                      setSaveFeedback('none')
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink disabled:opacity-55"
                  >
                    {currencyChoices.map((code) => (
                      <option key={code} value={code}>
                        {code}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={`${baseId}-incoterm`} className="block text-sm font-medium text-ink">
                    {copy.terms.incotermLabel}
                  </label>
                  <select
                    id={`${baseId}-incoterm`}
                    name="incoterm"
                    data-quote-field="incoterm"
                    value={incoterm}
                    disabled={isReadOnly}
                    aria-invalid="false"
                    onChange={(e) => {
                      setIncoterm(e.target.value as QuoteIncoterm | '')
                      setSaveFeedback('none')
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink disabled:opacity-55"
                  >
                    {incoterm === '' ? <option value="">—</option> : null}
                    {QUOTE_INCOTERMS.map((term) => (
                      <option key={term} value={term}>
                        {term}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="min-w-0 space-y-1.5 sm:col-span-2 lg:col-span-1">
                  <label htmlFor={`${baseId}-incoterm-place`} className="block text-sm font-medium text-ink">
                    {copy.terms.incotermPlaceLabel}
                  </label>
                  <input
                    id={`${baseId}-incoterm-place`}
                    name="incotermPlace"
                    type="text"
                    data-quote-field="incotermPlace"
                    value={incotermPlace}
                    disabled={isReadOnly}
                    aria-invalid="false"
                    placeholder={copy.terms.incotermPlacePlaceholder}
                    onChange={(e) => {
                      setIncotermPlace(redactRawUuids(e.target.value, 'LOC'))
                      setSaveFeedback('none')
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink disabled:opacity-55"
                  />
                </div>

                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={`${baseId}-freight`} className="block text-sm font-medium text-ink">
                    {copy.terms.freightMinorLabel} ({minorUnitExample(locale, currency)})
                  </label>
                  <input
                    id={`${baseId}-freight`}
                    name="freightMinor"
                    type="text"
                    inputMode="numeric"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    data-quote-field="freightMinor"
                    value={freightMinorText}
                    disabled={isReadOnly}
                    aria-invalid="false"
                    aria-describedby={`${baseId}-freight-check`}
                    onChange={(e) => {
                      setFreightMinorText(e.target.value)
                      setSaveFeedback('none')
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono text-sm text-ink disabled:opacity-55"
                  />
                  <MinorAmountCheck
                    id={`${baseId}-freight-check`}
                    locale={locale}
                    currency={currency}
                    text={isReadOnly ? '' : freightMinorText}
                    onUse={(minor) => {
                      setFreightMinorText(minor)
                      setSaveFeedback('none')
                    }}
                  />
                </div>

                {snapshotMeta.storedQuote ? null : (
                  <div className="min-w-0 space-y-1.5">
                    <label htmlFor={`${baseId}-discount`} className="block text-sm font-medium text-ink">
                      {copy.terms.discountMinorLabel} ({minorUnitExample(locale, currency)})
                    </label>
                    <input
                      id={`${baseId}-discount`}
                      name="discountMinor"
                      type="text"
                      inputMode="numeric"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      data-quote-field="discountMinor"
                      value={discountMinorText}
                      disabled={isReadOnly}
                      aria-invalid="false"
                      aria-describedby={`${baseId}-discount-check`}
                      onChange={(e) => {
                        setDiscountMinorText(e.target.value)
                        setSaveFeedback('none')
                      }}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono text-sm text-ink disabled:opacity-55"
                    />
                    <MinorAmountCheck
                      id={`${baseId}-discount-check`}
                      locale={locale}
                      currency={currency}
                      text={isReadOnly ? '' : discountMinorText}
                      onUse={(minor) => {
                        setDiscountMinorText(minor)
                        setSaveFeedback('none')
                      }}
                    />
                  </div>
                )}

                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={`${baseId}-valid-until`} className="block text-sm font-medium text-ink">
                    {copy.terms.validUntilLabel}
                  </label>
                  <input
                    id={`${baseId}-valid-until`}
                    name="validUntil"
                    type="date"
                    data-quote-field="validUntil"
                    value={validUntilDate}
                    disabled={isReadOnly}
                    aria-invalid={expiredValidityError ? 'true' : 'false'}
                    onChange={(e) => {
                      setValidUntilDate(e.target.value)
                      setSaveFeedback('none')
                      setExpiredValidityError(false)
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink disabled:opacity-55"
                  />
                </div>

                <div className="min-w-0 space-y-1.5 sm:col-span-2">
                  <label htmlFor={`${baseId}-payment-terms`} className="block text-sm font-medium text-ink">
                    {copy.terms.paymentTermsLabel}
                  </label>
                  <input
                    id={`${baseId}-payment-terms`}
                    name="paymentTerms"
                    type="text"
                    data-quote-field="paymentTerms"
                    value={paymentTerms}
                    disabled={isReadOnly}
                    aria-invalid="false"
                    placeholder={copy.terms.paymentTermsPlaceholder}
                    onChange={(e) => {
                      setPaymentTerms(redactRawUuids(e.target.value, 'TRM'))
                      setSaveFeedback('none')
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink disabled:opacity-55"
                  />
                </div>

                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={`${baseId}-lead-time`} className="block text-sm font-medium text-ink">
                    {copy.terms.leadTimeLabel}
                  </label>
                  <input
                    id={`${baseId}-lead-time`}
                    name="leadTime"
                    type="text"
                    data-quote-field="leadTime"
                    value={leadTime}
                    disabled={isReadOnly}
                    aria-invalid="false"
                    placeholder={copy.terms.leadTimePlaceholder}
                    onChange={(e) => {
                      setLeadTime(redactRawUuids(e.target.value, 'TRM'))
                      setSaveFeedback('none')
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink disabled:opacity-55"
                  />
                </div>

                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={`${baseId}-locale`} className="block text-sm font-medium text-ink">
                    {copy.terms.documentLanguageLabel}
                  </label>
                  <select
                    id={`${baseId}-locale`}
                    name="locale"
                    data-quote-field="locale"
                    value={docLocale || snapshotMeta.locale}
                    disabled={isReadOnly}
                    onChange={(e) => {
                      setDocLocale(e.target.value)
                      setDirty(true)
                      setSaveFeedback('none')
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink disabled:opacity-55"
                  >
                    {(['en', 'zh-CN', 'zh-TW'] as const).map((code) => (
                      <option key={code} value={code}>
                        {copy.terms.documentLanguages[code]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="min-w-0 space-y-1.5 sm:col-span-2 lg:col-span-3">
                  <label htmlFor={`${baseId}-notes`} className="block text-sm font-medium text-ink">
                    {copy.terms.notesLabel}
                  </label>
                  <textarea
                    id={`${baseId}-notes`}
                    name="notes"
                    rows={2}
                    data-quote-field="notes"
                    value={notes}
                    disabled={isReadOnly}
                    aria-invalid="false"
                    placeholder={copy.terms.notesPlaceholder}
                    onChange={(e) => {
                      setNotes(redactRawUuids(e.target.value, 'REF'))
                      setSaveFeedback('none')
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-sm text-ink disabled:opacity-55"
                  />
                </div>
              </div>
            </section>

            {snapshotMeta.storedQuote ? <p className="type-caption text-ink-muted [text-wrap:pretty]">{copy.terms.storedFieldsHint}</p> : null}

            {/* 报价行项目增删改区域 */}
            <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <h2 className="type-h2 text-ink [overflow-wrap:anywhere] [text-wrap:balance]">{copy.lines.sectionTitle}</h2>
                  <p className="type-caption text-ink-muted [overflow-wrap:anywhere] [text-wrap:pretty]">{copy.lines.sectionHint}</p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  data-quote-action="add-line"
                  disabled={isReadOnly}
                  onClick={handleAddLine}
                  className="min-h-11 shrink-0"
                >
                  {copy.lines.addLine}
                </Button>
              </div>

              {lines.length === 0 ? (
                <div className="space-y-3 rounded-[var(--radius-card)] border border-dashed border-line-strong bg-canvas p-6 text-center">
                  <h3 className="text-base font-semibold text-ink [text-wrap:balance]">{copy.states.emptyTitle}</h3>
                  <p className="type-body text-ink-muted [text-wrap:pretty]">{copy.states.emptyDescription}</p>
                  {!isReadOnly ? (
                    <div className="pt-2">
                      <Button type="button" variant="default" onClick={handleAddLine} className="min-h-11">
                        {copy.states.addFirstLine}
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="space-y-4">
                  {lines.map((line, index) => {
                    const lineCalc = totals.lines[index]
                    const lineInvalid = lineCalc ? !lineCalc.valid : false
                    const lineErrorId = `${baseId}-line-err-${index}`

                    return (
                      <fieldset
                        key={line.id}
                        data-quote-line-row={line.shortRef}
                        className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4"
                      >
                        <legend className="px-1 text-xs font-semibold text-ink-muted">
                          #{index + 1} · {line.shortRef}
                        </legend>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
                          {snapshotMeta.storedQuote ? null : (
                            <div className="min-w-0 space-y-1 lg:col-span-1">
                              <label htmlFor={`${baseId}-sku-${index}`} className="block text-xs font-medium text-ink">
                                {copy.lines.skuLabel}
                              </label>
                              <input
                                id={`${baseId}-sku-${index}`}
                                name={`line_${index}_sku`}
                                type="text"
                                autoCorrect="off"
                                autoCapitalize="none"
                                spellCheck={false}
                                data-line-field="sku"
                                value={line.sku}
                                disabled={isReadOnly}
                                aria-invalid="false"
                                placeholder={copy.lines.skuPlaceholder}
                                onChange={(e) => handleUpdateLine(line.id, 'sku', e.target.value)}
                                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 font-mono text-sm text-ink disabled:opacity-55"
                              />
                            </div>
                          )}

                          <div className="min-w-0 space-y-1 sm:col-span-2 lg:col-span-2">
                            <label htmlFor={`${baseId}-desc-${index}`} className="block text-xs font-medium text-ink">
                              {copy.lines.descriptionLabel}
                            </label>
                            <input
                              id={`${baseId}-desc-${index}`}
                              name={`line_${index}_description`}
                              type="text"
                              data-line-field="description"
                              value={line.description}
                              disabled={isReadOnly}
                              aria-invalid={lineInvalid ? 'true' : 'false'}
                              aria-describedby={lineInvalid ? lineErrorId : undefined}
                              placeholder={copy.lines.descriptionPlaceholder}
                              onChange={(e) => handleUpdateLine(line.id, 'description', e.target.value)}
                              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink disabled:opacity-55"
                            />
                          </div>

                          <div className="min-w-0 space-y-1 lg:col-span-1">
                            <label htmlFor={`${baseId}-qty-${index}`} className="block text-xs font-medium text-ink">
                              {copy.lines.quantityLabel}
                            </label>
                            <input
                              id={`${baseId}-qty-${index}`}
                              name={`line_${index}_quantity`}
                              type="text"
                              inputMode="decimal"
                              autoCorrect="off"
                              autoCapitalize="none"
                              spellCheck={false}
                              data-line-field="quantity"
                              value={line.quantity}
                              disabled={isReadOnly}
                              aria-invalid={lineInvalid ? 'true' : 'false'}
                              aria-describedby={lineInvalid ? lineErrorId : undefined}
                              onChange={(e) => handleUpdateLine(line.id, 'quantity', e.target.value)}
                              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 font-mono text-sm text-ink disabled:opacity-55"
                            />
                          </div>

                          <div className="min-w-0 space-y-1 lg:col-span-1">
                            <label htmlFor={`${baseId}-price-${index}`} className="block text-xs font-medium text-ink">
                              {copy.lines.unitPriceMinorLabel} ({minorUnitExample(locale, currency)})
                            </label>
                            <input
                              id={`${baseId}-price-${index}`}
                              name={`line_${index}_unitPriceMinor`}
                              type="text"
                              inputMode="numeric"
                              autoCorrect="off"
                              autoCapitalize="none"
                              spellCheck={false}
                              data-line-field="unitPriceMinor"
                              value={line.unitPriceMinorText}
                              disabled={isReadOnly}
                              aria-invalid={lineInvalid ? 'true' : 'false'}
                              aria-describedby={lineInvalid ? `${baseId}-price-${index}-check ${lineErrorId}` : `${baseId}-price-${index}-check`}
                              onChange={(e) => handleUpdateLine(line.id, 'unitPriceMinorText', e.target.value)}
                              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 font-mono text-sm text-ink disabled:opacity-55"
                            />
                            <MinorAmountCheck
                              id={`${baseId}-price-${index}-check`}
                              locale={locale}
                              currency={currency}
                              text={isReadOnly ? '' : line.unitPriceMinorText}
                              onUse={(minor) => handleUpdateLine(line.id, 'unitPriceMinorText', minor)}
                            />
                          </div>

                          {snapshotMeta.storedQuote ? null : (
                            <div className="min-w-0 space-y-1 lg:col-span-1">
                              <label htmlFor={`${baseId}-tax-${index}`} className="block text-xs font-medium text-ink">
                                {copy.lines.taxPercentLabel}
                              </label>
                              <input
                                id={`${baseId}-tax-${index}`}
                                name={`line_${index}_taxPercent`}
                                type="text"
                                inputMode="decimal"
                                autoCorrect="off"
                                autoCapitalize="none"
                                spellCheck={false}
                                data-line-field="taxPercent"
                                value={line.taxPercentText}
                                disabled={isReadOnly}
                                aria-invalid={lineInvalid ? 'true' : 'false'}
                                aria-describedby={lineInvalid ? lineErrorId : undefined}
                                onChange={(e) => handleUpdateLine(line.id, 'taxPercentText', e.target.value)}
                                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 font-mono text-sm text-ink disabled:opacity-55"
                              />
                            </div>
                          )}
                        </div>

                        {lineInvalid ? (
                          <p id={lineErrorId} className="type-caption text-danger [overflow-wrap:anywhere]">
                            {copy.lines.invalidLineHint}
                          </p>
                        ) : null}

                        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
                          <div className="flex flex-wrap items-center gap-4 text-xs text-ink-muted">
                            <span>
                              {copy.lines.lineSubtotalLabel}:{' '}
                              <strong className="font-mono text-ink">{formatMinorMoney(lineCalc?.subtotalMinor ?? 0n, currency, locale)}</strong>
                            </span>
                            {snapshotMeta.storedQuote ? null : (
                              <span>
                                {copy.lines.lineTaxLabel}:{' '}
                                <strong className="font-mono text-ink">{formatMinorMoney(lineCalc?.taxMinor ?? 0n, currency, locale)}</strong>
                              </span>
                            )}
                            <span>
                              {copy.lines.lineTotalLabel}:{' '}
                              <strong className="font-mono text-ink">{formatMinorMoney(lineCalc?.totalMinor ?? 0n, currency, locale)}</strong>
                            </span>
                          </div>

                          <Button
                            type="button"
                            variant="outline"
                            data-quote-action="remove-line"
                            disabled={isReadOnly}
                            onClick={() => handleRemoveLine(line.id)}
                            className="min-h-11"
                          >
                            {copy.lines.removeLine}
                          </Button>
                        </div>
                      </fieldset>
                    )
                  })}
                </div>
              )}
            </section>

            {/* 主表单保存与发送/审批提交区 */}
            <div className="flex flex-wrap items-center justify-end gap-3">
              <Button
                type="submit"
                variant="outline"
                data-quote-action="save-draft"
                disabled={!permissions.canSaveDraft || savingDraft || totals.hasInvalidLines}
                className="min-h-11"
              >
                {savingDraft ? copy.summary.savingDraft : copy.summary.saveDraft}
              </Button>

              {approval?.canSubmit && status === 'DRAFT' ? (
                <Button
                  type="button"
                  variant="default"
                  data-quote-action="submit-approval"
                  disabled={dirty || submitPhase === 'sending' || approval.state === 'PENDING' || totals.hasInvalidLines || lines.length === 0}
                  onClick={() => void handleSubmitApproval()}
                  className="min-h-11"
                >
                  {copy.summary.submitApproval}
                </Button>
              ) : permissions.requiresApproval && permissions.approvalReason !== 'ROLE_REQUIRES_APPROVAL' ? (
                <Button
                  type="button"
                  variant="default"
                  data-quote-action="submit-approval"
                  disabled={!permissions.canEdit || totals.hasInvalidLines}
                  onClick={() => setApprovalRequested(true)}
                  className="min-h-11"
                >
                  {copy.summary.submitApproval}
                </Button>
              ) : approval?.state === 'PENDING' && approval.canDecide && approval.approvalId ? null : (
                // while a request waits for this member, the decision panel above is the one way to approve
                <Button
                  type="button"
                  variant="default"
                  data-quote-action="open-send-confirm"
                  disabled={!permissions.canSendDirectly || totals.hasInvalidLines || lines.length === 0 || (snapshotMeta.storedQuote && dirty)}
                  onClick={() => setSendDialogOpen(true)}
                  className="min-h-11"
                >
                  {copy.summary.openSendConfirm}
                </Button>
              )}
            </div>
          </form>

          {status === 'DRAFT' && snapshotMeta.bankGap ? (
            <p data-quote-bank-warning className="rounded-[var(--radius-control)] bg-warn-soft px-3.5 py-2.5 type-caption text-ink [text-wrap:pretty]">
              {(snapshotMeta.bankGap === 'none' ? copy.summary.noBankAccount : copy.summary.severalBankAccounts).replace('{currency}', currency)}{' '}
              {snapshotMeta.bankGap === 'none' ? `${readerTime(payoutReadyText(locale, currency, snapshotMeta.bankReadyAtIso))} ` : null}
              <Link href="/settings/payments" className="inline-flex min-h-9 items-center font-medium text-brand underline">
                {copy.summary.setUpBankAccount}
              </Link>
            </p>
          ) : null}

          {snapshotMeta.storedQuote && dirty && permissions.canSendDirectly ? (
            <p className="type-caption text-ink-muted">{copy.summary.saveBeforeSend}</p>
          ) : null}

          {expiredValidityError ? (
            <p role="alert" className="type-caption text-danger [overflow-wrap:anywhere]">
              {copy.summary.expiredValidityNotice}
            </p>
          ) : null}

          {sendFailed ? (
            <p role="alert" className="type-caption text-danger [overflow-wrap:anywhere]">
              {copy.summary.sendFailedNotice}
            </p>
          ) : null}

          {saveFeedback === 'saved' ? (
            <p role="status" className="type-caption text-ok [overflow-wrap:anywhere]">
              {copy.summary.draftSavedNotice}
            </p>
          ) : saveFeedback === 'failed' || saveFeedback === 'too_large' ? (
            <p role="alert" className="type-caption text-danger [overflow-wrap:anywhere]">
              {saveFeedback === 'too_large' ? copy.summary.amountTooLargeNotice : copy.summary.saveFailedNotice}
            </p>
          ) : null}

          {approval?.canSubmit && status === 'DRAFT' ? (
            <p role="status" data-approval-state={approval.state ?? 'NONE'} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
              {submitPhase === 'failed'
                ? copy.summary.approvalSubmitFailed
                : dirty
                  ? copy.summary.approvalSaveFirst
                  : approval.state === 'PENDING'
                    ? copy.summary.approvalPending
                    : approval.state === 'REJECTED'
                      ? `${copy.summary.approvalRejected}${approval.reason ?? ''}`
                      : copy.summary.approvalHint}
            </p>
          ) : null}

          {approvalRequested ? (
            <p role="alert" className="type-caption text-warn [overflow-wrap:anywhere]">
              {copy.summary.approvalUnavailableNotice}
            </p>
          ) : null}
        </div>

        {/* 右侧：无损 BigInt 金额汇总卡 + PDF 双类预览 + 历史版本与替代台账 */}
        <aside className="min-w-0 space-y-6">
          {/* 无损 BigInt 汇总卡 */}
          <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5">
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere] [text-wrap:balance]">{copy.summary.sectionTitle}</h2>
            <dl className="space-y-2.5 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <dt className="text-ink-muted">{copy.summary.itemsSubtotal}</dt>
                <dd data-total-metric="itemsSubtotal" className="font-mono font-medium text-ink">
                  {formatMinorMoney(totals.itemsSubtotalMinor, currency, locale)}
                </dd>
              </div>
              {snapshotMeta.storedQuote ? null : (
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="text-ink-muted">{copy.summary.taxTotal}</dt>
                  <dd data-total-metric="taxTotal" className="font-mono font-medium text-ink">
                    {formatMinorMoney(totals.taxTotalMinor, currency, locale)}
                  </dd>
                </div>
              )}
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <dt className="text-ink-muted">{copy.summary.freight}</dt>
                <dd data-total-metric="freight" className="font-mono font-medium text-ink">
                  {formatMinorMoney(totals.freightMinor, currency, locale)}
                </dd>
              </div>
              {snapshotMeta.storedQuote ? null : (
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="text-ink-muted">{copy.summary.discount}</dt>
                  <dd data-total-metric="discount" className="font-mono font-medium text-ink">
                    -{formatMinorMoney(totals.discountMinor, currency, locale)}
                  </dd>
                </div>
              )}
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-line pt-3">
                <dt className="text-base font-semibold text-ink">{copy.summary.grandTotal}</dt>
                <dd data-total-metric="grandTotal" className="font-mono text-lg font-semibold text-ink">
                  {formatMinorMoney(totals.grandTotalMinor, currency, locale)}
                </dd>
              </div>
            </dl>
          </section>

          {/* 双类 PDF 单据预览与失败保留草稿重试 */}
          <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5">
            <div className="min-w-0 space-y-1">
              <h2 className="type-h2 text-ink [overflow-wrap:anywhere] [text-wrap:balance]">{copy.pdf.sectionTitle}</h2>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere] [text-wrap:pretty]">{copy.pdf.sectionDescription}</p>
            </div>

            {(['quote', 'pi'] as const).map((kind) => {
              const slot = pdfSlots[kind]
              const isQuote = kind === 'quote'
              const cardTitle = isQuote ? copy.pdf.quoteTitle : copy.pdf.piTitle
              const cardSub = isQuote ? copy.pdf.quoteSubtitle : copy.pdf.piSubtitle
              const triggerLabel = isQuote ? copy.pdf.quoteTrigger : copy.pdf.piTrigger

              return (
                <div
                  key={kind}
                  data-pdf-panel={kind}
                  data-pdf-state={slot.state}
                  className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4"
                >
                  <div className="min-w-0 space-y-0.5">
                    <h3 className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{cardTitle}</h3>
                    <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{cardSub}</p>
                  </div>

                  <Button
                    type="button"
                    variant="outline"
                    data-pdf-trigger={kind}
                    disabled={slot.state === 'loading'}
                    onClick={() => void handleGeneratePdf(kind)}
                    className="min-h-11 w-full"
                  >
                    {slot.state === 'loading' ? copy.pdf.generating : triggerLabel}
                  </Button>

                  {slot.state === 'ready' && slot.pdfUrl ? (
                    <div className="space-y-2 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-3">
                      <p className="text-xs font-medium text-ok">
                        {copy.pdf.readyBadge}: <span className="font-mono text-ink">{slot.fileName}</span>
                      </p>
                      <Button asChild variant="outline" className="min-h-11 w-full">
                        <a href={slot.pdfUrl} download={slot.fileName ?? undefined} data-pdf-download={kind} className="min-h-11">
                          {copy.pdf.downloadCta}
                        </a>
                      </Button>
                    </div>
                  ) : null}

                  {slot.state === 'error' ? (
                    <div role="alert" className="space-y-2.5 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3">
                      <p className="text-xs font-semibold text-danger [overflow-wrap:anywhere]">{copy.pdf.errorTitle}</p>
                      <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.pdf.errorDescription}</p>
                      <Button type="button" variant="default" data-pdf-retry={kind} onClick={() => void handleGeneratePdf(kind)} className="min-h-11 w-full">
                        {copy.pdf.retryCta}
                      </Button>
                    </div>
                  ) : null}

                  {slot.state === 'unconnected' ? (
                    <div className="space-y-1 rounded-[var(--radius-control)] border border-line bg-surface p-3">
                      <p className="text-xs font-semibold text-warn [overflow-wrap:anywhere]">{copy.pdf.unconnectedTitle}</p>
                      <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.pdf.unconnectedDescription}</p>
                    </div>
                  ) : null}
                </div>
              )
            })}
          </section>

          {/* 历史版本与替代台账 */}
          <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5">
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere] [text-wrap:balance]">{copy.revisions.sectionTitle}</h2>
            {revisions.length === 0 ? (
              <p className="type-caption text-ink-muted">{copy.revisions.empty}</p>
            ) : (
              <ul className="divide-y divide-line">
                {revisions.map((rev) => {
                  // The version the buyer has is the newest one that was sent; a draft is not it yet
                  const current = Math.max(0, ...revisions.filter((r) => r.status !== 'DRAFT' && r.status !== 'SUPERSEDED').map((r) => r.version))
                  const isDraftRev = rev.status === 'DRAFT'
                  const isSupersededRev = !isDraftRev && rev.version !== current
                  const revHref = sanitizeInternalQuotePath(rev.quoteId)
                  return (
                    <li key={rev.rawId} data-revision-row={rev.shortRef} className="space-y-1.5 py-3 first:pt-0 last:pb-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-xs font-semibold text-ink">
                          v{rev.version} · {rev.numberDisplay}
                        </span>
                        <span
                          className={cn(
                            'inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium',
                            isSupersededRev || isDraftRev ? 'bg-warn-soft text-warn' : 'bg-ok-soft text-ok',
                          )}
                        >
                          {isDraftRev ? copy.revisions.draftTag : isSupersededRev ? copy.revisions.supersededTag : copy.revisions.currentTag}
                        </span>
                      </div>
                      <p className="font-mono text-xs text-ink-muted">
                        {formatMinorMoney(rev.totalMinor, rev.currency, locale)} · <ReaderTime value={rev.updatedAtIso} />
                      </p>
                      {revHref && rev.quoteId !== quoteId ? (
                        <Link href={revHref} className="inline-flex min-h-11 items-center text-xs font-medium text-ink underline">
                          {copy.revisions.openVersion} ({rev.numberDisplay})
                        </Link>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        </aside>
      </div>

      {/* 原生 <dialog> #1：乐观锁 409 版本冲突模态框 */}
      <QuoteEditorOverlay
        id={`${baseId}-conflict-dialog`}
        dialogKind="version-conflict"
        open={conflictState.open}
        onOpenChange={(open) => {
          if (!conflictState.loadingLatest) {
            setConflictState((prev) => ({ ...prev, open }))
          }
        }}
        title={copy.conflictDialog.title}
        description={copy.conflictDialog.description}
        closeLabel={copy.conflictDialog.closeLabel}
        preventDismiss={conflictState.loadingLatest}
        viewportMode={viewportMode}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              data-conflict-action="keep-reviewing"
              disabled={conflictState.loadingLatest}
              onClick={() => setConflictState((prev) => ({ ...prev, open: false }))}
              className="min-h-11"
            >
              {copy.conflictDialog.keepReviewingCta}
            </Button>
            <Button
              type="button"
              variant="default"
              data-conflict-action="load-latest"
              disabled={conflictState.loadingLatest}
              onClick={() => void handleLoadServerLatest()}
              className="min-h-11"
            >
              {conflictState.loadingLatest ? copy.conflictDialog.loadingLatestCta : copy.conflictDialog.loadLatestCta}
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div data-conflict-side="local" className="space-y-2 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
            <h3 className="text-sm font-semibold text-ink">{copy.conflictDialog.localSideTitle}</h3>
            <dl className="space-y-1 text-xs">
              <div className="flex justify-between gap-2">
                <dt className="text-ink-muted">{copy.conflictDialog.expectedVersionLabel}</dt>
                <dd className="font-mono font-semibold text-ink">v{version}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-ink-muted">{copy.conflictDialog.lineCountLabel}</dt>
                <dd className="font-mono text-ink">{lines.length}</dd>
              </div>
              <div className="space-y-0.5">
                <dt className="text-ink-muted">{copy.conflictDialog.incotermSummaryLabel}</dt>
                <dd className="font-medium text-ink [overflow-wrap:anywhere]">
                  {incoterm}
                  {incotermPlace.trim() ? ` · ${incotermPlace.trim()}` : ''}
                </dd>
              </div>
              <div className="flex justify-between gap-2 border-t border-line pt-1.5">
                <dt className="text-ink-muted">{copy.conflictDialog.totalSummaryLabel}</dt>
                <dd className="font-mono font-semibold text-ink">{formatMinorMoney(totals.grandTotalMinor, currency, locale)}</dd>
              </div>
            </dl>
          </div>

          <div data-conflict-side="server" className="space-y-2 rounded-[var(--radius-card)] border border-warn/40 bg-warn-soft p-4">
            <h3 className="text-sm font-semibold text-ink">{copy.conflictDialog.serverSideTitle}</h3>
            <dl className="space-y-1 text-xs">
              <div className="flex justify-between gap-2">
                <dt className="text-ink-muted">{copy.conflictDialog.serverVersionLabel}</dt>
                <dd className="font-mono font-semibold text-ink">v{conflictState.serverVersion}</dd>
              </div>
              <div className="space-y-0.5">
                <dt className="text-ink-muted">{copy.conflictDialog.updatedByLabel}</dt>
                <dd className="font-medium text-ink [overflow-wrap:anywhere]">{conflictState.updatedByDisplay}</dd>
              </div>
              {conflictState.serverGrandTotalMinor !== null ? (
                <div className="flex justify-between gap-2 border-t border-line pt-1.5">
                  <dt className="text-ink-muted">{copy.conflictDialog.totalSummaryLabel}</dt>
                  <dd className="font-mono font-semibold text-ink">{formatMinorMoney(conflictState.serverGrandTotalMinor, currency, locale)}</dd>
                </div>
              ) : null}
            </dl>
          </div>
        </div>
      </QuoteEditorOverlay>

      {/* 原生 <dialog> #2：发送给买家二次确认模态框 */}
      <QuoteEditorOverlay
        id={`${baseId}-send-dialog`}
        dialogKind="send-confirm"
        open={sendDialogOpen}
        onOpenChange={(open) => {
          if (!sendingQuote) {
            setSendDialogOpen(open)
          }
        }}
        title={copy.sendDialog.title}
        description={
          snapshotMeta.bankGap
            ? `${copy.sendDialog.description} ${(snapshotMeta.bankGap === 'none' ? copy.summary.noBankAccount : copy.summary.severalBankAccounts).replace('{currency}', currency)}${snapshotMeta.bankGap === 'none' ? ` ${readerTime(payoutReadyText(locale, currency, snapshotMeta.bankReadyAtIso))}` : ''}`
            : copy.sendDialog.description
        }
        closeLabel={copy.sendDialog.closeLabel}
        preventDismiss={sendingQuote}
        viewportMode={viewportMode}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              data-send-confirm-action="cancel"
              disabled={sendingQuote}
              onClick={() => setSendDialogOpen(false)}
              className="min-h-11"
            >
              {copy.sendDialog.cancelCta}
            </Button>
            <Button
              type="button"
              variant="default"
              data-send-confirm-action="confirm"
              disabled={sendingQuote}
              onClick={() => void handleConfirmSend()}
              className="min-h-11"
            >
              {sendingQuote
                ? copy.sendDialog.submittingCta
                : snapshotMeta.emailConfigured
                  ? copy.sendDialog.confirmEmailCta
                  : keepsBuyerLink
                    ? copy.revise.sendKeepsLinkCta
                    : copy.sendDialog.confirmShareLinkCta}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <dl className="space-y-2.5 rounded-[var(--radius-card)] border border-line bg-canvas p-4 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <dt className="text-ink-muted">{copy.sendDialog.buyerEmailLabel}</dt>
              <dd data-send-summary="buyerEmail" className="font-mono font-medium text-ink [overflow-wrap:anywhere]">
                {snapshotMeta.hasBuyerEmail ? snapshotMeta.buyerEmailMasked : copy.header.buyerEmailUnset}
              </dd>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <dt className="text-ink-muted">{copy.sendDialog.grandTotalLabel}</dt>
              <dd data-send-summary="grandTotal" className="font-mono text-base font-semibold text-ink">
                {formatMinorMoney(totals.grandTotalMinor, currency, locale)}
              </dd>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <dt className="text-ink-muted">{copy.sendDialog.incotermLabel}</dt>
              <dd className="font-medium text-ink [overflow-wrap:anywhere]">
                {incoterm}
                {incotermPlace.trim() ? ` · ${incotermPlace.trim()}` : ''}
              </dd>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <dt className="text-ink-muted">{copy.sendDialog.validUntilLabel}</dt>
              <dd data-send-summary="validUntil" className="font-mono text-ink">
                {validUntilDate || copy.sendDialog.validUntilUnset}
              </dd>
            </div>
          </dl>

          <ul data-send-summary="lines" className="space-y-1.5 text-sm text-ink">
            {lines.map((line) => {
              const small = smallAmount(locale, currency, line.unitPriceMinorText)
              return (
                <li key={line.id} className="[overflow-wrap:anywhere]">
                  {line.description || line.sku} · {line.quantity} × {formatMinorMoney(toMinorBigInt(line.unitPriceMinorText), currency, locale)}
                  {small ? <span className="block rounded-[var(--radius-control)] bg-warn-soft px-2 py-1 font-semibold text-ink">{small.words}</span> : null}
                </li>
              )
            })}
            {(
              [
                [copy.summary.freight, freightMinorText],
                [copy.summary.discount, discountMinorText],
              ] as const
            ).map(([label, text]) => {
              const small = smallAmount(locale, currency, text)
              return small ? (
                <li key={label} className="rounded-[var(--radius-control)] bg-warn-soft px-2 py-1 font-semibold text-ink [overflow-wrap:anywhere]">
                  {label}: {small.words}
                </li>
              ) : null
            })}
          </ul>
          {snapshotMeta.sellerNameMissing ? <SellerNameNotice locale={locale} name={snapshotMeta.sellerNameSeen} /> : null}

          {snapshotMeta.emailConfigured ? (
            <p data-email-channel-notice="configured" className="type-caption text-ink-muted [overflow-wrap:anywhere]">
              {copy.sendDialog.emailConfiguredNotice}
            </p>
          ) : (
            <div data-email-channel-notice="unconfigured" className="space-y-1.5 rounded-[var(--radius-card)] border border-warn/40 bg-warn-soft p-4">
              {keepsBuyerLink ? null : (
                <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">
                  {snapshotMeta.storedQuote ? copy.sendDialog.linkOnlyTitle : copy.sendDialog.emailUnconfiguredTitle}
                </p>
              )}
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere] [text-wrap:pretty]">
                {snapshotMeta.storedQuote
                  ? keepsBuyerLink
                    ? copy.sendDialog.linkOnlyKeepsBody
                    : copy.sendDialog.linkOnlyBody
                  : keepsBuyerLink
                    ? copy.revise.sendKeepsLinkBody
                    : copy.sendDialog.emailUnconfiguredBody}
              </p>
            </div>
          )}
        </div>
      </QuoteEditorOverlay>
    </div>
  )
}
