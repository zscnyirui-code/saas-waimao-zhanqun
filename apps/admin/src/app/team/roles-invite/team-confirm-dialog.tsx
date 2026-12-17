'use client'

import { type ReactNode, useEffect, useId, useRef } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export type TeamConfirmDialogKind = 'confirm-remove-member' | 'confirm-owner-role'

export interface TeamConfirmDialogProps {
  readonly id?: string
  readonly dialogKind: TeamConfirmDialogKind
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly title: string
  readonly description: string
  readonly closeLabel: string
  readonly cancelLabel: string
  readonly confirmLabel: string
  readonly processingLabel: string
  readonly confirmVariant?: 'default' | 'danger'
  readonly busy?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly onConfirm: () => void
  readonly children?: ReactNode
}

/**
 * 原生 <dialog> 移除成员与变更所有者角色二次确认模态框（MWG: dialog / form-factor-adaptation）：
 * - 统一调用 showModal() 打开，仅设置 aria-labelledby / aria-describedby，绝不添加冗余对话或模态 ARIA 属性；
 * - 危险确认默认聚焦安全取消按钮（autofocus 语义），关闭后由浏览器自动归还触发按钮焦点；
 * - 配置 overscroll-contain 与 backdrop:overflow-hidden backdrop:overscroll-contain 阻止底层滚动穿透。
 */
export function TeamConfirmDialog({
  id,
  dialogKind,
  open,
  onOpenChange,
  title,
  description,
  closeLabel,
  cancelLabel,
  confirmLabel,
  processingLabel,
  confirmVariant = 'default',
  busy = false,
  viewportMode = 'auto',
  onConfirm,
  children,
}: TeamConfirmDialogProps) {
  const generatedId = useId()
  const dialogId = id || `team-confirm-dialog-${generatedId}`
  const titleId = `${dialogId}-title`
  const descId = `${dialogId}-desc`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const cancelBtnRef = useRef<HTMLButtonElement>(null)
  const pressedOutsideRef = useRef(false)
  const busyRef = useRef(busy)
  const onOpenChangeRef = useRef(onOpenChange)

  busyRef.current = busy
  onOpenChangeRef.current = onOpenChange

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.setAttribute('closedby', busy ? 'none' : 'any')
  }, [busy])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
      cancelBtnRef.current?.focus()
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const handleCancel = (event: Event) => {
      if (busyRef.current) {
        event.preventDefault()
      }
    }

    const handleClose = () => {
      dialog.returnValue = ''
      onOpenChangeRef.current(false)
    }

    const isOutsidePanel = (event: PointerEvent) => {
      const panel = panelRef.current
      if (!panel) return false
      const rect = panel.getBoundingClientRect()
      return rect.width > 0 && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)
    }

    const handlePointerDown = (event: PointerEvent) => {
      pressedOutsideRef.current = !busyRef.current && isOutsidePanel(event)
    }

    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && !busyRef.current && isOutsidePanel(event)) {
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
      data-dialog-kind={dialogKind}
      data-overlay-mode={viewportMode}
      aria-labelledby={titleId}
      aria-describedby={descId}
      className={cn(
        'max-w-none border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] overscroll-contain backdrop:overflow-hidden backdrop:bg-scrim backdrop:overscroll-contain open:flex open:flex-col motion-reduce:animate-none motion-reduce:transition-none',
        isForcedMobile
          ? 'fixed inset-x-0 bottom-0 top-auto m-0 mx-auto w-full rounded-t-[var(--radius-card)] rounded-b-none border-b-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]'
          : isForcedDesktop
            ? 'm-auto w-[min(34rem,calc(100%-1.5rem))] rounded-[var(--radius-card)]'
            : 'm-auto w-[min(34rem,calc(100%-1.5rem))] rounded-[var(--radius-card)] max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:m-0 max-sm:w-full max-sm:rounded-b-none max-sm:border-b-0 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]',
      )}
    >
      <div ref={panelRef} className="flex max-h-[85dvh] min-w-0 flex-col">
        <div
          aria-hidden="true"
          className={cn('mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-line-strong', isForcedMobile ? 'block' : isForcedDesktop ? 'hidden' : 'sm:hidden')}
        />

        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 space-y-1">
            <h2 id={titleId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {title}
            </h2>
            <p id={descId} className="type-body text-ink-muted [overflow-wrap:anywhere]">
              {description}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label={closeLabel}
            onClick={() => {
              if (!busy) dialogRef.current?.close()
            }}
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-45"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        {children ? <div className="min-w-0 flex-1 overflow-y-auto px-5 py-4">{children}</div> : null}

        <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-end">
          <Button
            ref={cancelBtnRef}
            type="button"
            variant="outline"
            disabled={busy}
            data-dialog-cancel="true"
            onClick={() => {
              if (!busy) dialogRef.current?.close()
            }}
            className="ui-press-outline min-h-11"
          >
            {cancelLabel}
          </Button>
          <Button
            type="button"
            variant={confirmVariant}
            disabled={busy}
            aria-busy={busy ? 'true' : undefined}
            data-dialog-confirm="true"
            onClick={onConfirm}
            className="min-h-11"
          >
            {busy ? processingLabel : confirmLabel}
          </Button>
        </div>
      </div>
    </dialog>
  )
}
