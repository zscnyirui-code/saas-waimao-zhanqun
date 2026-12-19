'use client'

// RM08 native <dialog> customer handover modal (MWG: dialog, forms, accessibility, form-factor-adaptation).
// Uses native <dialog> + showModal() top-layer rendering without redundant role="dialog" or aria-modal.
// Includes field validation, synchronous duplicate-submit guard, native cancel (Esc) dismissal with focus return,
// and honest 200 / 500 / 404-501 feedback while preserving user input on failure.
import { type FormEvent, type PointerEvent, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import type zhCN from './messages.zh-CN.json'
import type { HandoverMemberOption, MobileContactItem } from './mobile-lists-model'

type MobileListsCopy = typeof zhCN

type HandoverSubmitFeedback = { readonly kind: 'unconnected' } | { readonly kind: 'error'; readonly message: string } | null

function isPointerOutsideDialog(clientX: number, clientY: number, rect: DOMRect): boolean {
  return clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom
}

export interface HandoverSuccessPayload {
  readonly contactRawId: string
  readonly contactName: string
  readonly assigneeDisplayName: string
}

export interface CustomerHandoverDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly copy: MobileListsCopy
  readonly contact: MobileContactItem | null
  readonly members: readonly HandoverMemberOption[]
  readonly onHandoverSuccess: (result: HandoverSuccessPayload) => void
}

export function CustomerHandoverDialog({ open, onOpenChange, copy, contact, members, onHandoverSuccess }: CustomerHandoverDialogProps) {
  const titleId = useId()
  const descId = useId()
  const assigneeSelectId = useId()
  const assigneeErrorId = useId()
  const noteInputId = useId()
  const noteHintId = useId()
  const noteErrorId = useId()

  const dialogRef = useRef<HTMLDialogElement>(null)
  const selectRef = useRef<HTMLSelectElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const invokerRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)
  const pressedOutsideRef = useRef(false)
  const submittingRef = useRef(false)

  const [selectedOptionKey, setSelectedOptionKey] = useState('')
  const [noteText, setNoteText] = useState('')
  const [assigneeError, setAssigneeError] = useState<string | null>(null)
  const [noteError, setNoteError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [feedback, setFeedback] = useState<HandoverSubmitFeedback>(null)

  const contactKey = contact?.rawId ?? ''

  // Reset form state whenever a fresh dialog session opens for a contact.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset fields when opening for a contact
  useEffect(() => {
    if (open) {
      setSelectedOptionKey('')
      setNoteText('')
      setAssigneeError(null)
      setNoteError(null)
      setFeedback(null)
      setSubmitting(false)
      submittingRef.current = false
    }
  }, [open, contactKey])

  // Manage native <dialog> top-layer modal lifecycle and focus return.
  useEffect(() => {
    const dlg = dialogRef.current
    if (!dlg) return

    if (open && !wasOpenRef.current) {
      invokerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      wasOpenRef.current = true
      if (!dlg.open) {
        if (typeof dlg.showModal === 'function') {
          try {
            dlg.showModal()
          } catch {
            dlg.setAttribute('open', '')
          }
        } else {
          dlg.setAttribute('open', '')
        }
      }
      selectRef.current?.focus()
      return
    }

    if (!open && wasOpenRef.current) {
      wasOpenRef.current = false
      if (dlg.open) {
        if (typeof dlg.close === 'function') {
          try {
            dlg.close()
          } catch {
            dlg.removeAttribute('open')
          }
        } else {
          dlg.removeAttribute('open')
        }
      } else {
        dlg.removeAttribute('open')
      }
      const invoker = invokerRef.current
      invokerRef.current = null
      if (invoker?.isConnected) {
        invoker.focus()
      }
    }
  }, [open])

  function requestClose() {
    if (submittingRef.current || submitting || !open) return
    onOpenChange(false)
  }

  function handlePointerDown(event: PointerEvent<HTMLDialogElement>) {
    const dlg = dialogRef.current
    if (!dlg) return
    const rect = dlg.getBoundingClientRect()
    pressedOutsideRef.current = rect.width > 0 && isPointerOutsideDialog(event.clientX, event.clientY, rect)
  }

  function handlePointerUp(event: PointerEvent<HTMLDialogElement>) {
    const dlg = dialogRef.current
    if (!dlg || !pressedOutsideRef.current) return
    pressedOutsideRef.current = false
    const rect = dlg.getBoundingClientRect()
    if (rect.width > 0 && isPointerOutsideDialog(event.clientX, event.clientY, rect)) {
      requestClose()
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submittingRef.current || !contact) return

    const chosenMember = members.find((m) => m.optionKey === selectedOptionKey) ?? null
    if (!chosenMember) {
      setAssigneeError(copy.handover.assigneeRequiredError)
      selectRef.current?.focus()
      return
    }

    const trimmedNote = noteText.trim()
    if (trimmedNote.length < 4) {
      setNoteError(copy.handover.noteRequiredError)
      textareaRef.current?.focus()
      return
    }

    setAssigneeError(null)
    setNoteError(null)
    setFeedback(null)
    submittingRef.current = true
    setSubmitting(true)

    try {
      const response = await fetch(`/api/crm/contacts/${encodeURIComponent(contact.rawId)}/handover`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetAssigneeId: chosenMember.rawId,
          note: trimmedNote,
        }),
      })

      if (response.status === 404 || response.status === 501) {
        setFeedback({ kind: 'unconnected' })
        return
      }
      if (response.status === 403) {
        setFeedback({ kind: 'error', message: copy.handover.forbiddenError })
        return
      }
      if (!response.ok) {
        setFeedback({ kind: 'error', message: copy.handover.submitError })
        return
      }

      submittingRef.current = false
      setSubmitting(false)
      onHandoverSuccess({
        contactRawId: contact.rawId,
        contactName: contact.displayName,
        assigneeDisplayName: chosenMember.displayName,
      })
      onOpenChange(false)
      return
    } catch {
      setFeedback({ kind: 'error', message: copy.handover.submitError })
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  const noteDescribedBy = noteError ? `${noteHintId} ${noteErrorId}` : noteHintId

  return (
    <dialog
      ref={dialogRef}
      data-rm08-handover-dialog=""
      aria-labelledby={titleId}
      aria-describedby={descId}
      onCancel={(event) => {
        event.preventDefault()
        requestClose()
      }}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      className="fixed inset-x-0 bottom-0 top-auto m-0 mx-auto max-h-[85dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-t-[var(--radius-card)] border border-b-0 border-line bg-surface px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] text-ink shadow-[var(--shadow-floating)] backdrop:bg-scrim backdrop:overscroll-contain motion-reduce:animate-none motion-reduce:transition-none"
    >
      <div aria-hidden="true" className="mx-auto mb-2.5 h-1.5 w-10 shrink-0 rounded-full bg-line-strong" />

      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id={titleId} className="type-h3 font-semibold text-ink [overflow-wrap:anywhere]">
            {copy.handover.title}
          </h2>
          <p id={descId} className="text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]">
            {copy.handover.description}
          </p>
        </div>
        <button
          type="button"
          aria-label={copy.handover.closeLabel}
          disabled={submitting}
          onClick={requestClose}
          className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-transparent text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-45"
        >
          <Icon name="x" size={18} />
        </button>
      </div>

      {contact ? (
        <div className="mt-3 space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-ink-muted">{copy.handover.targetCustomerLabel}</span>
            <span className="font-mono text-ink-subtle">{contact.refCode}</span>
          </div>
          <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{contact.displayName}</p>
          <p className="text-ink-muted [overflow-wrap:anywhere]">{contact.companyName ?? copy.contacts.companyFallback}</p>
          <p className="text-ink-muted [overflow-wrap:anywhere]">
            {copy.handover.currentOwnerLabel}: {contact.ownerDisplay ?? copy.contacts.unassigned}
          </p>
        </div>
      ) : null}

      <form method="post" action="/api/crm/contacts/handover" noValidate onSubmit={handleSubmit} className="mt-3.5 space-y-3.5">
        <div className="min-w-0 space-y-1.5">
          <label htmlFor={assigneeSelectId} className="block text-xs font-medium text-ink">
            {copy.handover.assigneeLabel}
          </label>
          <select
            ref={selectRef}
            id={assigneeSelectId}
            name="targetAssignee"
            data-handover-field="assignee"
            required
            value={selectedOptionKey}
            onChange={(event) => {
              setSelectedOptionKey(event.target.value)
              if (assigneeError) setAssigneeError(null)
              if (feedback) setFeedback(null)
            }}
            aria-invalid={assigneeError ? 'true' : 'false'}
            aria-describedby={assigneeError ? assigneeErrorId : undefined}
            className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink aria-invalid:border-danger"
          >
            <option value="">{copy.handover.assigneePlaceholder}</option>
            {members.map((member) => (
              <option key={member.optionKey} value={member.optionKey}>
                {member.roleLabel ? `${member.displayName} (${member.roleLabel})` : member.displayName}
              </option>
            ))}
          </select>
          {assigneeError ? (
            <p id={assigneeErrorId} data-handover-error="assignee" role="alert" className="text-xs text-danger [overflow-wrap:anywhere]">
              {assigneeError}
            </p>
          ) : null}
        </div>

        <div className="min-w-0 space-y-1.5">
          <label htmlFor={noteInputId} className="block text-xs font-medium text-ink">
            {copy.handover.noteLabel}
          </label>
          <p id={noteHintId} className="text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]">
            {copy.handover.noteHint}
          </p>
          <textarea
            ref={textareaRef}
            id={noteInputId}
            name="handoverNote"
            data-handover-field="note"
            rows={3}
            required
            minLength={4}
            maxLength={500}
            placeholder={copy.handover.notePlaceholder}
            value={noteText}
            onChange={(event) => {
              setNoteText(event.target.value)
              if (noteError && event.target.value.trim().length >= 4) setNoteError(null)
              if (feedback) setFeedback(null)
            }}
            aria-invalid={noteError ? 'true' : 'false'}
            aria-describedby={noteDescribedBy}
            className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2.5 text-sm text-ink aria-invalid:border-danger"
          />
          {noteError ? (
            <p id={noteErrorId} data-handover-error="note" role="alert" className="text-xs text-danger [overflow-wrap:anywhere]">
              {noteError}
            </p>
          ) : null}
        </div>

        {feedback?.kind === 'unconnected' ? (
          <div
            role="status"
            data-handover-feedback="unconnected"
            className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2.5 text-xs leading-relaxed text-warn [overflow-wrap:anywhere]"
          >
            {copy.handover.unconnectedNotice}
          </div>
        ) : null}

        {feedback?.kind === 'error' ? (
          <p
            role="alert"
            data-handover-feedback="error"
            className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3 py-2.5 text-xs leading-relaxed text-danger [overflow-wrap:anywhere]"
          >
            {feedback.message}
          </p>
        ) : null}

        <div className="grid grid-cols-1 gap-2 border-t border-line pt-3 sm:grid-cols-2">
          <Button type="button" variant="outline" data-handover-action="cancel" disabled={submitting} onClick={requestClose} className="min-h-11 w-full">
            {copy.handover.cancelAction}
          </Button>
          <Button type="submit" data-handover-action="submit" disabled={submitting} className="min-h-11 w-full">
            {submitting ? copy.handover.submittingAction : copy.handover.submitAction}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
