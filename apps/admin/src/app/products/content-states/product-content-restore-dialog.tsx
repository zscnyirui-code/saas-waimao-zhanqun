'use client'

import { useEffect, useRef } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'

export interface ProductContentRestoreDialogCopy {
  readonly title: string
  readonly description: string
  readonly closeAriaLabel: string
  readonly targetSkuLabel: string
  readonly fromDraftLabel: string
  readonly toPublishedLabel: string
  readonly cancelAction: string
  readonly confirmAction: string
}

export interface ProductContentRestoreDialogProps {
  readonly open: boolean
  readonly onOpenChange: (nextOpen: boolean) => void
  readonly onConfirmRestore: () => void
  readonly sku: string
  readonly productTitle: string
  readonly draftVersionTag: string
  readonly publishedVersionTag: string
  readonly copy: ProductContentRestoreDialogCopy
}

export function ProductContentRestoreDialog({
  open,
  onOpenChange,
  onConfirmRestore,
  sku,
  productTitle,
  draftVersionTag,
  publishedVersionTag,
  copy,
}: ProductContentRestoreDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const pressedOutsideRef = useRef(false)
  const onOpenChangeRef = useRef(onOpenChange)

  onOpenChangeRef.current = onOpenChange

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open) {
      if (!dialog.open) {
        previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        }
      }
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const handleClose = () => {
      dialog.returnValue = ''
      onOpenChangeRef.current(false)
      const prev = previousFocusRef.current
      if (prev?.isConnected && document.activeElement !== prev) {
        prev.focus()
      }
    }

    const isOutsidePanel = (event: PointerEvent) => {
      const panel = panelRef.current
      if (!panel) return false
      const rect = panel.getBoundingClientRect()
      return rect.width > 0 && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)
    }

    const handlePointerDown = (event: PointerEvent) => {
      pressedOutsideRef.current = isOutsidePanel(event)
    }

    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && isOutsidePanel(event)) {
        dialog.close()
      }
      pressedOutsideRef.current = false
    }

    dialog.addEventListener('close', handleClose)
    dialog.addEventListener('pointerdown', handlePointerDown)
    dialog.addEventListener('pointerup', handlePointerUp)
    return () => {
      dialog.removeEventListener('close', handleClose)
      dialog.removeEventListener('pointerdown', handlePointerDown)
      dialog.removeEventListener('pointerup', handlePointerUp)
    }
  }, [])

  const titleId = 'restore-published-version-dialog-title'
  const descId = 'restore-published-version-dialog-desc'

  return (
    <dialog
      id="restore-published-version-dialog"
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={descId}
      className="m-auto w-[min(34rem,calc(100%-1.5rem))] max-w-none rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] overscroll-contain backdrop:bg-scrim open:flex open:flex-col max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:m-0 max-sm:w-full max-sm:rounded-b-none max-sm:border-b-0 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))] motion-reduce:animate-none motion-reduce:transition-none"
    >
      <div ref={panelRef} className="flex max-h-[85dvh] min-w-0 flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 space-y-1">
            <h2 id={titleId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.title}
            </h2>
            <p id={descId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
              {copy.description}
            </p>
          </div>
          <button
            type="button"
            data-action="close-restore-dialog"
            aria-label={copy.closeAriaLabel}
            onClick={() => dialogRef.current?.close()}
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="min-w-0 space-y-2.5 overflow-y-auto px-5 py-4">
          <dl className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <dt className="text-ink-muted">{copy.targetSkuLabel}</dt>
              <dd className="font-mono font-medium text-ink [overflow-wrap:anywhere]">
                {sku} · {productTitle}
              </dd>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-line pt-2">
              <dt className="text-ink-muted">{copy.fromDraftLabel}</dt>
              <dd className="font-mono text-warn">{draftVersionTag}</dd>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-line pt-2">
              <dt className="text-ink-muted">{copy.toPublishedLabel}</dt>
              <dd className="font-mono font-medium text-ok">{publishedVersionTag}</dd>
            </div>
          </dl>
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-end">
          <Button type="button" variant="outline" data-action="cancel-restore" onClick={() => dialogRef.current?.close()} className="min-h-11">
            {copy.cancelAction}
          </Button>
          <Button
            type="button"
            variant="default"
            data-action="confirm-restore"
            onClick={() => {
              onConfirmRestore()
              dialogRef.current?.close()
            }}
            className="ui-press-primary min-h-11"
          >
            {copy.confirmAction}
          </Button>
        </div>
      </div>
    </dialog>
  )
}
