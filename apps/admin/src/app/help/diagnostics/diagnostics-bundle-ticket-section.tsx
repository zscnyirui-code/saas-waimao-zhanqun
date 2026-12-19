'use client'

import { type FormEvent, type RefObject, useId } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import type { SelfDiagnosticsCopy } from './diagnostics-checks-section'
import {
  DIAGNOSTIC_TICKET_CATEGORIES,
  DIAGNOSTIC_TICKET_PRIORITIES,
  type DiagnosticHttpErrorKind,
  type DiagnosticRedactionResult,
  type DiagnosticTicketCategory,
  type DiagnosticTicketPriority,
} from './self-diagnostics-model'

export type TicketEscalationSubmitState =
  | { readonly status: 'idle' }
  | { readonly status: 'submitting' }
  | { readonly status: 'submitted'; readonly refCode: string; readonly deduplicated: boolean }
  | { readonly status: 'error'; readonly errorKind: DiagnosticHttpErrorKind }

export type TicketSubjectValidationError = 'subject_required' | 'subject_too_long' | 'body_required' | null

export interface DiagnosticsBundleTicketSectionProps {
  readonly copy: SelfDiagnosticsCopy
  readonly merchantNote: string
  readonly bundlePreview: DiagnosticRedactionResult
  readonly copyFeedback: 'idle' | 'copied' | 'failed'
  readonly category: DiagnosticTicketCategory
  readonly priority: DiagnosticTicketPriority
  readonly subject: string
  readonly subjectError: TicketSubjectValidationError
  readonly subjectInputRef: RefObject<HTMLInputElement | null>
  readonly submitState: TicketEscalationSubmitState
  readonly onMerchantNoteChange: (next: string) => void
  readonly onCopyBundle: () => void
  readonly onCategoryChange: (next: DiagnosticTicketCategory) => void
  readonly onPriorityChange: (next: DiagnosticTicketPriority) => void
  readonly onSubjectChange: (next: string) => void
  readonly onSubmitTicket: () => void
}

export function DiagnosticsBundleTicketSection({
  copy,
  merchantNote,
  bundlePreview,
  copyFeedback,
  category,
  priority,
  subject,
  subjectError,
  subjectInputRef,
  submitState,
  onMerchantNoteChange,
  onCopyBundle,
  onCategoryChange,
  onPriorityChange,
  onSubjectChange,
  onSubmitTicket,
}: DiagnosticsBundleTicketSectionProps) {
  const baseId = useId()
  const noteId = `${baseId}-note`
  const noteHintId = `${baseId}-note-hint`
  const priorityId = `${baseId}-priority`
  const subjectId = `${baseId}-subject`
  const subjectHintId = `${baseId}-subject-hint`
  const subjectErrorId = `${baseId}-subject-error`
  const formHeadingId = `${baseId}-ticket-form-heading`

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    onSubmitTicket()
  }

  const redactionBadges = (
    [
      { key: 'email', count: bundlePreview.counts.email, label: copy.bundle.redactionCounts.emailCount },
      { key: 'bearer', count: bundlePreview.counts.bearer, label: copy.bundle.redactionCounts.bearerCount },
      { key: 'token', count: bundlePreview.counts.token, label: copy.bundle.redactionCounts.authItemCount },
      { key: 'phone', count: bundlePreview.counts.phone, label: copy.bundle.redactionCounts.phoneCount },
      { key: 'uuid', count: bundlePreview.counts.uuid, label: copy.bundle.redactionCounts.uuidCount },
    ] as const
  ).filter((item) => item.count > 0)

  return (
    <section
      data-diagnostics-section="bundle-ticket"
      aria-labelledby={`${baseId}-bundle-heading`}
      className="space-y-6 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="space-y-1">
        <h2 id={`${baseId}-bundle-heading`} className="type-h2 text-ink">
          {copy.bundle.heading}
        </h2>
        <p className="type-body text-ink-muted">{copy.bundle.description}</p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Left column: Note input & auto-redacted bundle preview */}
        <div className="min-w-0 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor={noteId} className="block text-sm font-medium text-ink">
              {copy.bundle.noteLabel}
            </label>
            <p id={noteHintId} className="text-xs text-ink-muted">
              {copy.bundle.noteHint}
            </p>
            <textarea
              id={noteId}
              name="diagnosticNote"
              rows={4}
              data-diagnostics-input="note"
              value={merchantNote}
              onChange={(event) => onMerchantNoteChange(event.target.value)}
              placeholder={copy.bundle.notePlaceholder}
              aria-describedby={noteHintId}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>

          <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold text-ink">{copy.bundle.previewLabel}</p>
              <Button type="button" variant="outline" data-diagnostics-action="copy-bundle" onClick={onCopyBundle} className="ui-press-outline min-h-11">
                {copy.bundle.copyAction}
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-medium text-ink-muted">{copy.bundle.redactionSummaryLabel}:</span>
              {redactionBadges.length > 0 ? (
                redactionBadges.map((badge) => (
                  <span
                    key={badge.key}
                    data-redaction-stat={badge.key}
                    className="inline-flex items-center rounded-full bg-warn-soft px-2.5 py-0.5 font-medium tabular-nums text-warn"
                  >
                    {`${badge.label}: ${badge.count}`}
                  </span>
                ))
              ) : (
                <span className="text-ink-muted">{copy.bundle.redactionClean}</span>
              )}
            </div>

            {copyFeedback === 'copied' ? (
              <p role="status" className="flex items-center gap-1.5 text-xs font-medium text-ok">
                <Icon name="check" size={14} />
                <span>{copy.bundle.copiedFeedback}</span>
              </p>
            ) : copyFeedback === 'failed' ? (
              <p role="alert" className="flex items-center gap-1.5 text-xs font-medium text-warn">
                <Icon name="alertTriangle" size={14} />
                <span>{copy.bundle.copyFailedFeedback}</span>
              </p>
            ) : null}

            <pre
              data-diagnostics-bundle="preview"
              className="max-h-72 overflow-auto whitespace-pre-wrap rounded-[var(--radius-control)] border border-line bg-surface p-3 font-mono text-xs text-ink [overflow-wrap:anywhere]"
            >
              {bundlePreview.redactedText}
            </pre>
          </div>
        </div>

        {/* Right column: One-click POST /api/support/tickets escalation form */}
        <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          <form method="POST" action="/api/support/tickets" aria-labelledby={formHeadingId} onSubmit={handleFormSubmit} className="space-y-4">
            <div className="space-y-1">
              <h3 id={formHeadingId} className="text-base font-semibold text-ink">
                {copy.ticket.formHeading}
              </h3>
              <p className="text-xs text-ink-muted">{copy.ticket.formDescription}</p>
            </div>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-ink">{copy.ticket.categoryLegend}</legend>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {DIAGNOSTIC_TICKET_CATEGORIES.map((cat) => {
                  const radioId = `${baseId}-cat-${cat.toLowerCase()}`
                  const selected = category === cat
                  return (
                    <div
                      key={cat}
                      className={`flex min-h-11 items-center gap-2.5 rounded-[var(--radius-control)] border px-3 py-2 ${
                        selected ? 'border-brand bg-brand-soft text-ink' : 'border-line-strong bg-surface text-ink'
                      }`}
                    >
                      <input id={radioId} type="radio" name="category" value={cat} checked={selected} onChange={() => onCategoryChange(cat)} />
                      <label htmlFor={radioId} className="flex min-h-11 flex-1 cursor-pointer items-center text-sm font-medium">
                        {copy.ticket.categories[cat]}
                      </label>
                    </div>
                  )
                })}
              </div>
            </fieldset>

            <div className="space-y-1.5">
              <label htmlFor={priorityId} className="block text-sm font-medium text-ink">
                {copy.ticket.priorityLabel}
              </label>
              <select
                id={priorityId}
                name="priority"
                value={priority}
                onChange={(event) => onPriorityChange(event.target.value as DiagnosticTicketPriority)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
              >
                {DIAGNOSTIC_TICKET_PRIORITIES.map((prio) => (
                  <option key={prio} value={prio}>
                    {copy.ticket.priorities[prio]}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor={subjectId} className="block text-sm font-medium text-ink">
                {copy.ticket.subjectLabel}
              </label>
              <p id={subjectHintId} className="text-xs text-ink-muted">
                {copy.ticket.subjectHint}
              </p>
              <input
                ref={subjectInputRef}
                id={subjectId}
                name="subject"
                type="text"
                data-diagnostics-input="subject"
                maxLength={200}
                value={subject}
                onChange={(event) => onSubjectChange(event.target.value)}
                placeholder={copy.ticket.subjectPlaceholder}
                aria-invalid={subjectError ? 'true' : undefined}
                aria-describedby={subjectError ? `${subjectHintId} ${subjectErrorId}` : subjectHintId}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
              />
              {subjectError ? (
                <p id={subjectErrorId} role="alert" className="flex items-center gap-1.5 text-sm font-medium text-danger">
                  <Icon name="alertTriangle" size={16} className="shrink-0" />
                  <span>{copy.ticket.validation[subjectError]}</span>
                </p>
              ) : null}
            </div>

            {submitState.status === 'error' ? (
              <div role="alert" className="flex items-start gap-2 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3">
                <Icon name="alertTriangle" size={16} className="mt-0.5 shrink-0 text-danger" />
                <p className="text-sm text-danger">{copy.ticket.errors[submitState.errorKind]}</p>
              </div>
            ) : null}

            {submitState.status === 'submitted' ? (
              <div
                role="status"
                data-diagnostics-ticket-receipt={submitState.refCode}
                className="space-y-2 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-3.5 text-sm"
              >
                <div className="flex items-center gap-2 font-semibold text-ok">
                  <Icon name="check" size={16} className="shrink-0" />
                  <span>{submitState.deduplicated ? copy.ticket.receipt.deduplicatedHeading : copy.ticket.receipt.heading}</span>
                </div>
                <dl className="grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <dt className="text-ink-muted">{copy.ticket.receipt.refLabel}</dt>
                    <dd className="mt-0.5 font-mono font-semibold text-ink">{submitState.refCode}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-muted">{copy.ticket.receipt.statusLabel}</dt>
                    <dd className="mt-0.5 font-medium text-ink">{copy.ticket.receipt.statusOpen}</dd>
                  </div>
                </dl>
                <p className="text-xs text-ink-muted">{copy.ticket.receipt.bodyHint}</p>
              </div>
            ) : null}

            <Button
              type="submit"
              data-diagnostics-action="submit-ticket"
              disabled={submitState.status === 'submitting'}
              aria-busy={submitState.status === 'submitting'}
              className="ui-press-primary min-h-11 w-full"
            >
              {submitState.status === 'submitting' ? copy.ticket.submittingAction : copy.ticket.submitAction}
            </Button>
          </form>
        </div>
      </div>
    </section>
  )
}
