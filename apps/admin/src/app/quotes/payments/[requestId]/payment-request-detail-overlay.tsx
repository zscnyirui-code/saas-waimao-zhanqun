'use client'

import { type ReactNode, useEffect, useId, useRef } from 'react'
import { Icon } from '@/components/icons'
import { cn } from '@/lib/utils'
import type { PaymentRequestAction, PaymentRequestActionState } from './payment-request-detail-model'

export interface PaymentRequestDetailOverlayProps {
  readonly id?: string
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly action: PaymentRequestAction | null
  readonly actionState: PaymentRequestActionState
  readonly title: string
  readonly description?: string
  readonly closeLabel: string
  readonly preventDismiss?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly children?: ReactNode
  readonly footer?: ReactNode
}

/**
 * D26 收款单操作四态原生 <dialog> 双形态弹层（MWG: dialog / accessible-error-announcement / form-factor-adaptation）：
 * - 统一采用原生 <dialog> + showModal()，带 aria-labelledby，不附加冗余对话角色或 aria-modal；
 * - 直接在 <dialog> 挂载 data-pr-action 与 data-pr-state 驱动 6×4=24 个操作态变体；
 * - 1440px 桌面居中模态与 390px 移动底部弹层双形态自适应，支持 Escape 关闭与焦点归还。
 */
export function PaymentRequestDetailOverlay({
  id,
  open,
  onOpenChange,
  action,
  actionState,
  title,
  description,
  closeLabel,
  preventDismiss = false,
  viewportMode = 'auto',
  children,
  footer,
}: PaymentRequestDetailOverlayProps) {
  const generatedId = useId()
  const dialogId = id || `pr-action-dialog-${generatedId}`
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
        } else {
          dialog.setAttribute('open', '')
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

  const isForcedMobile = viewportMode === 'mobile'
  const isForcedDesktop = viewportMode === 'desktop'

  return (
    <dialog
      id={dialogId}
      ref={dialogRef}
      data-overlay-mode={viewportMode}
      data-pr-action={action ?? undefined}
      data-pr-state={action ? actionState : undefined}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      aria-busy={actionState === 'loading' ? 'true' : undefined}
      className={cn(
        'max-w-none border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] overscroll-contain backdrop:overflow-hidden backdrop:bg-scrim backdrop:overscroll-contain open:flex open:flex-col motion-reduce:animate-none motion-reduce:transition-none',
        isForcedMobile
          ? 'fixed inset-x-0 bottom-0 top-auto m-0 mx-auto w-full rounded-t-[var(--radius-card)] rounded-b-none border-b-0 pb-[max(0.75rem,env(safe-area-inset-bottom))] motion-safe:animate-[adm-slide-in-bottom_var(--motion-overlay-enter)_var(--motion-ease-enter)]'
          : isForcedDesktop
            ? 'm-auto w-[min(36rem,calc(100%-1.5rem))] rounded-[var(--radius-card)] motion-safe:animate-[adm-fade-in_var(--motion-overlay-enter)_var(--motion-ease-enter)]'
            : 'm-auto w-[min(36rem,calc(100%-1.5rem))] rounded-[var(--radius-card)] max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:m-0 max-sm:w-full max-sm:rounded-b-none max-sm:border-b-0 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))] motion-safe:animate-[adm-fade-in_var(--motion-overlay-enter)_var(--motion-ease-enter)]',
      )}
    >
      <div ref={panelRef} className="flex max-h-[85dvh] min-w-0 flex-col">
        <div
          aria-hidden="true"
          data-bottom-sheet-handle=""
          className={cn('mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-line-strong', isForcedMobile ? 'block' : isForcedDesktop ? 'hidden' : 'sm:hidden')}
        />

        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 space-y-1">
            <h2 id={titleId} className="type-h2 text-ink [overflow-wrap:anywhere] [text-wrap:balance]">
              {title}
            </h2>
            {description ? (
              <p id={descId} className="type-caption text-ink-muted [overflow-wrap:anywhere] [text-wrap:pretty]">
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
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-45"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        {children ? <div className="min-w-0 flex-1 overflow-y-auto px-5 py-4">{children}</div> : null}

        {footer ? (
          <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-end">{footer}</div>
        ) : null}
      </div>
    </dialog>
  )
}
