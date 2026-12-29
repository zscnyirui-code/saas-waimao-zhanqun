'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { ReaderTime } from '@/components/local-time'
import { buyerMailNotice, PAYMENT_REQUEST_CHANGED } from '@/components/sales/buyer-payment-mail'
import { getPaymentCopy } from '@/components/sales/payment-messages'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { OneTimeCodeInput } from '@/components/ui/one-time-code-input'
import { FULL_PAYMENT_LABEL, shownPaymentLabel } from '@/lib/payment-label'
import { cn } from '@/lib/utils'
import { BANK_RETURN_RECORDED } from './bank-return-panel'
import { BANK_SLIPS_CHANGED } from './bank-slip-panel'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  type ActionGateReasonCode,
  derivePaymentTimelineSteps,
  evaluatePaymentRequestActionGates,
  formatLocalizedMinorAmount,
  formatMinorToPlainMajor,
  formatUtcDisplay,
  isTerminalPaymentStatus,
  isValidBankReference,
  type NormalizedPaymentRequestDetailSnapshot,
  normalizeLifecycleStatus,
  normalizePaymentRequestDetailSnapshot,
  normalizeViewerRole,
  PAYMENT_REQUEST_ACTIONS,
  type PaymentRequestAction,
  type PaymentRequestActionState,
  type PaymentRequestDetailItemInput,
  type PaymentRequestDetailSnapshotInput,
  parseMajorToMinorBigInt,
  redactRawUuids,
  type TimelineStepState,
  toMinorBigInt,
  toShortEntityRef,
  validateOx01TotpCode,
} from './payment-request-detail-model'
import { PaymentRequestDetailOverlay } from './payment-request-detail-overlay'

export interface PaymentRequestDetailWorkbenchProps {
  readonly requestId: string
  readonly locale: EnabledAdminLocale
  readonly viewerRole?: string
  readonly autoFetch?: boolean
  readonly pollingEnabled?: boolean
  readonly pollIntervalMs?: number
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialSnapshot?: PaymentRequestDetailSnapshotInput | null
  readonly verifyTotpCode?: (totpCode: string) => boolean | Promise<boolean>
  readonly copyText?: (text: string) => Promise<void>
}

type WorkbenchLoadState = 'loading' | 'ready' | 'unconnected' | 'notFound' | 'error' | 'forbidden'
type Ox01ErrorCode = 'EMPTY' | 'INVALID_FORMAT' | 'VERIFY_REJECTED'
type FormErrorCode =
  | 'DOUBLE_CONFIRM_REQUIRED'
  | 'AMOUNT_INVALID'
  | 'EXPIRES_AT_REQUIRED'
  | 'BANK_REFERENCE_REQUIRED'
  | 'OFFLINE_NOTE_REQUIRED'
  | 'CANCEL_REASON_REQUIRED'

interface ActionReceiptState {
  readonly action: PaymentRequestAction
  readonly requestShortRef: string
  readonly receiptShortRef: string
  readonly processedAtDisplay: string
  readonly detailSummary: string
}

interface StatusRoutePayload {
  readonly paymentRequest?: {
    readonly id?: string
    readonly milestoneSequence?: number
    readonly milestoneKind?: string
    readonly method?: 'PSP' | 'BANK_TRANSFER' | 'PAYMENT_LINK'
    readonly status?: string
    readonly currency?: string
    readonly amountMinor?: string | number
    readonly paidMinor?: string | number
    readonly livemode?: boolean | null
    readonly expiresAt?: string
    readonly statusChangedAt?: string
  }
}

function statusBadgeClasses(status: string): string {
  if (status === 'SUCCEEDED') return 'border-ok/30 bg-ok-soft text-ok'
  if (status === 'PARTIAL_PAID' || status === 'PROCESSING') return 'border-info/30 bg-info-soft text-info'
  if (status === 'EXPIRED') return 'border-warn/30 bg-warn-soft text-warn'
  if (status === 'CANCELLED' || status === 'FAILED' || status === 'DISPUTED') return 'border-danger/30 bg-danger-soft text-danger'
  return 'border-line bg-canvas text-ink-muted'
}

function environmentBadgeClasses(env: 'PSP_LIVE' | 'PSP_SANDBOX' | 'OFFLINE_MANUAL'): string {
  if (env === 'PSP_LIVE') return 'border-ok/30 bg-ok-soft text-ok'
  if (env === 'PSP_SANDBOX') return 'border-warn/30 bg-warn-soft text-warn'
  return 'border-info/30 bg-info-soft text-info'
}

function timelineNodeClasses(state: TimelineStepState): string {
  if (state === 'completed') return 'border-ok/40 bg-ok-soft text-ok'
  if (state === 'current') return 'border-brand bg-brand-soft text-brand'
  if (state === 'terminal-warn') return 'border-warn/40 bg-warn-soft text-warn'
  if (state === 'terminal-danger') return 'border-danger/40 bg-danger-soft text-danger'
  return 'border-line bg-canvas text-ink-muted'
}

/** Stored codes in the merchant's words; anything else is shown as written. */
const eventWords = (words: Readonly<Record<string, string>>, code: string) => words[code] ?? code

export function PaymentRequestDetailWorkbench({
  requestId,
  locale,
  viewerRole,
  autoFetch,
  pollingEnabled = true,
  pollIntervalMs = 15_000,
  viewportMode = 'auto',
  initialSnapshot,
  verifyTotpCode,
  copyText,
}: PaymentRequestDetailWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const baseId = useId()
  const shouldAutoFetch = autoFetch ?? !initialSnapshot

  const mergedInitial = useMemo<PaymentRequestDetailSnapshotInput | null | undefined>(() => {
    if (!initialSnapshot) return initialSnapshot
    return viewerRole ? { ...initialSnapshot, viewerRole } : initialSnapshot
  }, [initialSnapshot, viewerRole])

  const [workbenchState, setWorkbenchState] = useState<WorkbenchLoadState>(() =>
    mergedInitial?.paymentRequest ? 'ready' : shouldAutoFetch ? 'loading' : 'unconnected',
  )
  const [snapshot, setSnapshot] = useState<NormalizedPaymentRequestDetailSnapshot>(() => normalizePaymentRequestDetailSnapshot(mergedInitial, requestId))

  const prevInitialRef = useRef<PaymentRequestDetailSnapshotInput | null | undefined>(mergedInitial)
  if (prevInitialRef.current !== mergedInitial && mergedInitial !== undefined) {
    prevInitialRef.current = mergedInitial
    const nextNorm = normalizePaymentRequestDetailSnapshot(mergedInitial, requestId)
    setSnapshot(nextNorm)
    setWorkbenchState(nextNorm.paymentRequest ? 'ready' : 'unconnected')
  }

  const [isPageHidden, setIsPageHidden] = useState<boolean>(() => (typeof document !== 'undefined' ? Boolean(document.hidden) : false))

  // 6×4 操作状态机：activeAction × activeState
  const [activeAction, setActiveAction] = useState<PaymentRequestAction | null>(null)
  const [activeState, setActiveState] = useState<PaymentRequestActionState>('confirm')
  const [actionErrorText, setActionErrorText] = useState<string>('')
  const [actionRefused, setActionRefused] = useState(false)
  const [actionReceipt, setActionReceipt] = useState<ActionReceiptState | null>(null)
  // An edit supersedes the request: the revision lives under a new id, and this page's request is expired.
  const revisedIdRef = useRef<string | null>(null)
  const [revisedMail, setRevisedMail] = useState<{ readonly requestId: string; readonly state: string } | null>(null)
  const [cancelMailFailed, setCancelMailFailed] = useState(false)
  const [livePoliteAnnouncement, setLivePoliteAnnouncement] = useState<string>('')

  // 动作表单输入与门禁错误状态（跨 error -> retry 完整保留输入）
  const [shareChannel, setShareChannel] = useState<'portal' | 'invoice_pack'>('portal')
  const [remindNote, setRemindNote] = useState<string>('')
  const [editAmountMajor, setEditAmountMajor] = useState<string>('')
  const [editExpiresAt, setEditExpiresAt] = useState<string>('')
  const [editLabel, setEditLabel] = useState<string>('')
  const [offlineBankRef, setOfflineBankRef] = useState<string>('')
  const [offlineAmountMajor, setOfflineAmountMajor] = useState<string>('')
  const [offlineNote, setOfflineNote] = useState<string>('')
  const [overDue, setOverDue] = useState(false)
  const [overConfirmed, setOverConfirmed] = useState(false)
  const [duplicate, setDuplicate] = useState(false)
  const [duplicateConfirmed, setDuplicateConfirmed] = useState(false)
  const [cancelReason, setCancelReason] = useState<string>('')
  const [doubleConfirmed, setDoubleConfirmed] = useState<boolean>(false)
  const [totpCode, setTotpCode] = useState<string>('')
  const [verifiedStepUpCode, setVerifiedStepUpCode] = useState<string>('')
  const [ox01Error, setOx01Error] = useState<Ox01ErrorCode | null>(null)
  const [formError, setFormError] = useState<FormErrorCode | null>(null)

  const ox01InputRef = useRef<HTMLInputElement>(null)

  const effectiveRole = useMemo(() => normalizeViewerRole(viewerRole ?? snapshot.viewerRole), [viewerRole, snapshot.viewerRole])

  const loadDetail = useCallback(async () => {
    setWorkbenchState('loading')
    const encodedId = encodeURIComponent(requestId)
    try {
      const detailRes = await fetch(`/api/payment-requests/${encodedId}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      })

      if (detailRes.status === 403) {
        setWorkbenchState('forbidden')
        return
      }

      if (detailRes.ok) {
        const raw = (await detailRes.json()) as PaymentRequestDetailSnapshotInput & {
          readonly paymentRequest?: PaymentRequestDetailItemInput
        }
        const normalized = normalizePaymentRequestDetailSnapshot(
          {
            ...raw,
            detailEndpointConnected: true,
            viewerRole: viewerRole ?? raw.viewerRole ?? 'FINANCE',
          },
          requestId,
        )
        if (!normalized.paymentRequest) {
          setWorkbenchState('unconnected')
          return
        }
        setSnapshot(normalized)
        setWorkbenchState('ready')
        return
      }

      if (detailRes.status === 404 || detailRes.status === 501) {
        const statusRes = await fetch(`/api/payment-requests/${encodedId}/status`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
        })
        if (statusRes.status === 403) {
          setWorkbenchState('forbidden')
          return
        }
        // Both routes answer 404: there is no such request here (missing, or another workspace's).
        if (detailRes.status === 404 && statusRes.status === 404) {
          setWorkbenchState('notFound')
          return
        }
        if (statusRes.status === 404 || statusRes.status === 501) {
          setWorkbenchState('unconnected')
          return
        }
        if (!statusRes.ok) {
          setWorkbenchState('error')
          return
        }
        const statusBody = (await statusRes.json()) as StatusRoutePayload
        const pr = statusBody.paymentRequest
        if (!pr || typeof pr.status !== 'string' || typeof pr.currency !== 'string') {
          setWorkbenchState('unconnected')
          return
        }
        const fallbackSnapshot = normalizePaymentRequestDetailSnapshot(
          {
            b007Connected: true,
            b008Connected: true,
            detailEndpointConnected: false,
            viewerRole: viewerRole ?? 'FINANCE',
            paymentRequest: {
              id: pr.id ?? requestId,
              milestoneSeq: pr.milestoneSequence ?? 1,
              milestoneKind: pr.milestoneKind ?? 'CUSTOM',
              method: pr.method ?? 'PSP',
              status: pr.status,
              currency: pr.currency,
              amountMinor: pr.amountMinor ?? '0',
              paidMinor: pr.paidMinor ?? '0',
              livemode: pr.livemode ?? null,
              expiresAtIso: pr.expiresAt ?? new Date().toISOString(),
              statusChangedAtIso: pr.statusChangedAt ?? null,
            },
            events: [],
          },
          requestId,
        )
        setSnapshot(fallbackSnapshot)
        setWorkbenchState('ready')
        return
      }

      setWorkbenchState('error')
    } catch {
      setWorkbenchState('error')
    }
  }, [requestId, viewerRole])

  useEffect(() => {
    if (shouldAutoFetch && !mergedInitial) {
      void loadDetail()
    }
  }, [shouldAutoFetch, mergedInitial, loadDetail])

  const pollLiveStatus = useCallback(async () => {
    if (typeof document !== 'undefined' && document.hidden) {
      return
    }
    try {
      const res = await fetch(`/api/payment-requests/${encodeURIComponent(requestId)}/status`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      })
      if (!res.ok) return
      const data = (await res.json()) as StatusRoutePayload
      const livePr = data.paymentRequest
      if (!livePr || typeof livePr.status !== 'string') return
      const liveStatus: string = livePr.status

      // 状态接口不返回已收金额：未结清时读详情接口，与页面加载同源。
      let livePaid = livePr.paidMinor
      let liveWaiting: number | undefined
      if (livePaid === undefined && liveStatus !== 'SUCCEEDED') {
        const detail = await fetch(`/api/payment-requests/${encodeURIComponent(requestId)}`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
        })
        // 详情读取失败时保留页面上的旧数据，不拼出金额对不上的状态。
        if (!detail.ok && detail.status !== 404 && detail.status !== 501) return
        if (detail.ok) {
          const fresh = (await detail.json()) as StatusRoutePayload & PaymentRequestDetailSnapshotInput
          livePaid = fresh.paymentRequest?.paidMinor
          liveWaiting = fresh.reconciliation?.submittedSlipCount
        }
      }

      setSnapshot((prev) => {
        if (!prev.paymentRequest) return prev
        const current = prev.paymentRequest
        const nextAmount = livePr.amountMinor !== undefined ? toMinorBigInt(livePr.amountMinor) : current.amountMinor
        // 已结清时按单据全额；详情接口未接入时沿用页面上的已收金额。
        const rawNextPaid = livePaid !== undefined ? toMinorBigInt(livePaid) : liveStatus === 'SUCCEEDED' ? nextAmount : current.paidMinor
        // The poll carries no returned money: once some went back, keep what the detail read gave
        const returned = current.keptMinor != null
        const nextStatus = returned ? current.status : normalizeLifecycleStatus(liveStatus, nextAmount, rawNextPaid)
        const nextPaid = returned ? current.paidMinor : nextStatus === 'SUCCEEDED' && rawNextPaid === 0n ? nextAmount : rawNextPaid
        const nextRemaining = nextAmount > nextPaid ? nextAmount - nextPaid : 0n
        const nextExpiresIso = typeof livePr.expiresAt === 'string' ? livePr.expiresAt : current.expiresAtIso
        const nextChangedIso = typeof livePr.statusChangedAt === 'string' ? livePr.statusChangedAt : current.statusChangedAtIso

        return {
          ...prev,
          paymentRequest: {
            ...current,
            status: nextStatus,
            slipWaiting: liveWaiting === undefined ? current.slipWaiting : liveWaiting > 0,
            amountMinor: nextAmount,
            paidMinor: nextPaid,
            remainingMinor: nextRemaining,
            livemode: livePr.livemode !== undefined ? livePr.livemode : current.livemode,
            expiresAtIso: nextExpiresIso,
            expiresAtDisplay: formatUtcDisplay(nextExpiresIso),
            statusChangedAtIso: nextChangedIso,
            statusChangedAtDisplay: formatUtcDisplay(nextChangedIso ?? current.createdAtIso),
          },
        }
      })
    } catch {
      // 后台轮询静默容错，不覆盖主界面已渲染单据
    }
  }, [requestId])

  const isPollingConfigured = pollingEnabled && workbenchState === 'ready' && snapshot.paymentRequest !== null
  const shouldScheduleInterval = isPollingConfigured && snapshot.paymentRequest !== null && !isTerminalPaymentStatus(snapshot.paymentRequest.status)

  useEffect(() => {
    if (!isPollingConfigured) return

    const handleVisibilityChange = () => {
      const hiddenNow = Boolean(document.hidden)
      setIsPageHidden(hiddenNow)
      if (!hiddenNow) {
        void pollLiveStatus()
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [isPollingConfigured, pollLiveStatus])

  useEffect(() => {
    if (!shouldScheduleInterval || isPageHidden || pollIntervalMs <= 0) {
      return
    }
    const timer = setInterval(() => {
      if (!document.hidden) {
        void pollLiveStatus()
      }
    }, pollIntervalMs)

    return () => {
      clearInterval(timer)
    }
  }, [shouldScheduleInterval, isPageHidden, pollIntervalMs, pollLiveStatus])

  const pollingStateAttr: 'active' | 'paused' | 'idle' = !isPollingConfigured ? 'idle' : isPageHidden ? 'paused' : 'active'

  // A return recorded on this page changes the figures above it without a reload
  useEffect(() => {
    const onReturn = (event: Event) => {
      const { receivedMinor, returnedMinor } = (event as CustomEvent<{ receivedMinor: string; returnedMinor: string }>).detail
      setSnapshot((prev) => {
        const current = prev.paymentRequest
        if (!current) return prev
        const left = toMinorBigInt(receivedMinor) - toMinorBigInt(returnedMinor)
        let kept = left < 0n ? 0n : left
        if (kept > current.amountMinor) kept = current.amountMinor
        return {
          ...prev,
          paymentRequest: {
            ...current,
            keptMinor: kept,
            paidMinor: kept,
            remainingMinor: 0n,
            status: kept === 0n ? 'REFUNDED' : current.status,
          },
        }
      })
    }
    window.addEventListener(BANK_RETURN_RECORDED, onReturn)
    return () => window.removeEventListener(BANK_RETURN_RECORDED, onReturn)
  }, [])

  const pr = snapshot.paymentRequest

  // Same rule as the /payments list: a waiting transfer proof puts an unpaid request in review
  const inReview = pr?.slipWaiting === true && (pr.status === 'PENDING' || pr.status === 'PARTIAL_PAID')

  const actionGates = useMemo(
    () =>
      evaluatePaymentRequestActionGates({
        role: effectiveRole,
        status: pr?.status ?? 'PENDING',
        method: pr?.method,
        b007Connected: snapshot.b007Connected,
        b008Connected: snapshot.b008Connected,
        checkoutUrl: pr?.linkAttributes.checkoutUrlDisplay,
      }),
    [effectiveRole, pr?.status, pr?.method, pr?.linkAttributes.checkoutUrlDisplay, snapshot.b007Connected, snapshot.b008Connected],
  )

  const timelineSteps = useMemo(
    () =>
      pr
        ? derivePaymentTimelineSteps({
            status: pr.status,
            amountMinor: pr.amountMinor,
            paidMinor: pr.paidMinor,
            createdAtIso: pr.createdAtIso,
            sentAtIso: pr.sentAtIso,
            viewedAtIso: pr.viewedAtIso,
            statusChangedAtIso: pr.statusChangedAtIso,
          })
        : [],
    [pr],
  )

  const openActionDialog = (action: PaymentRequestAction) => {
    if (!pr) return
    const gate = actionGates[action]
    if (!gate.allowed) return

    setFormError(null)
    setOx01Error(null)
    setActionErrorText('')
    setActionReceipt(null)
    setDoubleConfirmed(false)
    setTotpCode('')
    setVerifiedStepUpCode('')

    if (action === 'edit') {
      setEditAmountMajor(formatMinorToPlainMajor(pr.amountMinor, pr.currency))
      setEditExpiresAt(pr.expiresAtIso)
      setEditLabel(shownPaymentLabel(pr.labelDisplay, locale))
    } else if (action === 'offline') {
      setOfflineBankRef('')
      const defaultRemaining = pr.remainingMinor > 0n ? pr.remainingMinor : pr.amountMinor
      setOfflineAmountMajor(formatMinorToPlainMajor(defaultRemaining, pr.currency))
      setOfflineNote('')
      setOverDue(false)
      setOverConfirmed(false)
      setDuplicate(false)
      setDuplicateConfirmed(false)
    } else if (action === 'cancel') {
      setCancelReason('')
    } else if (action === 'remind') {
      setRemindNote('')
    } else if (action === 'share') {
      setShareChannel('portal')
    }

    setActiveAction(action)
    setActiveState('confirm')
  }

  const executeActionTransport = async (action: PaymentRequestAction, stepUpCodeForHeader: string, validatedMinor?: bigint) => {
    if (!pr) return
    setActiveState('loading')
    setActionErrorText('')
    setActionRefused(false)

    const nowIso = new Date().toISOString()
    const encodedId = encodeURIComponent(pr.rawId)

    if (action === 'copy') {
      try {
        const urlToCopy = pr.linkAttributes.checkoutUrl
        if (copyText) {
          await copyText(urlToCopy)
        } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(urlToCopy)
        } else {
          throw new Error('Clipboard unavailable')
        }
        const receiptRef = toShortEntityRef(`copy-${pr.rawId}-${nowIso}`, 'RCP')
        setActionReceipt({
          action: 'copy',
          requestShortRef: pr.shortRef,
          receiptShortRef: receiptRef,
          processedAtDisplay: formatUtcDisplay(nowIso),
          detailSummary: pr.linkAttributes.checkoutUrlDisplay,
        })
        setLivePoliteAnnouncement(copy.actions.items.copy.receiptTitle)
        setActiveState('receipt')
      } catch {
        setActionErrorText(copy.actions.items.copy.errorDefault)
        setActiveState('error')
      }
      return
    }

    try {
      let endpoint = `/api/payment-requests/${encodedId}`
      let method: 'POST' | 'PATCH' = 'POST'
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      }
      let payload: Record<string, unknown> = {}

      if (action === 'share') {
        endpoint = `/api/payment-requests/${encodedId}/share`
        payload = { channel: shareChannel }
      } else if (action === 'remind') {
        endpoint = `/api/payment-requests/${encodedId}/remind`
        payload = { note: remindNote.trim() || undefined }
      } else if (action === 'edit') {
        endpoint = `/api/payment-requests/${encodedId}`
        method = 'PATCH'
        headers['X-Step-Up-Code'] = stepUpCodeForHeader
        const targetMinor = validatedMinor ?? pr.amountMinor
        payload = {
          amountMinor: targetMinor.toString(),
          expiresAt: editExpiresAt.trim(),
          // the field opens on the worded label: left as it was, nothing is written over the stored one
          label: editLabel.trim() === shownPaymentLabel(pr.labelDisplay, locale) ? undefined : editLabel.trim() || undefined,
        }
      } else if (action === 'offline') {
        endpoint = `/api/payment-requests/${encodedId}/mark-offline`
        const targetMinor = validatedMinor ?? pr.amountMinor
        payload = {
          bankReference: offlineBankRef.trim().toUpperCase(),
          receivedAmountMinor: targetMinor.toString(),
          currency: pr.currency,
          note: offlineNote.trim(),
          ...(overConfirmed ? { confirmOverpayment: true } : {}),
          ...(duplicateConfirmed ? { confirmDuplicate: true } : {}),
        }
      } else if (action === 'cancel') {
        endpoint = `/api/payment-requests/${encodedId}/cancel`
        headers['X-Step-Up-Code'] = stepUpCodeForHeader
        payload = { reason: cancelReason.trim() }
      }

      const res = await fetch(endpoint, {
        method,
        headers,
        body: JSON.stringify(payload),
      })

      if (!res.ok) {
        const refusal = (await res.json().catch(() => null)) as { readonly reason?: string } | null
        if (action === 'offline' && refusal?.reason === 'over_due') {
          // Back to the form with everything typed: the member either corrects the amount or says it is really more.
          setOverDue(true)
          setActiveState('confirm')
          return
        }
        if (action === 'offline' && refusal?.reason === 'possible_duplicate') {
          setDuplicate(true)
          setActiveState('confirm')
          return
        }
        const refused = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429
        // the same request would be refused again: no retry for a role refusal
        setActionRefused(res.status === 403)
        setActionErrorText(
          res.status === 403
            ? copy.actions.refused[action === 'offline' ? 'offline' : action === 'edit' || action === 'cancel' ? 'code' : 'role']
            : action === 'offline' && res.status === 409
              ? copy.actions.items.offline.errorConflict
              : refusal?.reason === 'reminder_daily_limit'
                ? copy.actions.items.remind.errorDailyLimit
                : action === 'remind' && refusal?.reason === 'request_expired'
                  ? copy.actions.items.remind.errorExpired
                  : action === 'remind' && refusal?.reason === 'account_unavailable'
                    ? copy.actions.items.remind.errorNoAccount
                    : refused
                      ? copy.actions.refused.other
                      : copy.actions.items[action].errorDefault,
        )
        setActiveState('error')
        return
      }

      const body = (await res.json().catch(() => ({}))) as {
        readonly receiptId?: string
        readonly paymentRequest?: {
          readonly status?: string
          readonly amountMinor?: string | number
          readonly paidMinor?: string | number
          readonly expiresAt?: string
          readonly label?: string
        }
        readonly reconciliation?: { readonly submittedSlipCount?: number }
        readonly buyerMail?: string
      }

      const receiptShortRef = toShortEntityRef(body.receiptId ?? `${action}-${pr.rawId}-${nowIso}`, 'RCP')
      const serverPr = body.paymentRequest
      if (action === 'cancel') setCancelMailFailed(body.buyerMail === 'failed')
      if (action === 'edit') {
        const nextId = (serverPr as { readonly id?: string } | undefined)?.id
        revisedIdRef.current = nextId && nextId !== pr.rawId ? nextId : null
        setRevisedMail(body.buyerMail && revisedIdRef.current ? { requestId: revisedIdRef.current, state: body.buyerMail } : null)
      }

      setSnapshot((prev) => {
        if (!prev.paymentRequest) return prev
        const cur = prev.paymentRequest
        let nextAmount = cur.amountMinor
        if (action === 'edit') {
          nextAmount = validatedMinor ?? (serverPr?.amountMinor !== undefined ? toMinorBigInt(serverPr.amountMinor) : cur.amountMinor)
        } else if (serverPr?.amountMinor !== undefined) {
          nextAmount = toMinorBigInt(serverPr.amountMinor)
        }

        let nextPaid = cur.paidMinor
        if (action === 'offline') {
          if (serverPr?.paidMinor !== undefined) {
            nextPaid = toMinorBigInt(serverPr.paidMinor)
          } else if (validatedMinor !== undefined) {
            nextPaid = cur.paidMinor + validatedMinor
          }
          if (nextPaid > nextAmount) nextPaid = nextAmount
        }

        let normalizedNextStatus = cur.status
        if (action === 'cancel') {
          // Show what was stored: the database records a voided request as EXPIRED
          normalizedNextStatus = serverPr?.status ? normalizeLifecycleStatus(serverPr.status, nextAmount, nextPaid) : 'EXPIRED'
        } else if (action === 'offline') {
          if (typeof serverPr?.status === 'string' && serverPr.status.trim().toUpperCase() === 'PENDING') {
            normalizedNextStatus = 'PENDING'
          } else if (typeof serverPr?.status === 'string' && serverPr.status.trim().length > 0) {
            normalizedNextStatus = normalizeLifecycleStatus(serverPr.status, nextAmount, nextPaid)
          } else {
            normalizedNextStatus = nextPaid >= nextAmount ? 'SUCCEEDED' : 'PARTIAL_PAID'
          }
        }

        const nextExpires =
          action === 'edit' && editExpiresAt.trim().length > 0
            ? editExpiresAt.trim()
            : typeof serverPr?.expiresAt === 'string'
              ? serverPr.expiresAt
              : cur.expiresAtIso

        const nextLabel =
          action === 'edit' && editLabel.trim().length > 0 && editLabel.trim() !== shownPaymentLabel(cur.labelDisplay, locale)
            ? redactRawUuids(editLabel.trim(), 'MLS')
            : typeof serverPr?.label === 'string'
              ? redactRawUuids(serverPr.label.trim(), 'MLS')
              : cur.labelDisplay

        const nextEvent = {
          shortRef: toShortEntityRef(`evt-${action}-${nowIso}`, 'EVT'),
          type: `payment_request.${action}`,
          actorDisplay: copy.roles[effectiveRole],
          summaryDisplay: copy.actions.items[action].receiptTitle,
          occurredAtDisplay: formatUtcDisplay(nowIso),
        }

        return {
          ...prev,
          paymentRequest: {
            ...cur,
            amountMinor: nextAmount,
            paidMinor: nextPaid,
            remainingMinor: nextAmount > nextPaid ? nextAmount - nextPaid : 0n,
            status: normalizedNextStatus,
            slipWaiting: body.reconciliation ? (body.reconciliation.submittedSlipCount ?? 0) > 0 : cur.slipWaiting,
            expiresAtIso: nextExpires,
            expiresAtDisplay: formatUtcDisplay(nextExpires),
            labelDisplay: nextLabel,
            statusChangedAtIso: nowIso,
            statusChangedAtDisplay: formatUtcDisplay(nowIso),
          },
          events: [nextEvent, ...prev.events],
        }
      })

      const summaryDetail =
        action === 'edit' && validatedMinor !== undefined
          ? formatLocalizedMinorAmount(validatedMinor, pr.currency, locale)
          : action === 'offline' && validatedMinor !== undefined
            ? `${offlineBankRef.trim().toUpperCase()} · ${formatLocalizedMinorAmount(validatedMinor, pr.currency, locale)}`
            : copy.actions.items[action].receiptNote

      setActionReceipt({
        action,
        // an edit expires this request and stands up a new one: the receipt names the new one
        requestShortRef: action === 'edit' && revisedIdRef.current ? toShortEntityRef(revisedIdRef.current, 'PRQ') : pr.shortRef,
        receiptShortRef,
        processedAtDisplay: formatUtcDisplay(nowIso),
        detailSummary: summaryDetail,
      })
      setLivePoliteAnnouncement(copy.actions.items[action].receiptTitle)
      setActiveState('receipt')
      if (action === 'offline') window.dispatchEvent(new Event(BANK_SLIPS_CHANGED))
      window.dispatchEvent(new Event(PAYMENT_REQUEST_CHANGED))
    } catch {
      setActionErrorText(copy.actions.items[action].errorDefault)
      setActiveState('error')
    }
  }

  const closeDialog = () => {
    setActiveAction(null)
    const revisedId = revisedIdRef.current
    if (revisedId) window.location.assign(`/quotes/payments/${encodeURIComponent(revisedId)}`)
  }

  const handleConfirmSubmit = async () => {
    if (!activeAction || !pr) return
    setFormError(null)
    setOx01Error(null)

    if (activeAction === 'copy' || activeAction === 'share' || activeAction === 'remind') {
      await executeActionTransport(activeAction, '')
      return
    }

    if (activeAction === 'offline') {
      if (!isValidBankReference(offlineBankRef)) {
        setFormError('BANK_REFERENCE_REQUIRED')
        return
      }
      const parsedAmount = parseMajorToMinorBigInt(offlineAmountMajor, pr.currency)
      if (!parsedAmount.ok) {
        setFormError('AMOUNT_INVALID')
        return
      }
      if (offlineNote.trim().length === 0) {
        setFormError('OFFLINE_NOTE_REQUIRED')
        return
      }
      if (!doubleConfirmed) {
        setFormError('DOUBLE_CONFIRM_REQUIRED')
        return
      }
      await executeActionTransport('offline', '', parsedAmount.minor)
      return
    }

    if (activeAction === 'edit') {
      const parsedAmount = parseMajorToMinorBigInt(editAmountMajor, pr.currency)
      if (!parsedAmount.ok) {
        setFormError('AMOUNT_INVALID')
        return
      }
      if (editExpiresAt.trim().length === 0) {
        setFormError('EXPIRES_AT_REQUIRED')
        return
      }
      if (!doubleConfirmed) {
        setFormError('DOUBLE_CONFIRM_REQUIRED')
        return
      }
      const totpCheck = validateOx01TotpCode(totpCode)
      if (!totpCheck.ok) {
        setOx01Error(totpCheck.reason)
        ox01InputRef.current?.focus()
        return
      }
      if (verifyTotpCode) {
        const passed = await verifyTotpCode(totpCheck.code)
        if (!passed) {
          setOx01Error('VERIFY_REJECTED')
          ox01InputRef.current?.focus()
          return
        }
      }
      setVerifiedStepUpCode(totpCheck.code)
      await executeActionTransport('edit', totpCheck.code, parsedAmount.minor)
      return
    }

    if (activeAction === 'cancel') {
      if (cancelReason.trim().length === 0) {
        setFormError('CANCEL_REASON_REQUIRED')
        return
      }
      if (!doubleConfirmed) {
        setFormError('DOUBLE_CONFIRM_REQUIRED')
        return
      }
      const totpCheck = validateOx01TotpCode(totpCode)
      if (!totpCheck.ok) {
        setOx01Error(totpCheck.reason)
        ox01InputRef.current?.focus()
        return
      }
      if (verifyTotpCode) {
        const passed = await verifyTotpCode(totpCheck.code)
        if (!passed) {
          setOx01Error('VERIFY_REJECTED')
          ox01InputRef.current?.focus()
          return
        }
      }
      setVerifiedStepUpCode(totpCheck.code)
      await executeActionTransport('cancel', totpCheck.code)
    }
  }

  const handleRetryAction = async () => {
    if (!activeAction || !pr) return
    if (activeAction === 'edit') {
      const parsed = parseMajorToMinorBigInt(editAmountMajor, pr.currency)
      await executeActionTransport('edit', verifiedStepUpCode || totpCode.trim(), parsed.ok ? parsed.minor : pr.amountMinor)
      return
    }
    if (activeAction === 'offline') {
      const parsed = parseMajorToMinorBigInt(offlineAmountMajor, pr.currency)
      await executeActionTransport('offline', '', parsed.ok ? parsed.minor : pr.amountMinor)
      return
    }
    if (activeAction === 'cancel') {
      await executeActionTransport('cancel', verifiedStepUpCode || totpCode.trim())
      return
    }
    await executeActionTransport(activeAction, '')
  }

  const resolveDisabledReasonText = (reasonCode: ActionGateReasonCode): string => {
    if (reasonCode === 'OK') return ''
    return copy.permissions[reasonCode]
  }

  if (workbenchState === 'loading') {
    return (
      <section
        data-payment-request-detail-workbench=""
        data-workbench-state="loading"
        data-polling-state="idle"
        aria-busy="true"
        className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <p role="status" className="type-body text-ink-muted">
          {copy.states.loadingDescription}
        </p>
      </section>
    )
  }

  if (workbenchState === 'forbidden') {
    return (
      <section
        data-payment-request-detail-workbench=""
        data-workbench-state="forbidden"
        data-polling-state="idle"
        className="rounded-[var(--radius-card)] border border-warn/30 bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div role="alert" className="space-y-3">
          <p className="type-caption font-medium text-warn">{copy.states.forbiddenBadge}</p>
          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.states.forbiddenTitle}</h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.forbiddenDescription}</p>
          <div className="pt-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/quotes" className="min-h-11">
                {copy.nav.backToQuotes}
              </Link>
            </Button>
          </div>
        </div>
      </section>
    )
  }

  if (workbenchState === 'notFound') {
    return (
      <div data-workbench-state="notFound" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5">
        <p className="type-caption font-medium text-ink-muted">{copy.states.notFoundBadge}</p>
        <h2 className="type-h2 text-ink [overflow-wrap:anywhere] [text-wrap:balance]">{copy.states.notFoundTitle}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere] [text-wrap:pretty]">{copy.states.notFoundDescription}</p>
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/payments">{copy.nav.openPayments}</Link>
        </Button>
      </div>
    )
  }

  if (workbenchState === 'unconnected') {
    return (
      <section
        data-payment-request-detail-workbench=""
        data-workbench-state="unconnected"
        data-polling-state="idle"
        className="rounded-[var(--radius-card)] border border-warn/30 bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div role="status" className="space-y-4">
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-warn-soft text-warn">
              <Icon name="clock" size={20} />
            </span>
            <div className="min-w-0 flex-1 space-y-1.5">
              <p className="type-caption font-medium text-warn">
                {copy.states.unconnectedBadge} · {toShortEntityRef(requestId, 'PRQ')}
              </p>
              <h2 className="type-h2 text-ink [overflow-wrap:anywhere] [text-wrap:balance]">{copy.states.unconnectedTitle}</h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere] [text-wrap:pretty]">{copy.states.unconnectedDescription}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
            <Button type="button" variant="default" onClick={() => void loadDetail()} className="min-h-11">
              {copy.states.retryLoad}
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/quotes" className="min-h-11">
                {copy.nav.backToQuotes}
              </Link>
            </Button>
          </div>
        </div>
      </section>
    )
  }

  if (workbenchState === 'error' || !pr) {
    return (
      <section
        data-payment-request-detail-workbench=""
        data-workbench-state="error"
        data-polling-state="idle"
        className="rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div role="alert" className="space-y-4">
          <div className="space-y-1.5">
            <p className="type-caption font-medium text-danger">{copy.states.errorBadge}</p>
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.states.errorTitle}</h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.errorDescription}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
            <Button type="button" variant="default" onClick={() => void loadDetail()} className="min-h-11">
              {copy.states.retryLoad}
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/quotes" className="min-h-11">
                {copy.nav.backToQuotes}
              </Link>
            </Button>
          </div>
        </div>
      </section>
    )
  }

  const seqText = copy.milestones.seqTemplate.replace('{seq}', String(pr.milestoneSeq))
  const milestoneText =
    pr.labelDisplay === FULL_PAYMENT_LABEL
      ? `${seqText} · ${shownPaymentLabel(pr.labelDisplay, locale)}`
      : pr.labelDisplay
        ? `${seqText} · ${copy.milestones[pr.milestoneKind]} · ${pr.labelDisplay}`
        : `${seqText} · ${copy.milestones[pr.milestoneKind]}`

  const activeActionCopy = activeAction ? copy.actions.items[activeAction] : null
  const ox01InputId = `${baseId}-ox01-input`
  const ox01HintId = `${baseId}-ox01-hint`
  const ox01ErrorId = `${baseId}-ox01-error`

  return (
    <div data-payment-request-detail-workbench="" data-workbench-state="ready" data-polling-state={pollingStateAttr} className="min-w-0 space-y-6">
      <p aria-live="polite" className="sr-only">
        {livePoliteAnnouncement}
      </p>

      {/* 详情接口部分未接入诚实横幅 */}
      {!snapshot.detailEndpointConnected ? (
        <section data-api-degraded="detail-unconnected" className="rounded-[var(--radius-card)] border border-info/30 bg-info-soft p-4 text-info">
          <p className="type-caption font-semibold">{copy.states.detailDegradedBadge}</p>
          <p className="mt-1 type-body text-ink [overflow-wrap:anywhere]">{copy.states.detailDegradedDescription}</p>
        </section>
      ) : null}

      {/* RD26：B-007 在线收款通道受限横幅 */}
      {!snapshot.b007Connected && (pr?.method ?? 'PSP') === 'PSP' ? (
        <section
          data-rd26-banner=""
          role="status"
          className="flex flex-col justify-between gap-4 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-5 sm:flex-row sm:items-center"
        >
          <div className="flex min-w-0 items-start gap-3">
            <span aria-hidden="true" className="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-surface text-warn">
              <Icon name="alertTriangle" size={18} />
            </span>
            <div className="min-w-0 space-y-1">
              <p className="type-caption font-semibold text-warn">{copy.banners.rd26Badge}</p>
              <h2 className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.banners.rd26Title}</h2>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{snapshot.b007RestrictionReason ?? copy.banners.rd26DefaultReason}</p>
            </div>
          </div>
          <Button asChild variant="outline" className="min-h-11 shrink-0 bg-surface">
            <Link href="/settings/payments" data-rd26-settings-link="" className="min-h-11">
              {copy.banners.rd26Action}
              <Icon name="arrowRight" size={15} />
            </Link>
          </Button>
        </section>
      ) : null}

      {/* B-008：外发邮件通道未连接诚实提示 */}
      {!snapshot.b008Connected ? (
        <section data-b008-notice="" role="status" className="flex items-start gap-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
          <span aria-hidden="true" className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-warn-soft text-warn">
            <Icon name="mail" size={16} />
          </span>
          <div className="min-w-0 space-y-1">
            <p className="type-caption font-semibold text-warn">{copy.banners.b008Badge}</p>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.banners.b008Description}</p>
          </div>
        </section>
      ) : null}

      {/* D26 核心金额、里程碑与到期日总览卡片 */}
      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-5">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-line bg-canvas px-2.5 py-0.5 font-mono text-xs font-medium text-ink">{pr.shortRef}</span>
              <span
                data-detail-status={pr.status}
                className={cn('rounded-full border px-2.5 py-0.5 text-xs font-medium', statusBadgeClasses(inReview ? 'PROCESSING' : pr.status))}
              >
                {inReview ? getPaymentCopy(locale).statusBadges.PROCESSING : copy.statuses[pr.status]}
              </span>
              <span className={cn('rounded-full border px-2.5 py-0.5 text-xs font-medium', environmentBadgeClasses(pr.environment))}>
                {copy.environments[pr.environment]}
              </span>
            </div>
            <p className="type-caption text-ink-muted">{copy.summary.amountLabel}</p>
            <p data-pr-amount="" className="text-3xl font-semibold tabular-nums tracking-tight text-ink [overflow-wrap:anywhere]">
              {formatLocalizedMinorAmount(pr.amountMinor, pr.currency, locale)}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-xs text-ink-muted">
              <Icon name="clock" size={14} />
              {copy.polling[pollingStateAttr]}
            </span>
            <Button type="button" variant="outline" onClick={() => void pollLiveStatus()} className="min-h-11">
              {copy.polling.refreshNow}
            </Button>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <p className="type-caption text-ink-muted">{copy.summary.milestoneLabel}</p>
            <p data-pr-milestone="" className="mt-1 type-body-strong text-ink [overflow-wrap:anywhere]">
              {milestoneText}
            </p>
          </div>

          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <p className="type-caption text-ink-muted">{copy.summary.expiresAtLabel}</p>
            <p data-pr-expires-at="" className="mt-1 font-mono text-sm font-medium text-ink [overflow-wrap:anywhere]">
              <ReaderTime value={pr.expiresAtDisplay} />
            </p>
          </div>

          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <p className="type-caption text-ink-muted">{copy.summary.paidAmountLabel}</p>
            <p className="mt-1 type-body-strong tabular-nums text-ink [overflow-wrap:anywhere]">
              {formatLocalizedMinorAmount(pr.paidMinor, pr.currency, locale)}
            </p>
          </div>

          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <p className="type-caption text-ink-muted">{copy.summary.remainingAmountLabel}</p>
            <p className="mt-1 type-body-strong tabular-nums text-ink [overflow-wrap:anywhere]">
              {formatLocalizedMinorAmount(pr.remainingMinor, pr.currency, locale)}
            </p>
          </div>
        </div>

        <div className="mt-4 divide-y divide-line border-t border-line pt-2">
          <DataRow label={copy.summary.quoteRefLabel} value={<span className="font-mono">{pr.quoteDisplay}</span>} />
          <DataRow label={copy.summary.buyerLabel} value={<span>{`${pr.buyerDisplay} (${pr.buyerEmailDisplay})`}</span>} />
          <DataRow label={copy.summary.viewerRoleLabel} value={<span>{copy.roles[effectiveRole]}</span>} />
          <DataRow
            label={copy.summary.statusChangedAtLabel}
            value={
              <span className="font-mono">
                <ReaderTime value={pr.statusChangedAtDisplay} />
              </span>
            }
          />
          <DataRow label={copy.summary.noteLabel} value={<span>{pr.noteDisplay || copy.summary.noNote}</span>} />
        </div>
      </section>

      {/* 6 个收款单操作面板（驱动 6×4 = 24 操作态矩阵） */}
      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] sm:p-6">
        <div className="space-y-1">
          <h2 className="type-h2 text-ink [text-wrap:balance]">{copy.actions.sectionTitle}</h2>
          <p className="type-caption text-ink-muted [text-wrap:pretty]">{copy.actions.sectionSubtitle}</p>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {PAYMENT_REQUEST_ACTIONS.map((action) => {
            const gate = actionGates[action]
            const itemCopy = copy.actions.items[action]
            const reasonId = `${baseId}-reason-${action}`
            const reasonText = resolveDisabledReasonText(gate.reasonCode)
            const buttonLabel =
              action === 'remind' && gate.reasonCode === 'B008_EMAIL_UNCONNECTED'
                ? `${itemCopy.trigger} · ${copy.actions.remindUnconnectedLabel}`
                : itemCopy.trigger

            return (
              <div key={action} className="flex min-w-0 flex-col justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                <div className="space-y-1">
                  <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{itemCopy.title}</p>
                  <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{itemCopy.description}</p>
                </div>

                <div className="space-y-1.5 pt-2">
                  <Button
                    type="button"
                    variant={action === 'cancel' ? 'outline' : action === 'copy' ? 'default' : 'outline'}
                    disabled={!gate.allowed}
                    data-pr-action-trigger={action}
                    aria-describedby={!gate.allowed ? reasonId : undefined}
                    onClick={() => openActionDialog(action)}
                    className={cn(
                      'min-h-11 w-full justify-center',
                      action === 'cancel' && gate.allowed ? 'border-danger/40 text-danger hover:bg-danger-soft' : '',
                    )}
                  >
                    {buttonLabel}
                  </Button>
                  {!gate.allowed && reasonText ? (
                    <p id={reasonId} data-pr-permission-reason={action} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                      {reasonText}
                    </p>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      </section>

      {/* 状态时间线（创建 → 已发送 → 已查看 → 已付 / 部分付 / 过期 / 取消） */}
      <section data-pr-timeline="" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] sm:p-6">
        <div className="space-y-1">
          <h2 className="type-h2 text-ink [text-wrap:balance]">{copy.timeline.sectionTitle}</h2>
          <p className="type-caption text-ink-muted [text-wrap:pretty]">{copy.timeline.sectionSubtitle}</p>
        </div>

        <ol className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {timelineSteps.map((node, index) => {
            const stateLabel =
              node.state === 'terminal-warn'
                ? copy.timeline.stepStates.terminalWarn
                : node.state === 'terminal-danger'
                  ? copy.timeline.stepStates.terminalDanger
                  : copy.timeline.stepStates[node.state]

            return (
              <li
                key={node.step}
                data-timeline-step={node.step}
                data-timeline-status={node.state}
                className={cn('min-w-0 rounded-[var(--radius-control)] border p-4', timelineNodeClasses(node.state))}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold">0{index + 1}</span>
                  <span className="text-xs font-medium">{stateLabel}</span>
                </div>
                <p className="mt-2 type-body-strong text-ink [overflow-wrap:anywhere]">{copy.timeline.steps[node.step]}</p>
                <p className="mt-1 font-mono text-xs text-ink-muted [overflow-wrap:anywhere]">
                  <ReaderTime value={node.timestampDisplay ?? (node.state === 'completed' ? copy.timeline.noTime : copy.timeline.pendingTime)} />
                </p>
              </li>
            )
          })}
        </ol>
      </section>

      {/* E3-03 链接属性 + 审计事件日志双栏 */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section
          data-pr-link-attributes=""
          className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] sm:p-6"
        >
          <div className="space-y-1">
            <h2 className="type-h2 text-ink [text-wrap:balance]">{copy.linkAttributes.sectionTitle}</h2>
            <p className="type-caption text-ink-muted [text-wrap:pretty]">{copy.linkAttributes.sectionSubtitle}</p>
          </div>

          <div className="mt-4 divide-y divide-line">
            <DataRow
              label={copy.linkAttributes.checkoutUrlLabel}
              value={
                <span className="font-mono text-xs [overflow-wrap:anywhere]">{pr.linkAttributes.checkoutUrlDisplay || copy.linkAttributes.notConfigured}</span>
              }
            />
            <DataRow
              label={copy.linkAttributes.domainLabel}
              value={<span className="font-mono">{pr.linkAttributes.domainDisplay || copy.linkAttributes.notConfigured}</span>}
            />
            <DataRow
              label={copy.linkAttributes.methodLabel}
              value={
                <span>
                  {copy.methods[pr.linkAttributes.method]}
                  {/* Without a provider the display is the method's own code */}
                  {pr.linkAttributes.providerDisplay === pr.linkAttributes.method ? '' : ` (${pr.linkAttributes.providerDisplay})`}
                </span>
              }
            />
            <DataRow label={copy.linkAttributes.environmentLabel} value={<span>{copy.environments[pr.linkAttributes.environment]}</span>} />
            <DataRow
              label={copy.linkAttributes.transferReferenceLabel}
              value={<span className="font-mono">{pr.linkAttributes.transferReferenceDisplay || copy.linkAttributes.notConfigured}</span>}
            />
            <DataRow
              label={copy.linkAttributes.riskReviewLabel}
              value={
                <span className={pr.linkAttributes.requiresManualRiskReview ? 'font-medium text-warn' : 'text-ok'}>
                  {pr.linkAttributes.requiresManualRiskReview ? copy.linkAttributes.riskRequired : copy.linkAttributes.riskStandard}
                </span>
              }
            />
          </div>
        </section>

        <section data-pr-event-log="" className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] sm:p-6">
          <div className="space-y-1">
            <h2 className="type-h2 text-ink [text-wrap:balance]">{copy.events.sectionTitle}</h2>
            <p className="type-caption text-ink-muted [text-wrap:pretty]">{copy.events.sectionSubtitle}</p>
          </div>

          {snapshot.events.length === 0 ? (
            <p className="mt-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4 type-caption text-ink-muted">{copy.events.empty}</p>
          ) : (
            <ul className="mt-4 space-y-3">
              {snapshot.events.map((evt) => (
                <li key={evt.shortRef} data-pr-event-item="" className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs font-medium text-ink">
                      {evt.shortRef} · {eventWords(copy.events.types, evt.type)}
                    </span>
                    <span className="font-mono text-xs text-ink-subtle">
                      <ReaderTime value={evt.occurredAtDisplay} />
                    </span>
                  </div>
                  {/* An entry without a note of its own repeats its type as the note */}
                  {evt.summaryDisplay && evt.summaryDisplay !== evt.type ? (
                    <p className="mt-1.5 type-body text-ink [overflow-wrap:anywhere]">{evt.summaryDisplay}</p>
                  ) : null}
                  <p className="mt-1 type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {eventWords(copy.events.actors, evt.actorDisplay) || copy.events.actorFallback}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* 原生 <dialog> 驱动 6 个动作 × 4 种状态（confirm / loading / receipt / error） */}
      <PaymentRequestDetailOverlay
        id={`${baseId}-pr-action-dialog`}
        open={activeAction !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && activeState !== 'loading') {
            closeDialog()
          }
        }}
        action={activeAction}
        actionState={activeState}
        title={activeActionCopy?.title ?? copy.actions.sectionTitle}
        description={activeActionCopy?.description}
        closeLabel={copy.actions.closeDialog}
        preventDismiss={activeState === 'loading'}
        viewportMode={viewportMode}
        footer={
          activeAction && activeActionCopy ? (
            activeState === 'confirm' ? (
              <>
                <Button type="button" variant="outline" autoFocus={activeAction === 'cancel'} onClick={() => setActiveAction(null)} className="min-h-11">
                  {copy.actions.cancelButton}
                </Button>
                <Button type="button" variant="default" data-pr-confirm-submit={activeAction} onClick={() => void handleConfirmSubmit()} className="min-h-11">
                  {activeActionCopy.confirmCta}
                </Button>
              </>
            ) : activeState === 'loading' ? (
              <Button type="button" variant="outline" disabled className="min-h-11">
                {activeActionCopy.loadingText}
              </Button>
            ) : activeState === 'error' ? (
              <>
                <Button type="button" variant="outline" onClick={() => setActiveState('confirm')} className="min-h-11">
                  {copy.actions.backToEditButton}
                </Button>
                {actionRefused ? null : (
                  <Button type="button" variant="default" data-pr-retry={activeAction} onClick={() => void handleRetryAction()} className="min-h-11">
                    {copy.actions.retryButton}
                  </Button>
                )}
              </>
            ) : (
              <Button type="button" variant="default" onClick={closeDialog} className="min-h-11">
                {copy.actions.doneButton}
              </Button>
            )
          ) : null
        }
      >
        {activeAction && activeActionCopy ? (
          activeState === 'confirm' ? (
            <div className="space-y-4">
              <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                <p className="type-caption text-ink-muted">
                  {copy.summary.requestRefLabel}: <span className="font-mono font-medium text-ink">{pr.shortRef}</span>
                </p>
                <p className="mt-1 type-body-strong tabular-nums text-ink">{formatLocalizedMinorAmount(pr.amountMinor, pr.currency, locale)}</p>
              </div>

              {activeAction === 'copy' ? (
                <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                  <p className="type-caption text-ink-muted">{copy.linkAttributes.checkoutUrlLabel}</p>
                  <p className="mt-1 font-mono text-xs text-ink [overflow-wrap:anywhere]">{pr.linkAttributes.checkoutUrlDisplay}</p>
                </div>
              ) : null}

              {activeAction === 'share' ? (
                <div className="space-y-1.5">
                  <label htmlFor={`${baseId}-share-channel`} className="block type-caption font-medium text-ink">
                    {copy.actions.items.share.channelLabel}
                  </label>
                  <select
                    id={`${baseId}-share-channel`}
                    data-pr-share-field="channel"
                    value={shareChannel}
                    onChange={(e) => setShareChannel(e.target.value === 'invoice_pack' ? 'invoice_pack' : 'portal')}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-brand focus:outline-none"
                  >
                    <option value="portal">{copy.actions.items.share.channelPortal}</option>
                    <option value="invoice_pack">{copy.actions.items.share.channelInvoicePack}</option>
                  </select>
                </div>
              ) : null}

              {activeAction === 'remind' ? (
                <div className="space-y-1.5">
                  <label htmlFor={`${baseId}-remind-note`} className="block type-caption font-medium text-ink">
                    {copy.actions.items.remind.noteLabel}
                  </label>
                  <textarea
                    id={`${baseId}-remind-note`}
                    rows={3}
                    data-pr-remind-field="note"
                    value={remindNote}
                    onChange={(e) => setRemindNote(e.target.value)}
                    placeholder={copy.actions.items.remind.notePlaceholder}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-brand focus:outline-none"
                  />
                </div>
              ) : null}

              {activeAction === 'edit' ? (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <label htmlFor={`${baseId}-edit-amount`} className="block type-caption font-medium text-ink">
                      {copy.actions.items.edit.amountLabel} ({pr.currency})
                    </label>
                    <input
                      id={`${baseId}-edit-amount`}
                      type="text"
                      inputMode="decimal"
                      data-pr-edit-field="amount"
                      value={editAmountMajor}
                      onChange={(e) => {
                        setEditAmountMajor(e.target.value)
                        if (formError) setFormError(null)
                      }}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 font-mono text-sm text-ink focus:border-brand focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor={`${baseId}-edit-expires`} className="block type-caption font-medium text-ink">
                      {copy.actions.items.edit.expiresAtLabel}
                    </label>
                    <input
                      id={`${baseId}-edit-expires`}
                      type="text"
                      data-pr-edit-field="expiresAt"
                      value={editExpiresAt}
                      onChange={(e) => {
                        setEditExpiresAt(e.target.value)
                        if (formError) setFormError(null)
                      }}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 font-mono text-sm text-ink focus:border-brand focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor={`${baseId}-edit-label`} className="block type-caption font-medium text-ink">
                      {copy.actions.items.edit.labelField}
                    </label>
                    <input
                      id={`${baseId}-edit-label`}
                      type="text"
                      data-pr-edit-field="label"
                      value={editLabel}
                      onChange={(e) => setEditLabel(e.target.value)}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-brand focus:outline-none"
                    />
                  </div>

                  <label className="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-xs text-ink">
                    <input
                      type="checkbox"
                      data-pr-double-confirm="edit"
                      checked={doubleConfirmed}
                      onChange={(e) => {
                        setDoubleConfirmed(e.target.checked)
                        if (formError) setFormError(null)
                      }}
                      className="mt-0.5 size-4 shrink-0"
                    />
                    <span>{copy.actions.items.edit.doubleConfirmLabel}</span>
                  </label>
                </div>
              ) : null}

              {activeAction === 'offline' ? (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <label htmlFor={`${baseId}-offline-ref`} className="block type-caption font-medium text-ink">
                      {copy.actions.items.offline.bankReferenceLabel}
                    </label>
                    <input
                      id={`${baseId}-offline-ref`}
                      type="text"
                      data-pr-offline-field="bankReference"
                      value={offlineBankRef}
                      onChange={(e) => {
                        setOfflineBankRef(e.target.value)
                        if (formError) setFormError(null)
                      }}
                      placeholder={copy.actions.items.offline.bankReferencePlaceholder}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 font-mono text-sm text-ink focus:border-brand focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor={`${baseId}-offline-amount`} className="block type-caption font-medium text-ink">
                      {copy.actions.items.offline.receivedAmountLabel} ({pr.currency})
                    </label>
                    <input
                      id={`${baseId}-offline-amount`}
                      type="text"
                      inputMode="decimal"
                      data-pr-offline-field="receivedAmount"
                      value={offlineAmountMajor}
                      onChange={(e) => {
                        setOfflineAmountMajor(e.target.value)
                        setOverDue(false)
                        setOverConfirmed(false)
                        setDuplicate(false)
                        setDuplicateConfirmed(false)
                        if (formError) setFormError(null)
                      }}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 font-mono text-sm text-ink focus:border-brand focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor={`${baseId}-offline-note`} className="block type-caption font-medium text-ink">
                      {copy.actions.items.offline.noteLabel}
                    </label>
                    <textarea
                      id={`${baseId}-offline-note`}
                      rows={2}
                      data-pr-offline-field="note"
                      value={offlineNote}
                      onChange={(e) => {
                        setOfflineNote(e.target.value)
                        if (formError) setFormError(null)
                      }}
                      placeholder={copy.actions.items.offline.notePlaceholder}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-brand focus:outline-none"
                    />
                  </div>

                  {overDue ? (
                    <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-xs text-ink">
                      <p role="alert" data-pr-over-due="">
                        {copy.actions.items.offline.errorOverDue}
                      </p>
                      <label className="flex min-h-11 cursor-pointer items-start gap-2.5">
                        <input
                          type="checkbox"
                          data-pr-over-confirm=""
                          checked={overConfirmed}
                          onChange={(e) => setOverConfirmed(e.target.checked)}
                          className="mt-0.5 size-4"
                        />
                        <span>{copy.actions.items.offline.overConfirm}</span>
                      </label>
                    </div>
                  ) : null}

                  {duplicate ? (
                    <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-xs text-ink">
                      <p role="alert" data-pr-duplicate="">
                        {copy.actions.items.offline.errorDuplicate}
                      </p>
                      <label className="flex min-h-11 cursor-pointer items-start gap-2.5">
                        <input
                          type="checkbox"
                          data-pr-duplicate-confirm=""
                          checked={duplicateConfirmed}
                          onChange={(e) => setDuplicateConfirmed(e.target.checked)}
                          className="mt-0.5 size-4"
                        />
                        <span>{copy.actions.items.offline.duplicateConfirm}</span>
                      </label>
                    </div>
                  ) : null}

                  <label className="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-xs text-ink">
                    <input
                      type="checkbox"
                      data-pr-double-confirm="offline"
                      checked={doubleConfirmed}
                      onChange={(e) => {
                        setDoubleConfirmed(e.target.checked)
                        if (formError) setFormError(null)
                      }}
                      className="mt-0.5 size-4 shrink-0"
                    />
                    <span>{copy.actions.items.offline.doubleConfirmLabel}</span>
                  </label>
                </div>
              ) : null}

              {activeAction === 'cancel' ? (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <label htmlFor={`${baseId}-cancel-reason`} className="block type-caption font-medium text-ink">
                      {copy.actions.items.cancel.reasonLabel}
                    </label>
                    <textarea
                      id={`${baseId}-cancel-reason`}
                      rows={2}
                      data-pr-cancel-field="reason"
                      value={cancelReason}
                      onChange={(e) => {
                        setCancelReason(e.target.value)
                        if (formError) setFormError(null)
                      }}
                      placeholder={copy.actions.items.cancel.reasonPlaceholder}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-brand focus:outline-none"
                    />
                  </div>

                  <label className="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 text-xs text-ink">
                    <input
                      type="checkbox"
                      data-pr-double-confirm="cancel"
                      checked={doubleConfirmed}
                      onChange={(e) => {
                        setDoubleConfirmed(e.target.checked)
                        if (formError) setFormError(null)
                      }}
                      className="mt-0.5 size-4 shrink-0"
                    />
                    <span>{copy.actions.items.cancel.doubleConfirmLabel}</span>
                  </label>
                </div>
              ) : null}

              {/* 高危动作（edit 与 cancel）必过 OX01 6 位数字 TOTP 二次验证 */}
              {activeAction === 'edit' || activeAction === 'cancel' ? (
                <div className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                  <label htmlFor={ox01InputId} className="block type-caption font-semibold text-ink">
                    {copy.actions.ox01Label}
                  </label>
                  <OneTimeCodeInput
                    id={ox01InputId}
                    ref={ox01InputRef}
                    autoComplete="one-time-code"
                    data-ox01-input={activeAction}
                    aria-invalid={ox01Error ? 'true' : 'false'}
                    aria-describedby={ox01Error ? ox01ErrorId : ox01HintId}
                    value={totpCode}
                    onChange={(next) => {
                      setTotpCode(next)
                      if (ox01Error) setOx01Error(null)
                    }}
                  />
                  <p id={ox01HintId} className="type-caption text-ink-muted">
                    {copy.actions.ox01Hint}
                  </p>
                  {ox01Error ? (
                    <p id={ox01ErrorId} role="alert" data-ox01-error={activeAction} className="type-caption font-medium text-danger">
                      {copy.actions.ox01Errors[ox01Error]}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {formError ? (
                <p
                  role="alert"
                  data-pr-form-error={activeAction}
                  className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 type-caption font-medium text-danger"
                >
                  {copy.actions.formErrors[formError]}
                </p>
              ) : null}
            </div>
          ) : activeState === 'loading' ? (
            <div role="status" className="flex items-center gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <Icon name="clock" size={18} className="shrink-0 text-brand" />
              <p className="type-body text-ink [overflow-wrap:anywhere]">{activeActionCopy.loadingText}</p>
            </div>
          ) : activeState === 'error' ? (
            <div role="alert" className="space-y-2 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4">
              <div className="flex items-center gap-2 text-danger">
                <Icon name="alertTriangle" size={18} />
                <p className="type-body-strong">{activeActionCopy.errorTitle}</p>
              </div>
              <p className="type-caption text-ink [overflow-wrap:anywhere]">{actionErrorText || activeActionCopy.errorDefault}</p>
            </div>
          ) : (
            <div data-pr-receipt={activeAction} role="status" className="space-y-3 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4">
              <div className="flex items-center gap-2 text-ok">
                <Icon name="check" size={18} />
                <p className="type-body-strong">{activeActionCopy.receiptTitle}</p>
              </div>
              <p className="type-caption text-ink [overflow-wrap:anywhere]">{actionReceipt?.detailSummary ?? activeActionCopy.receiptNote}</p>
              {activeAction === 'cancel' && cancelMailFailed ? (
                <p data-buyer-mail-notice="cancel-failed" className="type-caption text-ink">
                  {locale === 'en'
                    ? 'The buyer was not told by e-mail that this request is cancelled. Please tell them yourself.'
                    : '取消通知邮件没有发给买家，请您自行告知买家这笔收款请求已取消。'}
                </p>
              ) : null}
              {activeAction === 'edit' && revisedMail ? (
                <p data-buyer-mail-notice={revisedMail.state} className="type-caption text-ink [overflow-wrap:anywhere]">
                  {buyerMailNotice(locale, revisedMail.state)}{' '}
                  <a href={`/quotes/payments/${encodeURIComponent(revisedMail.requestId)}`} className="inline-flex min-h-11 items-center underline">
                    {locale === 'en' ? 'Open the new request' : '打开新的收款单'}
                  </a>
                </p>
              ) : null}
              <dl className="grid grid-cols-1 gap-2 border-t border-line pt-3 text-xs sm:grid-cols-3">
                <div>
                  <dt className="text-ink-muted">{copy.actions.receiptFields.requestShortRef}</dt>
                  <dd className="mt-0.5 font-mono font-semibold text-ink">{actionReceipt?.requestShortRef ?? pr.shortRef}</dd>
                </div>
                <div>
                  <dt className="text-ink-muted">{copy.actions.receiptFields.receiptShortRef}</dt>
                  <dd className="mt-0.5 font-mono font-semibold text-ink">{actionReceipt?.receiptShortRef ?? '-'}</dd>
                </div>
                <div>
                  <dt className="text-ink-muted">{copy.actions.receiptFields.processedAt}</dt>
                  <dd className="mt-0.5 font-mono text-ink">
                    <ReaderTime value={actionReceipt?.processedAtDisplay ?? '-'} />
                  </dd>
                </div>
              </dl>
            </div>
          )
        ) : null}
      </PaymentRequestDetailOverlay>
    </div>
  )
}
