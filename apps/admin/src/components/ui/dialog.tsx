'use client'

import { type ReactNode, type RefObject, useEffect, useId, useRef } from 'react'
import { Icon } from '@/components/icons'
import { cn } from '@/lib/utils'

export interface DialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: string
  closeLabel?: string
  dismissOnBackdrop?: boolean
  preventDismiss?: boolean
  returnFocusRef?: RefObject<HTMLElement | null>
  /** only where the native role does not say enough: a question that has to be answered before going on */
  role?: 'alertdialog'
  id?: string
  className?: string
  children?: ReactNode
  footer?: ReactNode
}

/**
 * 商户后台共用模态对话框原语（基于原生 `<dialog>` + `showModal()`，遵循 mwg: dialog / light-dismiss-a-dialog / animate-element-entry-exit）：
 * - 不加冗余 `role="dialog"` / `aria-modal`，由浏览器原生提供顶层渲染、inert 背景、焦点围栏与 Esc 退出；
 * - 1440px 居中模态卡片，390px 底部全宽弹层；Tokens v2 阴影与遮罩，motion-safe 渐入动效；
 * - 显式支持 `preventDismiss`（异步提交中阻止 Esc 与遮罩误关）与关闭精准归焦触发器。
 */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  closeLabel = 'Close',
  dismissOnBackdrop = true,
  preventDismiss = false,
  returnFocusRef,
  id,
  role,
  className,
  children,
  footer,
}: DialogProps) {
  const generatedId = useId()
  const dialogId = id ?? `adm-dialog-${generatedId}`
  const titleId = `${dialogId}-title`
  const descriptionId = `${dialogId}-description`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const pressedOutsideRef = useRef(false)
  const preventDismissRef = useRef(preventDismiss)
  const dismissOnBackdropRef = useRef(dismissOnBackdrop)
  const onOpenChangeRef = useRef(onOpenChange)

  preventDismissRef.current = preventDismiss
  dismissOnBackdropRef.current = dismissOnBackdrop
  onOpenChangeRef.current = onOpenChange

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

    const onCancel = (event: Event) => {
      if (preventDismissRef.current) {
        event.preventDefault()
      }
    }

    const onClose = () => {
      onOpenChangeRef.current(false)
      const target = returnFocusRef?.current ?? previousFocusRef.current
      if (target?.isConnected && document.activeElement !== target) {
        target.focus()
      }
    }

    const isOutsidePanel = (event: PointerEvent) => {
      const panel = panelRef.current
      if (!panel) return false
      const rect = panel.getBoundingClientRect()
      return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom
    }

    const onPointerDown = (event: PointerEvent) => {
      pressedOutsideRef.current = dismissOnBackdropRef.current && !preventDismissRef.current && isOutsidePanel(event)
    }

    const onPointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && dismissOnBackdropRef.current && !preventDismissRef.current && isOutsidePanel(event)) {
        dialog.close()
      }
      pressedOutsideRef.current = false
    }

    dialog.addEventListener('cancel', onCancel)
    dialog.addEventListener('close', onClose)
    dialog.addEventListener('pointerdown', onPointerDown)
    dialog.addEventListener('pointerup', onPointerUp)
    return () => {
      dialog.removeEventListener('cancel', onCancel)
      dialog.removeEventListener('close', onClose)
      dialog.removeEventListener('pointerdown', onPointerDown)
      dialog.removeEventListener('pointerup', onPointerUp)
    }
  }, [returnFocusRef])

  return (
    <dialog
      id={dialogId}
      ref={dialogRef}
      role={role}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      className={cn(
        'm-auto w-[min(32rem,calc(100vw-1.5rem))] max-w-none rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] max-sm:mb-0 max-sm:mt-auto max-sm:w-full max-sm:rounded-b-none open:flex open:flex-col motion-safe:animate-[adm-fade-in_var(--motion-overlay-enter)_var(--motion-ease-enter)]',
        className,
      )}
    >
      <div ref={panelRef} className="flex max-h-[85dvh] flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0">
            <h2 id={titleId} className="type-h2 text-ink">
              {title}
            </h2>
            {description ? (
              <p id={descriptionId} className="mt-1 text-sm leading-5 text-ink-muted">
                {description}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            disabled={preventDismiss}
            onClick={() => {
              if (!preventDismiss) dialogRef.current?.close()
            }}
            aria-label={closeLabel}
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-45"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        {children ? <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div> : null}

        {footer ? (
          <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-end">{footer}</div>
        ) : null}
      </div>
    </dialog>
  )
}
