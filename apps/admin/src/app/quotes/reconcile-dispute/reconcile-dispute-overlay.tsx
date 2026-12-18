'use client'

import { type ReactNode, useEffect, useId, useRef } from 'react'
import { Icon } from '@/components/icons'
import { cn } from '@/lib/utils'

export interface ReconcileDisputeOverlayProps {
  readonly id: string
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly title: string
  readonly description?: string
  readonly closeLabel: string
  readonly preventDismiss?: boolean
  readonly variant?: 'drawer' | 'modal'
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly dataAttributes?: Readonly<Record<string, string | undefined>>
  readonly children?: ReactNode
  readonly footer?: ReactNode
}

/**
 * 原生 <dialog> 浮层容器（遵循现代 Web 指南 dialog 规范）：
 * - 统一使用 showModal() 打开，绑定 aria-labelledby / aria-describedby；
 * - 绝不附加冗余对话角色或模态 ARIA 属性；
 * - 支持 Escape 取消关闭并将焦点归还至打开前的触发控件，全部交互控件满足 min-h-11。
 */
export function ReconcileDisputeOverlay({
  id,
  open,
  onOpenChange,
  title,
  description,
  closeLabel,
  preventDismiss = false,
  variant = 'modal',
  viewportMode = 'auto',
  dataAttributes,
  children,
  footer,
}: ReconcileDisputeOverlayProps) {
  const generatedId = useId()
  const dialogId = id || `reconcile-overlay-${generatedId}`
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

  const isMobile = viewportMode === 'mobile'
  const isDesktop = viewportMode === 'desktop'

  const desktopGeometry =
    variant === 'drawer'
      ? 'ml-auto mr-0 my-0 h-dvh max-h-dvh w-[min(34rem,100%)] rounded-l-[var(--radius-card)] rounded-r-none border-r-0 motion-safe:animate-[adm-slide-in-right_var(--motion-overlay-enter)_var(--motion-ease-enter)]'
      : 'm-auto w-[min(34rem,calc(100%-1.5rem))] rounded-[var(--radius-card)] motion-safe:animate-[adm-fade-in_var(--motion-overlay-enter)_var(--motion-ease-enter)]'

  return (
    <dialog
      id={dialogId}
      ref={dialogRef}
      data-overlay-variant={variant}
      data-overlay-viewport={viewportMode}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      {...dataAttributes}
      className={cn(
        'max-w-none border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] overscroll-contain backdrop:overflow-hidden backdrop:bg-scrim backdrop:overscroll-contain open:flex open:flex-col motion-reduce:animate-none motion-reduce:transition-none',
        isMobile
          ? 'fixed inset-x-0 bottom-0 top-auto m-0 mx-auto w-full rounded-t-[var(--radius-card)] rounded-b-none border-b-0 pb-[max(0.75rem,env(safe-area-inset-bottom))] motion-safe:animate-[adm-slide-in-bottom_var(--motion-overlay-enter)_var(--motion-ease-enter)]'
          : isDesktop
            ? desktopGeometry
            : cn(
                desktopGeometry,
                'max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:m-0 max-sm:h-auto max-sm:w-full max-sm:rounded-t-[var(--radius-card)] max-sm:rounded-b-none max-sm:border-b-0 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]',
              ),
      )}
    >
      <div ref={panelRef} className={cn('flex min-w-0 flex-col', variant === 'drawer' && !isMobile ? 'h-full' : 'max-h-[85dvh]')}>
        <div
          aria-hidden="true"
          className={cn('mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-line-strong', isMobile ? 'block' : isDesktop ? 'hidden' : 'sm:hidden')}
        />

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
            data-action="close-overlay"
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
