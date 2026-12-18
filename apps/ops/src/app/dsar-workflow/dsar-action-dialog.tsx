'use client'

import { type ReactNode, useEffect, useId, useRef } from 'react'
import type { DsarWriteActionKind } from './dsar-workflow-model'

export interface DsarActionDialogProps {
  readonly id?: string
  readonly actionMode: DsarWriteActionKind | null
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly title: string
  readonly description?: string
  readonly closeLabel: string
  readonly preventDismiss?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly children?: ReactNode
}

/**
 * 遵循现代 Web 指南（MWG: dialog）的原生高危审计确认模态 <dialog>：
 * - 通过 showModal() / close() 管理浏览器顶层模态层、键盘焦点与 Escape 关闭；
 * - 严格依赖浏览器原生模态语义，不手写冗余对话框角色或模态属性；
 * - 关闭后自动重置 returnValue 并将焦点精准归还给触发按钮。
 */
export function DsarActionDialog({
  id,
  actionMode,
  open,
  onOpenChange,
  title,
  description,
  closeLabel,
  preventDismiss = false,
  viewportMode = 'auto',
  children,
}: DsarActionDialogProps) {
  const generatedId = useId()
  const dialogId = id || `dsar-dialog-${generatedId}`
  const titleId = `${dialogId}-title`
  const descId = `${dialogId}-desc`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const pressedOutsideRef = useRef(false)
  const preventDismissRef = useRef(preventDismiss)
  const onOpenChangeRef = useRef(onOpenChange)

  preventDismissRef.current = preventDismiss
  onOpenChangeRef.current = onOpenChange

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.setAttribute('closedby', preventDismiss ? 'none' : 'any')
  }, [preventDismiss])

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

    const handleCancel = (event: Event) => {
      if (preventDismissRef.current) {
        event.preventDefault()
      }
    }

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
      pressedOutsideRef.current = !preventDismissRef.current && isOutsidePanel(event)
    }

    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && !preventDismissRef.current && isOutsidePanel(event)) {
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

  const layoutClass =
    viewportMode === 'mobile'
      ? 'fixed inset-x-0 bottom-0 top-auto m-0 mx-auto w-full rounded-t-[var(--radius-card)] rounded-b-none border-b-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]'
      : viewportMode === 'desktop'
        ? 'm-auto w-[min(36rem,calc(100%-1.5rem))] rounded-[var(--radius-card)]'
        : 'm-auto w-[min(36rem,calc(100%-1.5rem))] rounded-[var(--radius-card)] max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:m-0 max-sm:w-full max-sm:rounded-b-none max-sm:border-b-0 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]'

  return (
    <dialog
      id={dialogId}
      ref={dialogRef}
      data-dsar-dialog={actionMode ?? undefined}
      data-overlay-mode={viewportMode}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      className={`ops-modal max-w-none border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] overscroll-contain backdrop:overflow-hidden backdrop:bg-scrim backdrop:overscroll-contain ${layoutClass}`}
    >
      <div ref={panelRef} className="flex max-h-[85dvh] min-w-0 flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 space-y-1">
            <h2 id={titleId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {title}
            </h2>
            {description ? (
              <p id={descId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                {description}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            disabled={preventDismiss}
            aria-label={closeLabel}
            onClick={() => {
              if (!preventDismiss) dialogRef.current?.close()
            }}
            className="ui-interactive ui-press-outline inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover disabled:pointer-events-none disabled:opacity-45"
          >
            {closeLabel}
          </button>
        </div>

        {children ? <div className="min-w-0 flex-1 overflow-y-auto px-5 py-4">{children}</div> : null}
      </div>
    </dialog>
  )
}
