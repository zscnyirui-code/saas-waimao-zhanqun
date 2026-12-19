'use client'

import { useEffect, useRef } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import type { AnalyzedPersistedRedirectRule, RedirectPersistMessages } from './redirect-persist-model'

export interface RedirectDeleteDialogProps {
  readonly copy: RedirectPersistMessages['deleteDialog']
  readonly target: AnalyzedPersistedRedirectRule | null
  readonly deleting: boolean
  readonly deleteError: string | null
  readonly onCancel: () => void
  readonly onConfirm: () => void
}

/**
 * 原生 <dialog> 二次确认删除模态框：
 * - 通过 dialog.showModal() 打开，严禁添加冗余 role="dialog" 或 aria-modal；
 * - 响应式流体宽度 w-[min(30rem,calc(100%-1.5rem))]，零 100vw 横向溢出；
 * - 全部交互按钮统一满足 min-h-11（>=44px）。
 */
export function RedirectDeleteDialog({ copy, target, deleting, deleteError, onCancel, onConfirm }: RedirectDeleteDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const pressedOutsideRef = useRef(false)
  const deletingRef = useRef(deleting)
  const onCancelRef = useRef(onCancel)

  deletingRef.current = deleting
  onCancelRef.current = onCancel

  const open = target !== null
  const dialogId = 'seo-redirect-persist-delete-dialog'
  const titleId = `${dialogId}-title`
  const descId = `${dialogId}-desc`

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open) {
      if (!dialog.open) {
        previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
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
      if (deletingRef.current) {
        event.preventDefault()
      }
    }

    const handleClose = () => {
      onCancelRef.current()
      const prev = previousFocusRef.current
      if (prev?.isConnected && document.activeElement !== prev) {
        prev.focus()
      }
    }

    const isOutside = (event: PointerEvent) => {
      const panel = panelRef.current
      if (!panel) return false
      const rect = panel.getBoundingClientRect()
      return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom
    }

    const handlePointerDown = (event: PointerEvent) => {
      pressedOutsideRef.current = !deletingRef.current && isOutside(event)
    }

    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && !deletingRef.current && isOutside(event)) {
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

  return (
    <dialog
      id={dialogId}
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={descId}
      className="m-auto w-[min(30rem,calc(100%-1.5rem))] max-w-none rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] max-sm:mb-0 max-sm:mt-auto max-sm:w-full max-sm:rounded-b-none open:flex open:flex-col motion-safe:animate-[adm-fade-in_var(--motion-overlay-enter)_var(--motion-ease-enter)]"
    >
      <div ref={panelRef} className="flex max-h-[85dvh] min-w-0 flex-col">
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
            disabled={deleting}
            aria-label={copy.closeLabel}
            onClick={() => {
              if (!deleting) dialogRef.current?.close()
            }}
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-45"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        {target ? (
          <div className="min-w-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
            <div className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 sm:grid-cols-2">
              <DataRow label={copy.ruleRefLabel} value={target.shortRef} />
              <DataRow label={copy.statusLabel} value={String(target.statusCode)} />
              <DataRow label={copy.fromLabel} value={target.from} className="sm:col-span-2" />
              <DataRow label={copy.toLabel} value={target.to} className="sm:col-span-2" />
            </div>

            {deleteError ? (
              <div
                role="alert"
                data-persist-error="delete"
                className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 text-xs text-danger [overflow-wrap:anywhere]"
              >
                {deleteError}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-end">
          <Button
            type="button"
            variant="outline"
            data-persist-action="cancel-delete"
            disabled={deleting}
            onClick={() => {
              if (!deleting) dialogRef.current?.close()
            }}
            className="min-h-11"
          >
            {copy.cancelBtn}
          </Button>
          <Button
            type="button"
            data-persist-action="confirm-delete"
            disabled={deleting}
            onClick={onConfirm}
            className="min-h-11 bg-danger text-on-brand hover:bg-danger/90"
          >
            {deleting ? copy.deletingBtn : copy.confirmBtn}
          </Button>
        </div>
      </div>
    </dialog>
  )
}
