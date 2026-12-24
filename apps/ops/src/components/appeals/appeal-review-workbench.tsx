'use client'

import Link from 'next/link'
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { type BadgeTone, PolicyNotice, ResponsiveTable, StatusBadge } from '../workbench/primitives'
import {
  type AppealCaseRecord,
  type AppealCaseStatus,
  type AppealDecisionRecord,
  type AppealDecisionVerdict,
  type AppealErrorCode,
  type AppealEvidenceJitGrant,
  buildTenantEvidenceJitHref,
  canReviewerDecideAppeal,
  decideAppealCase,
  evaluateEvidenceBodyAccess,
  formatAppealUtc8DateTime,
  getFailedRestoreStepKeys,
  isValidAppealReviewNote,
  isValidAppealTotpCode,
  retryFailedRestoreSteps,
  type SiteRestoreStepKey,
  type SiteRestoreStepOutcomeInput,
} from './appeal-review-model'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'

export interface AppealReviewWorkbenchProps {
  readonly locale: string
  readonly viewState?: 'loading' | 'empty' | 'error' | null
  readonly isLiveConnected?: boolean
  readonly currentReviewerStaffId?: string
  readonly currentReviewerDisplayName?: string
  readonly initialCases?: readonly AppealCaseRecord[]
  readonly selectedAppealId?: string
  readonly evidenceJitGrants?: readonly AppealEvidenceJitGrant[]
  readonly expectedTotpCode?: string
  readonly nowProvider?: () => number
  readonly onRetryLoad?: () => void
  readonly onExecuteRestore?: (
    appealCase: AppealCaseRecord,
    decision: AppealDecisionRecord,
  ) => Promise<readonly SiteRestoreStepOutcomeInput[] | undefined> | readonly SiteRestoreStepOutcomeInput[] | undefined
  readonly onRetryFailedRestore?: (
    appealCase: AppealCaseRecord,
    failedKeys: readonly SiteRestoreStepKey[],
  ) => Promise<readonly SiteRestoreStepOutcomeInput[] | undefined> | readonly SiteRestoreStepOutcomeInput[] | undefined
}

const DEFAULT_FALLBACK_REVIEWER_ID = 'f1000000-0000-4000-8000-000000000099'
const CJK_CHAR_RE = /[\u4e00-\u9fff]/

const STATUS_BADGE_TONE: Record<AppealCaseStatus, BadgeTone> = {
  PENDING_REVIEW: 'warn',
  UPHELD_FINAL: 'neutral',
  OVERTURNED_RESTORING: 'info',
  OVERTURNED_RESTORED: 'ok',
  OVERTURNED_RESTORE_PARTIAL_FAILED: 'danger',
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function focusDialogEntry(dialog: HTMLDialogElement): void {
  if (dialog.contains(document.activeElement)) return
  const preferred = dialog.querySelector<HTMLElement>('[data-safe-cancel], [autofocus]') ?? dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)
  preferred?.focus()
}

/**
 * 原生 <dialog> 居中二次确认模态框（遵循 MWG dialog 指南）：
 * - 不添加冗余 role="dialog" 或 aria-modal；
 * - 使用 showModal() / close() 管理模态顶层与回焦，所有按钮严格具备 min-h-11 触控目标。
 */
function AppealConfirmDialog({
  open,
  onClose,
  title,
  subtitle,
  closeLabel,
  children,
}: {
  readonly open: boolean
  readonly onClose: () => void
  readonly title: string
  readonly subtitle: string
  readonly closeLabel: string
  readonly children: ReactNode
}) {
  const titleId = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open) {
      if (!wasOpenRef.current) {
        openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      }
      wasOpenRef.current = true
      if (!dialog.hasAttribute('open')) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
      focusDialogEntry(dialog)
    } else {
      if (dialog.hasAttribute('open')) {
        if (typeof dialog.close === 'function') {
          dialog.close()
        } else {
          dialog.removeAttribute('open')
        }
      }
      if (wasOpenRef.current) {
        wasOpenRef.current = false
        const opener = openerRef.current
        openerRef.current = null
        if (opener && document.contains(opener) && document.activeElement !== opener) {
          opener.focus()
        }
      }
    }
  }, [open])

  return (
    <dialog
      ref={dialogRef}
      data-appeal-modal="decision-confirm"
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.preventDefault()
          onClose()
        }
      }}
      className="ops-modal fixed inset-0 m-auto max-h-[85dvh] w-[calc(100vw-2rem)] max-w-lg rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)]"
    >
      <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0">
          <h2 id={titleId} className="text-base font-semibold text-ink">
            {title}
          </h2>
          <p className="mt-1 text-xs text-ink-muted">{subtitle}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="ui-interactive ui-press-outline inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
        >
          {closeLabel}
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
    </dialog>
  )
}

export function AppealReviewWorkbench({
  locale,
  viewState,
  isLiveConnected = false,
  currentReviewerStaffId = DEFAULT_FALLBACK_REVIEWER_ID,
  currentReviewerDisplayName,
  initialCases,
  selectedAppealId,
  evidenceJitGrants,
  expectedTotpCode,
  nowProvider,
  onRetryLoad,
  onExecuteRestore,
  onRetryFailedRestore,
}: AppealReviewWorkbenchProps) {
  const isEn = locale === 'en'
  const copy = isEn ? enCopy : zhCopy
  const getNowMs = () => (nowProvider ? nowProvider() : Date.now())

  const [cases, setCases] = useState<readonly AppealCaseRecord[]>(() => initialCases ?? [])
  const [activeId, setActiveId] = useState<string>(() => selectedAppealId ?? initialCases?.[0]?.appealId ?? '')

  // 原生 <dialog> 裁决二次确认状态
  const [pendingVerdict, setPendingVerdict] = useState<AppealDecisionVerdict | null>(null)
  const [reviewNote, setReviewNote] = useState<string>('')
  const [totpCode, setTotpCode] = useState<string>('')
  const [noteError, setNoteError] = useState<AppealErrorCode | null>(null)
  const [totpError, setTotpError] = useState<AppealErrorCode | null>(null)
  const [dialogBannerError, setDialogBannerError] = useState<AppealErrorCode | null>(null)
  const [submitting, setSubmitting] = useState<boolean>(false)
  const [retryingRestore, setRetryingRestore] = useState<boolean>(false)

  const submitLockRef = useRef(false)
  const retryLockRef = useRef(false)
  const reviewNoteRef = useRef<HTMLTextAreaElement>(null)
  const totpInputRef = useRef<HTMLInputElement>(null)

  const reviewNoteId = useId()
  const reviewNoteHintId = useId()
  const reviewNoteErrorId = useId()
  const totpInputId = useId()
  const totpHintId = useId()
  const totpErrorId = useId()
  const decisionFormTitleId = useId()

  useEffect(() => {
    setCases(initialCases ?? [])
  }, [initialCases])

  useEffect(() => {
    if (selectedAppealId) {
      setActiveId(selectedAppealId)
      return
    }
    const firstCase = initialCases?.[0]
    if (firstCase && !initialCases?.some((c) => c.appealId === activeId)) {
      setActiveId(firstCase.appealId)
    }
  }, [selectedAppealId, initialCases, activeId])

  const formatLocalizedFreeText = (text: string): string => {
    if (isEn && CJK_CHAR_RE.test(text)) {
      return copy.queue.nonLatinNote.replace('{count}', String(text.length))
    }
    return text
  }

  const formatLocalizedTenant = (item: AppealCaseRecord): string => {
    if (item.tenantDisplayName && !(isEn && CJK_CHAR_RE.test(item.tenantDisplayName))) {
      return item.tenantDisplayName
    }
    return item.tenantSlug ?? item.tenantId
  }

  const formatLocalizedStaff = (displayName: string | null | undefined, staffId: string): string => {
    if (displayName && !(isEn && CJK_CHAR_RE.test(displayName))) {
      return displayName
    }
    return staffId
  }

  const closeDecisionDialog = () => {
    if (submitLockRef.current) return
    setPendingVerdict(null)
    setNoteError(null)
    setTotpError(null)
    setDialogBannerError(null)
  }

  const openDecisionDialog = (verdict: AppealDecisionVerdict) => {
    setPendingVerdict(verdict)
    setReviewNote('')
    setTotpCode('')
    setNoteError(null)
    setTotpError(null)
    setDialogBannerError(null)
  }

  // 1. 显式加载态
  if (viewState === 'loading') {
    return (
      <div data-ops-extended-section="appeals" className="space-y-4">
        <section
          data-ops-state="loading"
          aria-busy="true"
          className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 text-xs text-ink-muted">
              <progress aria-label={copy.tristate.loadingLabel} className="h-2 w-28 accent-brand" />
              <span>{copy.tristate.loadingLabel}</span>
            </div>
            <Link
              href="/"
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.header.backToOverview}
            </Link>
          </div>
          <div className="mt-5 space-y-3">
            {[0, 1, 2].map((row) => (
              <div
                key={row}
                data-ops-skeleton=""
                aria-hidden="true"
                className="flex items-center justify-between gap-4 rounded-[var(--radius-control)] border border-line p-4"
              >
                <div className="h-4 w-1/3 rounded bg-surface-muted motion-safe:animate-pulse" />
                <div className="h-4 w-1/4 rounded bg-surface-muted motion-safe:animate-pulse" />
                <div className="h-4 w-20 rounded bg-surface-muted motion-safe:animate-pulse" />
              </div>
            ))}
          </div>
        </section>
      </div>
    )
  }

  // 2. 显式出错态
  if (viewState === 'error') {
    return (
      <div data-ops-extended-section="appeals" className="space-y-4">
        <section data-ops-state="error" className="rounded-[var(--radius-card)] border border-danger/25 bg-surface p-6 shadow-[var(--shadow-card)]">
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-sm text-danger">
            {copy.tristate.errorMessage}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              data-ops-action="retry"
              onClick={() => {
                if (onRetryLoad) {
                  onRetryLoad()
                } else if (typeof window !== 'undefined') {
                  window.location.reload()
                }
              }}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.tristate.reload}
            </button>
            <Link
              href="/"
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.header.backToOverview}
            </Link>
          </div>
        </section>
      </div>
    )
  }

  const activeCase = cases.find((c) => c.appealId === activeId) ?? cases[0]

  // 3. 默认诚实空态（未接库或无待复核申诉时，绝不伪造假案件列表，严格保留 data-ops-extended-section="appeals" 与 href="/"）
  if (viewState === 'empty' || !activeCase) {
    return (
      <section
        data-ops-extended-section="appeals"
        data-ops-state="empty"
        className="rounded-[var(--radius-card)] border border-line bg-surface px-6 py-10 text-center shadow-[var(--shadow-card)]"
      >
        <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-3 py-1 text-xs font-medium text-ink-muted">
          {isLiveConnected ? (isEn ? 'Live DB' : '真库已连接') : copy.tristate.pendingTag}
        </span>
        <h2 className="mt-3 text-base font-semibold text-ink">{copy.tristate.emptyTitle}</h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-ink-muted">{copy.tristate.emptyBody}</p>
        <div className="mt-5">
          <Link
            href="/"
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.header.backToOverview}
          </Link>
        </div>
      </section>
    )
  }

  const nowMs = getNowMs()

  // 匹配当前租户的申诉证据临时只读授权（优先匹配 APPEAL_EVIDENCE ACTIVE，其次展示原因）
  const matchingGrants = (evidenceJitGrants ?? []).filter((g) => g.tenantId === activeCase.tenantId)
  const preferredGrant = matchingGrants.find((g) => g.scope === 'APPEAL_EVIDENCE' && g.status === 'ACTIVE') ?? matchingGrants[0] ?? null
  const evidenceAccess = evaluateEvidenceBodyAccess({
    appealCase: activeCase,
    currentStaffId: currentReviewerStaffId,
    jitGrant: preferredGrant,
    nowMs,
  })

  const reviewerCheck = canReviewerDecideAppeal(activeCase, currentReviewerStaffId)
  const isOriginalDeciderBlocked = !reviewerCheck.allowed && reviewerCheck.errorCode === 'original_decider_forbidden'

  const handleDecisionSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!pendingVerdict || submitLockRef.current) return

    if (!isValidAppealReviewNote(reviewNote)) {
      setNoteError('review_note_too_short')
      reviewNoteRef.current?.focus()
      return
    }
    setNoteError(null)

    if (!isValidAppealTotpCode(totpCode)) {
      setTotpError('invalid_totp_code')
      totpInputRef.current?.focus()
      return
    }
    setTotpError(null)
    setDialogBannerError(null)

    submitLockRef.current = true
    setSubmitting(true)
    try {
      const targetAppealId = activeCase.appealId
      const snapshotCase = activeCase
      const decisionNowMs = getNowMs()
      let restoreOutcomes: readonly SiteRestoreStepOutcomeInput[] | undefined
      if (pendingVerdict === 'OVERTURN_AND_RESTORE' && onExecuteRestore) {
        const previewDecision: AppealDecisionRecord = {
          verdict: pendingVerdict,
          reviewerStaffId: currentReviewerStaffId.trim(),
          reviewerDisplayName: currentReviewerDisplayName?.trim() || null,
          reviewNote: reviewNote.trim(),
          decidedAt: new Date(decisionNowMs).toISOString(),
          decisionAuditRef: 'PENDING',
        }
        setCases((prev) => prev.map((item) => (item.appealId === targetAppealId ? { ...item, status: 'OVERTURNED_RESTORING' } : item)))
        restoreOutcomes = await onExecuteRestore(snapshotCase, previewDecision)
      }

      const result = decideAppealCase(snapshotCase, {
        verdict: pendingVerdict,
        reviewerStaffId: currentReviewerStaffId,
        reviewerDisplayName: currentReviewerDisplayName,
        reviewNote,
        totpCode,
        expectedTotpCode,
        initialRestoreOutcomes: restoreOutcomes,
        nowMs: decisionNowMs,
      })

      if (!result.ok) {
        if (result.errorCode === 'review_note_too_short') {
          setNoteError(result.errorCode)
          reviewNoteRef.current?.focus()
        } else if (result.errorCode === 'invalid_totp_code' || result.errorCode === 'totp_verification_failed') {
          setTotpError(result.errorCode)
          totpInputRef.current?.focus()
        } else {
          setDialogBannerError(result.errorCode)
        }
        setCases((prev) => prev.map((item) => (item.appealId === targetAppealId ? snapshotCase : item)))
        return
      }

      setCases((prev) => prev.map((item) => (item.appealId === targetAppealId ? result.record : item)))
      setPendingVerdict(null)
      setReviewNote('')
      setTotpCode('')
    } finally {
      submitLockRef.current = false
      setSubmitting(false)
    }
  }

  const handleRetryFailedSteps = async () => {
    if (retryLockRef.current || activeCase.status !== 'OVERTURNED_RESTORE_PARTIAL_FAILED') return
    const failedKeys = getFailedRestoreStepKeys(activeCase)
    if (failedKeys.length === 0) return

    retryLockRef.current = true
    setRetryingRestore(true)
    try {
      const targetAppealId = activeCase.appealId
      const snapshotCase = activeCase
      const retryOutcomes = onRetryFailedRestore ? await onRetryFailedRestore(snapshotCase, failedKeys) : undefined
      const retried = retryFailedRestoreSteps(snapshotCase, {
        retryOutcomes,
        nowMs: getNowMs(),
      })
      if (retried.ok) {
        setCases((prev) => prev.map((item) => (item.appealId === targetAppealId ? retried.record : item)))
      }
    } finally {
      retryLockRef.current = false
      setRetryingRestore(false)
    }
  }

  const queueRows = cases.map((item) => {
    const selected = item.appealId === activeCase.appealId
    return {
      id: item.appealId,
      cells: [
        <span key="id" className="font-mono text-xs font-medium text-ink">
          {item.appealId}
        </span>,
        <div key="tenant" className="min-w-0">
          <p className="font-medium text-ink">{formatLocalizedTenant(item)}</p>
          <p className="font-mono text-xs text-ink-muted">{item.siteHostname}</p>
        </div>,
        <span key="act" className="text-xs text-ink">
          {copy.enforcementActions[item.originalEnforcement.actionType]}
        </span>,
        <span key="decider" className="text-xs text-ink-muted">
          {formatLocalizedStaff(item.originalEnforcement.decidedByDisplayName, item.originalEnforcement.decidedByStaffId)}
        </span>,
        <StatusBadge key="status" tone={STATUS_BADGE_TONE[item.status]}>
          {copy.statuses[item.status]}
        </StatusBadge>,
        <button
          key="select"
          type="button"
          data-appeal-select={item.appealId}
          aria-pressed={selected}
          onClick={() => setActiveId(item.appealId)}
          className={`ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border px-3.5 text-xs font-medium ${
            selected ? 'border-brand bg-brand-soft text-brand' : 'border-line-strong bg-surface text-ink hover:bg-surface-hover'
          }`}
        >
          {selected ? copy.queue.selectedCase : copy.queue.selectCase}
        </button>,
      ],
    }
  })

  const errorTextFor = (code: AppealErrorCode | null): string | null => {
    if (!code) return null
    const map = copy.dialog.errors as Record<string, string | undefined>
    return map[code] ?? copy.dialog.errors.appeal_already_decided
  }

  const failedStepRecords = activeCase.restoreReceipt?.steps.filter((s) => s.status === 'FAILED') ?? []

  return (
    <div data-ops-extended-section="appeals" data-appeal-workbench="ready" className="space-y-6">
      {/* 顶栏说明与返回总览入口 */}
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="min-w-0 max-w-3xl space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone="info">{copy.header.badge}</StatusBadge>
            <span className="text-xs text-ink-muted">{copy.header.timezoneNote}</span>
          </div>
          <h2 className="text-base font-semibold text-ink">{copy.header.title}</h2>
          <p className="text-sm text-ink-muted">{copy.header.subtitle}</p>
        </div>
        <Link
          href="/"
          className="ui-interactive ui-press-outline inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
        >
          {copy.header.backToOverview}
        </Link>
      </div>

      {/* 申诉案件队列 */}
      <ResponsiveTable
        caption={copy.queue.caption}
        columns={[
          copy.queue.colAppealId,
          copy.queue.colTenant,
          copy.queue.colOriginalAction,
          copy.queue.colDecider,
          copy.queue.colStatus,
          copy.queue.colAction,
        ]}
        emptyMessage={copy.tristate.emptyTitle}
        rows={queueRows}
      />

      {/* 当前选中案件详情与裁决工作区 */}
      <article
        data-appeal-case={activeCase.appealId}
        data-appeal-status={activeCase.status}
        className="space-y-6 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h3 className="text-base font-semibold text-ink">{formatLocalizedTenant(activeCase)}</h3>
              <span className="font-mono text-xs text-ink-muted">{activeCase.appealId}</span>
              <StatusBadge tone={STATUS_BADGE_TONE[activeCase.status]}>{copy.statuses[activeCase.status]}</StatusBadge>
            </div>
            <p className="mt-1 text-xs text-ink-muted">
              {copy.detail.submittedAtLabel}：{formatAppealUtc8DateTime(activeCase.submittedAt)} · {copy.detail.quotaNotice}
            </p>
          </div>
          <span className="font-mono text-xs text-ink-muted">{activeCase.siteHostname}</span>
        </div>

        {/* 申诉文本 + 原处置摘要双列对照 */}
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-[var(--radius-card)] border border-line bg-surface-muted/50 p-4">
            <h4 className="text-sm font-semibold text-ink">{copy.detail.appealSectionTitle}</h4>
            <p className="mt-2 text-sm leading-6 text-ink">{formatLocalizedFreeText(activeCase.appealText)}</p>
          </div>

          <div className="rounded-[var(--radius-card)] border border-line bg-surface-muted/50 p-4">
            <h4 className="text-sm font-semibold text-ink">{copy.detail.originalSectionTitle}</h4>
            <dl className="mt-2.5 grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
              <div>
                <dt className="text-ink-muted">{copy.detail.enforcementIdLabel}</dt>
                <dd className="mt-0.5 font-mono font-medium text-ink">{activeCase.originalEnforcement.enforcementId}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.detail.actionTypeLabel}</dt>
                <dd className="mt-0.5 font-medium text-ink">{copy.enforcementActions[activeCase.originalEnforcement.actionType]}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.detail.policyCodeLabel}</dt>
                <dd className="mt-0.5 font-mono font-medium text-ink">{activeCase.originalEnforcement.policyCode}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.detail.decidedByLabel}</dt>
                <dd className="mt-0.5 font-medium text-ink">
                  {formatLocalizedStaff(activeCase.originalEnforcement.decidedByDisplayName, activeCase.originalEnforcement.decidedByStaffId)}
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-ink-muted">{copy.detail.decidedAtLabel}</dt>
                <dd className="mt-0.5 font-mono text-ink">{formatAppealUtc8DateTime(activeCase.originalEnforcement.decidedAt)}</dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-ink-muted">{copy.detail.originalSummaryLabel}</dt>
                <dd className="mt-0.5 text-sm leading-6 text-ink">{formatLocalizedFreeText(activeCase.originalEnforcement.summary)}</dd>
              </div>
            </dl>
          </div>
        </div>

        {/* 证据索引摘要与“申诉证据”只读授权访问门禁 */}
        <div className="space-y-3 rounded-[var(--radius-card)] border border-line p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold text-ink">{copy.detail.evidenceSectionTitle}</h4>
            {evidenceAccess.allowed ? (
              <StatusBadge tone="ok">
                {copy.detail.evidenceWatermark}
                {evidenceAccess.auditRef}
              </StatusBadge>
            ) : (
              <StatusBadge tone="warn">{copy.detail.evidenceLockedTitle}</StatusBadge>
            )}
          </div>

          <ul className="space-y-3">
            {activeCase.evidenceItems.map((ev) => (
              <li key={ev.evidenceId} className="rounded-[var(--radius-control)] border border-line bg-surface-muted/40 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-ink">{formatLocalizedFreeText(ev.title)}</span>
                  <StatusBadge tone="neutral">{copy.evidenceKinds[ev.kind]}</StatusBadge>
                </div>
                <p className="mt-1.5 font-mono text-xs text-ink-muted">
                  {copy.detail.evidenceDigestLabel}：{ev.digestRef} · {formatAppealUtc8DateTime(ev.submittedAt)}
                </p>
                <p className="mt-1.5 text-xs text-ink-muted">
                  <span className="font-medium text-ink">{copy.detail.evidenceIndexLabel}：</span>
                  {formatLocalizedFreeText(ev.indexSummary)}
                </p>

                {evidenceAccess.allowed ? (
                  <div
                    data-appeal-evidence-body={ev.evidenceId}
                    className="mt-3 rounded-[var(--radius-control)] border border-info/20 bg-info-soft p-3 text-xs text-ink"
                  >
                    <p className="font-semibold text-info">{copy.detail.evidenceBodyLabel}</p>
                    <p className="mt-1 whitespace-pre-wrap font-mono leading-5">{formatLocalizedFreeText(ev.bodyText)}</p>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>

          {evidenceAccess.allowed ? (
            <div data-appeal-evidence-gate="authorized" className="text-xs text-ink-muted">
              {copy.detail.evidenceWatermark}
              <span className="font-mono font-medium text-ink">{evidenceAccess.auditRef}</span>
            </div>
          ) : (
            <div
              data-appeal-evidence-gate="locked"
              className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft p-3.5"
            >
              <div className="min-w-0 max-w-2xl">
                <p className="text-sm font-semibold text-ink">{copy.detail.evidenceLockedTitle}</p>
                <p className="mt-1 text-xs leading-5 text-ink-muted">
                  {evidenceAccess.denyCode === 'scope_mismatch'
                    ? copy.detail.evidenceScopeMismatchBody
                    : evidenceAccess.denyCode === 'grant_expired'
                      ? copy.detail.evidenceExpiredBody
                      : copy.detail.evidenceLockedBody}
                </p>
              </div>
              <Link
                href={buildTenantEvidenceJitHref(activeCase.tenantId)}
                data-appeal-action="request-evidence-jit"
                className="ui-interactive ui-press-outline inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-xs font-medium text-ink hover:bg-surface-hover"
              >
                {copy.detail.requestEvidenceJitCta}
              </Link>
            </div>
          )}
        </div>

        {/* 待复核态：原处置人回避硬拦截 或 独立复核裁决入口 */}
        {activeCase.status === 'PENDING_REVIEW' ? (
          isOriginalDeciderBlocked ? (
            <div
              role="alert"
              data-appeal-guard="original-decider-forbidden"
              className="rounded-[var(--radius-card)] border border-danger/25 bg-danger-soft p-4 text-ink"
            >
              <p className="text-sm font-semibold text-danger">{copy.guard.selfReviewBlockedTitle}</p>
              <p className="mt-1 text-xs leading-5 text-ink">{copy.guard.selfReviewBlockedBody}</p>
            </div>
          ) : (
            <div className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface-muted/40 p-4">
              <PolicyNotice tone="info">
                <p className="font-semibold text-ink">{copy.guard.independentReadyTitle}</p>
                <p className="mt-0.5 text-xs text-ink-muted">{copy.guard.independentReadyBody}</p>
              </PolicyNotice>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  data-appeal-action="open-uphold"
                  onClick={() => openDecisionDialog('UPHOLD')}
                  className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                >
                  {copy.guard.openUpholdCta}
                </button>
                <button
                  type="button"
                  data-appeal-action="open-overturn"
                  onClick={() => openDecisionDialog('OVERTURN_AND_RESTORE')}
                  className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                >
                  {copy.guard.openOverturnCta}
                </button>
              </div>
            </div>
          )
        ) : null}

        {/* 维持原处置终态回执 */}
        {activeCase.status === 'UPHELD_FINAL' && activeCase.decision ? (
          <section
            data-appeal-receipt="upheld"
            aria-live="polite"
            className="space-y-3 rounded-[var(--radius-card)] border border-line-strong bg-surface-muted/60 p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-ink">{copy.receipt.upheldTitle}</h4>
              <span className="font-mono text-xs font-medium text-ink">{activeCase.decision.decisionAuditRef}</span>
            </div>
            <p className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft px-3 py-2 text-xs font-medium text-ink">
              {copy.receipt.upheldQuotaExhausted}
            </p>
            <dl className="grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-3">
              <div>
                <dt className="text-ink-muted">{copy.receipt.decisionAuditLabel}</dt>
                <dd className="mt-0.5 font-mono font-medium text-ink">{activeCase.decision.decisionAuditRef}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.receipt.reviewerLabel}</dt>
                <dd className="mt-0.5 font-medium text-ink">
                  {formatLocalizedStaff(activeCase.decision.reviewerDisplayName, activeCase.decision.reviewerStaffId)}
                </dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.receipt.decidedAtLabel}</dt>
                <dd className="mt-0.5 font-mono text-ink">{formatAppealUtc8DateTime(activeCase.decision.decidedAt)}</dd>
              </div>
              <div className="sm:col-span-3">
                <dt className="text-ink-muted">{copy.receipt.reviewNoteLabel}</dt>
                <dd className="mt-0.5 text-sm text-ink">{formatLocalizedFreeText(activeCase.decision.reviewNote)}</dd>
              </div>
            </dl>
          </section>
        ) : null}

        {/* 站点恢复全部成功回执 */}
        {activeCase.status === 'OVERTURNED_RESTORED' && activeCase.decision && activeCase.restoreReceipt ? (
          <section data-appeal-receipt="restored" aria-live="polite" className="space-y-4 rounded-[var(--radius-card)] border border-ok/25 bg-ok-soft p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-ok">{copy.receipt.restoredTitle}</h4>
              <span className="font-mono text-xs font-medium text-ink">{activeCase.restoreReceipt.restoreAuditRef}</span>
            </div>
            <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <dt className="text-ink-muted">{copy.receipt.hostnameLabel}</dt>
                <dd className="mt-0.5 font-mono font-medium text-ink">{activeCase.restoreReceipt.hostname}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.receipt.routeStatusLabel}</dt>
                <dd className="mt-0.5 font-medium text-ok">{copy.receipt.routeRestored}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.receipt.sslStatusLabel}</dt>
                <dd className="mt-0.5 font-medium text-ok">{copy.receipt.sslActive}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.receipt.decisionAuditLabel}</dt>
                <dd className="mt-0.5 font-mono font-medium text-ink">{activeCase.decision.decisionAuditRef}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.receipt.restoreAuditLabel}</dt>
                <dd className="mt-0.5 font-mono font-medium text-ink">{activeCase.restoreReceipt.restoreAuditRef}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.receipt.completedAtLabel}</dt>
                <dd className="mt-0.5 font-mono text-ink">
                  {formatAppealUtc8DateTime(activeCase.restoreReceipt.completedAt ?? activeCase.restoreReceipt.lastAttemptAt)}
                </dd>
              </div>
              <div className="sm:col-span-2 lg:col-span-3">
                <dt className="text-ink-muted">{copy.receipt.reviewNoteLabel}</dt>
                <dd className="mt-0.5 text-sm text-ink">{formatLocalizedFreeText(activeCase.decision.reviewNote)}</dd>
              </div>
            </dl>
            <div>
              <p className="text-xs font-semibold text-ink">{copy.receipt.allStepsHeading}</p>
              <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                {activeCase.restoreReceipt.steps.map((step) => (
                  <li
                    key={step.key}
                    data-restore-step={step.key}
                    data-restore-step-status={step.status}
                    className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-xs"
                  >
                    <span className="font-medium text-ink">{copy.receipt.steps[step.key]}</span>
                    <StatusBadge tone="ok">{copy.receipt.stepStatus.SUCCEEDED}</StatusBadge>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        ) : null}

        {/* 站点恢复部分失败态与“仅重试失败子项”操作面板 */}
        {activeCase.status === 'OVERTURNED_RESTORE_PARTIAL_FAILED' && activeCase.decision && activeCase.restoreReceipt ? (
          <section
            role="alert"
            data-appeal-receipt="restore-partial-failed"
            className="space-y-4 rounded-[var(--radius-card)] border border-danger/25 bg-danger-soft p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 max-w-2xl">
                <h4 className="text-sm font-semibold text-danger">{copy.receipt.partialFailedTitle}</h4>
                <p className="mt-1 text-xs leading-5 text-ink">{copy.receipt.partialFailedLead}</p>
              </div>
              <button
                type="button"
                data-appeal-action="retry-failed-steps"
                disabled={retryingRestore}
                aria-busy={retryingRestore ? 'true' : undefined}
                onClick={handleRetryFailedSteps}
                className="ui-interactive ui-press-primary inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-xs font-medium text-on-brand hover:bg-brand-strong disabled:opacity-60"
              >
                {retryingRestore ? copy.receipt.retryingFailedOnly : copy.receipt.retryFailedOnlyCta}
              </button>
            </div>

            <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="text-ink-muted">{copy.receipt.hostnameLabel}</dt>
                <dd className="mt-0.5 font-mono font-medium text-ink">{activeCase.restoreReceipt.hostname}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.receipt.routeStatusLabel}</dt>
                <dd className="mt-0.5 font-medium text-ink">
                  {activeCase.restoreReceipt.routeStatus === 'RESTORED' ? copy.receipt.routeRestored : copy.receipt.routeDegraded}
                </dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.receipt.sslStatusLabel}</dt>
                <dd className="mt-0.5 font-medium text-ink">
                  {activeCase.restoreReceipt.sslStatus === 'ACTIVE' ? copy.receipt.sslActive : copy.receipt.sslPending}
                </dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.receipt.lastAttemptAtLabel}</dt>
                <dd className="mt-0.5 font-mono text-ink">{formatAppealUtc8DateTime(activeCase.restoreReceipt.lastAttemptAt)}</dd>
              </div>
            </dl>

            {/* 失败子项清单 */}
            <div className="space-y-2">
              <p className="text-xs font-semibold text-danger">{copy.receipt.failedStepsHeading}</p>
              <ul data-restore-failed-list="" className="space-y-2">
                {failedStepRecords.map((step) => (
                  <li
                    key={step.key}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-danger/25 bg-surface px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-ink">{copy.receipt.steps[step.key]}</p>
                      {step.errorMessage ? <p className="mt-0.5 text-danger">{formatLocalizedFreeText(step.errorMessage)}</p> : null}
                    </div>
                    <span className="font-mono text-ink-muted">{copy.receipt.attemptCount.replace('{count}', String(step.attemptCount))}</span>
                  </li>
                ))}
              </ul>
            </div>

            {/* 全部恢复子项状态总览 */}
            <div className="space-y-2">
              <p className="text-xs font-semibold text-ink">{copy.receipt.allStepsHeading}</p>
              <ul className="grid gap-2 sm:grid-cols-2">
                {activeCase.restoreReceipt.steps.map((step) => (
                  <li
                    key={step.key}
                    data-restore-step={step.key}
                    data-restore-step-status={step.status}
                    className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-xs"
                  >
                    <span className="font-medium text-ink">{copy.receipt.steps[step.key]}</span>
                    <StatusBadge tone={step.status === 'SUCCEEDED' ? 'ok' : 'danger'}>{copy.receipt.stepStatus[step.status]}</StatusBadge>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        ) : null}
      </article>

      {/* 原生 <dialog> 独立复核裁决二次确认（必填 >=10 字复核说明 + 6 位 TOTP） */}
      <AppealConfirmDialog
        open={pendingVerdict !== null}
        onClose={closeDecisionDialog}
        title={pendingVerdict === 'OVERTURN_AND_RESTORE' ? copy.dialog.overturnTitle : copy.dialog.upholdTitle}
        subtitle={pendingVerdict === 'OVERTURN_AND_RESTORE' ? copy.dialog.overturnSubtitle : copy.dialog.upholdSubtitle}
        closeLabel={copy.dialog.close}
      >
        <form method="post" noValidate aria-labelledby={decisionFormTitleId} onSubmit={handleDecisionSubmit} className="space-y-4">
          <p id={decisionFormTitleId} className="text-xs font-medium text-ink-muted">
            {activeCase.appealId} · {activeCase.siteHostname}
          </p>

          {dialogBannerError ? (
            <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger">
              {errorTextFor(dialogBannerError)}
            </p>
          ) : null}

          <div className="space-y-1.5">
            <label htmlFor={reviewNoteId} className="block text-xs font-medium text-ink">
              {copy.dialog.reviewNoteLabel}
            </label>
            <p id={reviewNoteHintId} className="text-xs text-ink-muted">
              {copy.dialog.reviewNoteHint}
            </p>
            <textarea
              ref={reviewNoteRef}
              id={reviewNoteId}
              name="reviewNote"
              rows={3}
              required
              minLength={10}
              value={reviewNote}
              placeholder={copy.dialog.reviewNotePlaceholder}
              aria-invalid={noteError ? 'true' : 'false'}
              aria-describedby={noteError ? `${reviewNoteHintId} ${reviewNoteErrorId}` : reviewNoteHintId}
              onChange={(event) => {
                const nextVal = event.target.value
                setReviewNote(nextVal)
                if (noteError && isValidAppealReviewNote(nextVal)) {
                  setNoteError(null)
                }
              }}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
            />
            {noteError ? (
              <p id={reviewNoteErrorId} role="alert" className="text-xs font-medium text-danger">
                {errorTextFor(noteError)}
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <label htmlFor={totpInputId} className="block text-xs font-medium text-ink">
              {copy.dialog.totpLabel}
            </label>
            <p id={totpHintId} className="text-xs text-ink-muted">
              {copy.dialog.totpHint}
            </p>
            <input
              ref={totpInputRef}
              id={totpInputId}
              name="totpCode"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="done"
              maxLength={6}
              required
              value={totpCode}
              aria-invalid={totpError ? 'true' : 'false'}
              aria-describedby={totpError ? `${totpHintId} ${totpErrorId}` : totpHintId}
              onChange={(event) => {
                const nextVal = event.target.value
                setTotpCode(nextVal)
                if (totpError && isValidAppealTotpCode(nextVal)) {
                  setTotpError(null)
                }
              }}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 font-mono text-sm tracking-widest text-ink"
            />
            {totpError ? (
              <p id={totpErrorId} role="alert" className="text-xs font-medium text-danger">
                {errorTextFor(totpError)}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-line pt-3">
            <button
              type="button"
              data-safe-cancel=""
              onClick={closeDecisionDialog}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-xs font-medium text-ink hover:bg-surface-hover"
            >
              {copy.dialog.cancel}
            </button>
            <button
              type="submit"
              data-appeal-action="confirm-decision"
              disabled={submitting}
              aria-busy={submitting ? 'true' : undefined}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-xs font-medium text-on-brand hover:bg-brand-strong disabled:opacity-60"
            >
              {submitting ? copy.dialog.submitting : pendingVerdict === 'OVERTURN_AND_RESTORE' ? copy.dialog.confirmOverturn : copy.dialog.confirmUphold}
            </button>
          </div>
        </form>
      </AppealConfirmDialog>
    </div>
  )
}
