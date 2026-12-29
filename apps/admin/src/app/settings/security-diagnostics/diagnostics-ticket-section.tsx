'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import {
  composeTicketSubmissionBody,
  type DiagnosticProbeStatus,
  type DiagnosticSnapshot,
  formatSessionTimestamp,
  type SecurityDiagnosticsMessages,
  sanitizeDiagnosticText,
  type TicketCategory,
  type TicketSeverity,
  validateTicketDraft,
} from './security-diagnostics-model'

export interface TicketReceiptRecord {
  readonly ticketCode: string
  readonly status: string
  readonly attachedSnapshotCode: string | null
}

export type TicketSubmitOutcome =
  | { readonly kind: 'success'; readonly receipt: TicketReceiptRecord }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'degraded' }
  | { readonly kind: 'error' }

export interface DiagnosticsTicketSectionProps {
  readonly locale: EnabledAdminLocale
  readonly copy: SecurityDiagnosticsMessages
  readonly readOnly: boolean
  readonly runningDiagnostics: boolean
  readonly diagnosticSnapshot: DiagnosticSnapshot | null
  readonly onRunDiagnostics: () => Promise<void>
  readonly onSubmitTicket: (payload: {
    readonly category: TicketCategory
    readonly priority: TicketSeverity
    readonly subject: string
    readonly body: string
    readonly idempotencyKey: string
    readonly attachedSnapshotCode: string | null
  }) => Promise<TicketSubmitOutcome>
}

function makeTicketIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  return `tkt-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
}

export function DiagnosticsTicketSection({
  locale,
  copy,
  readOnly,
  runningDiagnostics,
  diagnosticSnapshot,
  onRunDiagnostics,
  onSubmitTicket,
}: DiagnosticsTicketSectionProps) {
  const tDiag = copy.diagnostics
  const tTicket = copy.ticket
  const baseId = useId()

  const subjectId = `${baseId}-ticket-subject`
  const subjectHintId = `${baseId}-ticket-subject-hint`
  const subjectErrorId = `${baseId}-ticket-subject-error`
  const severityId = `${baseId}-ticket-severity`
  const severityErrorId = `${baseId}-ticket-severity-error`
  const categoryId = `${baseId}-ticket-category`
  const descId = `${baseId}-ticket-desc`
  const descHintId = `${baseId}-ticket-desc-hint`
  const descErrorId = `${baseId}-ticket-desc-error`
  const attachId = `${baseId}-ticket-attach`

  const [subject, setSubject] = useState('')
  const [severity, setSeverity] = useState<TicketSeverity>('NORMAL')
  const [category, setCategory] = useState<TicketCategory>('GENERAL')
  const [description, setDescription] = useState('')
  const [attachSnapshot, setAttachSnapshot] = useState(false)

  const [subjectTouched, setSubjectTouched] = useState(false)
  const [descTouched, setDescTouched] = useState(false)
  const [submitAttempted, setSubmitAttempted] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitState, setSubmitState] = useState<'idle' | 'error' | 'degraded'>('idle')
  const [receipt, setReceipt] = useState<TicketReceiptRecord | null>(null)

  const subjectRef = useRef<HTMLInputElement>(null)
  const descRef = useRef<HTMLTextAreaElement>(null)
  const submitInFlightRef = useRef(false)
  const activeDraftKeyRef = useRef<{ fingerprint: string; key: string } | null>(null)
  const lastAutoAttachedCodeRef = useRef<string | null>(null)

  // 生成新诊断快照后默认自动勾选附带脱敏快照
  useEffect(() => {
    if (diagnosticSnapshot && diagnosticSnapshot.snapshotCode !== lastAutoAttachedCodeRef.current) {
      lastAutoAttachedCodeRef.current = diagnosticSnapshot.snapshotCode
      setAttachSnapshot(true)
    }
  }, [diagnosticSnapshot])

  const validation = validateTicketDraft({
    subject,
    description,
    severity,
    category,
  })

  const showSubjectError = (subjectTouched || submitAttempted) && !validation.subjectValid
  const showDescError = (descTouched || submitAttempted) && !validation.descriptionValid
  const showSeverityError = submitAttempted && !validation.severityValid

  const probeStatusLabel = (status: DiagnosticProbeStatus): string => {
    switch (status) {
      case 'ready':
        return tDiag.statusReady
      case 'degraded':
        return tDiag.statusDegraded
      case 'unconfigured':
        return tDiag.statusUnconfigured
      case 'forbidden':
        return tDiag.statusForbidden
      default:
        return tDiag.statusUnreachable
    }
  }

  const probeStatusTone = (status: DiagnosticProbeStatus): string => {
    switch (status) {
      case 'ready':
        return 'border-ok/25 bg-ok-soft text-ok'
      case 'unconfigured':
        return 'border-info/25 bg-info-soft text-info'
      case 'forbidden':
      case 'degraded':
        return 'border-warn/25 bg-warn-soft text-warn'
      default:
        return 'border-danger/30 bg-danger-soft text-danger'
    }
  }

  const markDraftEdited = () => {
    activeDraftKeyRef.current = null
    if (submitState !== 'idle') {
      setSubmitState('idle')
    }
  }

  const executeTicketSubmission = async () => {
    if (readOnly || submitInFlightRef.current) return
    setSubmitAttempted(true)

    const currentValidation = validateTicketDraft({
      subject,
      description,
      severity,
      category,
    })

    if (!currentValidation.valid) {
      if (!currentValidation.subjectValid) {
        subjectRef.current?.focus()
      } else if (!currentValidation.descriptionValid) {
        descRef.current?.focus()
      }
      return
    }

    const cleanSubject = sanitizeDiagnosticText(subject.trim()).slice(0, 200)
    const shouldAttach = Boolean(attachSnapshot && diagnosticSnapshot)
    const composedBody = composeTicketSubmissionBody(description, diagnosticSnapshot, shouldAttach)
    const attachedCode = shouldAttach && diagnosticSnapshot ? diagnosticSnapshot.snapshotCode : null
    const fingerprint = `${category}|${severity}|${cleanSubject}|${composedBody}`

    if (!activeDraftKeyRef.current || activeDraftKeyRef.current.fingerprint !== fingerprint) {
      activeDraftKeyRef.current = {
        fingerprint,
        key: makeTicketIdempotencyKey(),
      }
    }
    const idempotencyKey = activeDraftKeyRef.current.key

    submitInFlightRef.current = true
    setSubmitting(true)
    setSubmitState('idle')

    try {
      const outcome = await onSubmitTicket({
        category,
        priority: severity,
        subject: cleanSubject,
        body: composedBody,
        idempotencyKey,
        attachedSnapshotCode: attachedCode,
      })

      if (outcome.kind === 'success') {
        setReceipt(outcome.receipt)
        setSubmitState('idle')
        return
      }
      if (outcome.kind === 'degraded') {
        setSubmitState('degraded')
        return
      }
      if (outcome.kind === 'error') {
        setSubmitState('error')
      }
    } finally {
      submitInFlightRef.current = false
      setSubmitting(false)
    }
  }

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void executeTicketSubmission()
  }

  const handleResetNewTicket = () => {
    activeDraftKeyRef.current = null
    setSubject('')
    setDescription('')
    setSeverity('NORMAL')
    setCategory('GENERAL')
    setSubjectTouched(false)
    setDescTouched(false)
    setSubmitAttempted(false)
    setSubmitState('idle')
    setReceipt(null)
  }

  return (
    <div className="min-w-0 space-y-6">
      {/* 3. 一键站内自助诊断快照 */}
      <section
        data-slot="self-diagnostics-panel"
        aria-labelledby={`${baseId}-diagnostics-heading`}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 grow basis-64 space-y-1">
            <h2 id={`${baseId}-diagnostics-heading`} className="type-h2 text-ink">
              {tDiag.heading}
            </h2>
            <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">{tDiag.description}</p>
          </div>

          <Button
            type="button"
            variant="default"
            data-action="run-diagnostics"
            disabled={runningDiagnostics}
            aria-busy={runningDiagnostics ? 'true' : undefined}
            onClick={() => void onRunDiagnostics()}
            className="min-h-11 shrink-0"
          >
            {runningDiagnostics ? tDiag.runningButton : tDiag.runButton}
          </Button>
        </div>

        <p className="rounded-[var(--radius-control)] border border-info/20 bg-info-soft/50 px-3.5 py-2.5 text-xs leading-5 text-ink-muted">
          {tDiag.privacyNote}
        </p>

        {!diagnosticSnapshot ? (
          <div data-slot="diagnostics-empty" className="rounded-[var(--radius-control)] border border-dashed border-line bg-canvas px-4 py-5 text-center">
            <p className="text-sm text-ink-muted">{tDiag.emptyPrompt}</p>
          </div>
        ) : (
          <div className="min-w-0 space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div data-diagnostic-card="session" className="min-w-0 space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-ink">{tDiag.cardSessionTitle}</span>
                  <span className="rounded bg-surface-muted px-2 py-0.5 font-mono text-xs text-ink-muted">{diagnosticSnapshot.workspaceRef}</span>
                </div>
                <p className="text-xs text-ink-muted">{tDiag.cardSessionDesc}</p>
                <p className="font-mono text-xs text-ink [overflow-wrap:anywhere]">
                  {diagnosticSnapshot.accountRef} · {copy.sessions.activeCountBadge}: {diagnosticSnapshot.activeSessionCount}
                </p>
              </div>

              <div data-diagnostic-card="network" className="min-w-0 space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-ink">{tDiag.cardNetworkTitle}</span>
                  <span className={`rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${probeStatusTone(diagnosticSnapshot.healthStatus)}`}>
                    {probeStatusLabel(diagnosticSnapshot.healthStatus)}
                  </span>
                </div>
                <p className="text-xs text-ink-muted">{tDiag.cardNetworkDesc}</p>
                <p className="text-xs text-ink">
                  {diagnosticSnapshot.online ? tDiag.onlineYes : tDiag.onlineNo}
                  {diagnosticSnapshot.healthLatencyMs !== null ? ` · ${Math.max(0, Math.round(diagnosticSnapshot.healthLatencyMs))} ms` : ''}
                </p>
              </div>

              <div data-diagnostic-card="domain-release" className="min-w-0 space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-ink">{tDiag.cardDomainReleaseTitle}</span>
                  <span
                    className={`rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${probeStatusTone(diagnosticSnapshot.domainsStatus)}`}
                  >
                    {probeStatusLabel(diagnosticSnapshot.domainsStatus)}
                  </span>
                </div>
                <p className="text-xs text-ink-muted">{tDiag.cardDomainReleaseDesc}</p>
                <p className="text-xs text-ink [overflow-wrap:anywhere]">
                  {tDiag.domainCountLabel}: {diagnosticSnapshot.boundDomainCount ?? tDiag.notAvailableText} · {tDiag.latestReleaseLabel}:{' '}
                  {diagnosticSnapshot.latestReleaseCode ?? tDiag.notAvailableText}
                </p>
              </div>

              <div data-diagnostic-card="environment" className="min-w-0 space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-ink">{tDiag.cardEnvironmentTitle}</span>
                  <span className="rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-0.5 text-xs text-ink-muted">
                    {diagnosticSnapshot.webauthnCapability === 'supported' ? copy.webauthn.capabilitySupportedBadge : copy.webauthn.capabilityUnsupportedBadge}
                  </span>
                </div>
                <p className="text-xs text-ink-muted">{tDiag.cardEnvironmentDesc}</p>
                <p className="text-xs text-ink [overflow-wrap:anywhere]">
                  {diagnosticSnapshot.browserSummary} · {diagnosticSnapshot.osSummary}
                </p>
              </div>
            </div>

            <div data-slot="diagnostic-snapshot-preview" className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink">{tDiag.snapshotHeading}</span>
                <span className="font-mono text-xs text-ink-muted">
                  {tDiag.snapshotCodeLabel}: {diagnosticSnapshot.snapshotCode} · {tDiag.capturedAtLabel}:{' '}
                  <ReaderTime value={formatSessionTimestamp(diagnosticSnapshot.capturedAt, locale, diagnosticSnapshot.capturedAt)} />
                </span>
              </div>
              <pre className="min-w-0 overflow-x-auto whitespace-pre-wrap rounded bg-surface p-3 font-mono text-xs leading-5 text-ink [overflow-wrap:anywhere]">
                {diagnosticSnapshot.summaryText}
              </pre>
            </div>
          </div>
        )}
      </section>

      {/* 4. 附带诊断快照提交技术支持工单 */}
      <section
        data-slot="support-ticket-panel"
        aria-labelledby={`${baseId}-ticket-heading`}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
      >
        <div className="min-w-0 space-y-1">
          <h2 id={`${baseId}-ticket-heading`} className="type-h2 text-ink">
            {tTicket.heading}
          </h2>
          <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">{tTicket.description}</p>
        </div>

        {receipt ? (
          <div
            role="status"
            data-slot="ticket-receipt"
            className="space-y-3 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft p-4 text-sm text-ink"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium text-ok">{tTicket.receiptTitle}</p>
              <span className="rounded bg-surface px-2.5 py-1 font-mono text-xs font-semibold text-ink">
                {tTicket.receiptCodeLabel}: {receipt.ticketCode}
              </span>
            </div>
            <p className="text-xs text-ink-muted">
              {tTicket.receiptStatusLabel}: {tTicket.statusOpen} ·{' '}
              {receipt.attachedSnapshotCode ? `${tTicket.receiptSnapshotAttached} (${receipt.attachedSnapshotCode})` : tTicket.receiptSnapshotNone}
            </p>
            <div>
              <Button type="button" variant="outline" data-action="reset-ticket-draft" onClick={handleResetNewTicket} className="min-h-11">
                {tTicket.resetDraftButton}
              </Button>
            </div>
          </div>
        ) : null}

        {submitState === 'error' ? (
          <div
            role="alert"
            data-slot="ticket-submit-error"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="font-medium">{tTicket.submitErrorTitle}</p>
              <p className="text-xs text-ink-muted">{tTicket.submitErrorBody}</p>
            </div>
            <Button
              type="button"
              variant="outline"
              data-action="retry-ticket"
              disabled={readOnly || submitting}
              onClick={() => void executeTicketSubmission()}
              className="min-h-11"
            >
              {tTicket.retryButton}
            </Button>
          </div>
        ) : null}

        {submitState === 'degraded' ? (
          <div
            role="status"
            data-slot="ticket-degraded-notice"
            className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/60 px-4 py-3 text-sm text-ink"
          >
            <p className="font-medium text-warn">{tTicket.degradedNoticeTitle}</p>
            <p className="mt-1 text-xs leading-5 text-ink-muted">{tTicket.degradedNoticeBody}</p>
          </div>
        ) : null}

        <form data-slot="support-ticket-form" noValidate onSubmit={handleFormSubmit} className="min-w-0 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor={subjectId} className="block text-sm font-medium text-ink">
              {tTicket.subjectLabel}
            </label>
            <input
              ref={subjectRef}
              id={subjectId}
              data-field="ticket-subject"
              type="text"
              maxLength={200}
              disabled={readOnly || submitting}
              value={subject}
              onChange={(event) => {
                setSubject(event.target.value)
                markDraftEdited()
              }}
              onBlur={() => {
                if (subject.length > 0) setSubjectTouched(true)
              }}
              placeholder={tTicket.subjectPlaceholder}
              aria-invalid={showSubjectError ? 'true' : 'false'}
              aria-describedby={showSubjectError ? `${subjectHintId} ${subjectErrorId}` : subjectHintId}
              className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle aria-invalid:border-danger disabled:opacity-55"
            />
            <p id={subjectHintId} className="text-xs text-ink-muted">
              {tTicket.subjectHint}
            </p>
            {showSubjectError ? (
              <p id={subjectErrorId} data-slot="ticket-subject-error" role="alert" className="text-xs font-medium text-danger">
                {tTicket.subjectError}
              </p>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor={severityId} className="block text-sm font-medium text-ink">
                {tTicket.severityLabel}
              </label>
              <select
                id={severityId}
                data-field="ticket-severity"
                disabled={readOnly || submitting}
                value={severity}
                onChange={(event) => {
                  setSeverity(event.target.value as TicketSeverity)
                  markDraftEdited()
                }}
                aria-invalid={showSeverityError ? 'true' : 'false'}
                aria-describedby={showSeverityError ? severityErrorId : undefined}
                className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink disabled:opacity-55"
              >
                <option value="LOW">{tTicket.severityLow}</option>
                <option value="NORMAL">{tTicket.severityNormal}</option>
                <option value="HIGH">{tTicket.severityHigh}</option>
                <option value="URGENT">{tTicket.severityUrgent}</option>
              </select>
              {showSeverityError ? (
                <p id={severityErrorId} data-slot="ticket-severity-error" role="alert" className="text-xs font-medium text-danger">
                  {tTicket.severityError}
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <label htmlFor={categoryId} className="block text-sm font-medium text-ink">
                {tTicket.categoryLabel}
              </label>
              <select
                id={categoryId}
                data-field="ticket-category"
                disabled={readOnly || submitting}
                value={category}
                onChange={(event) => {
                  setCategory(event.target.value as TicketCategory)
                  markDraftEdited()
                }}
                className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink disabled:opacity-55"
              >
                <option value="GENERAL">{tTicket.categoryGeneral}</option>
                <option value="SITE">{tTicket.categorySite}</option>
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor={descId} className="block text-sm font-medium text-ink">
              {tTicket.descriptionLabel}
            </label>
            <textarea
              ref={descRef}
              id={descId}
              data-field="ticket-description"
              rows={4}
              maxLength={4000}
              disabled={readOnly || submitting}
              value={description}
              onChange={(event) => {
                setDescription(event.target.value)
                markDraftEdited()
              }}
              onBlur={() => {
                if (description.length > 0) setDescTouched(true)
              }}
              placeholder={tTicket.descriptionPlaceholder}
              aria-invalid={showDescError ? 'true' : 'false'}
              aria-describedby={showDescError ? `${descHintId} ${descErrorId}` : descHintId}
              className="ui-interactive block min-h-11 min-h-28 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm leading-5 text-ink placeholder:text-ink-subtle aria-invalid:border-danger disabled:opacity-55"
            />
            <p id={descHintId} className="text-xs text-ink-muted">
              {tTicket.descriptionHint}
            </p>
            {showDescError ? (
              <p id={descErrorId} data-slot="ticket-description-error" role="alert" className="text-xs font-medium text-danger">
                {tTicket.descriptionError}
              </p>
            ) : null}
          </div>

          <div className="space-y-1">
            <label
              htmlFor={attachId}
              data-slot="ticket-attach-snapshot-label"
              className="ui-interactive flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2 text-sm text-ink"
            >
              <input
                id={attachId}
                data-field="ticket-attach-snapshot"
                type="checkbox"
                checked={Boolean(attachSnapshot && diagnosticSnapshot)}
                disabled={readOnly || submitting || !diagnosticSnapshot}
                onChange={(event) => {
                  setAttachSnapshot(event.target.checked)
                  markDraftEdited()
                }}
                className="size-4 shrink-0 rounded border-line-strong accent-[var(--color-ink)]"
              />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{tTicket.attachSnapshotLabel}</span>
            </label>
            {!diagnosticSnapshot ? <p className="text-xs text-ink-muted">{tTicket.attachSnapshotEmptyHint}</p> : null}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
            <Button
              type="submit"
              variant="default"
              data-action="submit-ticket"
              disabled={readOnly || submitting}
              aria-busy={submitting ? 'true' : undefined}
              className="min-h-11"
            >
              {submitting ? tTicket.submittingButton : tTicket.submitButton}
            </Button>
          </div>
        </form>
      </section>
    </div>
  )
}
