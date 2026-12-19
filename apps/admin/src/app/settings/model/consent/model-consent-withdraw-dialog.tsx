'use client'

import { useEffect, useId, useRef } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type zhMessages from './messages.zh-CN.json'
import type { NormalizedAffectedTaskItem } from './model-consent-model'

export type ModelConsentMessages = typeof zhMessages

export interface ModelConsentWithdrawDialogProps {
  readonly open: boolean
  readonly busy: boolean
  readonly errorMessage: string | null
  readonly affectedTasks: readonly NormalizedAffectedTaskItem[]
  readonly copy: ModelConsentMessages
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly onClose: () => void
  readonly onConfirmWithdraw: () => void
}

/**
 * 原生 <dialog> 撤回境内数据处理同意书二次确认模态框（遵循 MWG: dialog, accessible-error-announcement）：
 * - 统一通过 showModal() 打开顶层模态层，仅绑定 aria-labelledby 与 aria-describedby；
 * - 取消、关闭或按 Esc 退出时绝不触发任何写接口请求；
 * - 桌面端居中浮层，手机 390 视口自适应底部安全区抽屉，零横向溢出。
 */
export function ModelConsentWithdrawDialog({
  open,
  busy,
  errorMessage,
  affectedTasks,
  copy,
  viewportMode = 'auto',
  onClose,
  onConfirmWithdraw,
}: ModelConsentWithdrawDialogProps) {
  const uid = useId()
  const titleId = `consent-withdraw-title-${uid}`
  const descId = `consent-withdraw-desc-${uid}`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const cancelBtnRef = useRef<HTMLButtonElement>(null)
  const pressedOutsideRef = useRef(false)
  const busyRef = useRef(busy)
  const onCloseRef = useRef(onClose)

  busyRef.current = busy
  onCloseRef.current = onClose

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.setAttribute('closedby', busy ? 'none' : 'closerequest')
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
      onCloseRef.current()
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
  const wd = copy.withdrawDialog

  const handleDismiss = () => {
    if (busy) return
    const dialog = dialogRef.current
    if (dialog?.open) {
      dialog.close()
    } else {
      onClose()
    }
  }

  return (
    <dialog
      ref={dialogRef}
      data-testid="consent-withdraw-dialog"
      aria-labelledby={titleId}
      aria-describedby={descId}
      className={cn(
        'max-w-none border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] overscroll-contain backdrop:overflow-hidden backdrop:bg-scrim backdrop:overscroll-contain open:flex open:flex-col motion-reduce:animate-none motion-reduce:transition-none',
        isForcedMobile
          ? 'fixed inset-x-0 bottom-0 top-auto m-0 mx-auto w-full rounded-t-[var(--radius-card)] rounded-b-none border-b-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]'
          : isForcedDesktop
            ? 'm-auto w-[min(36rem,calc(100%-1.5rem))] rounded-[var(--radius-card)]'
            : 'm-auto w-[min(36rem,calc(100%-1.5rem))] rounded-[var(--radius-card)] max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:m-0 max-sm:w-full max-sm:rounded-b-none max-sm:border-b-0 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]',
      )}
    >
      <div ref={panelRef} className="flex max-h-[85dvh] min-w-0 flex-col">
        <div
          aria-hidden="true"
          className={cn('mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-line-strong', isForcedMobile ? 'block' : isForcedDesktop ? 'hidden' : 'sm:hidden')}
        />

        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <h2 id={titleId} className="type-h2 text-ink">
              {wd.title}
            </h2>
            <p id={descId} className="type-body text-ink-muted">
              {wd.description}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label={wd.closeAriaLabel}
            onClick={handleDismiss}
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-45"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="min-w-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-5 py-4">
          <p className="type-caption font-semibold text-ink">{wd.previewHeading}</p>
          <ul data-testid="withdraw-preview-tasks" className="space-y-2">
            {affectedTasks.map((item) => {
              const taskCopy = copy.affectedTasks.tasks[item.taskKey]
              const scopeBadge = copy.affectedTasks.scopeBadges[item.dataScope]
              return (
                <li key={item.taskKey} className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3 [overflow-wrap:anywhere]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="type-body-strong text-ink">{taskCopy.name}</span>
                    <span className="inline-flex items-center rounded-full border border-line bg-surface px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                      {scopeBadge}
                    </span>
                  </div>
                  <p className="mt-1 type-caption text-ink-muted">{taskCopy.impact}</p>
                </li>
              )
            })}
          </ul>

          <div className="flex items-start gap-2.5 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3">
            <span aria-hidden="true" className="mt-0.5 shrink-0 text-warn">
              <Icon name="alertTriangle" size={16} />
            </span>
            <p className="min-w-0 flex-1 type-caption text-ink [overflow-wrap:anywhere]">{wd.immediateEffectNote}</p>
          </div>

          {errorMessage ? (
            <div
              role="alert"
              data-testid="withdraw-dialog-error"
              className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 type-body text-danger [overflow-wrap:anywhere]"
            >
              {errorMessage}
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-line px-5 py-4">
          <Button
            ref={cancelBtnRef}
            type="button"
            variant="outline"
            disabled={busy}
            data-withdraw-action="cancel"
            onClick={handleDismiss}
            className="ui-press-outline min-h-11"
          >
            {wd.cancelCta}
          </Button>
          <Button type="button" variant="danger" disabled={busy} data-withdraw-action="confirm" onClick={onConfirmWithdraw} className="min-h-11">
            {busy ? wd.confirming : wd.confirmCta}
          </Button>
        </div>
      </div>
    </dialog>
  )
}
