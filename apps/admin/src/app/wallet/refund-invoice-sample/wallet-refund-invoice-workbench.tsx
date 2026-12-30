'use client'

import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { Input } from '@/components/ui/input'
import { StepUpDialog } from '@/components/ui/step-up-dialog'
import { Textarea } from '@/components/ui/textarea'
import { walletTaskName } from '../task-name'
import { WalletIssuedSamplePanel } from './wallet-issued-sample-panel'
import { WalletOwnRequestsPanel } from './wallet-own-requests-panel'
import { WalletRefundConfirmDialog } from './wallet-refund-confirm-dialog'
import {
  DISPUTE_CATEGORIES,
  type DisputeCategory,
  type DisputeValidationErrorCode,
  evaluateIssuedSampleDetail,
  type InvoiceValidationErrorCode,
  type NormalizedDisputeTicketReceipt,
  type NormalizedInvoicePendingReceipt,
  type NormalizedIssuedSampleDetail,
  type NormalizedIssuedSampleRecord,
  type NormalizedRefundPendingReceipt,
  type NormalizedUsageLine,
  type NormalizedWorkbenchSnapshot,
  normalizeDisputeTicketReceipt,
  normalizeInvoicePendingReceipt,
  normalizeRefundReceipt,
  normalizeWorkbenchSnapshot,
  type PersistedWorkbenchDraft,
  resolveWorkbenchCopy,
  type ServerIssuedSampleDetailInput,
  type ServerWorkbenchSnapshotInput,
  type SupportedWorkbenchLocale,
  validateDisputeDraft,
  validateInvoiceApplicationDraft,
} from './wallet-refund-invoice-model'

export interface WalletRefundInvoiceWorkbenchProps {
  readonly locale: SupportedWorkbenchLocale
  readonly scopeKey?: string
  readonly autoFetch?: boolean
  readonly initialSnapshot?: ServerWorkbenchSnapshotInput | null
}

type WorkbenchLoadPhase = 'loading' | 'ready' | 'error' | 'unconnected' | 'forbidden_readonly'

const DRAFT_STORAGE_PREFIX = 'adm-wallet-refund-invoice-draft:'

function readPersistedDraft(storageKey: string): Partial<PersistedWorkbenchDraft> | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.sessionStorage.getItem(storageKey)
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Partial<PersistedWorkbenchDraft>) : null
  } catch {
    return null
  }
}

function writePersistedDraft(storageKey: string, draft: PersistedWorkbenchDraft): void {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.setItem(storageKey, JSON.stringify(draft))
  } catch {
    // sessionStorage 配额受限时静默降级，内存态仍保留草稿
  }
}

function derivePhaseFromSnapshot(normalized: NormalizedWorkbenchSnapshot | null, autoFetch: boolean): WorkbenchLoadPhase {
  if (normalized) {
    if (normalized.readOnlyRole) return 'forbidden_readonly'
    if (!normalized.serviceConnected) return 'unconnected'
    return 'ready'
  }
  return autoFetch ? 'loading' : 'unconnected'
}

export function WalletRefundInvoiceWorkbench({ locale, scopeKey = 'default', autoFetch = true, initialSnapshot = null }: WalletRefundInvoiceWorkbenchProps) {
  const copy = resolveWorkbenchCopy(locale)
  const baseId = useId()
  const refundHeadingId = `${baseId}-refund-heading`
  const disputeHeadingId = `${baseId}-dispute-heading`
  const disputeCategorySelectId = `${baseId}-dispute-category`
  const invoiceHeadingId = `${baseId}-invoice-heading`

  const draftStorageKey = `${DRAFT_STORAGE_PREFIX}${scopeKey}`

  const initialNormalized: NormalizedWorkbenchSnapshot | null = initialSnapshot ? normalizeWorkbenchSnapshot(initialSnapshot) : null

  const [phase, setPhase] = useState<WorkbenchLoadPhase>(() => derivePhaseFromSnapshot(initialNormalized, autoFetch))
  const [snapshot, setSnapshot] = useState<NormalizedWorkbenchSnapshot>(
    () =>
      initialNormalized ?? {
        serviceConnected: false,
        readOnlyRole: false,
        stepUpRequired: false,
        requests: null,
        refundQuote: null,
        usageItems: [],
        issuedSamples: [],
      },
  )

  const savedDraft = readPersistedDraft(draftStorageKey)

  // 1) 未用余额退款状态
  const [refundNote, setRefundNote] = useState(savedDraft?.refundNote ?? '')
  const [confirmDialogOpen, setConfirmDialogOpen] = useState(false)
  const [stepUpOpen, setStepUpOpen] = useState(false)
  const [refundSubmitting, setRefundSubmitting] = useState(false)
  const [refundSubmitError, setRefundSubmitError] = useState<string | null>(null)
  const [refundReceipt, setRefundReceipt] = useState<NormalizedRefundPendingReceipt | null>(null)
  const refundInFlightRef = useRef(false)

  // 2) 单笔消耗账单争议状态
  const [selectedUsageRef, setSelectedUsageRef] = useState<string>(savedDraft?.selectedUsageRef ?? '')
  const [disputeCategory, setDisputeCategory] = useState<DisputeCategory>(
    savedDraft?.disputeCategory && (DISPUTE_CATEGORIES as readonly string[]).includes(savedDraft.disputeCategory)
      ? savedDraft.disputeCategory
      : 'DUPLICATE_DEDUCTION',
  )
  const [disputeReason, setDisputeReason] = useState(savedDraft?.disputeReason ?? '')
  const [disputeFieldErrors, setDisputeFieldErrors] = useState<Partial<Record<'usage' | 'reason', DisputeValidationErrorCode>>>({})
  const [disputeSubmitting, setDisputeSubmitting] = useState(false)
  const [disputeSubmitError, setDisputeSubmitError] = useState<string | null>(null)
  const [disputeReceipt, setDisputeReceipt] = useState<NormalizedDisputeTicketReceipt | null>(null)
  const [ticketCopyStatus, setTicketCopyStatus] = useState<string | null>(null)
  const disputeInFlightRef = useRef(false)

  // 3) 开票申请登记状态（零税率）
  const [taxId, setTaxId] = useState(savedDraft?.taxId ?? '')
  const [invoiceTitle, setInvoiceTitle] = useState(savedDraft?.invoiceTitle ?? '')
  const [amountRangeNote, setAmountRangeNote] = useState(savedDraft?.amountRangeNote ?? '')
  const [contactEmail, setContactEmail] = useState(savedDraft?.contactEmail ?? '')
  const [invoiceFieldErrors, setInvoiceFieldErrors] = useState<
    Partial<Record<'taxId' | 'invoiceTitle' | 'amountRangeNote' | 'contactEmail', InvoiceValidationErrorCode>>
  >({})
  const [invoiceSubmitting, setInvoiceSubmitting] = useState(false)
  const [invoiceSubmitError, setInvoiceSubmitError] = useState<string | null>(null)
  const [invoiceReceipt, setInvoiceReceipt] = useState<NormalizedInvoicePendingReceipt | null>(null)
  const invoiceInFlightRef = useRef(false)

  // 4) 已开具样票安全预览状态
  const [activeSampleDetail, setActiveSampleDetail] = useState<NormalizedIssuedSampleDetail | null>(null)
  const [inspectingSampleRef, setInspectingSampleRef] = useState<string | null>(null)
  const [sampleLoadError, setSampleLoadError] = useState<string | null>(null)
  const sampleInspectInFlightRef = useRef(false)

  // 当调用方在不换 key 的情况下切换 scopeKey / autoFetch / initialSnapshot 时同步重置视图与草稿域
  const [trackedProps, setTrackedProps] = useState({ scopeKey, autoFetch, initialSnapshot })
  if (trackedProps.scopeKey !== scopeKey || trackedProps.autoFetch !== autoFetch || trackedProps.initialSnapshot !== initialSnapshot) {
    setTrackedProps({ scopeKey, autoFetch, initialSnapshot })
    setStepUpOpen(false)
    const nextNormalized = initialSnapshot ? normalizeWorkbenchSnapshot(initialSnapshot) : null
    setPhase(derivePhaseFromSnapshot(nextNormalized, autoFetch))
    setSnapshot(
      nextNormalized ?? {
        serviceConnected: false,
        readOnlyRole: false,
        stepUpRequired: false,
        requests: null,
        refundQuote: null,
        usageItems: [],
        issuedSamples: [],
      },
    )
    const nextDraft = readPersistedDraft(draftStorageKey)
    setRefundNote(nextDraft?.refundNote ?? '')
    setSelectedUsageRef(nextDraft?.selectedUsageRef ?? '')
    setDisputeCategory(
      nextDraft?.disputeCategory && (DISPUTE_CATEGORIES as readonly string[]).includes(nextDraft.disputeCategory)
        ? nextDraft.disputeCategory
        : 'DUPLICATE_DEDUCTION',
    )
    setDisputeReason(nextDraft?.disputeReason ?? '')
    setTaxId(nextDraft?.taxId ?? '')
    setInvoiceTitle(nextDraft?.invoiceTitle ?? '')
    setAmountRangeNote(nextDraft?.amountRangeNote ?? '')
    setContactEmail(nextDraft?.contactEmail ?? '')
    setConfirmDialogOpen(false)
    setRefundSubmitError(null)
    setRefundReceipt(null)
    setDisputeFieldErrors({})
    setDisputeSubmitError(null)
    setDisputeReceipt(null)
    setTicketCopyStatus(null)
    setInvoiceFieldErrors({})
    setInvoiceSubmitError(null)
    setInvoiceReceipt(null)
    setActiveSampleDetail(null)
    setSampleLoadError(null)
  }

  const persistCurrentDraft = useCallback(
    (overrides?: Partial<PersistedWorkbenchDraft>) => {
      writePersistedDraft(draftStorageKey, {
        refundNote,
        selectedUsageRef,
        disputeCategory,
        disputeReason,
        taxId,
        invoiceTitle,
        amountRangeNote,
        contactEmail,
        ...overrides,
      })
    },
    [amountRangeNote, contactEmail, disputeCategory, disputeReason, draftStorageKey, invoiceTitle, refundNote, selectedUsageRef, taxId],
  )

  const loadWorkbenchData = useCallback(async () => {
    setPhase('loading')
    try {
      const res = await fetch('/api/wallet/refunds', {
        method: 'GET',
        headers: { accept: 'application/json' },
      })
      if (res.status === 403) {
        setSnapshot((prev) => ({ ...prev, readOnlyRole: true }))
        setPhase('forbidden_readonly')
        return
      }
      if (res.status === 404 || res.status === 501 || res.status === 503) {
        setSnapshot((prev) => ({ ...prev, serviceConnected: false }))
        setPhase('unconnected')
        return
      }
      if (!res.ok) {
        setPhase('error')
        return
      }
      const payload = (await res.json()) as unknown
      const normalized = normalizeWorkbenchSnapshot(payload)
      setSnapshot(normalized)
      if (normalized.readOnlyRole) {
        setPhase('forbidden_readonly')
      } else if (!normalized.serviceConnected) {
        setPhase('unconnected')
      } else {
        setPhase('ready')
      }
    } catch {
      setPhase('error')
    }
  }, [])

  useEffect(() => {
    if (!initialSnapshot && autoFetch) {
      void loadWorkbenchData()
    }
  }, [autoFetch, initialSnapshot, loadWorkbenchData])

  const isReadOnly = phase === 'forbidden_readonly' || snapshot.readOnlyRole
  const isUnconnected = phase === 'unconnected' || (!snapshot.serviceConnected && phase !== 'loading' && phase !== 'error')

  const selectedUsage: NormalizedUsageLine | null = snapshot.usageItems.find((item) => item.shortRef === selectedUsageRef) ?? null

  // --- 1. 提交未用余额退款（经原生 <dialog> 二次确认 + 同步防重复提交锁） ---
  const handleConfirmSubmitRefund = async (stepUpCode?: string) => {
    if (refundInFlightRef.current || isReadOnly || !snapshot.refundQuote) return
    // 开了两步验证的账号先收验证码；没开的账号直接提交
    if (snapshot.stepUpRequired && !stepUpCode) {
      setConfirmDialogOpen(false)
      setStepUpOpen(true)
      return
    }
    refundInFlightRef.current = true
    setRefundSubmitting(true)
    setRefundSubmitError(null)

    try {
      const res = await fetch('/api/wallet/refunds', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          ...(stepUpCode ? { 'x-step-up-code': stepUpCode } : {}),
        },
        body: JSON.stringify({ note: refundNote.trim() }),
      })

      if (res.status === 403) {
        setPhase('forbidden_readonly')
        setConfirmDialogOpen(false)
        return
      }

      if (!res.ok) {
        persistCurrentDraft()
        setRefundSubmitError(
          stepUpCode && res.status === 401
            ? copy.refund.wrongCodeError
            : stepUpCode && res.status === 429
              ? copy.refund.codeLockedError
              : copy.refund.submitFailedError,
        )
        return
      }

      const raw = (await res.json()) as Record<string, unknown>
      const receipt = normalizeRefundReceipt(raw, snapshot.refundQuote)
      setRefundReceipt(receipt)
      setConfirmDialogOpen(false)
      void refreshOwnRequests()
    } catch {
      persistCurrentDraft()
      setRefundSubmitError(copy.refund.submitFailedError)
    } finally {
      refundInFlightRef.current = false
      setRefundSubmitting(false)
    }
  }

  // 提交成功后只刷新“我的申请”列表，不重置页面上的回执与草稿
  const refreshOwnRequests = async () => {
    if (!snapshot.requests) return
    try {
      const res = await fetch('/api/wallet/refunds', { method: 'GET', headers: { accept: 'application/json' } })
      if (!res.ok) return
      const { requests } = normalizeWorkbenchSnapshot(await res.json())
      setSnapshot((prev) => ({ ...prev, requests }))
    } catch {
      // 列表下次打开页面时再读
    }
  }

  // --- 2. 提交单笔按量消耗争议（POST /api/wallet/usage/:id/disputes） ---
  const handleDisputeSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (disputeInFlightRef.current || isReadOnly) return

    const validation = validateDisputeDraft({
      selectedUsage,
      category: disputeCategory,
      reason: disputeReason,
    })

    if (!validation.ok) {
      setDisputeFieldErrors(validation.errors)
      setDisputeSubmitError(null)
      return
    }

    if (!selectedUsage) return

    disputeInFlightRef.current = true
    setDisputeFieldErrors({})
    setDisputeSubmitError(null)
    setDisputeSubmitting(true)

    try {
      const res = await fetch(`/api/wallet/usage/${encodeURIComponent(selectedUsage.apiId)}/disputes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          category: validation.category,
          reason: validation.normalizedReason,
        }),
      })

      if (res.status === 403) {
        setPhase('forbidden_readonly')
        return
      }

      if (!res.ok) {
        persistCurrentDraft()
        setDisputeSubmitError(copy.dispute.submitFailedError)
        return
      }

      const raw = (await res.json()) as Record<string, unknown>
      const receipt = normalizeDisputeTicketReceipt(raw, selectedUsage, validation.category, validation.normalizedReason)
      setDisputeReceipt(receipt)
      setTicketCopyStatus(null)
      void refreshOwnRequests()
      setSnapshot((prev) => ({
        ...prev,
        usageItems: prev.usageItems.map((u) => (u.shortRef === selectedUsage.shortRef ? { ...u, status: 'disputed', canDispute: false } : u)),
      }))
    } catch {
      persistCurrentDraft()
      setDisputeSubmitError(copy.dispute.submitFailedError)
    } finally {
      disputeInFlightRef.current = false
      setDisputeSubmitting(false)
    }
  }

  const handleCopyDisputeTicket = async () => {
    if (!disputeReceipt) return
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
        await navigator.clipboard.writeText(disputeReceipt.ticketNo)
        setTicketCopyStatus(`${copy.dispute.copiedFeedbackPrefix}${disputeReceipt.ticketNo}`)
        return
      }
      setTicketCopyStatus(`${copy.dispute.copyFallbackPrefix}${disputeReceipt.ticketNo}`)
    } catch {
      setTicketCopyStatus(`${copy.dispute.copyFallbackPrefix}${disputeReceipt.ticketNo}`)
    }
  }

  // --- 3. 提交开票申请登记（POST /api/wallet/invoices，零税率） ---
  const handleInvoiceSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (invoiceInFlightRef.current || isReadOnly) return

    const validation = validateInvoiceApplicationDraft({
      taxId,
      invoiceTitle,
      amountRangeNote,
      contactEmail,
    })

    if (!validation.ok) {
      setInvoiceFieldErrors(validation.errors)
      setInvoiceSubmitError(null)
      return
    }

    invoiceInFlightRef.current = true
    setInvoiceFieldErrors({})
    setInvoiceSubmitError(null)
    setInvoiceSubmitting(true)

    try {
      const res = await fetch('/api/wallet/invoices', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(validation.sanitizedDraft),
      })

      if (res.status === 403) {
        setPhase('forbidden_readonly')
        return
      }

      if (!res.ok) {
        persistCurrentDraft()
        setInvoiceSubmitError(copy.invoice.submitFailedError)
        return
      }

      const raw = (await res.json()) as Record<string, unknown>
      const receipt = normalizeInvoicePendingReceipt(raw, validation.sanitizedDraft)
      setInvoiceReceipt(receipt)
      void refreshOwnRequests()
    } catch {
      persistCurrentDraft()
      setInvoiceSubmitError(copy.invoice.submitFailedError)
    } finally {
      invoiceInFlightRef.current = false
      setInvoiceSubmitting(false)
    }
  }

  // --- 4. 查询已开具样票详情与附件安全校验（GET /api/wallet/invoices/:id） ---
  const handleInspectSample = async (sample: NormalizedIssuedSampleRecord) => {
    if (sampleInspectInFlightRef.current) return
    sampleInspectInFlightRef.current = true
    setInspectingSampleRef(sample.shortRef)
    setSampleLoadError(null)

    try {
      const res = await fetch(`/api/wallet/invoices/${encodeURIComponent(sample.apiId)}`, {
        method: 'GET',
        headers: { accept: 'application/json' },
      })

      if (!res.ok) {
        setSampleLoadError(copy.sample.loadFailedError)
        return
      }

      const raw = (await res.json()) as ServerIssuedSampleDetailInput
      const evaluated = evaluateIssuedSampleDetail({
        ...raw,
        id: raw.id ?? sample.apiId,
        sampleNo: raw.sampleNo ?? sample.sampleNo,
        issuedAt: raw.issuedAt ?? sample.issuedAt,
        invoiceTitle: raw.invoiceTitle ?? sample.invoiceTitle,
        faceAmountDisplay: raw.faceAmountDisplay ?? sample.faceAmountDisplay,
      })
      setActiveSampleDetail(evaluated)
    } catch {
      setSampleLoadError(copy.sample.loadFailedError)
    } finally {
      sampleInspectInFlightRef.current = false
      setInspectingSampleRef(null)
    }
  }

  if (phase === 'loading') {
    return (
      <div
        data-workbench="wallet-refund-invoice-sample"
        data-workbench-state="loading"
        aria-busy="true"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <p className="type-body text-ink-muted">{copy.states.loadingTitle}</p>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="h-36 animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
          <div className="h-36 animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
        </div>
      </div>
    )
  }

  if (phase === 'error') {
    return (
      <div
        data-workbench="wallet-refund-invoice-sample"
        data-workbench-state="error"
        role="alert"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-5 text-ink"
      >
        <div className="space-y-1">
          <h2 className="type-h2 text-danger">{copy.states.errorTitle}</h2>
          <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.states.errorBody}</p>
        </div>
        <Button type="button" variant="outline" data-action="retry-load-workbench" onClick={() => void loadWorkbenchData()} className="min-h-11">
          {copy.states.retryBtn}
        </Button>
      </div>
    )
  }

  const quote = snapshot.refundQuote
  const dash = copy.states.placeholderDash

  return (
    <div data-workbench="wallet-refund-invoice-sample" className="min-w-0 space-y-6">
      {/* 403 / 只读成员角色门禁提示 */}
      {isReadOnly ? (
        <div data-role-gate="readonly" role="status" className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 text-ink">
          <p className="type-body-strong text-warn">{copy.states.readonlyTitle}</p>
          <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.states.readonlyBody}</p>
        </div>
      ) : null}

      {/* 账本服务未连接诚实降级横幅（不展示虚假 0 余额） */}
      {isUnconnected ? (
        <div
          data-service-state="unconnected"
          role="status"
          className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-line bg-surface-muted p-4 text-ink"
        >
          <p className="type-body-strong text-ink">{copy.states.unconnectedTitle}</p>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.states.unconnectedBody}</p>
        </div>
      ) : null}

      {/* 1440px 双栏 / 390px 单列自适应主工作区（min-w-0 防溢出） */}
      <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-2">
        {/* 模块 1：未用余额退款（服务端权威金额逐字直出，零前端自行扣算） */}
        <section
          aria-labelledby={refundHeadingId}
          data-section="unused-balance-refund"
          data-refund-state={refundReceipt ? 'refund_pending' : 'quote'}
          className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1">
            <h2 id={refundHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.refund.sectionTitle}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.refund.sectionSubtitle}</p>
          </div>

          {refundReceipt ? (
            <div
              data-refund-receipt="refund_pending"
              role="status"
              className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4 text-ink"
            >
              <div className="space-y-1">
                <h3 className="type-h3 text-ok">{copy.refund.pendingTitle}</h3>
                <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.refund.pendingSubtitle}</p>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <DataRow label={copy.refund.applicationNoLabel} value={refundReceipt.applicationNo} />
                <DataRow label={copy.refund.submittedAtLabel} value={<ReaderTime value={refundReceipt.submittedAt} />} />
                <DataRow label={copy.refund.refundableTopupLabel} value={refundReceipt.refundableTopupDisplay} />
                <DataRow label={copy.refund.channelFeeLabel} value={refundReceipt.channelFeeDeductionDisplay} />
                <DataRow label={copy.refund.nonRefundableGrantLabel} value={refundReceipt.nonRefundableGrantDisplay} />
                <DataRow label={copy.refund.estimatedNetLabel} value={refundReceipt.estimatedNetRefundDisplay} />
                <DataRow
                  label={copy.refund.originalChannelLabel}
                  value={refundReceipt.returnRouteDisplay || copy.refund.originalChannelFallback}
                  className="sm:col-span-2"
                />
              </div>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.refund.returnRouteGuide}</p>
            </div>
          ) : (
            <div className="min-w-0 space-y-4">
              <div className="grid grid-cols-1 gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4 sm:grid-cols-2">
                <DataRow
                  label={copy.refund.refundableTopupLabel}
                  value={<span data-refund-field="refundable-topup">{quote ? quote.refundableTopupDisplay : dash}</span>}
                />
                <DataRow
                  label={copy.refund.channelFeeLabel}
                  value={<span data-refund-field="channel-fee">{quote ? quote.channelFeeDeductionDisplay : dash}</span>}
                />
                <DataRow
                  label={copy.refund.nonRefundableGrantLabel}
                  value={<span data-refund-field="non-refundable-grant">{quote ? quote.nonRefundableGrantDisplay : dash}</span>}
                />
                <DataRow
                  label={copy.refund.estimatedNetLabel}
                  value={
                    <span data-refund-field="estimated-net" className="font-semibold text-ink">
                      {quote ? quote.estimatedNetRefundDisplay : dash}
                    </span>
                  }
                />
                <DataRow
                  label={copy.refund.originalChannelLabel}
                  value={<span data-refund-field="original-channel">{quote ? quote.originalChannelDisplay || copy.refund.originalChannelFallback : dash}</span>}
                  className="sm:col-span-2"
                />
              </div>

              {/* 渠道手续费扣除明细 */}
              <div className="space-y-2">
                <h3 className="type-h3 text-ink">{copy.refund.feeBreakdownHeading}</h3>
                {!quote || quote.feeBreakdown.length === 0 ? (
                  <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-2.5 type-caption text-ink-muted">
                    {copy.refund.feeBreakdownEmpty}
                  </p>
                ) : (
                  <ul data-refund-fee-list="" className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
                    {quote.feeBreakdown.map((fee) => (
                      <li key={fee.shortRef} data-fee-item={fee.shortRef} className="flex flex-wrap items-start justify-between gap-2 px-3.5 py-2.5">
                        <div className="min-w-0 flex-1">
                          <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{fee.label}</p>
                          {fee.note ? <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{fee.note}</p> : null}
                        </div>
                        <span className="shrink-0 tabular-nums type-body-strong text-ink">{fee.amountDisplay}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* 不可退的运营补偿与赠送额度明细 */}
              <div className="space-y-2">
                <h3 className="type-h3 text-ink">{copy.refund.grantBreakdownHeading}</h3>
                {!quote || quote.nonRefundableItems.length === 0 ? (
                  <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-2.5 type-caption text-ink-muted">
                    {copy.refund.grantBreakdownEmpty}
                  </p>
                ) : (
                  <ul data-refund-grant-list="" className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
                    {quote.nonRefundableItems.map((grant) => (
                      <li key={grant.shortRef} data-grant-item={grant.shortRef} className="flex flex-wrap items-start justify-between gap-2 px-3.5 py-2.5">
                        <div className="min-w-0 flex-1">
                          <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{grant.label}</p>
                          {grant.reason ? <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{grant.reason}</p> : null}
                        </div>
                        <span className="shrink-0 tabular-nums type-body-strong text-ink">{grant.amountDisplay}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <Input
                name="refundNote"
                type="text"
                disabled={isReadOnly || !quote?.canSubmitRefund}
                label={copy.refund.refundNoteLabel}
                placeholder={copy.refund.refundNotePlaceholder}
                value={refundNote}
                onChange={(e) => {
                  const next = e.target.value
                  setRefundNote(next)
                  persistCurrentDraft({ refundNote: next })
                }}
              />

              {!quote?.canSubmitRefund && !isUnconnected ? (
                <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-2.5 type-caption text-ink-muted">
                  {copy.refund.unavailableNotice}
                </p>
              ) : null}

              <Button
                type="button"
                data-action="open-refund-dialog"
                disabled={isReadOnly || !quote?.canSubmitRefund}
                onClick={() => {
                  setRefundSubmitError(null)
                  setConfirmDialogOpen(true)
                }}
                className="min-h-11 w-full sm:w-auto"
              >
                {copy.refund.openConfirmBtn}
              </Button>
            </div>
          )}
        </section>

        {/* 模块 2：对单笔消耗发起账单争议（工单号回执与一键复制） */}
        <section
          aria-labelledby={disputeHeadingId}
          data-section="single-usage-dispute"
          data-dispute-state={disputeReceipt ? 'ticket' : 'form'}
          className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1">
            <h2 id={disputeHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.dispute.sectionTitle}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.dispute.sectionSubtitle}</p>
          </div>

          {disputeReceipt ? (
            <div
              data-dispute-receipt="ticket"
              role="status"
              className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4 text-ink"
            >
              <div className="space-y-1">
                <h3 className="type-h3 text-ok">{copy.dispute.ticketTitle}</h3>
                <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.dispute.ticketSubtitle}</p>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <DataRow
                  label={copy.dispute.ticketNoLabel}
                  value={
                    <span data-dispute-field="ticket-no" className="font-mono font-semibold text-ink">
                      {disputeReceipt.ticketNo}
                    </span>
                  }
                />
                <DataRow label={copy.refund.submittedAtLabel} value={<ReaderTime value={disputeReceipt.submittedAt} />} />
                <DataRow
                  label={copy.dispute.selectedSummaryLabel}
                  value={`${disputeReceipt.usageTitle} (${disputeReceipt.usageShortRef}) · ${disputeReceipt.billedAmountDisplay}`}
                  className="sm:col-span-2"
                />
                <DataRow label={copy.dispute.reasonLabel} value={disputeReceipt.reason} className="sm:col-span-2" />
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <Button type="button" data-action="copy-dispute-ticket" onClick={() => void handleCopyDisputeTicket()} className="min-h-11">
                  {copy.dispute.copyTicketBtn}
                </Button>
                {!isReadOnly ? (
                  <Button
                    type="button"
                    variant="outline"
                    data-action="new-usage-dispute"
                    onClick={() => {
                      setDisputeReceipt(null)
                      setSelectedUsageRef('')
                      setDisputeReason('')
                      setTicketCopyStatus(null)
                    }}
                    className="min-h-11"
                  >
                    {copy.dispute.newDisputeBtn}
                  </Button>
                ) : null}
              </div>

              {ticketCopyStatus ? (
                <p
                  data-dispute-copy-status=""
                  role="status"
                  className="rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2.5 type-caption text-ink"
                >
                  {ticketCopyStatus}
                </p>
              ) : null}
            </div>
          ) : (
            <form noValidate onSubmit={handleDisputeSubmit} className="min-w-0 space-y-4">
              <div className="space-y-2.5">
                <h3 className="type-h3 text-ink">{copy.dispute.usageListHeading}</h3>
                {snapshot.usageItems.length === 0 ? (
                  <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-3 type-caption text-ink-muted">
                    {copy.dispute.usageEmpty}
                  </p>
                ) : (
                  <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
                    {snapshot.usageItems.map((item) => {
                      const isSelected = selectedUsageRef === item.shortRef
                      const statusLabel =
                        item.status === 'disputed'
                          ? copy.dispute.statusDisputed
                          : item.status === 'pending'
                            ? copy.dispute.statusPending
                            : item.status === 'declined'
                              ? copy.dispute.statusDeclined
                              : item.status === 'refunded'
                                ? copy.dispute.statusRefunded
                                : copy.dispute.statusSettled

                      return (
                        <li key={item.shortRef} className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="type-body-strong text-ink [overflow-wrap:anywhere]">{walletTaskName(item.title, locale)}</span>
                              <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 type-caption text-ink-muted">
                                {statusLabel}
                              </span>
                            </div>
                            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                              {item.shortRef}
                              {item.serviceModule ? ` · ${item.serviceModule}` : ''}
                              {item.quantityDisplay ? ` · ${item.quantityDisplay}` : ''}
                              {' · '}
                              <ReaderTime value={item.occurredAt} />
                            </p>
                            <p className="type-body-strong tabular-nums text-ink">{item.billedAmountDisplay}</p>
                          </div>

                          <Button
                            type="button"
                            variant={isSelected ? 'default' : 'outline'}
                            data-action="select-usage-line"
                            data-usage-ref={item.shortRef}
                            aria-pressed={isSelected}
                            disabled={isReadOnly || !item.canDispute}
                            onClick={() => {
                              setSelectedUsageRef(item.shortRef)
                              if (disputeFieldErrors.usage) {
                                setDisputeFieldErrors((prev) => ({ ...prev, usage: undefined }))
                              }
                              persistCurrentDraft({ selectedUsageRef: item.shortRef })
                            }}
                            className="min-h-11 w-full sm:w-auto"
                          >
                            {item.status === 'declined' || item.status === 'refunded'
                              ? statusLabel
                              : !item.canDispute
                                ? copy.dispute.notDisputableBtn
                                : isSelected
                                  ? copy.dispute.selectedBtn
                                  : copy.dispute.selectBtn}
                          </Button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>

              {disputeFieldErrors.usage ? (
                <p role="alert" className="type-caption text-danger">
                  {copy.dispute.errors[disputeFieldErrors.usage]}
                </p>
              ) : (
                <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {selectedUsage
                    ? `${copy.dispute.selectedSummaryLabel}: ${selectedUsage.title} (${selectedUsage.shortRef}) · ${selectedUsage.billedAmountDisplay}`
                    : copy.dispute.noSelectionHint}
                </p>
              )}

              {disputeSubmitError ? (
                <div
                  data-dispute-submit-error=""
                  role="alert"
                  className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 type-caption text-danger"
                >
                  {disputeSubmitError}
                </div>
              ) : null}

              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor={disputeCategorySelectId} className="type-body-strong text-ink">
                  {copy.dispute.categoryLabel}
                </label>
                <select
                  id={disputeCategorySelectId}
                  name="disputeCategory"
                  disabled={isReadOnly || disputeSubmitting}
                  value={disputeCategory}
                  onChange={(e) => {
                    const nextCat = e.target.value as DisputeCategory
                    setDisputeCategory(nextCat)
                    persistCurrentDraft({ disputeCategory: nextCat })
                  }}
                  className="ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink hover:border-line-strong focus-visible:border-brand disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-ink-muted"
                >
                  {DISPUTE_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {copy.dispute.categories[cat]}
                    </option>
                  ))}
                </select>
              </div>

              <Textarea
                name="disputeReason"
                disabled={isReadOnly || disputeSubmitting}
                label={copy.dispute.reasonLabel}
                placeholder={copy.dispute.reasonPlaceholder}
                hint={copy.dispute.reasonHint}
                error={disputeFieldErrors.reason ? copy.dispute.errors[disputeFieldErrors.reason] : undefined}
                showCount={false}
                value={disputeReason}
                onChange={(e) => {
                  const next = e.target.value
                  setDisputeReason(next)
                  if (disputeFieldErrors.reason) {
                    setDisputeFieldErrors((prev) => ({ ...prev, reason: undefined }))
                  }
                  persistCurrentDraft({ disputeReason: next })
                }}
              />

              <Button type="submit" data-action="submit-usage-dispute" disabled={isReadOnly || disputeSubmitting} className="min-h-11 w-full sm:w-auto">
                {disputeSubmitting ? copy.dispute.submittingBtn : copy.dispute.submitBtn}
              </Button>
            </form>
          )}
        </section>

        {/* 模块 3：开票申请登记（税务主体未定稿诚实降级，严格零税率渲染） */}
        <section
          aria-labelledby={invoiceHeadingId}
          data-section="invoice-application"
          data-invoice-state={invoiceReceipt ? 'invoice_pending' : 'form'}
          className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1">
            <h2 id={invoiceHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.invoice.sectionTitle}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.invoice.sectionSubtitle}</p>
          </div>

          {/* 诚实降级硬约束：表单与回执双态均显式呈现，且严格不出现任何税率数字 */}
          <div data-invoice-honesty-notice="" className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5">
            <p className="type-body-strong text-warn">{copy.invoice.honestyNoticeTitle}</p>
            <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.invoice.honestyNoticeBody}</p>
          </div>

          {invoiceReceipt ? (
            <div
              data-invoice-receipt="invoice_pending"
              role="status"
              className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4 text-ink"
            >
              <div className="space-y-1">
                <h3 className="type-h3 text-ok">{copy.invoice.pendingTitle}</h3>
                <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.invoice.pendingSubtitle}</p>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <DataRow
                  label={copy.invoice.registrationNoLabel}
                  value={
                    <span data-invoice-field="registration-no" className="font-mono font-semibold text-ink">
                      {invoiceReceipt.registrationNo}
                    </span>
                  }
                />
                <DataRow label={copy.refund.submittedAtLabel} value={<ReaderTime value={invoiceReceipt.submittedAt} />} />
                <DataRow label={copy.invoice.taxIdLabel} value={invoiceReceipt.taxId} />
                <DataRow label={copy.invoice.invoiceTitleLabel} value={invoiceReceipt.invoiceTitle} />
                <DataRow label={copy.invoice.amountRangeLabel} value={invoiceReceipt.amountRangeNote} className="sm:col-span-2" />
                {invoiceReceipt.contactEmail ? (
                  <DataRow label={copy.invoice.contactEmailLabel} value={invoiceReceipt.contactEmail} className="sm:col-span-2" />
                ) : null}
              </div>

              {!isReadOnly ? (
                <Button type="button" variant="outline" data-action="new-invoice-application" onClick={() => setInvoiceReceipt(null)} className="min-h-11">
                  {copy.invoice.newInvoiceBtn}
                </Button>
              ) : null}
            </div>
          ) : (
            <form noValidate onSubmit={handleInvoiceSubmit} className="min-w-0 space-y-4">
              {invoiceSubmitError ? (
                <div
                  data-invoice-submit-error=""
                  role="alert"
                  className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 type-caption text-danger"
                >
                  {invoiceSubmitError}
                </div>
              ) : null}

              <Input
                name="taxId"
                type="text"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                disabled={isReadOnly || invoiceSubmitting}
                label={copy.invoice.taxIdLabel}
                placeholder={copy.invoice.taxIdPlaceholder}
                hint={copy.invoice.taxIdHint}
                error={invoiceFieldErrors.taxId ? copy.invoice.errors[invoiceFieldErrors.taxId] : undefined}
                value={taxId}
                onChange={(e) => {
                  const next = e.target.value
                  setTaxId(next)
                  if (invoiceFieldErrors.taxId) {
                    setInvoiceFieldErrors((prev) => ({ ...prev, taxId: undefined }))
                  }
                  persistCurrentDraft({ taxId: next })
                }}
                required
              />

              <Input
                name="invoiceTitle"
                type="text"
                autoComplete="organization"
                disabled={isReadOnly || invoiceSubmitting}
                label={copy.invoice.invoiceTitleLabel}
                placeholder={copy.invoice.invoiceTitlePlaceholder}
                error={invoiceFieldErrors.invoiceTitle ? copy.invoice.errors[invoiceFieldErrors.invoiceTitle] : undefined}
                value={invoiceTitle}
                onChange={(e) => {
                  const next = e.target.value
                  setInvoiceTitle(next)
                  if (invoiceFieldErrors.invoiceTitle) {
                    setInvoiceFieldErrors((prev) => ({ ...prev, invoiceTitle: undefined }))
                  }
                  persistCurrentDraft({ invoiceTitle: next })
                }}
                required
              />

              <Input
                name="amountRangeNote"
                type="text"
                disabled={isReadOnly || invoiceSubmitting}
                label={copy.invoice.amountRangeLabel}
                placeholder={copy.invoice.amountRangePlaceholder}
                error={invoiceFieldErrors.amountRangeNote ? copy.invoice.errors[invoiceFieldErrors.amountRangeNote] : undefined}
                value={amountRangeNote}
                onChange={(e) => {
                  const next = e.target.value
                  setAmountRangeNote(next)
                  if (invoiceFieldErrors.amountRangeNote) {
                    setInvoiceFieldErrors((prev) => ({ ...prev, amountRangeNote: undefined }))
                  }
                  persistCurrentDraft({ amountRangeNote: next })
                }}
                required
              />

              <Input
                name="contactEmail"
                type="email"
                autoComplete="email"
                disabled={isReadOnly || invoiceSubmitting}
                label={copy.invoice.contactEmailLabel}
                placeholder={copy.invoice.contactEmailPlaceholder}
                error={invoiceFieldErrors.contactEmail ? copy.invoice.errors[invoiceFieldErrors.contactEmail] : undefined}
                value={contactEmail}
                onChange={(e) => {
                  const next = e.target.value
                  setContactEmail(next)
                  if (invoiceFieldErrors.contactEmail) {
                    setInvoiceFieldErrors((prev) => ({ ...prev, contactEmail: undefined }))
                  }
                  persistCurrentDraft({ contactEmail: next })
                }}
              />

              <Button type="submit" data-action="submit-invoice-application" disabled={isReadOnly || invoiceSubmitting} className="min-h-11 w-full sm:w-auto">
                {invoiceSubmitting ? copy.invoice.submittingBtn : copy.invoice.submitBtn}
              </Button>
            </form>
          )}
        </section>

        {/* 模块 4：已开具样票记录与 PDF 元数据安全预览（record / preview / blocked 三态） */}
        <WalletIssuedSamplePanel
          copy={copy}
          samples={snapshot.issuedSamples}
          activeDetail={activeSampleDetail}
          inspectingShortRef={inspectingSampleRef}
          loadError={sampleLoadError}
          onInspectSample={(sample) => void handleInspectSample(sample)}
        />
      </div>

      {snapshot.requests ? <WalletOwnRequestsPanel copy={copy} locale={locale} requests={snapshot.requests} /> : null}

      {/* 原生 <dialog> 未用余额退款二次确认模态框 */}
      <WalletRefundConfirmDialog
        open={confirmDialogOpen}
        copy={copy}
        quote={quote}
        refundNote={refundNote}
        submitting={refundSubmitting}
        submitError={refundSubmitError}
        onCancel={() => {
          if (!refundSubmitting) {
            setConfirmDialogOpen(false)
          }
        }}
        onConfirm={() => void handleConfirmSubmitRefund()}
      />
      {stepUpOpen && quote ? (
        <StepUpDialog
          open
          locale={locale}
          actionTitle={copy.dialog.title}
          riskSummary={`${copy.refund.estimatedNetLabel}: ${quote.estimatedNetRefundDisplay}`}
          onClose={() => {
            setStepUpOpen(false)
            setConfirmDialogOpen(true)
          }}
          onVerified={(code) => {
            setStepUpOpen(false)
            setConfirmDialogOpen(true)
            void handleConfirmSubmitRefund(code)
          }}
        />
      ) : null}
    </div>
  )
}
