'use client'

import { type FormEvent, useEffect, useId, useRef } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export type DsarStepUpIntent = 'portability' | 'erasure'

export interface DsarErasureConfirmDialogProps {
  readonly open: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly title: string
  readonly description: string
  readonly closeAriaLabel: string
  readonly recoveryHighlight: string
  readonly impactItems: readonly string[]
  readonly acknowledgeLabel: string
  readonly acknowledged: boolean
  readonly onAcknowledgeChange: (checked: boolean) => void
  readonly cancelLabel: string
  readonly proceedLabel: string
  readonly onClose: () => void
  readonly onProceedToStepUp: () => void
}

/**
 * 原生 <dialog> 账户与工作区删除确认模态框（MWG: dialog / forms）：
 * - 统一调用 showModal() 打开，仅绑定 aria-labelledby 与 aria-describedby，零冗余 role/aria-modal；
 * - 显著展示 90 天冷静恢复期提示，必须勾选知悉复选框后才允许进入下一步 6 位动态码二次验证；
 * - 取消或关闭本弹窗绝不发出任何写请求。
 */
export function DsarErasureConfirmDialog({
  open,
  viewportMode = 'auto',
  title,
  description,
  closeAriaLabel,
  recoveryHighlight,
  impactItems,
  acknowledgeLabel,
  acknowledged,
  onAcknowledgeChange,
  cancelLabel,
  proceedLabel,
  onClose,
  onProceedToStepUp,
}: DsarErasureConfirmDialogProps) {
  const uid = useId()
  const titleId = `dsar-erasure-title-${uid}`
  const descId = `dsar-erasure-desc-${uid}`
  const ackId = `dsar-erasure-ack-${uid}`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const pressedOutsideRef = useRef(false)
  const openPropRef = useRef(open)
  const onCloseRef = useRef(onClose)

  openPropRef.current = open
  onCloseRef.current = onClose

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.setAttribute('closedby', 'any')
  }, [])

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

    const handleClose = () => {
      dialog.returnValue = ''
      if (openPropRef.current) {
        onCloseRef.current()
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

  const isForcedMobile = viewportMode === 'mobile'
  const isForcedDesktop = viewportMode === 'desktop'

  return (
    <dialog
      ref={dialogRef}
      data-dialog-kind="erasure-confirm"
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
      <div ref={panelRef} className="flex max-h-[88dvh] min-w-0 flex-col">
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
            aria-label={closeAriaLabel}
            onClick={() => dialogRef.current?.close()}
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="min-w-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="flex items-start gap-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3.5 py-3">
            <span aria-hidden="true" className="mt-0.5 shrink-0 text-warn">
              <Icon name="clock" size={16} />
            </span>
            <p className="min-w-0 flex-1 type-body-strong text-warn [overflow-wrap:anywhere]">{recoveryHighlight}</p>
          </div>

          <ul className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3">
            {impactItems.map((item) => (
              <li key={item} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                • {item}
              </li>
            ))}
          </ul>

          <div className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2">
            <div className="flex min-h-11 items-center gap-3">
              <input
                id={ackId}
                name="acknowledgeErasure90d"
                type="checkbox"
                checked={acknowledged}
                data-action="acknowledge-erasure-90d"
                onChange={(e) => onAcknowledgeChange(e.target.checked)}
                className="size-5 shrink-0 cursor-pointer rounded border-line-strong"
              />
              <label htmlFor={ackId} className="cursor-pointer select-none type-body-strong text-ink [overflow-wrap:anywhere]">
                {acknowledgeLabel}
              </label>
            </div>
          </div>
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-end">
          <Button type="button" variant="outline" data-dialog-cancel="true" onClick={() => dialogRef.current?.close()} className="ui-press-outline min-h-11">
            {cancelLabel}
          </Button>
          <Button
            type="button"
            variant="danger"
            disabled={!acknowledged}
            data-action="proceed-erasure-stepup"
            onClick={() => {
              if (!acknowledged) return
              onProceedToStepUp()
            }}
            className="min-h-11"
          >
            {proceedLabel}
          </Button>
        </div>
      </div>
    </dialog>
  )
}

export interface DsarStepUpDialogProps {
  readonly open: boolean
  readonly intent: DsarStepUpIntent | null
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly title: string
  readonly description: string
  readonly closeAriaLabel: string
  readonly cancelLabel: string
  readonly confirmLabel: string
  readonly processingLabel: string
  readonly codeLabel: string
  readonly codeHint: string
  readonly codePlaceholder: string
  readonly codeValue: string
  readonly onCodeChange: (value: string) => void
  readonly errorMessage: string | null
  readonly busy: boolean
  readonly locked: boolean
  readonly formAction: string
  readonly onClose: () => void
  readonly onSubmitCode: () => void
}

/**
 * 原生 <dialog> 高敏请求（portability / erasure）6 位动态码二次验证模态框（MWG: dialog / sms-otp-form / accessible-error-announcement）：
 * - 统一调用 showModal() 打开，仅绑定 aria-labelledby 与 aria-describedby，零冗余 role 与 aria-modal 属性；
 * - 未通过或取消关闭时严格拦截，0 次 POST /api/privacy/requests 发出。
 */
export function DsarStepUpDialog({
  open,
  intent,
  viewportMode = 'auto',
  title,
  description,
  closeAriaLabel,
  cancelLabel,
  confirmLabel,
  processingLabel,
  codeLabel,
  codeHint,
  codePlaceholder,
  codeValue,
  onCodeChange,
  errorMessage,
  busy,
  locked,
  formAction,
  onClose,
  onSubmitCode,
}: DsarStepUpDialogProps) {
  const uid = useId()
  const titleId = `dsar-stepup-title-${uid}`
  const descId = `dsar-stepup-desc-${uid}`
  const inputId = `dsar-stepup-input-${uid}`
  const hintId = `dsar-stepup-hint-${uid}`
  const errorId = `dsar-stepup-error-${uid}`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const pressedOutsideRef = useRef(false)
  const busyRef = useRef(busy)
  const openPropRef = useRef(open)
  const onCloseRef = useRef(onClose)

  busyRef.current = busy
  openPropRef.current = open
  onCloseRef.current = onClose

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.setAttribute('closedby', busy ? 'none' : 'any')
  }, [busy])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      if (!dialog.open && typeof dialog.showModal === 'function') {
        dialog.showModal()
      }
      inputRef.current?.focus()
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
      if (openPropRef.current) {
        onCloseRef.current()
      }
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

  const hasError = Boolean(errorMessage)
  const isForcedMobile = viewportMode === 'mobile'
  const isForcedDesktop = viewportMode === 'desktop'

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy || locked) return
    onSubmitCode()
  }

  return (
    <dialog
      ref={dialogRef}
      data-dialog-kind="dsar-step-up"
      data-step-up-intent={intent ?? 'none'}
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
            aria-label={closeAriaLabel}
            onClick={() => {
              if (!busy) dialogRef.current?.close()
            }}
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-45"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <form method="POST" action={formAction} noValidate aria-labelledby={titleId} onSubmit={handleFormSubmit} className="min-w-0">
          <div className="space-y-3 px-5 py-4">
            <div className="space-y-1.5">
              <label htmlFor={inputId} className="block type-body-strong text-ink">
                {codeLabel}
              </label>
              <p id={hintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                {codeHint}
              </p>
              <input
                ref={inputRef}
                id={inputId}
                name="stepUpCode"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                pattern="\d{6}"
                maxLength={6}
                required
                disabled={busy || locked}
                placeholder={codePlaceholder}
                value={codeValue}
                aria-invalid={hasError ? 'true' : 'false'}
                aria-describedby={hasError ? `${hintId} ${errorId}` : hintId}
                onChange={(e) => onCodeChange(e.target.value)}
                className={cn(
                  'min-h-11 w-full rounded-[var(--radius-control)] border bg-surface px-3.5 py-2 font-mono text-base tracking-[0.28em] text-ink placeholder:text-ink-subtle disabled:cursor-not-allowed disabled:bg-surface-muted disabled:opacity-60',
                  hasError ? 'border-danger' : 'border-line-strong',
                )}
              />
            </div>

            {errorMessage ? (
              <p id={errorId} role="alert" data-testid="step-up-error" className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                {errorMessage}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-end">
            <Button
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
              type="submit"
              variant={intent === 'erasure' ? 'danger' : 'default'}
              disabled={busy || locked}
              aria-busy={busy ? 'true' : undefined}
              data-dialog-confirm="true"
              className="min-h-11"
            >
              {busy ? processingLabel : confirmLabel}
            </Button>
          </div>
        </form>
      </div>
    </dialog>
  )
}
