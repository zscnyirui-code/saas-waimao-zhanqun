'use client'

import { type FormEvent, useEffect, useId, useRef } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import type { MembersAuditMessages, NormalizedWorkspaceMember } from './members-audit-model'

export interface RemoveMemberStepUpDialogProps {
  readonly open: boolean
  readonly targetMember: NormalizedWorkspaceMember | null
  readonly copy: MembersAuditMessages['removeDialog']
  readonly code: string
  readonly onCodeChange: (value: string) => void
  readonly errorMessage: string | null
  readonly submitting: boolean
  readonly onClose: () => void
  readonly onConfirm: () => void
  readonly codeRequired?: boolean
}

export function RemoveMemberStepUpDialog({
  open,
  targetMember,
  copy,
  code,
  onCodeChange,
  errorMessage,
  submitting,
  onClose,
  onConfirm,
  codeRequired = true,
}: RemoveMemberStepUpDialogProps) {
  const uid = useId()
  const titleId = `remove-member-title-${uid}`
  const descId = `remove-member-desc-${uid}`
  const codeInputId = `remove-member-code-${uid}`
  const codeHintId = `remove-member-hint-${uid}`
  const codeErrId = `remove-member-err-${uid}`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const submittingRef = useRef(submitting)
  const onCloseRef = useRef(onClose)
  submittingRef.current = submitting
  onCloseRef.current = onClose

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      if (!dialog.open && typeof dialog.showModal === 'function') {
        dialog.showModal()
      }
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open])

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting) return
    onConfirm()
  }

  return (
    <dialog
      ref={dialogRef}
      data-dialog="remove-member-confirm"
      aria-labelledby={titleId}
      aria-describedby={descId}
      onCancel={(event) => {
        event.preventDefault()
        if (!submittingRef.current) onCloseRef.current()
      }}
      className="m-auto w-full max-w-lg rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] open:flex open:flex-col motion-reduce:animate-none"
    >
      <form onSubmit={handleSubmit} noValidate className="flex max-h-[88dvh] min-w-0 flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 space-y-1">
            <h2 id={titleId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.title}
            </h2>
            <p id={descId} className="type-body text-ink-muted [overflow-wrap:anywhere]">
              {copy.description}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={submitting}
            aria-label={copy.closeAriaLabel}
            onClick={() => {
              if (!submitting) onClose()
            }}
            className="min-h-11 min-w-11"
          >
            <Icon name="x" size={16} />
          </Button>
        </div>

        <div className="min-w-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {targetMember ? (
            <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-2.5 text-sm text-ink">
              <span className="font-medium text-ink-muted">{copy.targetLabel}: </span>
              <span className="font-semibold">{targetMember.name}</span>{' '}
              <span className="font-mono text-xs text-ink-muted">
                ({targetMember.maskedEmail} · {targetMember.shortRef})
              </span>
            </div>
          ) : null}

          {codeRequired ? (
            <div className="space-y-1.5">
              <label htmlFor={codeInputId} className="block text-sm font-medium text-ink">
                {copy.codeLabel}
              </label>
              <input
                id={codeInputId}
                name="removeStepUpCode"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                disabled={submitting}
                value={code}
                placeholder={copy.codePlaceholder}
                aria-invalid={errorMessage ? 'true' : 'false'}
                aria-describedby={errorMessage ? `${codeHintId} ${codeErrId}` : codeHintId}
                onChange={(event) => onCodeChange(event.target.value)}
                className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 font-mono text-sm tracking-widest text-ink"
              />
              <p id={codeHintId} className="text-xs text-ink-muted">
                {copy.codeHint}
              </p>
            </div>
          ) : null}

          {errorMessage ? (
            <p
              id={codeErrId}
              role="alert"
              data-slot="remove-dialog-error"
              className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger"
            >
              {errorMessage}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-end">
          <Button
            type="button"
            variant="outline"
            data-action="cancel-remove-member"
            disabled={submitting}
            onClick={() => {
              if (!submitting) onClose()
            }}
            className="ui-press-outline min-h-11"
          >
            {copy.cancelButton}
          </Button>
          <Button
            type="submit"
            variant="danger"
            data-action="confirm-remove-member"
            disabled={submitting}
            aria-busy={submitting ? 'true' : undefined}
            className="min-h-11"
          >
            {submitting ? copy.confirmingButton : copy.confirmButton}
          </Button>
        </div>
      </form>
    </dialog>
  )
}

export interface AuditExportStepUpDialogProps {
  readonly open: boolean
  readonly copy: MembersAuditMessages['audit']['exportDialog']
  readonly code: string
  readonly onCodeChange: (value: string) => void
  readonly errorMessage: string | null
  readonly submitting: boolean
  readonly onClose: () => void
  readonly onConfirm: () => void
}

export function AuditExportStepUpDialog({ open, copy, code, onCodeChange, errorMessage, submitting, onClose, onConfirm }: AuditExportStepUpDialogProps) {
  const uid = useId()
  const titleId = `export-audit-title-${uid}`
  const descId = `export-audit-desc-${uid}`
  const codeInputId = `export-audit-code-${uid}`
  const codeHintId = `export-audit-hint-${uid}`
  const codeErrId = `export-audit-err-${uid}`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const submittingRef = useRef(submitting)
  const onCloseRef = useRef(onClose)
  submittingRef.current = submitting
  onCloseRef.current = onClose

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      if (!dialog.open && typeof dialog.showModal === 'function') {
        dialog.showModal()
      }
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open])

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting) return
    onConfirm()
  }

  return (
    <dialog
      ref={dialogRef}
      data-dialog="audit-export-stepup"
      aria-labelledby={titleId}
      aria-describedby={descId}
      onCancel={(event) => {
        event.preventDefault()
        if (!submittingRef.current) onCloseRef.current()
      }}
      className="m-auto w-full max-w-lg rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] open:flex open:flex-col motion-reduce:animate-none"
    >
      <form onSubmit={handleSubmit} noValidate className="flex max-h-[88dvh] min-w-0 flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 space-y-1">
            <h2 id={titleId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.title}
            </h2>
            <p id={descId} className="type-body text-ink-muted [overflow-wrap:anywhere]">
              {copy.description}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={submitting}
            aria-label={copy.closeAriaLabel}
            onClick={() => {
              if (!submitting) onClose()
            }}
            className="min-h-11 min-w-11"
          >
            <Icon name="x" size={16} />
          </Button>
        </div>

        <div className="min-w-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="space-y-1.5">
            <label htmlFor={codeInputId} className="block text-sm font-medium text-ink">
              {copy.codeLabel}
            </label>
            <input
              id={codeInputId}
              name="exportStepUpCode"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              disabled={submitting}
              value={code}
              placeholder={copy.codePlaceholder}
              aria-invalid={errorMessage ? 'true' : 'false'}
              aria-describedby={errorMessage ? `${codeHintId} ${codeErrId}` : codeHintId}
              onChange={(event) => onCodeChange(event.target.value)}
              className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 font-mono text-sm tracking-widest text-ink"
            />
            <p id={codeHintId} className="text-xs text-ink-muted">
              {copy.codeHint}
            </p>
          </div>

          {errorMessage ? (
            <p
              id={codeErrId}
              role="alert"
              data-slot="export-stepup-error"
              className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger"
            >
              {errorMessage}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-end">
          <Button
            type="button"
            variant="outline"
            data-action="cancel-export-stepup"
            disabled={submitting}
            onClick={() => {
              if (!submitting) onClose()
            }}
            className="ui-press-outline min-h-11"
          >
            {copy.cancelButton}
          </Button>
          <Button
            type="submit"
            variant="default"
            data-action="confirm-export-stepup"
            disabled={submitting}
            aria-busy={submitting ? 'true' : undefined}
            className="ui-press-primary min-h-11"
          >
            {submitting ? copy.confirmingButton : copy.confirmButton}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
