'use client'

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import {
  CRM_DIRECTORY_ENDPOINTS,
  type NormalizedDirectoryContact,
  type NormalizedDirectoryTeamMember,
  type NormalizedHandoffReceipt,
  normalizeHandoffReceiptPayload,
} from './contacts-directory-model'
import type zhMessages from './messages.zh-CN.json'

export type HandoffDialogCopy = typeof zhMessages.handoffDialog

export interface ContactHandoffDialogProps {
  readonly open: boolean
  readonly activeTenantId: string
  readonly contact: NormalizedDirectoryContact | null
  readonly teamMembers: readonly NormalizedDirectoryTeamMember[]
  readonly copy: HandoffDialogCopy
  readonly onClose: () => void
  readonly onSuccess: (receipt: NormalizedHandoffReceipt) => void
  readonly onForbidden?: () => void
}

export function ContactHandoffDialog({ open, activeTenantId, contact, teamMembers, copy, onClose, onSuccess, onForbidden }: ContactHandoffDialogProps) {
  const baseId = useId()
  const titleId = `crm-handoff-title-${baseId}`
  const descId = `crm-handoff-desc-${baseId}`
  const assigneeSelectId = `crm-handoff-assignee-${baseId}`
  const noteInputId = `crm-handoff-note-${baseId}`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const [toMemberId, setToMemberId] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const shouldOpen = open && contact !== null
  const targetContactId = contact?.id ?? ''
  const targetOwnerId = contact?.ownerId ?? null

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.setAttribute('closedby', busy ? 'none' : 'any')
  }, [busy])

  useEffect(() => {
    if (!shouldOpen || !targetContactId) return
    const firstEligible = teamMembers.find((m) => m.id !== targetOwnerId) ?? teamMembers[0]
    setToMemberId(firstEligible?.id ?? '')
    setNote('')
    setBusy(false)
    setError(null)
  }, [shouldOpen, targetContactId, targetOwnerId, teamMembers])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (shouldOpen) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
    } else if (dialog.open) {
      dialog.close()
    }
  }, [shouldOpen])

  const handleClose = () => {
    if (busy) return
    const dialog = dialogRef.current
    if (dialog?.open) {
      dialog.close()
    }
    onClose()
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!contact || busy) return

    const trimmedMemberId = toMemberId.trim()
    const trimmedNote = note.trim()
    if (!trimmedMemberId || !trimmedNote) {
      setError(copy.validationError)
      return
    }

    setError(null)
    setBusy(true)

    try {
      const response = await fetch(CRM_DIRECTORY_ENDPOINTS.handoffRequest(contact.id), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-tenant-id': activeTenantId,
        },
        body: JSON.stringify({
          toMemberId: trimmedMemberId,
          note: trimmedNote,
        }),
      })

      if (response.status === 403) {
        setBusy(false)
        onForbidden?.()
        onClose()
        return
      }

      if (!response.ok) {
        setBusy(false)
        setError(copy.requestFailedError)
        return
      }

      let payload: unknown = {}
      try {
        payload = await response.json()
      } catch {
        payload = {}
      }

      const selectedMember = teamMembers.find((m) => m.id === trimmedMemberId)
      const receipt = normalizeHandoffReceiptPayload(payload, contact, trimmedMemberId, selectedMember?.displayName ?? '', trimmedNote)
      setBusy(false)
      onSuccess(receipt)
      if (dialogRef.current?.open) {
        dialogRef.current.close()
      }
      onClose()
    } catch {
      setBusy(false)
      setError(copy.requestFailedError)
    }
  }

  return (
    <dialog
      ref={dialogRef}
      data-dialog-kind="contact-handoff"
      aria-labelledby={titleId}
      aria-describedby={descId}
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) handleClose()
      }}
      className="m-auto w-full max-w-lg rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] overscroll-contain backdrop:bg-scrim open:flex open:flex-col max-sm:mb-0 max-sm:mt-auto max-sm:rounded-b-none motion-reduce:animate-none"
    >
      <div className="flex max-h-[85dvh] min-w-0 flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 space-y-1">
            <h2 id={titleId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.title}
            </h2>
            <p id={descId} className="text-sm text-ink-muted [overflow-wrap:anywhere]">
              {copy.description}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label={copy.closeLabel}
            onClick={handleClose}
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-45"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        {contact ? (
          <form onSubmit={handleSubmit} noValidate className="min-w-0 space-y-4 px-5 py-4">
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5 text-xs text-ink-muted [overflow-wrap:anywhere]">
              <span className="font-semibold text-ink">{contact.company}</span> · {contact.contactName} · <span className="font-mono">{contact.shortRef}</span>
            </div>

            {error ? (
              <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger">
                {error}
              </p>
            ) : null}

            <div className="space-y-1.5">
              <label htmlFor={assigneeSelectId} className="block text-sm font-medium text-ink">
                {copy.assigneeLabel}
              </label>
              <select
                id={assigneeSelectId}
                name="toMemberId"
                value={toMemberId}
                disabled={busy}
                onChange={(e) => {
                  setToMemberId(e.target.value)
                  if (error) setError(null)
                }}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink"
              >
                <option value="">{copy.assigneePlaceholder}</option>
                {teamMembers.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.displayName} ({member.shortRef})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor={noteInputId} className="block text-sm font-medium text-ink">
                {copy.noteLabel}
              </label>
              <textarea
                id={noteInputId}
                name="note"
                rows={3}
                disabled={busy}
                placeholder={copy.notePlaceholder}
                value={note}
                aria-invalid={error ? 'true' : undefined}
                onChange={(e) => {
                  setNote(e.target.value)
                  if (error) setError(null)
                }}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              />
            </div>

            <div className="flex flex-col-reverse gap-2 border-t border-line pt-4 sm:flex-row sm:justify-end">
              <Button type="button" variant="outline" disabled={busy} onClick={handleClose} className="ui-press-outline min-h-11">
                {copy.cancel}
              </Button>
              <Button type="submit" data-handoff-submit="true" disabled={busy} aria-busy={busy ? 'true' : undefined} className="ui-press-primary min-h-11">
                {busy ? copy.processing : copy.submit}
              </Button>
            </div>
          </form>
        ) : null}
      </div>
    </dialog>
  )
}
