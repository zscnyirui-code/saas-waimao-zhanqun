'use client'

// UI-OV-05 / ADM-MOBILE-BOTTOM-SHEETS：原生 <dialog> 驱动的手机底部操作弹层（Tokens v2）。
// 遵循 mwg: dialog / navigation-drawer / accessibility：依赖原生模态语义而不手写冗余对话角色属性，
// 拖拽手柄仅作装饰（aria-hidden="true"），提供 >=44px 关闭与取消按钮，安全区留白，reduced-motion 下无滑动动效。
import { type PointerEvent, type ReactNode, useEffect, useId, useRef } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export interface ActionSheetOption {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly variant?: 'default' | 'danger'
  readonly disabled?: boolean
  readonly onSelect: () => void
}

export interface ActionSheetProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly title: string
  readonly description?: string
  readonly closeLabel: string
  readonly cancelLabel: string
  readonly options?: readonly ActionSheetOption[]
  readonly children?: ReactNode
  readonly className?: string
}

function isOutsideRect(clientX: number, clientY: number, rect: DOMRect): boolean {
  return clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom
}

export function ActionSheet({ open, onOpenChange, title, description, closeLabel, cancelLabel, options = [], children, className }: ActionSheetProps) {
  const titleId = useId()
  const descId = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const closeBtnRef = useRef<HTMLButtonElement>(null)
  const invokerRef = useRef<HTMLElement | null>(null)
  const pressedOutsideRef = useRef(false)
  const wasOpenRef = useRef(false)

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
      const firstInteractive = dlg.querySelector<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled)')
      ;(firstInteractive ?? closeBtnRef.current)?.focus()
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
    if (open) onOpenChange(false)
  }

  function handlePointerDown(event: PointerEvent<HTMLDialogElement>) {
    const dlg = dialogRef.current
    if (!dlg) return
    const rect = dlg.getBoundingClientRect()
    pressedOutsideRef.current = rect.width > 0 && isOutsideRect(event.clientX, event.clientY, rect)
  }

  function handlePointerUp(event: PointerEvent<HTMLDialogElement>) {
    const dlg = dialogRef.current
    if (!dlg || !pressedOutsideRef.current) return
    pressedOutsideRef.current = false
    const rect = dlg.getBoundingClientRect()
    if (rect.width > 0 && isOutsideRect(event.clientX, event.clientY, rect)) {
      requestClose()
    }
  }

  return (
    <dialog
      ref={dialogRef}
      data-action-sheet=""
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onCancel={(event) => {
        event.preventDefault()
        requestClose()
      }}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      className={cn(
        'fixed inset-x-0 bottom-0 top-auto m-0 mx-auto max-h-[85dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-t-[var(--radius-card)] border border-b-0 border-line bg-surface px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] text-ink shadow-[var(--shadow-floating)] backdrop:bg-scrim backdrop:overscroll-contain motion-safe:animate-[adm-slide-in-bottom_var(--motion-overlay-enter)_var(--motion-ease-enter)] motion-reduce:animate-none motion-reduce:transition-none',
        className,
      )}
    >
      <div aria-hidden="true" data-action-sheet-handle="" className="mx-auto mb-2.5 h-1.5 w-10 shrink-0 rounded-full bg-line-strong" />

      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id={titleId} className="text-base font-semibold text-ink">
            {title}
          </h2>
          {description ? (
            <p id={descId} className="text-xs leading-relaxed text-ink-muted">
              {description}
            </p>
          ) : null}
        </div>
        <button
          ref={closeBtnRef}
          type="button"
          data-action-sheet-close=""
          aria-label={closeLabel}
          onClick={requestClose}
          className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-transparent text-ink-muted hover:bg-surface-hover hover:text-ink"
        >
          <Icon name="x" size={18} />
        </button>
      </div>

      {children ? <div className="mt-3 space-y-3">{children}</div> : null}

      {options.length > 0 ? (
        <ul className="mt-3 space-y-2">
          {options.map((opt) => {
            const variant = opt.variant ?? 'default'
            return (
              <li key={opt.id}>
                <button
                  type="button"
                  data-action-sheet-item={opt.id}
                  data-variant={variant}
                  disabled={opt.disabled}
                  onClick={opt.onSelect}
                  className={cn(
                    'ui-interactive flex min-h-11 w-full flex-col items-start justify-center rounded-[var(--radius-control)] border px-3.5 py-2.5 text-left text-sm font-medium disabled:opacity-45',
                    variant === 'danger'
                      ? 'border-danger/25 bg-surface text-danger hover:bg-danger-soft'
                      : 'border-line bg-canvas text-ink hover:bg-surface-hover',
                  )}
                >
                  <span>{opt.label}</span>
                  {opt.description ? (
                    <span className={cn('mt-0.5 text-xs font-normal', variant === 'danger' ? 'text-danger/80' : 'text-ink-muted')}>{opt.description}</span>
                  ) : null}
                </button>
              </li>
            )
          })}
        </ul>
      ) : null}

      <div className="mt-4 border-t border-line pt-3">
        <Button type="button" variant="outline" data-action-sheet-cancel="" className="min-h-11 w-full" onClick={requestClose}>
          {cancelLabel}
        </Button>
      </div>
    </dialog>
  )
}
