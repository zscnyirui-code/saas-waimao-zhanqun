'use client'

import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { shownFactValue } from '@/lib/fact-value-text'
import { type AdjudicationConflictGroup, type ConfirmableOutcome, scrubUuidText } from './fact-adjudicate-model'
import type zhCN from './messages.zh-CN.json'

type AdjudicateMessages = typeof zhCN

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function NativeModalFrame({
  open,
  dialogType,
  title,
  subtitle,
  onClose,
  children,
}: {
  open: boolean
  dialogType: 'confirm' | 'reject'
  title: string
  subtitle: string
  onClose: () => void
  children: ReactNode
}) {
  const titleId = useId()
  const descId = useId()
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
        if (typeof dialog.showModal === 'function') dialog.showModal()
        else dialog.setAttribute('open', '')
      }
      if (!dialog.contains(document.activeElement)) {
        const target = dialog.querySelector<HTMLElement>('[data-safe-cancel]') ?? dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)
        target?.focus()
      }
    } else {
      if (dialog.hasAttribute('open')) {
        if (typeof dialog.close === 'function') dialog.close()
        else dialog.removeAttribute('open')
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
      data-adjudicate-dialog={dialogType}
      aria-labelledby={titleId}
      aria-describedby={descId}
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
      className="m-auto w-[min(calc(100%-2rem),32rem)] max-w-full rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] backdrop:bg-scrim"
    >
      <div className="space-y-4 p-5">
        <header className="space-y-1 border-b border-line pb-3">
          <h3 id={titleId} className="type-h2 text-ink">
            {title}
          </h3>
          <p id={descId} className="type-body text-ink-muted">
            {subtitle}
          </p>
        </header>
        {open ? children : null}
      </div>
    </dialog>
  )
}

export function ConfirmAdjudicationDialog({
  open,
  outcome,
  group,
  evidenceRef,
  evidenceFileName,
  submitting,
  copy,
  locale = 'zh-CN',
  onClose,
  onConfirm,
}: {
  open: boolean
  outcome: ConfirmableOutcome | null
  group: AdjudicationConflictGroup | null
  evidenceRef: string
  evidenceFileName: string | null
  submitting: boolean
  copy: AdjudicateMessages
  readonly locale?: string
  onClose: () => void
  onConfirm: () => void
}) {
  const title =
    outcome === 'adopt-b'
      ? copy.confirmDialog.adoptBTitle
      : outcome === 'keep-both'
        ? copy.confirmDialog.keepBothTitle
        : group?.hasValueConflict
          ? copy.confirmDialog.adoptATitle
          : copy.confirmDialog.confirmTitle

  const subtitle =
    outcome === 'adopt-b'
      ? copy.confirmDialog.adoptBSubtitle
      : outcome === 'keep-both'
        ? copy.confirmDialog.keepBothSubtitle
        : group?.hasValueConflict
          ? copy.confirmDialog.adoptASubtitle
          : copy.confirmDialog.confirmSubtitle

  const storedValue =
    outcome === 'adopt-b'
      ? scrubUuidText(group?.sourceB?.valueDisplay)
      : outcome === 'keep-both'
        ? `${shownFactValue(scrubUuidText(group?.sourceA?.valueDisplay), locale)} + ${shownFactValue(scrubUuidText(group?.sourceB?.valueDisplay), locale)}`
        : scrubUuidText(group?.sourceA?.valueDisplay)
  const targetValue = shownFactValue(storedValue, locale)

  const cleanEvidence = [scrubUuidText(evidenceRef, ''), scrubUuidText(evidenceFileName, '')].filter(Boolean).join(' · ')

  return (
    <NativeModalFrame open={open} dialogType="confirm" title={title} subtitle={subtitle} onClose={onClose}>
      <div className="space-y-3 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5 text-sm">
        <div className="space-y-1">
          <p className="type-caption text-ink-muted">{copy.confirmDialog.targetValueLabel}</p>
          <p className="font-medium text-ink [overflow-wrap:anywhere]">{targetValue}</p>
        </div>
        <div className="space-y-1 border-t border-line pt-2.5">
          <p className="type-caption text-ink-muted">{copy.confirmDialog.evidenceSummaryLabel}</p>
          <p className="font-mono text-xs text-ink">{cleanEvidence || copy.confirmDialog.noEvidenceProvided}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-line pt-3.5">
        <Button type="button" variant="outline" data-safe-cancel="" data-dialog-cancel="confirm" disabled={submitting} onClick={onClose} className="min-h-11">
          {copy.confirmDialog.cancel}
        </Button>
        <Button type="button" variant="default" data-dialog-submit="confirm" disabled={submitting} onClick={onConfirm} className="ui-press-primary min-h-11">
          {submitting ? copy.confirmDialog.submitting : copy.confirmDialog.submit}
        </Button>
      </div>
    </NativeModalFrame>
  )
}

export type RejectReasonCode = 'ocr_error' | 'outdated_doc' | 'scope_mismatch' | 'unverifiable'

export function RejectExtractionDialog({
  open,
  copy,
  onClose,
  onSubmitReject,
}: {
  open: boolean
  copy: AdjudicateMessages
  onClose: () => void
  onSubmitReject: (payload: { reason: RejectReasonCode; note: string }) => void
}) {
  const reasonSelectId = useId()
  const noteInputId = useId()
  const errorId = useId()
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const [reason, setReason] = useState<RejectReasonCode>('ocr_error')
  const [note, setNote] = useState('')
  const [noteError, setNoteError] = useState(false)

  useEffect(() => {
    if (open) {
      setReason('ocr_error')
      setNote('')
      setNoteError(false)
    }
  }, [open])

  function handleSubmit() {
    const trimmed = note.trim()
    if (trimmed.length < 4) {
      setNoteError(true)
      noteRef.current?.focus()
      return
    }
    setNoteError(false)
    onSubmitReject({ reason, note: scrubUuidText(trimmed) })
  }

  return (
    <NativeModalFrame open={open} dialogType="reject" title={copy.rejectDialog.title} subtitle={copy.rejectDialog.subtitle} onClose={onClose}>
      <div className="space-y-3.5">
        <div className="space-y-1.5">
          <label htmlFor={reasonSelectId} className="block text-xs font-medium text-ink">
            {copy.rejectDialog.reasonLabel}
          </label>
          <select
            id={reasonSelectId}
            data-reject-reason=""
            value={reason}
            onChange={(e) => setReason(e.target.value as RejectReasonCode)}
            className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink focus:border-brand focus:outline-none"
          >
            <option value="ocr_error">{copy.rejectDialog.reasonOcrError}</option>
            <option value="outdated_doc">{copy.rejectDialog.reasonOutdatedDoc}</option>
            <option value="scope_mismatch">{copy.rejectDialog.reasonScopeMismatch}</option>
            <option value="unverifiable">{copy.rejectDialog.reasonUnverifiable}</option>
          </select>
        </div>

        <div className="space-y-1.5">
          <label htmlFor={noteInputId} className="block text-xs font-medium text-ink">
            {copy.rejectDialog.noteLabel}
          </label>
          <textarea
            ref={noteRef}
            id={noteInputId}
            data-reject-note=""
            rows={3}
            value={note}
            aria-invalid={noteError ? 'true' : undefined}
            aria-describedby={noteError ? errorId : undefined}
            placeholder={copy.rejectDialog.notePlaceholder}
            onChange={(e) => {
              setNote(e.target.value)
              if (noteError && e.target.value.trim().length >= 4) {
                setNoteError(false)
              }
            }}
            className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface p-3 text-sm text-ink placeholder:text-ink-subtle focus:border-brand focus:outline-none"
          />
          {noteError ? (
            <p id={errorId} role="alert" data-reject-error="true" className="text-xs font-medium text-danger">
              {copy.rejectDialog.errorMissingNote}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-line pt-3.5">
          <Button type="button" variant="outline" data-safe-cancel="" data-dialog-cancel="reject" onClick={onClose} className="min-h-11">
            {copy.rejectDialog.cancel}
          </Button>
          <Button type="button" variant="default" data-dialog-submit="reject" onClick={handleSubmit} className="min-h-11">
            {copy.rejectDialog.submit}
          </Button>
        </div>
      </div>
    </NativeModalFrame>
  )
}
