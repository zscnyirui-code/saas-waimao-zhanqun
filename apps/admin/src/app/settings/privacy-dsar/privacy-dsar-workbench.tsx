'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { SkeletonLine } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { type BuyerDataRequest, BuyerRequestsSection, parseBuyerPaging, parseBuyerRequests } from './buyer-requests-section'
import { ExportFileDownload } from './export-file-download'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { DsarErasureConfirmDialog, DsarStepUpDialog, type DsarStepUpIntent } from './privacy-dsar-dialogs'
import {
  canInitiateErasure,
  computeRemainingDays,
  DSAR_REQUEST_KINDS,
  type DsarAccountSummary,
  type DsarCollectionSnapshot,
  type DsarDetailSnapshot,
  type DsarExportFormat,
  type DsarLifecycleStatus,
  type DsarRequestKind,
  type DsarRequestRecord,
  ERASURE_RECOVERY_WINDOW_DAYS,
  evaluateStepUpLockout,
  formatDsarTimestamp,
  isDownloadExpired,
  LEGAL_HOLD_ROUTE,
  normalizeDsarRecord,
  PRIVACY_DSAR_API_ENDPOINTS,
  redactRawUuids,
  requiresStepUpVerification,
  resolveDsarCollectionFromHttp,
  resolveDsarDetailFromHttp,
  validateRectificationInput,
  validateSixDigitStepUpCode,
} from './privacy-dsar-model'

export interface PrivacyDsarWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly accountSummary: DsarAccountSummary
  readonly initialCollection?: DsarCollectionSnapshot | null
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowMs?: number
}

type DialogStage = 'none' | 'erasure_confirm' | 'step_up_portability' | 'step_up_erasure'

function sanitizeInitialCollection(input: DsarCollectionSnapshot | null | undefined, fallbackRole: DsarAccountSummary['actorRole']): DsarCollectionSnapshot {
  if (!input) {
    return {
      status: 'ready',
      actorRole: fallbackRole,
      legalHoldActive: false,
      items: [],
    }
  }
  return {
    status: input.status,
    actorRole: input.actorRole,
    legalHoldActive: input.legalHoldActive || input.items.some((item) => item.status === 'legal_hold'),
    items: input.items,
  }
}

/** 客服办结但没有下载包的请求：不说成“可下载” */
function isClosedWithoutDownload(record: { status: DsarLifecycleStatus; downloadUrl: string | null; downloadExpiresAtIso: string | null }): boolean {
  return record.status === 'ready' && !record.downloadUrl && !record.downloadExpiresAtIso
}

function statusBadgeTone(status: DsarLifecycleStatus): string {
  switch (status) {
    case 'ready':
      return 'bg-ok-soft text-ok'
    case 'partial':
      return 'bg-info-soft text-info'
    case 'legal_hold':
      return 'bg-warn-soft text-warn'
    case 'denied':
      return 'bg-danger-soft text-danger'
    default:
      return 'bg-brand-soft text-brand'
  }
}

export function PrivacyDsarWorkbench({
  locale,
  accountSummary,
  initialCollection = null,
  autoFetch = true,
  viewportMode = 'auto',
  nowMs,
}: PrivacyDsarWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const uid = useId()
  const lookupNoteId = `dsar-lookup-note-${uid}`
  const exportFormatId = `dsar-export-format-${uid}`
  const portabilityNoteId = `dsar-portability-note-${uid}`
  const rectTargetId = `dsar-rect-target-${uid}`
  const rectProposedId = `dsar-rect-proposed-${uid}`
  const rectErrorId = `dsar-rect-error-${uid}`
  const erasureReasonId = `dsar-erasure-reason-${uid}`

  const effectiveNowMs = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now()
  const safeWorkspaceRef = redactRawUuids(accountSummary.workspaceShortRef, 'ORG')
  const safeAccountRef = redactRawUuids(accountSummary.accountShortRef, 'ACT')

  const [isLoadingList, setIsLoadingList] = useState<boolean>(() => autoFetch && !initialCollection)
  const [collection, setCollection] = useState<DsarCollectionSnapshot>(() => sanitizeInitialCollection(initialCollection, accountSummary.actorRole))
  const [buyerRequests, setBuyerRequests] = useState<BuyerDataRequest[]>([])
  const [buyerPaging, setBuyerPaging] = useState(parseBuyerPaging(null))
  const buyerPageRef = useRef(1)

  // 请求菜单与四类表单状态
  const [selectedKind, setSelectedKind] = useState<DsarRequestKind | null>(null)
  const [lookupNote, setLookupNote] = useState('')
  const [exportFormat, setExportFormat] = useState<DsarExportFormat>('json')
  const [portabilityNote, setPortabilityNote] = useState('')
  const [targetField, setTargetField] = useState('')
  const [proposedCorrection, setProposedCorrection] = useState('')
  const [rectErrorField, setRectErrorField] = useState<'targetField' | 'proposedCorrection' | null>(null)
  const [erasureReason, setErasureReason] = useState('')
  const [erasureForbidden, setErasureForbidden] = useState(false)
  const [composerBusy, setComposerBusy] = useState(false)
  const [composerError, setComposerError] = useState<string | null>(null)

  // 原生 <dialog> 状态：删除确认 + 6 位动态码二次验证
  const [dialogStage, setDialogStage] = useState<DialogStage>('none')
  const [erasureAcknowledged, setErasureAcknowledged] = useState(false)
  const [stepUpCode, setStepUpCode] = useState('')
  const [stepUpBusy, setStepUpBusy] = useState(false)
  const [stepUpError, setStepUpError] = useState<string | null>(null)
  const [stepUpFailedAttempts, setStepUpFailedAttempts] = useState(0)
  const [stepUpLocked, setStepUpLocked] = useState(false)

  // 单条请求详情状态（GET /api/privacy/requests/:id）
  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(() => initialCollection?.items[0]?.requestId ?? null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailSnapshot, setDetailSnapshot] = useState<DsarDetailSnapshot | null>(() =>
    initialCollection?.items[0] ? { status: 'ready', record: initialCollection.items[0] } : null,
  )

  // 反馈横幅与无障碍实时播报
  const [feedbackBanner, setFeedbackBanner] = useState<string | null>(null)
  const [liveAnnouncement, setLiveAnnouncement] = useState('')

  const latestScopeRef = useRef(accountSummary.scopeKey)
  latestScopeRef.current = accountSummary.scopeKey
  const prevScopeRef = useRef(accountSummary.scopeKey)
  const prevInitialRef = useRef(initialCollection)

  const announce = useCallback((message: string) => {
    setLiveAnnouncement(redactRawUuids(message, 'DSR'))
  }, [])

  // 当外部账号/角色作用域切换时，同步清理表单、二次验证锁定与详情缓存
  useEffect(() => {
    const scopeChanged = prevScopeRef.current !== accountSummary.scopeKey
    const initialChanged = !autoFetch && prevInitialRef.current !== initialCollection
    if (!scopeChanged && !initialChanged) return

    prevScopeRef.current = accountSummary.scopeKey
    prevInitialRef.current = initialCollection

    const nextCollection = sanitizeInitialCollection(initialCollection, accountSummary.actorRole)
    setCollection(nextCollection)
    if (!autoFetch) {
      setIsLoadingList(false)
    }
    setSelectedKind(null)
    setLookupNote('')
    setExportFormat('json')
    setPortabilityNote('')
    setTargetField('')
    setProposedCorrection('')
    setRectErrorField(null)
    setErasureReason('')
    setErasureForbidden(false)
    setComposerBusy(false)
    setComposerError(null)
    setDialogStage('none')
    setErasureAcknowledged(false)
    setStepUpCode('')
    setStepUpBusy(false)
    setStepUpError(null)
    setStepUpFailedAttempts(0)
    setStepUpLocked(false)
    setFeedbackBanner(null)
    const firstRecord = nextCollection.items[0] ?? null
    setSelectedRequestId(firstRecord?.requestId ?? null)
    setDetailLoading(false)
    setDetailSnapshot(firstRecord ? { status: 'ready', record: firstRecord } : null)
  }, [accountSummary.scopeKey, accountSummary.actorRole, autoFetch, initialCollection])

  const fetchCollection = useCallback(async (requestedScope: string, fallbackRole: DsarAccountSummary['actorRole'], signal?: AbortSignal) => {
    setIsLoadingList(true)
    setComposerError(null)
    try {
      const query = buyerPageRef.current > 1 ? `?buyerPage=${buyerPageRef.current}` : ''
      const res = await fetch(`${PRIVACY_DSAR_API_ENDPOINTS.requests}${query}`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal,
      })
      if (signal?.aborted || latestScopeRef.current !== requestedScope) return
      const payload: unknown = await res.json().catch(() => ({}))
      if (signal?.aborted || latestScopeRef.current !== requestedScope) return
      const resolved = resolveDsarCollectionFromHttp(res.status, payload, fallbackRole)
      setCollection(resolved)
      setBuyerRequests(res.ok ? parseBuyerRequests(payload) : [])
      setBuyerPaging(parseBuyerPaging(res.ok ? payload : null))
      const first = resolved.items[0] ?? null
      setSelectedRequestId(first?.requestId ?? null)
      setDetailSnapshot(first ? { status: 'ready', record: first } : null)
    } catch (err) {
      if (signal?.aborted || latestScopeRef.current !== requestedScope || (err instanceof Error && err.name === 'AbortError')) return
      setCollection({
        status: 'load_error',
        actorRole: fallbackRole,
        legalHoldActive: false,
        items: [],
      })
    } finally {
      if (!signal?.aborted && latestScopeRef.current === requestedScope) {
        setIsLoadingList(false)
      }
    }
  }, [])

  useEffect(() => {
    if (!autoFetch) return
    const controller = new AbortController()
    void fetchCollection(accountSummary.scopeKey, accountSummary.actorRole, controller.signal)
    return () => {
      controller.abort()
    }
  }, [autoFetch, accountSummary.scopeKey, accountSummary.actorRole, fetchCollection])

  const inspectRequestDetail = useCallback(async (requestId: string) => {
    setSelectedRequestId(requestId)
    setDetailLoading(true)
    try {
      const res = await fetch(PRIVACY_DSAR_API_ENDPOINTS.requestDetail(requestId), {
        method: 'GET',
        headers: { accept: 'application/json' },
      })
      const payload: unknown = await res.json().catch(() => ({}))
      const resolved = resolveDsarDetailFromHttp(res.status, payload)
      setDetailSnapshot(resolved)
      if (resolved.status === 'ready') {
        setCollection((prev) => {
          const updatedItems = prev.items.map((item) =>
            item.requestId === resolved.record.requestId ? { ...resolved.record, displayRef: item.displayRef } : item,
          )
          return {
            ...prev,
            legalHoldActive: prev.legalHoldActive || updatedItems.some((item) => item.status === 'legal_hold'),
            items: updatedItems,
          }
        })
      }
    } catch {
      setDetailSnapshot({ status: 'load_error', record: null })
    } finally {
      setDetailLoading(false)
    }
  }, [])

  const applyCreatedRequest = useCallback(
    (payload: unknown, fallbackKind: DsarRequestKind) => {
      const candidate =
        payload && typeof payload === 'object' && !Array.isArray(payload) && 'request' in payload ? (payload as Record<string, unknown>).request : payload
      const parsed =
        normalizeDsarRecord(candidate, 0) ??
        normalizeDsarRecord(
          {
            id: `local-${fallbackKind}-${String(Date.now())}`,
            kind: fallbackKind,
            status: 'pending',
            createdAt: new Date(effectiveNowMs).toISOString(),
            recoveryWindowDays: ERASURE_RECOVERY_WINDOW_DAYS,
          },
          0,
        )

      if (parsed) {
        setCollection((prev) => {
          const rest = prev.items.filter((item) => item.requestId !== parsed.requestId)
          const nextItems = [parsed, ...rest]
          return {
            ...prev,
            legalHoldActive: prev.legalHoldActive || nextItems.some((item) => item.status === 'legal_hold'),
            items: nextItems,
          }
        })
        setSelectedRequestId(parsed.requestId)
        setDetailSnapshot({ status: 'ready', record: parsed })
      }

      const bannerMsg =
        fallbackKind === 'lookup'
          ? copy.feedback.submittedLookup
          : fallbackKind === 'portability'
            ? copy.feedback.submittedPortability
            : fallbackKind === 'rectification'
              ? copy.feedback.submittedRectification
              : copy.feedback.submittedErasure
      setFeedbackBanner(bannerMsg)
      announce(bannerMsg)
    },
    [announce, copy.feedback, effectiveNowMs],
  )

  const handleSelectKind = (kind: DsarRequestKind) => {
    setSelectedKind(kind)
    setComposerError(null)
    setRectErrorField(null)
  }

  const handleDismissFlow = () => {
    setSelectedKind(null)
    setComposerError(null)
    setRectErrorField(null)
  }

  const handleLookupSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (composerBusy) return
    setComposerBusy(true)
    setComposerError(null)
    try {
      const cleanNote = redactRawUuids(lookupNote.trim(), 'DSR')
      const res = await fetch(PRIVACY_DSAR_API_ENDPOINTS.requests, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          kind: 'lookup',
          note: cleanNote,
        }),
      })
      const payload: unknown = await res.json().catch(() => ({}))
      if (res.status === 404 || res.status === 501) {
        setCollection((prev) => ({ ...prev, status: 'unconnected', items: [] }))
        setSelectedKind(null)
        return
      }
      if (res.status === 403) {
        setCollection((prev) => ({ ...prev, status: 'forbidden', items: [] }))
        setSelectedKind(null)
        return
      }
      if (!res.ok) {
        setComposerError(copy.composers.errors.submitFailed)
        announce(copy.composers.errors.submitFailed)
        return
      }
      setLookupNote('')
      setSelectedKind(null)
      applyCreatedRequest(payload, 'lookup')
    } catch {
      setComposerError(copy.composers.errors.submitFailed)
      announce(copy.composers.errors.submitFailed)
    } finally {
      setComposerBusy(false)
    }
  }

  const handleRectificationSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (composerBusy) return

    const validation = validateRectificationInput({ targetField, proposedCorrection })
    if (!validation.ok) {
      setRectErrorField(validation.field)
      const msg =
        validation.field === 'targetField'
          ? copy.composers.rectification.errors.targetFieldRequired
          : copy.composers.rectification.errors.proposedCorrectionRequired
      announce(msg)
      return
    }

    setComposerBusy(true)
    setComposerError(null)
    setRectErrorField(null)
    try {
      const res = await fetch(PRIVACY_DSAR_API_ENDPOINTS.requests, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          kind: 'rectification',
          targetField: validation.targetField,
          proposedCorrection: validation.proposedCorrection,
        }),
      })
      const payload: unknown = await res.json().catch(() => ({}))
      if (res.status === 404 || res.status === 501) {
        setCollection((prev) => ({ ...prev, status: 'unconnected', items: [] }))
        setSelectedKind(null)
        return
      }
      if (res.status === 403) {
        setCollection((prev) => ({ ...prev, status: 'forbidden', items: [] }))
        setSelectedKind(null)
        return
      }
      if (!res.ok) {
        setComposerError(copy.composers.errors.submitFailed)
        announce(copy.composers.errors.submitFailed)
        return
      }
      setTargetField('')
      setProposedCorrection('')
      setSelectedKind(null)
      applyCreatedRequest(payload, 'rectification')
    } catch {
      setComposerError(copy.composers.errors.submitFailed)
      announce(copy.composers.errors.submitFailed)
    } finally {
      setComposerBusy(false)
    }
  }

  const openPortabilityStepUp = () => {
    setStepUpCode('')
    setStepUpError(null)
    setDialogStage('step_up_portability')
  }

  const openErasureConfirm = () => {
    if (!canInitiateErasure(collection.actorRole) || erasureForbidden || collection.legalHoldActive) return
    setErasureAcknowledged(false)
    setDialogStage('erasure_confirm')
  }

  const proceedToErasureStepUp = () => {
    setStepUpCode('')
    setStepUpError(null)
    setDialogStage('step_up_erasure')
  }

  const closeAllDialogs = useCallback(() => {
    setDialogStage('none')
    setStepUpCode('')
    setStepUpError(null)
  }, [])

  const activeStepUpIntent: DsarStepUpIntent | null =
    dialogStage === 'step_up_portability' ? 'portability' : dialogStage === 'step_up_erasure' ? 'erasure' : null

  const handleStepUpCodeChange = (nextVal: string) => {
    setStepUpCode(nextVal)
    if (stepUpError && !stepUpLocked) {
      setStepUpError(null)
    }
  }

  const handleStepUpSubmit = async () => {
    if (!activeStepUpIntent || stepUpBusy || stepUpLocked) return

    const validation = validateSixDigitStepUpCode(stepUpCode)
    if (!validation.ok) {
      const msg = validation.reason === 'REQUIRED' ? copy.stepUpDialog.errors.required : copy.stepUpDialog.errors.invalidFormat
      setStepUpError(msg)
      announce(msg)
      return
    }

    const intent = activeStepUpIntent
    const bodyPayload =
      intent === 'portability'
        ? {
            kind: 'portability' as const,
            exportFormat,
            note: redactRawUuids(portabilityNote.trim(), 'DSR'),
            stepUpCode: validation.code,
          }
        : {
            kind: 'erasure' as const,
            reason: redactRawUuids(erasureReason.trim(), 'DSR'),
            recoveryWindowDays: ERASURE_RECOVERY_WINDOW_DAYS,
            stepUpCode: validation.code,
          }

    setStepUpBusy(true)
    try {
      const res = await fetch(PRIVACY_DSAR_API_ENDPOINTS.requests, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(bodyPayload),
      })
      const payload: unknown = await res.json().catch(() => ({}))

      if (res.status === 404 || res.status === 501) {
        closeAllDialogs()
        setSelectedKind(null)
        setCollection((prev) => ({ ...prev, status: 'unconnected', items: [] }))
        return
      }

      if (res.status === 403) {
        closeAllDialogs()
        if (intent === 'erasure') {
          setErasureForbidden(true)
          setCollection((prev) => ({
            ...prev,
            actorRole: prev.actorRole === 'owner' ? 'admin' : prev.actorRole,
          }))
        } else {
          setSelectedKind(null)
          setCollection((prev) => ({ ...prev, status: 'forbidden', items: [] }))
        }
        return
      }

      if (res.status === 400 || res.status === 401 || res.status === 422 || res.status === 429) {
        const nextAttempts = stepUpFailedAttempts + 1
        setStepUpFailedAttempts(nextAttempts)
        const lockState = evaluateStepUpLockout(nextAttempts, res.status)
        if (lockState.locked) {
          setStepUpLocked(true)
          setStepUpError(copy.stepUpDialog.errors.locked)
          announce(copy.stepUpDialog.errors.locked)
        } else {
          const msg = copy.stepUpDialog.errors.verifyFailed.replace('{remaining}', String(lockState.remainingAttempts))
          setStepUpError(msg)
          announce(msg)
        }
        return
      }

      if (!res.ok) {
        const msg =
          (payload as { code?: unknown } | null)?.code === 'two_factor_required'
            ? copy.stepUpDialog.errors.twoFactorRequired
            : copy.stepUpDialog.errors.serverError
        setStepUpError(msg)
        announce(msg)
        return
      }

      setStepUpFailedAttempts(0)
      setStepUpLocked(false)
      closeAllDialogs()
      if (intent === 'portability') {
        setPortabilityNote('')
      } else {
        setErasureReason('')
        setErasureAcknowledged(false)
      }
      setSelectedKind(null)
      applyCreatedRequest(payload, intent)
    } catch {
      setStepUpError(copy.stepUpDialog.errors.serverError)
      announce(copy.stepUpDialog.errors.serverError)
    } finally {
      setStepUpBusy(false)
    }
  }

  const effectiveCollectionStatus = isLoadingList ? 'loading' : collection.status
  const canSubmitNewRequests = !isLoadingList && collection.status === 'ready'
  const isOwnerAllowedErasure = canInitiateErasure(collection.actorRole) && !erasureForbidden
  const rectErrorMessage =
    rectErrorField === 'targetField'
      ? copy.composers.rectification.errors.targetFieldRequired
      : rectErrorField === 'proposedCorrection'
        ? copy.composers.rectification.errors.proposedCorrectionRequired
        : null

  const stepUpCopy = activeStepUpIntent === 'erasure' ? copy.stepUpDialog.erasure : copy.stepUpDialog.portability

  const renderRecordRowActions = (item: DsarRequestRecord) => {
    const isCurrent = selectedRequestId === item.requestId && detailSnapshot?.status === 'ready'
    return (
      <Button
        type="button"
        variant={isCurrent ? 'secondary' : 'outline'}
        size="sm"
        data-action="inspect-request"
        data-request-ref={item.displayRef}
        onClick={() => void inspectRequestDetail(item.requestId)}
        className="ui-press-outline min-h-11"
      >
        {isCurrent ? copy.collection.selectedButton : copy.collection.inspectButton}
      </Button>
    )
  }

  return (
    <div data-testid="privacy-dsar-workbench" data-viewport-mode={viewportMode} className="min-w-0 space-y-6">
      <output aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </output>

      {/* 工作区、账号脱敏短标识与当前角色栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface px-4 py-3 shadow-[var(--shadow-card)]">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5">
          <span className="type-caption text-ink-muted">
            {copy.accountBar.workspaceLabel}: <strong className="font-mono text-ink">{safeWorkspaceRef}</strong>
          </span>
          <span className="type-caption text-ink-muted">
            {copy.accountBar.accountLabel}: <strong className="font-mono text-ink">{safeAccountRef}</strong>
          </span>
        </div>
        <span className="inline-flex items-center rounded-full bg-surface-muted px-2.5 py-1 type-caption font-medium text-ink">
          {copy.accountBar.roleLabel}: {copy.accountBar.roles[collection.actorRole]}
        </span>
      </div>

      {/* 操作成功回执横幅 */}
      {feedbackBanner ? (
        <div
          role="status"
          data-testid="dsar-feedback-banner"
          className="flex items-start gap-3 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft px-4 py-3 text-ok"
        >
          <span aria-hidden="true" className="mt-0.5 shrink-0">
            <Icon name="check" size={16} />
          </span>
          <p className="min-w-0 flex-1 type-body font-medium [overflow-wrap:anywhere]">{redactRawUuids(feedbackBanner, 'DSR')}</p>
        </div>
      ) : null}

      {/* 四类数据主体请求菜单与发起工作区（仅在权限允许且服务已就绪时开放） */}
      {canSubmitNewRequests ? (
        <section
          data-testid="dsar-request-menu"
          className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] sm:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.menu.heading}</h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.menu.subheading}</p>
            </div>
            {selectedKind !== null ? (
              <Button type="button" variant="outline" data-action="dismiss-request-flow" onClick={handleDismissFlow} className="ui-press-outline min-h-11">
                {copy.menu.dismissButton}
              </Button>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {DSAR_REQUEST_KINDS.map((kind) => {
              const cardCopy = copy.menu.cards[kind]
              const isSelected = selectedKind === kind
              const needsStepUp = requiresStepUpVerification(kind)
              const isErasure = kind === 'erasure'
              return (
                <button
                  key={kind}
                  type="button"
                  data-request-kind={kind}
                  aria-pressed={isSelected}
                  onClick={() => handleSelectKind(kind)}
                  className={cn(
                    'ui-interactive flex min-h-11 min-w-0 flex-col items-start gap-2 rounded-[var(--radius-card)] border p-4 text-left',
                    isSelected ? 'border-brand bg-brand-soft' : 'border-line bg-canvas hover:bg-surface-hover',
                  )}
                >
                  <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2">
                    <span className="type-body-strong text-ink [overflow-wrap:anywhere]">{cardCopy.title}</span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {isErasure ? (
                        <span className="rounded-full bg-warn-soft px-2 py-0.5 type-caption font-medium text-warn">{copy.menu.ownerOnlyTag}</span>
                      ) : null}
                      {needsStepUp ? (
                        <span className="rounded-full bg-surface px-2 py-0.5 type-caption font-medium text-ink-muted">{copy.menu.stepUpTag}</span>
                      ) : null}
                    </div>
                  </div>
                  <span className="type-caption text-ink-muted [overflow-wrap:anywhere]">{cardCopy.description}</span>
                </button>
              )
            })}
          </div>

          {composerError ? (
            <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 type-body text-danger">
              {composerError}
            </div>
          ) : null}

          {/* 1) 数据查阅（lookup）发起面板 */}
          {selectedKind === 'lookup' ? (
            <form
              method="POST"
              action={PRIVACY_DSAR_API_ENDPOINTS.requests}
              noValidate
              data-testid="dsar-composer-lookup"
              onSubmit={handleLookupSubmit}
              className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-canvas p-4 sm:p-5"
            >
              <div className="space-y-1">
                <h3 className="type-h3 font-semibold text-ink">{copy.composers.lookup.title}</h3>
                <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.composers.lookup.description}</p>
              </div>
              <div className="space-y-1.5">
                <label htmlFor={lookupNoteId} className="block type-body-strong text-ink">
                  {copy.composers.lookup.noteLabel}
                </label>
                <input
                  id={lookupNoteId}
                  name="lookupNote"
                  type="text"
                  maxLength={300}
                  disabled={composerBusy}
                  placeholder={copy.composers.lookup.notePlaceholder}
                  value={lookupNote}
                  onChange={(e) => setLookupNote(e.target.value)}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2 type-body text-ink placeholder:text-ink-subtle"
                />
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button type="button" variant="outline" onClick={handleDismissFlow} className="ui-press-outline min-h-11">
                  {copy.composers.cancelButton}
                </Button>
                <Button
                  type="submit"
                  variant="default"
                  disabled={composerBusy}
                  aria-busy={composerBusy ? 'true' : undefined}
                  data-action="submit-dsar-lookup"
                  className="ui-press-primary min-h-11"
                >
                  {composerBusy ? copy.composers.submittingButton : copy.composers.lookup.submitButton}
                </Button>
              </div>
            </form>
          ) : null}

          {/* 2) 可携带导出（portability）发起面板 -> 点击触发原生 <dialog> 二次验证 */}
          {selectedKind === 'portability' ? (
            <div data-testid="dsar-composer-portability" className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-canvas p-4 sm:p-5">
              <div className="space-y-1">
                <h3 className="type-h3 font-semibold text-ink">{copy.composers.portability.title}</h3>
                <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.composers.portability.description}</p>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor={exportFormatId} className="block type-body-strong text-ink">
                    {copy.composers.portability.formatLabel}
                  </label>
                  <select
                    id={exportFormatId}
                    name="exportFormat"
                    value={exportFormat}
                    onChange={(e) => setExportFormat(e.target.value === 'csv' ? 'csv' : e.target.value === 'zip' ? 'zip' : 'json')}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2 type-body text-ink"
                  >
                    <option value="json">{copy.composers.portability.formats.json}</option>
                    <option value="csv">{copy.composers.portability.formats.csv}</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor={portabilityNoteId} className="block type-body-strong text-ink">
                    {copy.composers.portability.noteLabel}
                  </label>
                  <input
                    id={portabilityNoteId}
                    name="portabilityNote"
                    type="text"
                    maxLength={300}
                    placeholder={copy.composers.portability.notePlaceholder}
                    value={portabilityNote}
                    onChange={(e) => setPortabilityNote(e.target.value)}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2 type-body text-ink placeholder:text-ink-subtle"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button type="button" variant="outline" onClick={handleDismissFlow} className="ui-press-outline min-h-11">
                  {copy.composers.cancelButton}
                </Button>
                <Button
                  type="button"
                  variant="default"
                  data-action="start-portability-stepup"
                  onClick={openPortabilityStepUp}
                  className="ui-press-primary min-h-11"
                >
                  {copy.composers.portability.submitButton}
                </Button>
              </div>
            </div>
          ) : null}

          {/* 3) 资料更正（rectification）发起面板 */}
          {selectedKind === 'rectification' ? (
            <form
              method="POST"
              action={PRIVACY_DSAR_API_ENDPOINTS.requests}
              noValidate
              data-testid="dsar-composer-rectification"
              onSubmit={handleRectificationSubmit}
              className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-canvas p-4 sm:p-5"
            >
              <div className="space-y-1">
                <h3 className="type-h3 font-semibold text-ink">{copy.composers.rectification.title}</h3>
                <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.composers.rectification.description}</p>
              </div>
              <div className="space-y-1.5">
                <label htmlFor={rectTargetId} className="block type-body-strong text-ink">
                  {copy.composers.rectification.targetFieldLabel}
                </label>
                <input
                  id={rectTargetId}
                  name="targetField"
                  type="text"
                  required
                  maxLength={160}
                  disabled={composerBusy}
                  placeholder={copy.composers.rectification.targetFieldPlaceholder}
                  value={targetField}
                  aria-invalid={rectErrorField === 'targetField' ? 'true' : 'false'}
                  aria-describedby={rectErrorField === 'targetField' ? rectErrorId : undefined}
                  onChange={(e) => {
                    setTargetField(e.target.value)
                    if (rectErrorField === 'targetField') setRectErrorField(null)
                  }}
                  className={cn(
                    'min-h-11 w-full rounded-[var(--radius-control)] border bg-surface px-3.5 py-2 type-body text-ink placeholder:text-ink-subtle',
                    rectErrorField === 'targetField' ? 'border-danger' : 'border-line-strong',
                  )}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor={rectProposedId} className="block type-body-strong text-ink">
                  {copy.composers.rectification.proposedCorrectionLabel}
                </label>
                <textarea
                  id={rectProposedId}
                  name="proposedCorrection"
                  rows={3}
                  required
                  maxLength={1200}
                  disabled={composerBusy}
                  placeholder={copy.composers.rectification.proposedCorrectionPlaceholder}
                  value={proposedCorrection}
                  aria-invalid={rectErrorField === 'proposedCorrection' ? 'true' : 'false'}
                  aria-describedby={rectErrorField === 'proposedCorrection' ? rectErrorId : undefined}
                  onChange={(e) => {
                    setProposedCorrection(e.target.value)
                    if (rectErrorField === 'proposedCorrection') setRectErrorField(null)
                  }}
                  className={cn(
                    'min-h-11 w-full rounded-[var(--radius-control)] border bg-surface px-3.5 py-2 type-body text-ink placeholder:text-ink-subtle',
                    rectErrorField === 'proposedCorrection' ? 'border-danger' : 'border-line-strong',
                  )}
                />
              </div>

              {rectErrorMessage ? (
                <p id={rectErrorId} role="alert" className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                  {rectErrorMessage}
                </p>
              ) : null}

              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button type="button" variant="outline" onClick={handleDismissFlow} className="ui-press-outline min-h-11">
                  {copy.composers.cancelButton}
                </Button>
                <Button
                  type="submit"
                  variant="default"
                  disabled={composerBusy}
                  aria-busy={composerBusy ? 'true' : undefined}
                  data-action="submit-dsar-rectification"
                  className="ui-press-primary min-h-11"
                >
                  {composerBusy ? copy.composers.submittingButton : copy.composers.rectification.submitButton}
                </Button>
              </div>
            </form>
          ) : null}

          {/* 4) 账户与工作区删除（erasure）发起面板：严格校验 owner 权限与法律保留阻断 */}
          {selectedKind === 'erasure' ? (
            !isOwnerAllowedErasure ? (
              <div
                data-testid="erasure-forbidden-panel"
                data-dsar-state="forbidden"
                className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 sm:p-5"
              >
                <div className="flex items-start gap-3">
                  <span aria-hidden="true" className="mt-0.5 shrink-0 text-warn">
                    <Icon name="alertTriangle" size={18} />
                  </span>
                  <div className="min-w-0 flex-1 space-y-1">
                    <h3 className="type-h3 font-semibold text-ink [overflow-wrap:anywhere]">{copy.composers.erasure.forbiddenTitle}</h3>
                    <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.composers.erasure.forbiddenDescription}</p>
                  </div>
                </div>
              </div>
            ) : collection.legalHoldActive ? (
              <div
                data-testid="erasure-legal-hold-blocked"
                className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 sm:p-5"
              >
                <div className="flex items-start gap-3">
                  <span aria-hidden="true" className="mt-0.5 shrink-0 text-warn">
                    <Icon name="alertTriangle" size={18} />
                  </span>
                  <div className="min-w-0 flex-1 space-y-1">
                    <h3 className="type-h3 font-semibold text-ink [overflow-wrap:anywhere]">{copy.composers.erasure.legalHoldBlockedTitle}</h3>
                    <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.composers.erasure.legalHoldBlockedDescription}</p>
                  </div>
                </div>
                <div>
                  <Button asChild variant="outline" className="ui-press-outline min-h-11">
                    <Link href={LEGAL_HOLD_ROUTE} data-testid="erasure-legal-hold-link" className="min-h-11">
                      <span>{copy.composers.erasure.legalHoldLinkLabel}</span>
                      <Icon name="arrowRight" size={15} />
                    </Link>
                  </Button>
                </div>
              </div>
            ) : (
              <div data-testid="dsar-composer-erasure" className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-canvas p-4 sm:p-5">
                <div className="space-y-1">
                  <h3 className="type-h3 font-semibold text-ink">{copy.composers.erasure.title}</h3>
                  <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.composers.erasure.description}</p>
                </div>

                <div
                  data-testid="erasure-recovery-callout"
                  className="flex items-start gap-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5"
                >
                  <span aria-hidden="true" className="mt-0.5 shrink-0 text-warn">
                    <Icon name="clock" size={18} />
                  </span>
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.composers.erasure.recoveryCalloutTitle}</p>
                    <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.composers.erasure.recoveryCalloutBody}</p>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor={erasureReasonId} className="block type-body-strong text-ink">
                    {copy.composers.erasure.reasonLabel}
                  </label>
                  <input
                    id={erasureReasonId}
                    name="erasureReason"
                    type="text"
                    maxLength={300}
                    placeholder={copy.composers.erasure.reasonPlaceholder}
                    value={erasureReason}
                    onChange={(e) => setErasureReason(e.target.value)}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2 type-body text-ink placeholder:text-ink-subtle"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button type="button" variant="outline" onClick={handleDismissFlow} className="ui-press-outline min-h-11">
                    {copy.composers.cancelButton}
                  </Button>
                  <Button type="button" variant="danger" data-action="open-erasure-confirm" onClick={openErasureConfirm} className="min-h-11">
                    {copy.composers.erasure.openConfirmButton}
                  </Button>
                </div>
              </div>
            )
          ) : null}
        </section>
      ) : null}

      <BuyerRequestsSection
        locale={locale === 'en' ? 'en' : 'zh-CN'}
        requests={buyerRequests}
        paging={buyerPaging}
        onPage={(page) => {
          buyerPageRef.current = page
          void fetchCollection(accountSummary.scopeKey, accountSummary.actorRole)
        }}
        nowMs={effectiveNowMs}
        onFiled={() => void fetchCollection(accountSummary.scopeKey, accountSummary.actorRole)}
      />

      {/* 数据主体请求办理记录列表区 */}
      <section
        data-testid="dsar-requests-section"
        data-collection-status={effectiveCollectionStatus}
        aria-busy={isLoadingList ? 'true' : undefined}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] sm:p-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.collection.heading}</h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.collection.subheading}</p>
          </div>
          {!isLoadingList && collection.status === 'ready' ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => void fetchCollection(accountSummary.scopeKey, accountSummary.actorRole)}
              className="ui-press-outline min-h-11"
            >
              {copy.collection.refreshButton}
            </Button>
          ) : null}
        </div>

        {isLoadingList ? (
          <div className="space-y-3">
            <p role="status" className="sr-only">
              {copy.collection.loadingTitle}
            </p>
            <SkeletonLine className="h-6 w-52 max-w-full motion-reduce:animate-none" />
            <SkeletonLine className="h-12 w-full motion-reduce:animate-none" />
            <SkeletonLine className="h-12 w-full motion-reduce:animate-none" />
          </div>
        ) : collection.status === 'load_error' ? (
          <div role="alert" className="space-y-4">
            <div className="flex items-start gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4">
              <span aria-hidden="true" className="mt-0.5 shrink-0 text-danger">
                <Icon name="alertTriangle" size={18} />
              </span>
              <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                <p className="type-body-strong text-ink">{copy.collection.loadError.title}</p>
                <p className="type-body text-ink-muted">{copy.collection.loadError.description}</p>
              </div>
            </div>
            <div>
              <Button
                type="button"
                variant="default"
                data-action="retry-requests-list"
                onClick={() => void fetchCollection(accountSummary.scopeKey, accountSummary.actorRole)}
                className="ui-press-primary min-h-11"
              >
                {copy.collection.loadError.retryButton}
              </Button>
            </div>
          </div>
        ) : collection.status === 'unconnected' ? (
          <div data-testid="dsar-unconnected-notice" className="space-y-4">
            <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-4">
              <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.collection.unconnected.title}</p>
              <p className="mt-1 type-body text-ink-muted [overflow-wrap:anywhere]">{copy.collection.unconnected.description}</p>
            </div>
            <div>
              <Button
                type="button"
                variant="outline"
                data-action="retry-requests-list"
                onClick={() => void fetchCollection(accountSummary.scopeKey, accountSummary.actorRole)}
                className="ui-press-outline min-h-11"
              >
                {copy.collection.unconnected.recheckButton}
              </Button>
            </div>
          </div>
        ) : collection.status === 'forbidden' ? (
          <div data-testid="dsar-forbidden-notice" className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4">
            <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.collection.forbidden.title}</p>
            <p className="mt-1 type-body text-ink-muted [overflow-wrap:anywhere]">{copy.collection.forbidden.description}</p>
          </div>
        ) : collection.items.length === 0 ? (
          <div data-testid="dsar-empty-list" className="rounded-[var(--radius-control)] border border-line bg-canvas p-5">
            <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.collection.empty.title}</p>
            <p className="mt-1 type-body text-ink-muted [overflow-wrap:anywhere]">{copy.collection.empty.description}</p>
          </div>
        ) : (
          <div className="min-w-0">
            {/* 1440 桌面语义化数据表 */}
            {viewportMode !== 'mobile' ? (
              <div className={cn('min-w-0 overflow-x-auto', viewportMode === 'auto' ? 'hidden md:block' : 'block')}>
                <table data-testid="dsar-desktop-table" className="w-full min-w-0 border-collapse text-left">
                  <thead>
                    <tr className="border-b border-line type-caption font-semibold text-ink-muted">
                      <th scope="col" className="py-2.5 pr-3">
                        {copy.collection.columns.ref}
                      </th>
                      <th scope="col" className="px-3 py-2.5">
                        {copy.collection.columns.kind}
                      </th>
                      <th scope="col" className="px-3 py-2.5">
                        {copy.collection.columns.status}
                      </th>
                      <th scope="col" className="px-3 py-2.5">
                        {copy.collection.columns.createdAt}
                      </th>
                      <th scope="col" className="py-2.5 pl-3 text-right">
                        {copy.collection.columns.action}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {collection.items.map((item) => (
                      <tr key={item.displayRef} className="type-body text-ink">
                        <td className="py-3 pr-3 font-mono text-xs font-semibold text-ink">{item.displayRef}</td>
                        <td className="px-3 py-3 [overflow-wrap:anywhere]">{copy.kinds[item.kind]}</td>
                        <td className="px-3 py-3">
                          <span className={cn('inline-flex rounded-full px-2.5 py-0.5 type-caption font-medium', statusBadgeTone(item.status))}>
                            {isClosedWithoutDownload(item) ? copy.detail.closedLabel : copy.statuses[item.status]}
                          </span>
                        </td>
                        <td className="px-3 py-3 font-mono text-xs text-ink-muted">
                          <ReaderTime value={formatDsarTimestamp(item.createdAtIso, locale) ?? copy.detail.unknownTime} />
                        </td>
                        <td className="py-3 pl-3 text-right">{renderRecordRowActions(item)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {/* 390 移动视口零横向溢出堆叠卡片 */}
            {viewportMode !== 'desktop' ? (
              <ul data-testid="dsar-mobile-cards" className={cn('min-w-0 space-y-3', viewportMode === 'auto' ? 'md:hidden' : 'block')}>
                {collection.items.map((item) => (
                  <li key={item.displayRef} className="min-w-0 space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-ink">{item.displayRef}</span>
                      <span className={cn('inline-flex rounded-full px-2.5 py-0.5 type-caption font-medium', statusBadgeTone(item.status))}>
                        {isClosedWithoutDownload(item) ? copy.detail.closedLabel : copy.statuses[item.status]}
                      </span>
                    </div>
                    <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.kinds[item.kind]}</p>
                    <p className="font-mono type-caption text-ink-muted">
                      <ReaderTime value={formatDsarTimestamp(item.createdAtIso, locale) ?? copy.detail.unknownTime} />
                    </p>
                    <div className="pt-1">{renderRecordRowActions(item)}</div>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        )}
      </section>

      {/* 单条请求生命周期五态详情面板（pending / ready / partial / legal_hold / denied） */}
      {!isLoadingList && collection.status === 'ready' && (detailLoading || detailSnapshot !== null) ? (
        <section className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] sm:p-6">
          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.detail.heading}</h2>

          {detailLoading ? (
            <div className="mt-4 space-y-3" aria-busy="true">
              <p role="status" className="sr-only">
                {copy.detail.loadingTitle}
              </p>
              <SkeletonLine className="h-6 w-48 max-w-full motion-reduce:animate-none" />
              <SkeletonLine className="h-16 w-full motion-reduce:animate-none" />
            </div>
          ) : detailSnapshot?.status === 'load_error' ? (
            <div data-testid="dsar-detail-error" role="alert" className="mt-4 space-y-4">
              <div className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4">
                <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.detail.error.title}</p>
                <p className="mt-1 type-body text-ink-muted [overflow-wrap:anywhere]">{copy.detail.error.description}</p>
              </div>
              {selectedRequestId ? (
                <Button
                  type="button"
                  variant="default"
                  data-action="retry-request-detail"
                  onClick={() => void inspectRequestDetail(selectedRequestId)}
                  className="ui-press-primary min-h-11"
                >
                  {copy.detail.error.retryButton}
                </Button>
              ) : null}
            </div>
          ) : detailSnapshot?.status === 'unconnected' ? (
            <div data-testid="dsar-detail-unconnected" className="mt-4 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4">
              <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.detail.unconnected.title}</p>
              <p className="mt-1 type-body text-ink-muted [overflow-wrap:anywhere]">{copy.detail.unconnected.description}</p>
            </div>
          ) : detailSnapshot?.status === 'forbidden' ? (
            <div data-testid="dsar-detail-forbidden" className="mt-4 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4">
              <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.detail.forbidden.title}</p>
              <p className="mt-1 type-body text-ink-muted [overflow-wrap:anywhere]">{copy.detail.forbidden.description}</p>
            </div>
          ) : detailSnapshot?.status === 'ready' ? (
            <div data-testid="dsar-detail-panel" data-lifecycle-status={detailSnapshot.record.status} className="mt-4 min-w-0 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-semibold text-ink">{detailSnapshot.record.displayRef}</span>
                  <span className="rounded-full bg-surface-muted px-2.5 py-0.5 type-caption font-medium text-ink">
                    {copy.kinds[detailSnapshot.record.kind]}
                  </span>
                </div>
                <span className={cn('inline-flex rounded-full px-3 py-1 type-caption font-medium', statusBadgeTone(detailSnapshot.record.status))}>
                  {isClosedWithoutDownload(detailSnapshot.record) ? copy.detail.closedLabel : copy.statuses[detailSnapshot.record.status]}
                </span>
              </div>

              <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5">
                  <dt className="type-caption text-ink-muted">{copy.detail.createdAtLabel}</dt>
                  <dd className="mt-0.5 font-mono text-xs text-ink">
                    <ReaderTime value={formatDsarTimestamp(detailSnapshot.record.createdAtIso, locale) ?? copy.detail.unknownTime} />
                  </dd>
                </div>
                {detailSnapshot.record.summaryNote ? (
                  <div className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5">
                    <dt className="type-caption text-ink-muted">{copy.detail.noteLabel}</dt>
                    <dd className="mt-0.5 type-body text-ink [overflow-wrap:anywhere]">{detailSnapshot.record.summaryNote}</dd>
                  </div>
                ) : null}
                {detailSnapshot.record.supportReplies.length > 0 ? (
                  <div data-testid="dsar-support-reply" className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5 sm:col-span-2">
                    <dt className="type-caption text-ink-muted">{copy.detail.supportReplyLabel}</dt>
                    {detailSnapshot.record.supportReplies.map((reply) => (
                      <dd key={reply} className="mt-0.5 whitespace-pre-wrap type-body text-ink [overflow-wrap:anywhere]">
                        {reply}
                      </dd>
                    ))}
                  </div>
                ) : null}
              </dl>

              {detailSnapshot.record.kind === 'erasure' ? (
                <div data-testid="dsar-detail-recovery-notice" className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-4 py-3">
                  <p className="type-body-strong text-ink [overflow-wrap:anywhere]">
                    {copy.detail.recoveryWindowNotice.replace('{days}', String(detailSnapshot.record.recoveryWindowDays))}
                  </p>
                  {detailSnapshot.record.recoveryDeadlineIso ? (
                    <p className="mt-1 font-mono type-caption text-ink-muted">
                      {copy.detail.recoveryDeadlineLabel}: <ReaderTime value={formatDsarTimestamp(detailSnapshot.record.recoveryDeadlineIso, locale)} />
                    </p>
                  ) : null}
                </div>
              ) : null}

              {/* 态 1：pending（处理中 + 法定处理期限与剩余天数倒计时） */}
              {detailSnapshot.record.status === 'pending' ? (
                <div className="space-y-3 rounded-[var(--radius-control)] border border-brand/25 bg-brand-soft p-4">
                  <div className="space-y-1">
                    <h3 className="type-h3 font-semibold text-ink [overflow-wrap:anywhere]">{copy.detail.pending.title}</h3>
                    <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.detail.pending.description}</p>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
                      <span className="block type-caption text-ink-muted">{copy.detail.pending.statutoryLimitLabel}</span>
                      <strong className="type-body-strong text-ink">
                        {copy.detail.pending.statutoryDaysValue.replace('{days}', String(detailSnapshot.record.statutoryDays))}
                      </strong>
                    </div>
                    <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
                      <span className="block type-caption text-ink-muted">{copy.detail.pending.dueAtLabel}</span>
                      <strong className="font-mono text-xs text-ink">
                        <ReaderTime value={formatDsarTimestamp(detailSnapshot.record.dueAtIso, locale) ?? copy.detail.unknownTime} />
                      </strong>
                    </div>
                    <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
                      <strong data-testid="dsar-pending-countdown" className="type-body-strong text-brand">
                        {copy.detail.pending.countdownValue.replace(
                          '{days}',
                          String(computeRemainingDays(detailSnapshot.record.dueAtIso, effectiveNowMs, detailSnapshot.record.statutoryDays)),
                        )}
                      </strong>
                    </div>
                  </div>
                </div>
              ) : null}

              {/* 态 2：ready（副本已就绪 + 受限签名下载入口 + 显式展示下载链接过期时间） */}
              {detailSnapshot.record.status === 'ready' && isClosedWithoutDownload(detailSnapshot.record) ? (
                <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-4 type-body text-ink">{copy.detail.closed}</p>
              ) : null}
              {detailSnapshot.record.status === 'ready' && !isClosedWithoutDownload(detailSnapshot.record) ? (
                <div className="space-y-4 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4">
                  <div className="space-y-1">
                    <h3 className="type-h3 font-semibold text-ink [overflow-wrap:anywhere]">{copy.detail.ready.title}</h3>
                    <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.detail.ready.description}</p>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {detailSnapshot.record.exportFormat ? (
                      <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2.5">
                        <span className="block type-caption text-ink-muted">{copy.detail.ready.formatLabel}</span>
                        <strong className="font-mono text-xs uppercase text-ink">{detailSnapshot.record.exportFormat}</strong>
                      </div>
                    ) : null}
                    <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2.5">
                      <span className="block type-caption text-ink-muted">{copy.detail.ready.expiresAtLabel}</span>
                      <strong data-testid="dsar-ready-expires-at" className="font-mono text-xs text-ink">
                        <ReaderTime value={formatDsarTimestamp(detailSnapshot.record.downloadExpiresAtIso, locale) ?? copy.detail.unknownTime} />
                      </strong>
                    </div>
                  </div>

                  {detailSnapshot.record.fileReady && !isDownloadExpired(detailSnapshot.record.downloadExpiresAtIso, effectiveNowMs) ? (
                    <ExportFileDownload requestId={detailSnapshot.record.requestId} copy={copy.detail.ready.file} />
                  ) : detailSnapshot.record.downloadUrl && !isDownloadExpired(detailSnapshot.record.downloadExpiresAtIso, effectiveNowMs) ? (
                    <div>
                      <Button asChild variant="default" className="ui-press-primary min-h-11">
                        <a data-testid="dsar-ready-download-link" href={detailSnapshot.record.downloadUrl} download rel="noopener" className="min-h-11">
                          {copy.detail.ready.downloadButton}
                        </a>
                      </Button>
                    </div>
                  ) : (
                    <p className="type-caption font-medium text-warn [overflow-wrap:anywhere]">{copy.detail.ready.expiredNotice}</p>
                  )}
                </div>
              ) : null}

              {/* 态 3：partial（部分完成：已完成范围 + 未包含的数据类别与具体原因） */}
              {detailSnapshot.record.status === 'partial' ? (
                <div className="space-y-4 rounded-[var(--radius-control)] border border-info/30 bg-info-soft p-4">
                  <div className="space-y-1">
                    <h3 className="type-h3 font-semibold text-ink [overflow-wrap:anywhere]">{copy.detail.partial.title}</h3>
                    <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.detail.partial.description}</p>
                  </div>

                  <div data-testid="dsar-partial-completed" className="rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
                    <h4 className="type-body-strong text-ink">{copy.detail.partial.completedHeading}</h4>
                    {detailSnapshot.record.completedCategories.length > 0 ? (
                      <ul className="mt-2 flex flex-wrap gap-2">
                        {detailSnapshot.record.completedCategories.map((cat) => (
                          <li key={cat} className="rounded-full bg-ok-soft px-2.5 py-1 type-caption font-medium text-ok [overflow-wrap:anywhere]">
                            {cat}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-1 type-caption text-ink-muted">{copy.detail.partial.completedEmpty}</p>
                    )}
                  </div>

                  <div data-testid="dsar-partial-excluded" className="rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
                    <h4 className="type-body-strong text-ink">{copy.detail.partial.excludedHeading}</h4>
                    <ul className="mt-2 space-y-2.5">
                      {detailSnapshot.record.excludedCategories.map((entry) => (
                        <li
                          key={`${entry.category}-${entry.reason}`}
                          data-excluded-item="true"
                          className="rounded-[var(--radius-control)] border border-line bg-canvas p-3"
                        >
                          <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{entry.category}</p>
                          <p className="mt-0.5 type-caption text-ink-muted [overflow-wrap:anywhere]">
                            {copy.detail.partial.reasonPrefix}
                            {entry.reason}
                          </p>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              ) : null}

              {/* 态 4：legal_hold（因法律保留暂停办理，禁用擦除并提供精准指向 /legal-hold 的核查链接） */}
              {detailSnapshot.record.status === 'legal_hold' ? (
                <div className="space-y-4 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4">
                  <div className="space-y-1">
                    <h3 className="type-h3 font-semibold text-ink [overflow-wrap:anywhere]">{copy.detail.legalHold.title}</h3>
                    <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.detail.legalHold.description}</p>
                  </div>
                  <p className="rounded-[var(--radius-control)] border border-line bg-surface p-3 type-body text-ink [overflow-wrap:anywhere]">
                    {detailSnapshot.record.legalHoldReason ?? copy.detail.legalHold.defaultReason}
                  </p>
                  <div>
                    <Button asChild variant="outline" className="ui-press-outline min-h-11">
                      <Link href={detailSnapshot.record.legalHoldHref} data-testid="dsar-legal-hold-link" className="min-h-11">
                        <span>{copy.detail.legalHold.linkLabel}</span>
                        <Icon name="arrowRight" size={15} />
                      </Link>
                    </Button>
                  </div>
                </div>
              ) : null}

              {/* 态 5：denied（请求被拒绝及具体合规理由说明） */}
              {detailSnapshot.record.status === 'denied' ? (
                <div className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4">
                  <div className="space-y-1">
                    <h3 className="type-h3 font-semibold text-ink [overflow-wrap:anywhere]">{copy.detail.denied.title}</h3>
                    <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.detail.denied.description}</p>
                  </div>
                  <p
                    data-testid="dsar-denied-reason"
                    className="rounded-[var(--radius-control)] border border-line bg-surface p-3 type-body-strong text-ink [overflow-wrap:anywhere]"
                  >
                    {detailSnapshot.record.denialReason ?? copy.detail.denied.defaultReason}
                  </p>
                  {detailSnapshot.record.denialRegulationRef ? (
                    <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                      {copy.detail.denied.regulationLabel}: {detailSnapshot.record.denialRegulationRef}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.legalReviewNotice}</p>

      {/* 原生 <dialog> 1：删除确认与 90 天冷静恢复期必勾弹窗 */}
      <DsarErasureConfirmDialog
        open={dialogStage === 'erasure_confirm'}
        viewportMode={viewportMode}
        title={copy.erasureConfirmDialog.title}
        description={copy.erasureConfirmDialog.description}
        closeAriaLabel={copy.erasureConfirmDialog.closeAriaLabel}
        recoveryHighlight={copy.erasureConfirmDialog.recoveryHighlight}
        impactItems={copy.erasureConfirmDialog.impactItems}
        acknowledgeLabel={copy.erasureConfirmDialog.acknowledgeLabel}
        acknowledged={erasureAcknowledged}
        onAcknowledgeChange={setErasureAcknowledged}
        cancelLabel={copy.erasureConfirmDialog.cancelButton}
        proceedLabel={copy.erasureConfirmDialog.proceedButton}
        onClose={closeAllDialogs}
        onProceedToStepUp={proceedToErasureStepUp}
      />

      {/* 原生 <dialog> 2：高敏操作（可携带导出 / 工作区删除）6 位动态码二次验证弹窗 */}
      <DsarStepUpDialog
        open={activeStepUpIntent !== null}
        intent={activeStepUpIntent}
        viewportMode={viewportMode}
        title={stepUpCopy.title}
        description={stepUpCopy.description}
        closeAriaLabel={copy.stepUpDialog.closeAriaLabel}
        cancelLabel={copy.stepUpDialog.cancelButton}
        confirmLabel={stepUpCopy.confirmButton}
        processingLabel={copy.stepUpDialog.processingButton}
        codeLabel={copy.stepUpDialog.codeLabel}
        codeHint={copy.stepUpDialog.codeHint}
        codePlaceholder={copy.stepUpDialog.codePlaceholder}
        codeValue={stepUpCode}
        onCodeChange={handleStepUpCodeChange}
        errorMessage={stepUpError}
        busy={stepUpBusy}
        locked={stepUpLocked}
        formAction={PRIVACY_DSAR_API_ENDPOINTS.requests}
        onClose={closeAllDialogs}
        onSubmitCode={() => void handleStepUpSubmit()}
      />
    </div>
  )
}
