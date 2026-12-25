'use client'

import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { type OpsPostResult, postOpsJson } from '@/components/ops-post'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import { NoticeAuthorityDialog } from './notice-authority-dialog'
import {
  type AuthorityDataScopeKey,
  applyInfringementTakedown,
  buildNoticeSnapshotUrlWithFilters,
  canRoleMutateNoticeAuthority,
  classifyHttpFailureStatus,
  createDefaultNoticeAuthoritySnapshot,
  executeAuthorityDisclosure,
  exportMerchantAuditCsv,
  FINAL_REVIEW_DECISIONS,
  type FinalReviewDecision,
  filterNoticeAuthoritySnapshot,
  formatKualaLumpurDateTime,
  isNoticeAuthoritySnapshotEmpty,
  NOTICE_AUTHORITY_MUTATION_ENDPOINT,
  type NoticeAuthorityCategoryFilter,
  type NoticeAuthorityErrorCode,
  type NoticeAuthorityFilterParams,
  type NoticeAuthoritySnapshot,
  type OpsNoticeViewModeState,
  PERMITTED_AUTHORITY_DATA_SCOPES,
  type PermittedAuthorityDataScope,
  parseNoticeAuthoritySnapshotPayload,
  projectMerchantVisibleAuditEntries,
  queryPlatformComplianceAuditView,
  recordInfringementFinalDecision,
  scrubRawUuids,
  submitCounterNotice,
  verifyAuthorityLetterSourceAndScope,
} from './notice-authority-model'

export interface NoticeAuthorityWorkbenchProps {
  readonly locale: string
  readonly currentStaffId: string
  readonly currentStaffRole: string
  readonly viewState?: OpsNoticeViewModeState | null
  readonly initialSnapshot?: NoticeAuthoritySnapshot
  readonly initialFilters?: Partial<NoticeAuthorityFilterParams>
  readonly autoFetchOnMount?: boolean
  readonly syncMutationsToApi?: boolean
  /** 页面用：数据全部来自服务端，五类写操作都走接口。 */
  readonly liveData?: boolean
  readonly nowProvider?: () => number
  readonly onSnapshotUpdate?: (next: NoticeAuthoritySnapshot) => void
}

const CJK_DETECT_RE = /[\u4e00-\u9fff]/

function formatDisplayText(raw: string, locale: string, enFallback: string): string {
  const safe = scrubRawUuids(raw)
  if (locale === 'en' && CJK_DETECT_RE.test(safe)) {
    const asciiTokens = safe.match(/[A-Z0-9][A-Z0-9._/-]{2,}/gi)
    return asciiTokens && asciiTokens.length > 0 ? `${enFallback} (${asciiTokens.join(', ')})` : enFallback
  }
  return safe
}

export function NoticeAuthorityWorkbench({
  locale,
  currentStaffId,
  currentStaffRole,
  viewState = null,
  initialSnapshot,
  initialFilters,
  autoFetchOnMount = false,
  syncMutationsToApi = false,
  liveData = false,
  nowProvider,
  onSnapshotUpdate,
}: NoticeAuthorityWorkbenchProps) {
  const copy = locale === 'en' ? enCopy : zhCopy
  const filterCategoryId = useId()
  const filterKeywordId = useId()
  const offlineLegalGateId = useId()
  const takedownErrorId = useId()
  const counterErrorId = useId()
  const decisionErrorId = useId()
  const verifyErrorId = useId()
  const disclosureErrorId = useId()
  const serverBacked = autoFetchOnMount || liveData
  const [firstLoadPending, setFirstLoadPending] = useState(liveData && !initialSnapshot && !viewState)
  const writingRef = useRef(false)
  const [writing, setWriting] = useState(false)
  // 同一份内容重试时沿用同一个幂等键。
  const disclosureKeyRef = useRef<{ signature: string; key: string } | null>(null)
  const [reviewReasons, setReviewReasons] = useState<Readonly<Record<string, string>>>({})
  const [reviewError, setReviewError] = useState<{ readonly reviewId: string; readonly code: NoticeAuthorityErrorCode } | null>(null)

  const [activeFilters, setActiveFilters] = useState<NoticeAuthorityFilterParams>(() => ({
    category: initialFilters?.category ?? 'ALL',
    keyword: initialFilters?.keyword?.trim() ?? '',
  }))
  const [draftCategory, setDraftCategory] = useState<NoticeAuthorityCategoryFilter>(() => initialFilters?.category ?? 'ALL')
  const [draftKeyword, setDraftKeyword] = useState(() => initialFilters?.keyword?.trim() ?? '')

  const [runtimeState, setRuntimeState] = useState<'ready' | OpsNoticeViewModeState>(() => {
    if (viewState) return viewState
    if (autoFetchOnMount && !initialSnapshot) return 'loading'
    if (initialSnapshot && isNoticeAuthoritySnapshotEmpty(initialSnapshot)) return 'empty'
    return 'ready'
  })

  const [snapshot, setSnapshot] = useState<NoticeAuthoritySnapshot>(
    () =>
      initialSnapshot ??
      (serverBacked
        ? // 读取服务端数据的页面在拿到结果前不放任何示例公司。
          { canWrite: false, legalTemplatesConfigured: false, notices: [], authorityLetters: [], auditEntries: [], generatedAtIso: new Date(0).toISOString() }
        : createDefaultNoticeAuthoritySnapshot({
            currentRole: currentStaffRole,
            nowMs: nowProvider?.(),
          })),
  )

  const [liveAnnouncement, setLiveAnnouncement] = useState('')
  const initialMountFetchedRef = useRef(false)
  const initialFiltersRef = useRef(activeFilters)

  // 步骤 2：下线处置表单状态
  const pendingNotices = snapshot.notices.filter((n) => n.stage === 'pending_evidence')
  const [takedownNoticeId, setTakedownNoticeId] = useState(() => pendingNotices[0]?.noticeId ?? '')
  const [takedownSummary, setTakedownSummary] = useState('')
  const [takedownReason, setTakedownReason] = useState('')
  const [takedownError, setTakedownError] = useState<NoticeAuthorityErrorCode | null>(null)
  const takedownSummaryRef = useRef<HTMLInputElement>(null)
  const takedownReasonRef = useRef<HTMLTextAreaElement>(null)

  // 步骤 3：反通知关联原单表单状态
  const [originalNoticeId, setOriginalNoticeId] = useState('')
  const [expectedTenantCode, setExpectedTenantCode] = useState('')
  const [respondentStatementSummary, setRespondentStatementSummary] = useState('')
  const [counterError, setCounterError] = useState<NoticeAuthorityErrorCode | null>(null)
  const originalNoticeIdRef = useRef<HTMLInputElement>(null)
  const statementSummaryRef = useRef<HTMLTextAreaElement>(null)

  // 步骤 4：最终复核决定表单状态
  const counterNotices = snapshot.notices.filter((n) => n.stage === 'counter_notice_received')
  const [decisionNoticeId, setDecisionNoticeId] = useState(() => counterNotices[0]?.noticeId ?? '')
  const [decisionOutcome, setDecisionOutcome] = useState<FinalReviewDecision>('uphold_takedown')
  const [decisionSummary, setDecisionSummary] = useState('')
  const [decisionError, setDecisionError] = useState<NoticeAuthorityErrorCode | null>(null)
  const decisionSummaryRef = useRef<HTMLTextAreaElement>(null)

  // 官方来函核验表单状态
  const pendingLetters = snapshot.authorityLetters.filter((l) => l.status === 'pending_verification')
  const [verifyLetterId, setVerifyLetterId] = useState(() => pendingLetters[0]?.letterId ?? '')
  const [sourceAuthentic, setSourceAuthentic] = useState(true)
  const [jurisdictionValid, setJurisdictionValid] = useState(true)
  const [verifyApprovedScopes, setVerifyApprovedScopes] = useState<readonly PermittedAuthorityDataScope[]>(['ACCOUNT_BASIC'])
  const [verificationNote, setVerificationNote] = useState('')
  const [verifyError, setVerifyError] = useState<NoticeAuthorityErrorCode | null>(null)
  const verificationNoteRef = useRef<HTMLTextAreaElement>(null)

  // 官方来函高危受限披露 <dialog> 状态
  const [disclosureLetterId, setDisclosureLetterId] = useState<string | null>(null)
  const [caseRegistrationNo, setCaseRegistrationNo] = useState('')
  const [disclosedScopes, setDisclosedScopes] = useState<readonly PermittedAuthorityDataScope[]>(['ACCOUNT_BASIC'])
  const [confidentialOrder, setConfidentialOrder] = useState(true)
  const [reviewerStaffId, setReviewerStaffId] = useState('')
  const [handlingSummary, setHandlingSummary] = useState('')
  const [disclosureReason, setDisclosureReason] = useState('')
  const [disclosureError, setDisclosureError] = useState<NoticeAuthorityErrorCode | null>(null)
  const [isDisclosureSubmitting, setIsDisclosureSubmitting] = useState(false)
  const disclosureInFlightRef = useRef(false)
  const caseRegNoRef = useRef<HTMLInputElement>(null)
  const reviewerStaffIdRef = useRef<HTMLInputElement>(null)
  const handlingSummaryRef = useRef<HTMLTextAreaElement>(null)
  const disclosureReasonRef = useRef<HTMLTextAreaElement>(null)

  const getNowMs = useCallback(() => (nowProvider ? nowProvider() : Date.now()), [nowProvider])

  const commitSnapshot = useCallback(
    (next: NoticeAuthoritySnapshot) => {
      setSnapshot(next)
      onSnapshotUpdate?.(next)
      setLiveAnnouncement(copy.liveAnnouncer.mutationSaved)
    },
    [copy.liveAnnouncer.mutationSaved, onSnapshotUpdate],
  )

  const loadSnapshotFromApi = useCallback(
    async (filtersToFetch: NoticeAuthorityFilterParams, background = false) => {
      if (!background) setRuntimeState('loading')
      try {
        const resp = await fetch(buildNoticeSnapshotUrlWithFilters(filtersToFetch), {
          method: 'GET',
          headers: { Accept: 'application/json' },
        })
        if (!resp.ok) {
          setRuntimeState(classifyHttpFailureStatus(resp.status))
          return
        }
        const json = (await resp.json()) as unknown
        const parsed = parseNoticeAuthoritySnapshotPayload(json, {
          currentRole: currentStaffRole,
        })
        if (!parsed.ok) {
          setRuntimeState('error')
          return
        }
        setSnapshot(parsed.snapshot)
        onSnapshotUpdate?.(parsed.snapshot)
        const hasActiveFilter = filtersToFetch.category !== 'ALL' || filtersToFetch.keyword.trim() !== ''
        setRuntimeState(!hasActiveFilter && isNoticeAuthoritySnapshotEmpty(parsed.snapshot) ? 'empty' : 'ready')
      } catch {
        setRuntimeState('error')
      } finally {
        setFirstLoadPending(false)
      }
    },
    [currentStaffRole, onSnapshotUpdate],
  )

  useEffect(() => {
    if (!serverBacked || viewState || initialSnapshot) return
    if (initialMountFetchedRef.current) return
    initialMountFetchedRef.current = true
    void loadSnapshotFromApi(initialFiltersRef.current, liveData)
  }, [serverBacked, liveData, initialSnapshot, loadSnapshotFromApi, viewState])

  useEffect(() => {
    if (!pendingNotices.some((n) => n.noticeId === takedownNoticeId)) {
      setTakedownNoticeId(pendingNotices[0]?.noticeId ?? '')
    }
  }, [pendingNotices, takedownNoticeId])

  useEffect(() => {
    if (!counterNotices.some((n) => n.noticeId === decisionNoticeId)) {
      setDecisionNoticeId(counterNotices[0]?.noticeId ?? '')
    }
  }, [counterNotices, decisionNoticeId])

  useEffect(() => {
    if (!pendingLetters.some((l) => l.letterId === verifyLetterId)) {
      setVerifyLetterId(pendingLetters[0]?.letterId ?? '')
    }
  }, [pendingLetters, verifyLetterId])

  const effectiveState = viewState ?? runtimeState
  const canWrite = canRoleMutateNoticeAuthority(currentStaffRole) && snapshot.canWrite

  function handleFilterSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const next: NoticeAuthorityFilterParams = {
      category: draftCategory,
      keyword: draftKeyword.trim(),
    }
    setActiveFilters(next)
    setLiveAnnouncement(copy.liveAnnouncer.filterApplied)
    if (serverBacked) {
      void loadSnapshotFromApi(next)
    }
  }

  function handleFilterReset() {
    const reset: NoticeAuthorityFilterParams = { category: 'ALL', keyword: '' }
    setDraftCategory('ALL')
    setDraftKeyword('')
    setActiveFilters(reset)
    setLiveAnnouncement(copy.liveAnnouncer.filterApplied)
    if (serverBacked) {
      void loadSnapshotFromApi(reset)
    }
  }

  function writeErrorCode(result: OpsPostResult): NoticeAuthorityErrorCode {
    if (result.detailCode === 'SELF_REVIEW_FORBIDDEN') return 'dual_review_self_forbidden'
    if (result.status === 401 || result.status === 403) return 'forbidden_role'
    if (result.status === 409) return 'conflict'
    if (result.status === 400) return 'invalid_input'
    return 'write_failed'
  }

  /** 服务端模式的写入：只有接口成功才清表单，并重新读取服务端数据。 */
  async function sendMutation(body: Readonly<Record<string, unknown>>, onError: (code: NoticeAuthorityErrorCode) => void, onDone: () => void) {
    if (writingRef.current) return
    writingRef.current = true
    setWriting(true)
    const result = await postOpsJson(NOTICE_AUTHORITY_MUTATION_ENDPOINT, body)
    if (result.ok) {
      onDone()
      await loadSnapshotFromApi(activeFilters, true)
      setLiveAnnouncement(copy.liveAnnouncer.mutationSaved)
    } else {
      onError(writeErrorCode(result))
      if (result.status === 409) await loadSnapshotFromApi(activeFilters, true)
    }
    writingRef.current = false
    setWriting(false)
  }

  const rawNoticeId = (noticeId: string) => snapshot.notices.find((n) => n.noticeId === noticeId)?.rawNoticeId

  function handleTakedownSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const res = applyInfringementTakedown(snapshot, {
      noticeId: takedownNoticeId,
      takedownSummary,
      reason: takedownReason,
      actorStaffId: currentStaffId,
      actorRole: currentStaffRole,
      nowMs: getNowMs(),
    })
    if (!res.ok) {
      setTakedownError(res.errorCode)
      if (res.errorCode === 'summary_required') takedownSummaryRef.current?.focus()
      else takedownReasonRef.current?.focus()
      return
    }
    setTakedownError(null)
    const clear = () => {
      setTakedownSummary('')
      setTakedownReason('')
    }
    if (serverBacked) {
      void sendMutation(
        { actionType: 'INFRINGEMENT_TAKEDOWN', noticeId: rawNoticeId(takedownNoticeId), takedownSummary, reason: takedownReason },
        setTakedownError,
        clear,
      )
      return
    }
    clear()
    commitSnapshot(res.snapshot)
  }

  function handleCounterNoticeSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const res = submitCounterNotice(snapshot, {
      originalNoticeId,
      expectedTenantCode,
      respondentStatementSummary,
      actorStaffId: currentStaffId,
      actorRole: currentStaffRole,
      nowMs: getNowMs(),
    })
    if (!res.ok) {
      setCounterError(res.errorCode)
      if (res.errorCode === 'original_notice_required' || res.errorCode === 'original_notice_not_found' || res.errorCode === 'invalid_notice_stage') {
        originalNoticeIdRef.current?.focus()
      } else {
        statementSummaryRef.current?.focus()
      }
      return
    }
    setCounterError(null)
    const clear = () => {
      setOriginalNoticeId('')
      setExpectedTenantCode('')
      setRespondentStatementSummary('')
    }
    if (serverBacked) {
      const linked = res.snapshot.notices.find((notice, index) => notice !== snapshot.notices[index])
      void sendMutation({ actionType: 'COUNTER_NOTICE_LINKED', originalNoticeId: linked?.rawNoticeId, respondentStatementSummary }, setCounterError, clear)
      return
    }
    clear()
    commitSnapshot(res.snapshot)
  }

  function handleDecisionSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const res = recordInfringementFinalDecision(snapshot, {
      noticeId: decisionNoticeId,
      outcome: decisionOutcome,
      decisionSummary,
      actorStaffId: currentStaffId,
      actorRole: currentStaffRole,
      nowMs: getNowMs(),
    })
    if (!res.ok) {
      setDecisionError(res.errorCode)
      decisionSummaryRef.current?.focus()
      return
    }
    setDecisionError(null)
    if (serverBacked) {
      void sendMutation(
        { actionType: 'INFRINGEMENT_DECISION_RECORDED', noticeId: rawNoticeId(decisionNoticeId), outcome: decisionOutcome, decisionSummary },
        setDecisionError,
        () => setDecisionSummary(''),
      )
      return
    }
    setDecisionSummary('')
    commitSnapshot(res.snapshot)
  }

  function toggleVerifyApprovedScope(scope: PermittedAuthorityDataScope, checked: boolean) {
    setVerifyApprovedScopes((prev) => {
      if (checked) return prev.includes(scope) ? prev : [...prev, scope]
      return prev.filter((item) => item !== scope)
    })
  }

  function handleAuthorityVerifySubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const res = verifyAuthorityLetterSourceAndScope(snapshot, {
      letterId: verifyLetterId,
      sourceAuthentic,
      jurisdictionValid,
      approvedMinimalScopes: verifyApprovedScopes,
      verificationNote,
      actorStaffId: currentStaffId,
      actorRole: currentStaffRole,
      nowMs: getNowMs(),
    })
    if (!res.ok) {
      setVerifyError(res.errorCode)
      verificationNoteRef.current?.focus()
      return
    }
    setVerifyError(null)
    if (serverBacked) {
      void sendMutation(
        {
          actionType: 'AUTHORITY_VERIFICATION',
          letterId: snapshot.authorityLetters.find((l) => l.letterId === verifyLetterId)?.rawLetterId,
          sourceAuthentic,
          jurisdictionValid,
          approvedMinimalScopes: verifyApprovedScopes,
          verificationNote,
        },
        setVerifyError,
        () => setVerificationNote(''),
      )
      return
    }
    setVerificationNote('')
    commitSnapshot(res.snapshot)
  }

  function openDisclosureModal(letterId: string) {
    const letter = snapshot.authorityLetters.find((item) => item.letterId === letterId)
    if (letter?.status !== 'verified_scope_approved') return
    setDisclosureLetterId(letter.letterId)
    setCaseRegistrationNo('')
    setDisclosedScopes([...letter.approvedDataScopes])
    setConfidentialOrder(true)
    setReviewerStaffId('')
    setHandlingSummary('')
    setDisclosureReason('')
    setDisclosureError(null)
  }

  function toggleDisclosedScope(scope: PermittedAuthorityDataScope, checked: boolean) {
    setDisclosedScopes((prev) => {
      if (checked) return prev.includes(scope) ? prev : [...prev, scope]
      return prev.filter((item) => item !== scope)
    })
  }

  async function handleAuthorityDisclosureSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!disclosureLetterId || disclosureInFlightRef.current) return

    const res = executeAuthorityDisclosure(snapshot, {
      letterId: disclosureLetterId,
      caseRegistrationNo,
      disclosedScopes: disclosedScopes as readonly AuthorityDataScopeKey[],
      handlingSummary,
      reason: disclosureReason,
      confidential: confidentialOrder,
      actorStaffId: currentStaffId,
      actorRole: currentStaffRole,
      // 服务端模式下第二人稍后在待复核区批准，这里只做表单校验。
      reviewerStaffId: serverBacked ? 'second-reviewer' : reviewerStaffId,
      nowMs: getNowMs(),
    })

    if (!res.ok) {
      setDisclosureError(res.errorCode)
      if (res.errorCode === 'case_registration_required') caseRegNoRef.current?.focus()
      else if (res.errorCode === 'dual_review_required' || res.errorCode === 'dual_review_self_forbidden') reviewerStaffIdRef.current?.focus()
      else if (res.errorCode === 'summary_required') handlingSummaryRef.current?.focus()
      else disclosureReasonRef.current?.focus()
      return
    }

    setDisclosureError(null)

    if (serverBacked) {
      const content = {
        actionType: 'AUTHORITY_DISCLOSURE',
        letterId: snapshot.authorityLetters.find((l) => l.letterId === disclosureLetterId)?.rawLetterId,
        caseRegistrationNo: caseRegistrationNo.trim(),
        permittedScopes: disclosedScopes,
        handlingSummary,
        reason: disclosureReason,
        confidential: confidentialOrder,
      }
      const signature = JSON.stringify(content)
      if (disclosureKeyRef.current?.signature !== signature) disclosureKeyRef.current = { signature, key: crypto.randomUUID() }
      await sendMutation({ ...content, idempotencyKey: disclosureKeyRef.current.key }, setDisclosureError, () => {
        disclosureKeyRef.current = null
        setDisclosureLetterId(null)
      })
      return
    }

    if (syncMutationsToApi) {
      disclosureInFlightRef.current = true
      setIsDisclosureSubmitting(true)
      try {
        const resp = await fetch(NOTICE_AUTHORITY_MUTATION_ENDPOINT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            actionType: 'AUTHORITY_DISCLOSURE',
            riskLevel: 'HIGH',
            letterId: disclosureLetterId,
            caseRegistrationNo: res.auditEntry.caseRef,
            permittedScopes: res.auditEntry.permittedScopes,
            confidential: res.auditEntry.confidential,
            reviewerRef: res.auditEntry.reviewerRef,
          }),
        })
        if (resp.status === 401 || resp.status === 403) {
          setDisclosureError('forbidden_role')
          return
        }
        if (!resp.ok) {
          setRuntimeState(classifyHttpFailureStatus(resp.status))
          return
        }
        commitSnapshot(res.snapshot)
        setDisclosureLetterId(null)
      } finally {
        disclosureInFlightRef.current = false
        setIsDisclosureSubmitting(false)
      }
      return
    }

    commitSnapshot(res.snapshot)
    setDisclosureLetterId(null)
  }

  if (effectiveState === 'loading') {
    return (
      <section
        data-notice-authority-state="loading"
        aria-busy="true"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="flex items-center gap-3 text-xs text-ink-muted">
          <progress aria-label={copy.states.loadingTitle} className="h-2 w-28 accent-brand" />
          <span>{copy.states.loadingTitle}</span>
        </div>
        <div className="space-y-3">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} aria-hidden="true" className="flex items-center justify-between gap-4 rounded-[var(--radius-control)] border border-line p-4">
              <div className="h-4 w-1/3 rounded bg-surface-muted motion-safe:animate-pulse" />
              <div className="h-4 w-1/4 rounded bg-surface-muted motion-safe:animate-pulse" />
              <div className="h-4 w-20 rounded bg-surface-muted motion-safe:animate-pulse" />
            </div>
          ))}
        </div>
      </section>
    )
  }

  if (effectiveState === 'not_connected') {
    return (
      <section
        data-notice-authority-state="not_connected"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <h2 className="type-h2 text-ink">{copy.states.notConnectedTitle}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.notConnectedBody}</p>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-notice-action="retry"
            onClick={() => {
              void loadSnapshotFromApi(activeFilters)
            }}
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.states.retryAction}
          </button>
          <a
            href="/"
            className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] px-3 py-2 text-sm font-medium text-brand hover:text-brand-strong"
          >
            {copy.states.backToOverview}
          </a>
        </div>
      </section>
    )
  }

  if (effectiveState === 'error') {
    return (
      <section
        data-notice-authority-state="error"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div role="alert" className="space-y-1 rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-danger">
          <h2 className="type-h3 font-semibold">{copy.states.errorTitle}</h2>
          <p className="text-xs [overflow-wrap:anywhere]">{copy.states.errorBody}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-notice-action="retry"
            onClick={() => {
              void loadSnapshotFromApi(activeFilters)
            }}
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.states.retryAction}
          </button>
          <a
            href="/"
            className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] px-3 py-2 text-sm font-medium text-brand hover:text-brand-strong"
          >
            {copy.states.backToOverview}
          </a>
        </div>
      </section>
    )
  }

  if (effectiveState === 'forbidden') {
    return (
      <section
        data-notice-authority-state="forbidden"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div role="alert" className="space-y-1 rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-danger">
          <h2 className="type-h3 font-semibold">{copy.states.forbiddenTitle}</h2>
          <p className="text-xs [overflow-wrap:anywhere]">{copy.states.forbiddenBody}</p>
        </div>
        <a
          href="/"
          className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] px-3 py-2 text-sm font-medium text-brand hover:text-brand-strong"
        >
          {copy.states.backToOverview}
        </a>
      </section>
    )
  }

  if (effectiveState === 'empty') {
    return (
      <section
        data-notice-authority-state="empty"
        className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <h2 className="type-h2 text-ink">{copy.states.emptyTitle}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.emptyBody}</p>
        <a
          href="/"
          className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] px-3 py-2 text-sm font-medium text-brand hover:text-brand-strong"
        >
          {copy.states.backToOverview}
        </a>
      </section>
    )
  }

  const filtered = filterNoticeAuthoritySnapshot(snapshot, activeFilters)
  const platformAuditEntries = queryPlatformComplianceAuditView(snapshot.auditEntries)
  const merchantAuditEntries = projectMerchantVisibleAuditEntries(snapshot.auditEntries)
  const merchantAuditCsv = exportMerchantAuditCsv(snapshot.auditEntries)
  const activeDisclosureLetter = disclosureLetterId ? (snapshot.authorityLetters.find((l) => l.letterId === disclosureLetterId) ?? null) : null

  return (
    <div data-notice-authority-state="ready" className="min-w-0 space-y-6">
      <output aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </output>

      <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.page.subtitle}</p>

      {/* 只读角色权限门禁横幅 */}
      {firstLoadPending ? (
        <div aria-busy="true" className="flex items-center gap-3 text-xs text-ink-muted">
          <progress aria-label={copy.states.loadingTitle} className="h-2 w-28 accent-brand" />
          <span>{copy.states.loadingTitle}</span>
        </div>
      ) : null}

      {!canRoleMutateNoticeAuthority(currentStaffRole) || (!canWrite && !firstLoadPending) ? (
        <section data-notice-readonly-banner="true" className="min-w-0 rounded-[var(--radius-card)] border border-line-strong bg-warn-soft px-5 py-4 text-warn">
          <h2 className="type-h3 font-semibold">{copy.states.readonlyBannerTitle}</h2>
          <p className="mt-1 text-xs [overflow-wrap:anywhere]">{copy.states.readonlyBannerBody}</p>
        </section>
      ) : null}

      {/* 对外法务回复离线诚实降级声明与禁用按钮门禁 */}
      <section
        data-legal-template-gate={snapshot.legalTemplatesConfigured ? 'configured' : 'offline-degraded'}
        className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="min-w-0 space-y-1.5">
            <span className="inline-flex items-center rounded-[var(--radius-pill)] bg-info-soft px-2.5 py-0.5 text-xs font-medium text-info">
              {copy.legalTemplateGate.badge}
            </span>
            <h2 className="type-h3 font-semibold text-ink">
              {snapshot.legalTemplatesConfigured ? copy.legalTemplateGate.configuredTitle : copy.legalTemplateGate.offlineTitle}
            </h2>
            <p id={offlineLegalGateId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
              {snapshot.legalTemplatesConfigured ? copy.legalTemplateGate.configuredBody : copy.legalTemplateGate.offlineBody}
            </p>
          </div>
          <div className="shrink-0">
            <button
              type="button"
              data-notice-action="send-external-reply"
              disabled={!snapshot.legalTemplatesConfigured || !canWrite}
              aria-describedby={offlineLegalGateId}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {copy.legalTemplateGate.sendReplyButton}
            </button>
          </div>
        </div>
      </section>

      {/* 筛选栏 */}
      <section className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <form data-notice-filter-form="true" noValidate onSubmit={handleFilterSubmit} className="grid gap-4 md:grid-cols-[14rem_1fr_auto]">
          <div className="min-w-0 space-y-1">
            <label htmlFor={filterCategoryId} className="block text-xs font-medium text-ink">
              {copy.filters.categoryLabel}
            </label>
            <select
              id={filterCategoryId}
              name="category"
              value={draftCategory}
              onChange={(e) => setDraftCategory(e.target.value as NoticeAuthorityCategoryFilter)}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
            >
              <option value="ALL">{copy.filters.categoryAll}</option>
              <option value="INFRINGEMENT">{copy.filters.categoryInfringement}</option>
              <option value="AUTHORITY">{copy.filters.categoryAuthority}</option>
            </select>
          </div>

          <div className="min-w-0 space-y-1">
            <label htmlFor={filterKeywordId} className="block text-xs font-medium text-ink">
              {copy.filters.keywordLabel}
            </label>
            <input
              id={filterKeywordId}
              type="search"
              name="keyword"
              value={draftKeyword}
              onChange={(e) => setDraftKeyword(e.target.value)}
              placeholder={copy.filters.keywordPlaceholder}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <button
              type="submit"
              data-notice-action="apply-filter"
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {copy.filters.applyButton}
            </button>
            <button
              type="button"
              data-notice-action="reset-filter"
              onClick={handleFilterReset}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.filters.resetButton}
            </button>
          </div>
        </form>
      </section>

      {/* 模块一：知识产权侵权通知四步闭环与反通知强制关联原单 */}
      <section
        data-notice-panel="infringement"
        className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1">
          <h2 className="type-h2 text-ink">{copy.infringement.sectionTitle}</h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.infringement.sectionSubtitle}</p>
          <p data-notice-takedown-scope="true" className="text-xs font-medium text-warn [overflow-wrap:anywhere]">
            {copy.infringement.takedownScopeNote}
          </p>
        </div>

        {/* 1440 桌面端语义表格 */}
        <section
          aria-label={copy.infringement.tableCaption}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: mwg responsive-table requires keyboard-scrollable region wrapper
          tabIndex={0}
          className="hidden min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line md:block"
        >
          <table data-notice-table="infringement" className="w-full border-collapse text-left text-sm">
            <caption className="sr-only">{copy.infringement.tableCaption}</caption>
            <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
              <tr>
                <th scope="col" className="px-4 py-3">
                  {copy.infringement.cols.noticeId}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.infringement.cols.tenant}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.infringement.cols.claimType}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.infringement.cols.stage}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.infringement.cols.counterLink}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.infringement.cols.updatedAt}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {filtered.notices.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-xs text-ink-muted">
                    {copy.infringement.emptyHint}
                  </td>
                </tr>
              ) : (
                filtered.notices.map((notice) => (
                  <tr key={notice.noticeId} className="align-top">
                    <td className="px-4 py-3">
                      <div className="font-medium text-ink">{notice.noticeId}</div>
                      <div className="text-xs text-ink-muted">{notice.caseCode}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-ink">{formatDisplayText(notice.tenantName, locale, notice.tenantCode)}</div>
                      <div className="text-xs text-ink-muted">{notice.tenantCode}</div>
                    </td>
                    <td className="max-w-xs px-4 py-3">
                      <div className="text-xs font-medium text-ink">{copy.claimTypes[notice.claimType]}</div>
                      <div className="mt-0.5 text-xs text-ink-muted [overflow-wrap:anywhere]">{notice.targetSummary}</div>
                      <div className="mt-0.5 text-xs text-ink-subtle [overflow-wrap:anywhere]">
                        {formatDisplayText(notice.evidenceSummary, locale, copy.infringement.localizedSummaryFallback)}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        data-notice-stage={notice.stage}
                        className="inline-flex items-center rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-1 text-xs font-medium text-brand"
                      >
                        {copy.stages[notice.stage]}
                      </span>
                      {notice.finalDecision ? <div className="mt-1 text-xs font-medium text-ok">{copy.decisions[notice.finalDecision.outcome]}</div> : null}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {notice.counterNotice ? (
                        <div className="space-y-0.5">
                          <div className="font-medium text-ink">{notice.counterNotice.counterNoticeId}</div>
                          <div className="text-ink-muted">
                            {copy.infringement.linkedPrefix}: {notice.counterNotice.originalNoticeId}
                          </div>
                        </div>
                      ) : (
                        <span className="text-ink-subtle">{copy.infringement.noCounterNotice}</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-ink-muted">{formatKualaLumpurDateTime(notice.updatedAtIso)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </section>

        {/* 390 移动端堆叠卡片（零横向溢出） */}
        <div data-notice-mobile-list="infringement" className="min-w-0 space-y-3 md:hidden">
          {filtered.notices.map((notice) => (
            <article key={notice.noticeId} className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-semibold text-ink">{notice.noticeId}</span>
                <span className="rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{copy.stages[notice.stage]}</span>
              </div>
              <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                {notice.caseCode} · {notice.tenantCode} · {formatDisplayText(notice.tenantName, locale, notice.tenantCode)}
              </p>
              <p className="text-xs text-ink [overflow-wrap:anywhere]">{notice.targetSummary}</p>
              <p className="text-xs text-ink-subtle">{formatKualaLumpurDateTime(notice.updatedAtIso)}</p>
            </article>
          ))}
        </div>

        {/* 侵权通知三段写操作工作区（只读角色下完全隐藏） */}
        {canWrite ? (
          <div className="grid min-w-0 gap-5 lg:grid-cols-3">
            {/* 步骤 2：下线处置 */}
            <form
              data-notice-form="takedown"
              noValidate
              onSubmit={handleTakedownSubmit}
              className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4"
            >
              <h3 className="type-h3 font-semibold text-ink">{copy.infringement.takedownFormTitle}</h3>
              <p data-notice-record-only="true" className="text-xs font-medium text-warn">
                {copy.infringement.recordOnlyHint}
              </p>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-ink">
                  {copy.infringement.takedownTargetLabel}
                  <select
                    name="takedownNoticeId"
                    value={takedownNoticeId}
                    onChange={(e) => setTakedownNoticeId(e.target.value)}
                    className="mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                  >
                    {pendingNotices.map((item) => (
                      <option key={item.noticeId} value={item.noticeId}>
                        {item.noticeId} ({item.tenantCode})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-ink">
                  {copy.infringement.takedownSummaryLabel}
                  <input
                    ref={takedownSummaryRef}
                    type="text"
                    name="takedownSummary"
                    maxLength={500}
                    value={takedownSummary}
                    aria-invalid={takedownError === 'summary_required' ? 'true' : 'false'}
                    aria-describedby={takedownError ? takedownErrorId : undefined}
                    onChange={(e) => setTakedownSummary(e.target.value)}
                    placeholder={copy.infringement.takedownSummaryPlaceholder}
                    className="mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                  />
                </label>
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-ink">
                  {copy.infringement.takedownReasonLabel}
                  <textarea
                    ref={takedownReasonRef}
                    name="takedownReason"
                    maxLength={500}
                    rows={2}
                    value={takedownReason}
                    aria-invalid={takedownError === 'reason_too_short' ? 'true' : 'false'}
                    aria-describedby={takedownError ? takedownErrorId : undefined}
                    onChange={(e) => setTakedownReason(e.target.value)}
                    placeholder={copy.infringement.takedownReasonPlaceholder}
                    className="mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                  />
                </label>
              </div>
              {takedownError ? (
                <p id={takedownErrorId} role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
                  {copy.errors[takedownError]}
                </p>
              ) : null}
              <button
                type="submit"
                data-notice-action="submit-takedown"
                disabled={pendingNotices.length === 0}
                className="ui-interactive ui-press-primary inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:cursor-not-allowed disabled:opacity-50"
              >
                {copy.infringement.takedownSubmitButton}
              </button>
            </form>

            {/* 步骤 3：反通知强制关联原单 */}
            <form
              data-notice-form="counter-notice"
              noValidate
              onSubmit={handleCounterNoticeSubmit}
              className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4"
            >
              <h3 className="type-h3 font-semibold text-ink">{copy.infringement.counterFormTitle}</h3>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-ink">
                  {copy.infringement.originalNoticeIdLabel}
                  <input
                    ref={originalNoticeIdRef}
                    type="text"
                    name="originalNoticeId"
                    value={originalNoticeId}
                    aria-invalid={
                      counterError === 'original_notice_required' || counterError === 'original_notice_not_found' || counterError === 'invalid_notice_stage'
                        ? 'true'
                        : 'false'
                    }
                    aria-describedby={counterError ? counterErrorId : undefined}
                    onChange={(e) => setOriginalNoticeId(e.target.value)}
                    placeholder={copy.infringement.originalNoticeIdPlaceholder}
                    className="mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                  />
                </label>
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-ink">
                  {copy.infringement.expectedTenantCodeLabel}
                  <input
                    type="text"
                    name="expectedTenantCode"
                    value={expectedTenantCode}
                    onChange={(e) => setExpectedTenantCode(e.target.value)}
                    placeholder={copy.infringement.expectedTenantCodePlaceholder}
                    className="mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                  />
                </label>
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-ink">
                  {copy.infringement.statementSummaryLabel}
                  <textarea
                    ref={statementSummaryRef}
                    name="respondentStatementSummary"
                    maxLength={500}
                    rows={2}
                    value={respondentStatementSummary}
                    aria-invalid={counterError === 'summary_required' ? 'true' : 'false'}
                    aria-describedby={counterError ? counterErrorId : undefined}
                    onChange={(e) => setRespondentStatementSummary(e.target.value)}
                    placeholder={copy.infringement.statementSummaryPlaceholder}
                    className="mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                  />
                </label>
              </div>
              {counterError ? (
                <p
                  id={counterErrorId}
                  role="alert"
                  data-counter-notice-error={counterError}
                  className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger [overflow-wrap:anywhere]"
                >
                  {copy.errors[counterError]}
                </p>
              ) : null}
              <button
                type="submit"
                data-notice-action="submit-counter-notice"
                className="ui-interactive ui-press-primary inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {copy.infringement.counterSubmitButton}
              </button>
            </form>

            {/* 步骤 4：登记最终复核决定 */}
            <form
              data-notice-form="final-decision"
              noValidate
              onSubmit={handleDecisionSubmit}
              className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4"
            >
              <h3 className="type-h3 font-semibold text-ink">{copy.infringement.decisionFormTitle}</h3>
              <p className="text-xs font-medium text-warn">{copy.infringement.recordOnlyHint}</p>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-ink">
                  {copy.infringement.decisionTargetLabel}
                  <select
                    name="decisionNoticeId"
                    value={decisionNoticeId}
                    onChange={(e) => setDecisionNoticeId(e.target.value)}
                    className="mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                  >
                    {counterNotices.map((item) => (
                      <option key={item.noticeId} value={item.noticeId}>
                        {item.noticeId} ({item.caseCode})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-ink">
                  {copy.infringement.decisionOutcomeLabel}
                  <select
                    name="decisionOutcome"
                    value={decisionOutcome}
                    onChange={(e) => setDecisionOutcome(e.target.value as FinalReviewDecision)}
                    className="mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                  >
                    {FINAL_REVIEW_DECISIONS.map((outcome) => (
                      <option key={outcome} value={outcome}>
                        {copy.decisions[outcome]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-ink">
                  {copy.infringement.decisionSummaryLabel}
                  <textarea
                    ref={decisionSummaryRef}
                    name="decisionSummary"
                    maxLength={500}
                    rows={2}
                    value={decisionSummary}
                    aria-invalid={decisionError === 'summary_required' ? 'true' : 'false'}
                    aria-describedby={decisionError ? decisionErrorId : undefined}
                    onChange={(e) => setDecisionSummary(e.target.value)}
                    placeholder={copy.infringement.decisionSummaryPlaceholder}
                    className="mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                  />
                </label>
              </div>
              {decisionError ? (
                <p id={decisionErrorId} role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
                  {copy.errors[decisionError]}
                </p>
              ) : null}
              <button
                type="submit"
                data-notice-action="submit-final-decision"
                disabled={counterNotices.length === 0}
                className="ui-interactive ui-press-primary inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:cursor-not-allowed disabled:opacity-50"
              >
                {copy.infringement.decisionSubmitButton}
              </button>
            </form>
          </div>
        ) : null}
      </section>

      {/* 模块二：官方与监管机构来函来源范围核验与受限披露 */}
      <section
        data-notice-panel="authority"
        className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1">
          <h2 className="type-h2 text-ink">{copy.authority.sectionTitle}</h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.authority.sectionSubtitle}</p>
        </div>

        {/* 1440 桌面端语义表格 */}
        <section
          aria-label={copy.authority.tableCaption}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: mwg responsive-table requires keyboard-scrollable region wrapper
          tabIndex={0}
          className="hidden min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line md:block"
        >
          <table data-notice-table="authority" className="w-full border-collapse text-left text-sm">
            <caption className="sr-only">{copy.authority.tableCaption}</caption>
            <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
              <tr>
                <th scope="col" className="px-4 py-3">
                  {copy.authority.cols.letterId}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.authority.cols.authority}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.authority.cols.tenant}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.authority.cols.scopes}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.authority.cols.status}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.authority.cols.actions}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {filtered.authorityLetters.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-xs text-ink-muted">
                    {copy.authority.emptyHint}
                  </td>
                </tr>
              ) : (
                filtered.authorityLetters.map((letter) => (
                  <tr key={letter.letterId} className="align-top">
                    <td className="px-4 py-3">
                      <div className="font-medium text-ink">{letter.letterId}</div>
                      <div className="text-xs text-ink-muted">{letter.externalReferenceNo}</div>
                      <div className="mt-0.5 text-xs text-ink-subtle">{formatKualaLumpurDateTime(letter.updatedAtIso)}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-ink">{formatDisplayText(letter.authorityName, locale, letter.jurisdictionCode)}</div>
                      <div className="text-xs text-ink-muted">
                        {letter.jurisdictionCode} · {letter.channelDomain}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-ink">{formatDisplayText(letter.tenantName, locale, letter.tenantCode)}</div>
                      <div className="text-xs text-ink-muted">{letter.tenantCode}</div>
                    </td>
                    <td className="max-w-xs px-4 py-3 text-xs">
                      <div className="text-ink-muted">
                        {copy.authority.requestedPrefix}:{' '}
                        {letter.requestedDataScopes.length > 0
                          ? letter.requestedDataScopes.map((sc) => copy.dataScopes[sc]).join(', ')
                          : copy.authority.requestedNotRecorded}
                      </div>
                      <div className="mt-1 font-medium text-ink">
                        {letter.approvedDataScopes.length > 0
                          ? `${copy.authority.approvedPrefix}: ${letter.approvedDataScopes.map((sc) => copy.dataScopes[sc]).join(', ')}`
                          : copy.authority.noApprovedScope}
                      </div>
                    </td>
                    <td className="max-w-xs px-4 py-3">
                      <span
                        data-authority-status={letter.status}
                        className={`inline-flex items-center rounded-[var(--radius-pill)] px-2.5 py-1 text-xs font-medium ${
                          letter.status === 'rejected_verification'
                            ? 'bg-danger-soft text-danger'
                            : letter.status === 'verified_scope_approved'
                              ? 'bg-warn-soft text-warn'
                              : letter.status === 'disclosed_recorded'
                                ? 'bg-ok-soft text-ok'
                                : 'bg-surface-muted text-ink-muted'
                        }`}
                      >
                        {copy.authorityStatuses[letter.status]}
                      </span>

                      {letter.status === 'rejected_verification' && letter.verificationOutcome ? (
                        <div
                          data-authority-rejection={letter.letterId}
                          className="mt-2 space-y-1 rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger [overflow-wrap:anywhere]"
                        >
                          <div className="font-semibold">{copy.authority.rejectedCalloutTitle}</div>
                          {letter.verificationOutcome.rejectionReasonCode ? (
                            <div>{copy.rejectionReasons[letter.verificationOutcome.rejectionReasonCode]}</div>
                          ) : null}
                          {letter.verificationOutcome.rejectionNote ? (
                            <div>{formatDisplayText(letter.verificationOutcome.rejectionNote, locale, copy.authority.rejectedCalloutTitle)}</div>
                          ) : null}
                        </div>
                      ) : null}

                      {letter.registrationSummary ? (
                        <div className="mt-2 space-y-0.5 text-xs text-ink-muted">
                          <div className="font-medium text-ink">{letter.registrationSummary.caseRegistrationNo}</div>
                          {letter.registrationSummary.confidential ? (
                            <span className="inline-block rounded bg-warn-soft px-2 py-0.5 text-xs font-medium text-warn">
                              {copy.authority.confidentialBadge}
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </td>
                    <td className="px-4 py-3">
                      {canWrite && letter.status === 'verified_scope_approved' && !letter.pendingDisclosure ? (
                        <button
                          type="button"
                          data-notice-action="open-disclosure-dialog"
                          data-letter-id={letter.letterId}
                          onClick={() => openDisclosureModal(letter.letterId)}
                          className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-danger bg-danger-soft px-3 py-2 text-xs font-semibold text-danger hover:bg-surface-hover"
                        >
                          {copy.authority.openDisclosureButton}
                        </button>
                      ) : (
                        <span className="text-xs text-ink-subtle">—</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </section>

        {/* 390 移动端官方来函卡片 */}
        <div data-notice-mobile-list="authority" className="min-w-0 space-y-3 md:hidden">
          {filtered.authorityLetters.map((letter) => (
            <article key={letter.letterId} className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-semibold text-ink">{letter.letterId}</span>
                <span className="rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                  {copy.authorityStatuses[letter.status]}
                </span>
              </div>
              <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                {letter.externalReferenceNo} · {letter.tenantCode} · {letter.jurisdictionCode}
              </p>
              <p className="text-xs text-ink-subtle">{formatKualaLumpurDateTime(letter.updatedAtIso)}</p>
              {serverBacked && canWrite && letter.status === 'verified_scope_approved' && !letter.pendingDisclosure ? (
                <button
                  type="button"
                  data-notice-action="open-disclosure-dialog"
                  data-letter-id={letter.letterId}
                  onClick={() => openDisclosureModal(letter.letterId)}
                  className="ui-interactive ui-press-outline inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-danger bg-danger-soft px-3 py-2 text-xs font-semibold text-danger"
                >
                  {copy.authority.openDisclosureButton}
                </button>
              ) : null}
            </article>
          ))}
        </div>

        {/* 待第二人复核的受限披露 */}
        {snapshot.authorityLetters.map((letter) => {
          const pending = letter.pendingDisclosure
          if (!pending) return null
          const own = pending.initiatorStaffId === currentStaffId
          return (
            <article
              key={letter.letterId}
              data-notice-pending-disclosure={letter.letterId}
              className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-warn bg-warn-soft p-4"
            >
              <h3 className="type-h3 font-semibold text-ink">
                {copy.pendingDisclosure.title} · {letter.externalReferenceNo}
              </h3>
              <p className="text-xs text-ink [overflow-wrap:anywhere]">
                {pending.caseRegistrationNo} · {pending.permittedScopes.map((scope) => copy.dataScopes[scope]).join(' / ')}
              </p>
              <p className="text-xs text-ink [overflow-wrap:anywhere]">{pending.handlingSummary}</p>
              <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{pending.reason}</p>
              {own ? (
                <p data-self-review-blocked="true" className="text-xs font-medium text-warn">
                  {copy.pendingDisclosure.selfBlocked}
                </p>
              ) : canWrite ? (
                <form
                  data-notice-form="disclosure-review"
                  noValidate
                  className="space-y-2"
                  onSubmit={(event) => {
                    event.preventDefault()
                    const reviewId = pending.rawReviewId
                    const reviewReason = reviewReasons[reviewId] ?? ''
                    if (reviewReason.trim().length < 4) {
                      setReviewError({ reviewId, code: 'reason_too_short' })
                      return
                    }
                    setReviewError(null)
                    void sendMutation(
                      { actionType: 'AUTHORITY_DISCLOSURE_REVIEW', reviewId, reviewReason },
                      (code) => setReviewError({ reviewId, code }),
                      () => setReviewReasons((prev) => ({ ...prev, [reviewId]: '' })),
                    )
                  }}
                >
                  <label className="block text-xs font-medium text-ink">
                    {copy.pendingDisclosure.reviewReasonLabel}
                    <textarea
                      name="reviewReason"
                      rows={2}
                      maxLength={500}
                      value={reviewReasons[pending.rawReviewId] ?? ''}
                      onChange={(e) => setReviewReasons((prev) => ({ ...prev, [pending.rawReviewId]: e.target.value }))}
                      className="mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                    />
                  </label>
                  {reviewError?.reviewId === pending.rawReviewId ? (
                    <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
                      {copy.errors[reviewError.code]}
                    </p>
                  ) : null}
                  <button
                    type="submit"
                    disabled={writing}
                    className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-xs font-medium text-on-brand hover:bg-brand-strong disabled:opacity-50"
                  >
                    {copy.pendingDisclosure.approveButton}
                  </button>
                </form>
              ) : null}
            </article>
          )
        })}

        {/* 官方来函来源真实性与法定管辖范围核验表单 */}
        {canWrite ? (
          <form
            data-notice-form="authority-verify"
            noValidate
            onSubmit={handleAuthorityVerifySubmit}
            className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-line bg-surface-muted p-5"
          >
            <h3 className="type-h3 font-semibold text-ink">{copy.authority.verifyFormTitle}</h3>
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-ink">
                  {copy.authority.verifyTargetLabel}
                  <select
                    name="verifyLetterId"
                    value={verifyLetterId}
                    onChange={(e) => setVerifyLetterId(e.target.value)}
                    className="mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                  >
                    {pendingLetters.map((item) => (
                      <option key={item.letterId} value={item.letterId}>
                        {item.letterId} · {item.externalReferenceNo} ({item.channelDomain})
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="space-y-2 pt-2">
                <label className="flex items-start gap-2.5 text-xs font-medium text-ink">
                  <input
                    type="checkbox"
                    name="sourceAuthentic"
                    checked={sourceAuthentic}
                    onChange={(e) => setSourceAuthentic(e.target.checked)}
                    className="mt-0.5 size-4 accent-brand"
                  />
                  <span>{copy.authority.sourceAuthenticLabel}</span>
                </label>
                <label className="flex items-start gap-2.5 text-xs font-medium text-ink">
                  <input
                    type="checkbox"
                    name="jurisdictionValid"
                    checked={jurisdictionValid}
                    onChange={(e) => setJurisdictionValid(e.target.checked)}
                    className="mt-0.5 size-4 accent-brand"
                  />
                  <span>{copy.authority.jurisdictionValidLabel}</span>
                </label>
              </div>
            </div>

            <fieldset className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-surface p-3">
              <legend className="px-1 text-xs font-medium text-ink">{copy.authority.minimalScopesLegend}</legend>
              <div className="flex flex-wrap gap-4">
                {PERMITTED_AUTHORITY_DATA_SCOPES.map((scope) => (
                  <label key={scope} className="inline-flex items-center gap-2 text-xs text-ink">
                    <input
                      type="checkbox"
                      data-approve-scope={scope}
                      checked={verifyApprovedScopes.includes(scope)}
                      onChange={(e) => toggleVerifyApprovedScope(scope, e.target.checked)}
                      className="size-4 accent-brand"
                    />
                    <span>{copy.dataScopes[scope]}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-ink">
                {copy.authority.verificationNoteLabel}
                <textarea
                  ref={verificationNoteRef}
                  name="verificationNote"
                  maxLength={500}
                  rows={2}
                  value={verificationNote}
                  aria-invalid={verifyError === 'reason_too_short' ? 'true' : 'false'}
                  aria-describedby={verifyError ? verifyErrorId : undefined}
                  onChange={(e) => setVerificationNote(e.target.value)}
                  placeholder={copy.authority.verificationNotePlaceholder}
                  className="mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                />
              </label>
            </div>

            {verifyError ? (
              <p id={verifyErrorId} role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
                {copy.errors[verifyError]}
              </p>
            ) : null}

            <button
              type="submit"
              data-notice-action="submit-authority-verify"
              disabled={pendingLetters.length === 0}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-5 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:cursor-not-allowed disabled:opacity-50"
            >
              {copy.authority.verifySubmitButton}
            </button>
          </form>
        ) : null}
      </section>

      {/* 模块三：平台受权运营合规审计台账与商户可见审计屏蔽 / CSV 导出核对 */}
      <section
        data-notice-panel="audit-shielding"
        className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1">
          <h2 className="type-h2 text-ink">{copy.auditShielding.sectionTitle}</h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.auditShielding.sectionSubtitle}</p>
        </div>

        {/* 1. 平台受权运营合规完整视图 */}
        <div className="min-w-0 space-y-2">
          <h3 className="type-h3 font-semibold text-ink">{copy.auditShielding.platformTableCaption}</h3>
          <section
            aria-label={copy.auditShielding.platformTableCaption}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: mwg responsive-table requires keyboard-scrollable region wrapper
            tabIndex={0}
            className="min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line"
          >
            <table data-audit-table="platform" className="w-full border-collapse text-left text-xs">
              <caption className="sr-only">{copy.auditShielding.platformTableCaption}</caption>
              <thead className="border-b border-line bg-surface-muted font-medium text-ink-muted">
                <tr>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.auditShielding.cols.auditId}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.auditShielding.cols.tenant}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.auditShielding.cols.caseRef}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.auditShielding.cols.actionType}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.auditShielding.cols.confidential}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.auditShielding.cols.summary}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.auditShielding.cols.timestamp}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {platformAuditEntries.map((entry) => (
                  <tr key={entry.auditId}>
                    <td className="whitespace-nowrap px-3 py-2.5 font-medium text-ink">{entry.auditId}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-ink-muted">{entry.tenantCode}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 font-medium text-ink">{entry.caseRef}</td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      <span className="font-medium text-ink">{entry.actionType}</span>
                      <span
                        className={`ml-1.5 inline-block rounded px-1.5 py-0.5 text-xs font-semibold ${
                          entry.riskLevel === 'HIGH' ? 'bg-danger-soft text-danger' : 'bg-surface-muted text-ink-muted'
                        }`}
                      >
                        {entry.riskLevel}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      {entry.confidential ? (
                        <span className="rounded bg-warn-soft px-2 py-0.5 font-medium text-warn">{copy.auditShielding.confidentialYes}</span>
                      ) : (
                        <span className="text-ink-muted">{copy.auditShielding.confidentialNo}</span>
                      )}
                    </td>
                    <td className="max-w-xs px-3 py-2.5 text-ink [overflow-wrap:anywhere]">
                      {formatDisplayText(entry.summary, locale, copy.infringement.localizedSummaryFallback)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-ink-muted">{formatKualaLumpurDateTime(entry.createdAtIso)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>

        {/* 2. 商户可见审计投影视图（保密受限披露 100% 被过滤屏蔽） */}
        <div className="min-w-0 space-y-2">
          <h3 className="type-h3 font-semibold text-ink">{copy.auditShielding.merchantTableCaption}</h3>
          <section
            aria-label={copy.auditShielding.merchantTableCaption}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: mwg responsive-table requires keyboard-scrollable region wrapper
            tabIndex={0}
            className="min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line"
          >
            <table data-audit-table="merchant" className="w-full border-collapse text-left text-xs">
              <caption className="sr-only">{copy.auditShielding.merchantTableCaption}</caption>
              <thead className="border-b border-line bg-surface-muted font-medium text-ink-muted">
                <tr>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.auditShielding.cols.auditId}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.auditShielding.cols.tenant}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.auditShielding.cols.caseRef}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.auditShielding.cols.actionType}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.auditShielding.cols.summary}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.auditShielding.cols.timestamp}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {merchantAuditEntries.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-3 py-4 text-center text-ink-muted">
                      {copy.auditShielding.merchantEmptyHint}
                    </td>
                  </tr>
                ) : (
                  merchantAuditEntries.map((row) => (
                    <tr key={row.auditId}>
                      <td className="whitespace-nowrap px-3 py-2.5 font-medium text-ink">{row.auditId}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-ink-muted">{row.tenantCode}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 font-medium text-ink">{row.caseRef}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-ink">{row.actionType}</td>
                      <td className="max-w-xs px-3 py-2.5 text-ink [overflow-wrap:anywhere]">
                        {formatDisplayText(row.summary, locale, copy.infringement.localizedSummaryFallback)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-ink-muted">{row.occurredAtKualaLumpur}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </section>
        </div>

        {/* 3. 商户侧审计 CSV 导出投影实时核验 */}
        <div className="min-w-0 space-y-2">
          <h3 className="type-h3 font-semibold text-ink">{copy.auditShielding.csvPreviewTitle}</h3>
          <pre
            data-merchant-audit-csv="true"
            className="min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line bg-surface-muted p-4 text-xs text-ink"
          >
            {locale === 'en' && CJK_DETECT_RE.test(merchantAuditCsv)
              ? exportMerchantAuditCsv(
                  snapshot.auditEntries.map((item) => ({
                    ...item,
                    summary: formatDisplayText(item.summary, 'en', copy.infringement.localizedSummaryFallback),
                  })),
                )
              : merchantAuditCsv}
          </pre>
        </div>
      </section>

      {/* 原生 <dialog> 高危受限披露（AUTHORITY_DISCLOSURE · HIGH）二次确认弹窗 */}
      <NoticeAuthorityDialog
        id="authority-disclosure-dialog"
        open={activeDisclosureLetter !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !disclosureInFlightRef.current) {
            setDisclosureLetterId(null)
          }
        }}
        title={copy.disclosureDialog.title}
        description={copy.disclosureDialog.description}
        closeLabel={copy.disclosureDialog.closeLabel}
        preventDismiss={isDisclosureSubmitting}
      >
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs font-semibold text-danger">
            <span data-risk-level="HIGH">{copy.disclosureDialog.highRiskBadge}</span>
            {activeDisclosureLetter ? (
              <span>
                {activeDisclosureLetter.letterId} · {activeDisclosureLetter.tenantCode}
              </span>
            ) : null}
          </div>

          {activeDisclosureLetter ? (
            <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
              {copy.disclosureDialog.approvedScopeHint}:{' '}
              <strong className="text-ink">{activeDisclosureLetter.approvedDataScopes.map((sc) => copy.dataScopes[sc]).join(', ')}</strong>
            </p>
          ) : null}

          <form data-notice-form="authority-disclosure" noValidate onSubmit={handleAuthorityDisclosureSubmit} className="min-w-0 space-y-3">
            <div className="space-y-1">
              <label className="block text-xs font-medium text-ink">
                {copy.disclosureDialog.caseRegistrationNoLabel}
                <input
                  ref={caseRegNoRef}
                  type="text"
                  name="caseRegistrationNo"
                  value={caseRegistrationNo}
                  aria-invalid={disclosureError === 'case_registration_required' ? 'true' : 'false'}
                  aria-describedby={disclosureError ? disclosureErrorId : undefined}
                  onChange={(e) => setCaseRegistrationNo(e.target.value)}
                  placeholder={copy.disclosureDialog.caseRegistrationNoPlaceholder}
                  className="mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                />
              </label>
            </div>

            <fieldset className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3">
              <legend className="px-1 text-xs font-medium text-ink">{copy.disclosureDialog.disclosedScopesLegend}</legend>
              <div className="flex flex-wrap gap-3">
                {(activeDisclosureLetter?.approvedDataScopes ?? PERMITTED_AUTHORITY_DATA_SCOPES).map((scope) => (
                  <label key={scope} className="inline-flex items-center gap-2 text-xs text-ink">
                    <input
                      type="checkbox"
                      data-disclose-scope={scope}
                      checked={disclosedScopes.includes(scope)}
                      onChange={(e) => toggleDisclosedScope(scope, e.target.checked)}
                      className="size-4 accent-brand"
                    />
                    <span>{copy.dataScopes[scope]}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <label className="flex items-start gap-2.5 rounded-[var(--radius-control)] border border-line bg-warn-soft p-3 text-xs font-medium text-warn">
              <input
                type="checkbox"
                name="confidential"
                checked={confidentialOrder}
                onChange={(e) => setConfidentialOrder(e.target.checked)}
                className="mt-0.5 size-4 accent-brand"
              />
              <span>{copy.disclosureDialog.confidentialLabel}</span>
            </label>

            {serverBacked ? (
              <p className="text-xs font-medium text-warn">{copy.pendingDisclosure.secondPersonHint}</p>
            ) : (
              <div className="space-y-1">
                <label className="block text-xs font-medium text-ink">
                  {copy.disclosureDialog.reviewerStaffIdLabel}
                  <input
                    ref={reviewerStaffIdRef}
                    type="text"
                    name="reviewerStaffId"
                    value={reviewerStaffId}
                    aria-invalid={disclosureError === 'dual_review_required' || disclosureError === 'dual_review_self_forbidden' ? 'true' : 'false'}
                    aria-describedby={disclosureError ? disclosureErrorId : undefined}
                    onChange={(e) => setReviewerStaffId(e.target.value)}
                    placeholder={copy.disclosureDialog.reviewerStaffIdPlaceholder}
                    className="mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                  />
                </label>
              </div>
            )}

            <div className="space-y-1">
              <label className="block text-xs font-medium text-ink">
                {copy.disclosureDialog.handlingSummaryLabel}
                <textarea
                  ref={handlingSummaryRef}
                  name="handlingSummary"
                  maxLength={500}
                  rows={2}
                  value={handlingSummary}
                  aria-invalid={disclosureError === 'summary_required' ? 'true' : 'false'}
                  aria-describedby={disclosureError ? disclosureErrorId : undefined}
                  onChange={(e) => setHandlingSummary(e.target.value)}
                  placeholder={copy.disclosureDialog.handlingSummaryPlaceholder}
                  className="mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                />
              </label>
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-ink">
                {copy.disclosureDialog.reasonLabel}
                <textarea
                  ref={disclosureReasonRef}
                  name="disclosureReason"
                  maxLength={500}
                  rows={2}
                  value={disclosureReason}
                  aria-invalid={disclosureError === 'reason_too_short' ? 'true' : 'false'}
                  aria-describedby={disclosureError ? disclosureErrorId : undefined}
                  onChange={(e) => setDisclosureReason(e.target.value)}
                  placeholder={copy.disclosureDialog.reasonPlaceholder}
                  className="mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                />
              </label>
            </div>

            {disclosureError ? (
              <p
                id={disclosureErrorId}
                role="alert"
                data-disclosure-error={disclosureError}
                className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger [overflow-wrap:anywhere]"
              >
                {copy.errors[disclosureError]}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-3">
              <button
                type="button"
                data-notice-action="cancel-disclosure-dialog"
                disabled={isDisclosureSubmitting}
                onClick={() => {
                  if (!disclosureInFlightRef.current) setDisclosureLetterId(null)
                }}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                {copy.disclosureDialog.cancelButton}
              </button>
              <button
                type="submit"
                data-notice-action="confirm-authority-disclosure"
                disabled={isDisclosureSubmitting}
                className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-danger px-4 py-2 text-sm font-medium text-on-brand hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isDisclosureSubmitting
                  ? copy.disclosureDialog.submittingButton
                  : serverBacked
                    ? copy.pendingDisclosure.submitButton
                    : copy.disclosureDialog.confirmButton}
              </button>
            </div>
          </form>
        </div>
      </NoticeAuthorityDialog>
    </div>
  )
}
