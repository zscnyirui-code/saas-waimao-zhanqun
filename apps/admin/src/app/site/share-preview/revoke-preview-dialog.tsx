'use client'

import { useEffect, useId, useRef } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { PreviewLinkRecord } from './share-preview-model'

export interface RevokePreviewDialogCopy {
  readonly title: string
  readonly description: string
  readonly closeAriaLabel: string
  readonly refLabel: string
  readonly scopeLabel: string
  readonly noteLabel: string
  readonly noteFallback: string
  readonly errorMessage: string
  readonly cancelButton: string
  readonly confirmButton: string
  readonly confirmingButton: string
}

export interface RevokePreviewDialogProps {
  readonly open: boolean
  readonly target: PreviewLinkRecord | null
  readonly scopeText: string
  readonly copy: RevokePreviewDialogCopy
  readonly submitting: boolean
  readonly errorActive: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly onCancel: () => void
  readonly onConfirm: () => void
}

export function RevokePreviewDialog({
  open,
  target,
  scopeText,
  copy,
  submitting,
  errorActive,
  viewportMode = 'auto',
  onCancel,
  onConfirm,
}: RevokePreviewDialogProps) {
  const uid = useId()
  const titleId = `revoke-preview-title-${uid}`
  const descId = `revoke-preview-desc-${uid}`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const pressedOutsideRef = useRef(false)
  const openPropRef = useRef(open)
  const submittingRef = useRef(submitting)
  const onCancelRef = useRef(onCancel)

  openPropRef.current = open
  submittingRef.current = submitting
  onCancelRef.current = onCancel

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.setAttribute('closedby', submitting ? 'none' : 'any')
  }, [submitting])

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

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const handleCancel = (event: Event) => {
      if (submittingRef.current) {
        event.preventDefault()
      }
    }

    const handleClose = () => {
      dialog.returnValue = ''
      if (openPropRef.current) {
        onCancelRef.current()
      }
    }

    const isOutsidePanel = (event: PointerEvent) => {
      const panel = panelRef.current
      if (!panel) return false
      const rect = panel.getBoundingClientRect()
      return rect.width > 0 && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)
    }

    const handlePointerDown = (event: PointerEvent) => {
      pressedOutsideRef.current = !submittingRef.current && isOutsidePanel(event)
    }

    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && !submittingRef.current && isOutsidePanel(event)) {
        dialog.close()
      }
      pressedOutsideRef.current = false
    }

    dialog.addEventListener('cancel', handleCancel)
    dialog.addEventListener('close', handleClose)
    dialog.addEventListener('pointerdown', handlePointerDown)
    dialog.addEventListener('pointerup', handlePointerUp)
    return () => {
      dialog.removeEventListener('cancel', handleCancel)
      dialog.removeEventListener('close', handleClose)
      dialog.removeEventListener('pointerdown', handlePointerDown)
      dialog.removeEventListener('pointerup', handlePointerUp)
    }
  }, [])

  const isForcedMobile = viewportMode === 'mobile'
  const isForcedDesktop = viewportMode === 'desktop'

  return (
    <dialog
      ref={dialogRef}
      data-dialog-kind="revoke-preview-link"
      aria-labelledby={titleId}
      aria-describedby={descId}
      className={cn(
        'max-w-none border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] overscroll-contain backdrop:overflow-hidden backdrop:bg-scrim backdrop:overscroll-contain open:flex open:flex-col motion-reduce:animate-none motion-reduce:transition-none',
        isForcedMobile
          ? 'fixed inset-x-0 bottom-0 top-auto m-0 mx-auto w-full rounded-t-[var(--radius-card)] rounded-b-none border-b-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]'
          : isForcedDesktop
            ? 'm-auto w-[min(32rem,calc(100%-1.5rem))] rounded-[var(--radius-card)]'
            : 'm-auto w-[min(32rem,calc(100%-1.5rem))] rounded-[var(--radius-card)] max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:m-0 max-sm:w-full max-sm:rounded-b-none max-sm:border-b-0 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]',
      )}
    >
      <div ref={panelRef} className="flex max-h-[88dvh] min-w-0 flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 space-y-1">
            <h2 id={titleId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.title}
            </h2>
            <p id={descId} className="type-body text-ink-muted [overflow-wrap:anywhere]">
              {copy.description}
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            aria-label={copy.closeAriaLabel}
            onClick={() => {
              if (!submitting) dialogRef.current?.close()
            }}
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-45"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="min-w-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {target ? (
            <dl className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2 py-2 first:pt-0 last:pb-0">
                <dt className="type-caption text-ink-muted">{copy.refLabel}</dt>
                <dd className="type-body-strong font-mono text-ink [overflow-wrap:anywhere]">{target.displayRef}</dd>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-2 py-2 first:pt-0 last:pb-0">
                <dt className="type-caption text-ink-muted">{copy.scopeLabel}</dt>
                <dd className="type-body-strong text-ink [overflow-wrap:anywhere]">{scopeText}</dd>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-2 py-2 first:pt-0 last:pb-0">
                <dt className="type-caption text-ink-muted">{copy.noteLabel}</dt>
                <dd className="min-w-0 type-body text-ink [overflow-wrap:anywhere]">{target.note ?? copy.noteFallback}</dd>
              </div>
            </dl>
          ) : null}

          {errorActive ? (
            <p
              role="alert"
              data-revoke-error="true"
              className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 type-body text-danger [overflow-wrap:anywhere]"
            >
              {copy.errorMessage}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-end">
          <Button
            type="button"
            variant="outline"
            data-action="cancel-revoke"
            disabled={submitting}
            onClick={() => {
              if (!submitting) dialogRef.current?.close()
            }}
            className="min-h-11"
          >
            {copy.cancelButton}
          </Button>
          <Button
            type="button"
            variant="danger"
            data-action="confirm-revoke"
            disabled={submitting || !target}
            aria-busy={submitting ? 'true' : undefined}
            onClick={onConfirm}
            className="min-h-11"
          >
            {submitting ? copy.confirmingButton : copy.confirmButton}
          </Button>
        </div>
      </div>
    </dialog>
  )
}
