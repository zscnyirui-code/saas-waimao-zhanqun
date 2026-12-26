'use client'

import { type FormEvent, useEffect, useId, useRef } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export type StepUpIntent = 'regenerate' | 'disable'

export interface TwoFactorStepUpDialogProps {
  readonly open: boolean
  readonly intent: StepUpIntent | null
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
 * 原生 <dialog> 高敏操作本人再验证模态框（MWG: dialog / sms-otp-form / accessible-error-announcement）：
 * 统一调用 showModal() 打开，仅绑定 aria-labelledby 与 aria-describedby，
 * 关闭或取消时不发出任何写请求。
 */
export function TwoFactorStepUpDialog({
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
}: TwoFactorStepUpDialogProps) {
  const uid = useId()
  const titleId = `stepup-title-${uid}`
  const descId = `stepup-desc-${uid}`
  const inputId = `stepup-input-${uid}`
  const hintId = `stepup-hint-${uid}`
  const errorId = `stepup-error-${uid}`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const pressedOutsideRef = useRef(false)
  const busyRef = useRef(busy)
  const onCloseRef = useRef(onClose)

  busyRef.current = busy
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
      data-dialog-kind="step-up-totp"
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
                inputMode="text"
                autoComplete="one-time-code"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                pattern="\d{6}|[A-Za-z0-9]{4}-[A-Za-z0-9]{4}"
                maxLength={9}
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
              variant={intent === 'disable' ? 'danger' : 'default'}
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

export interface TwoFactorRecoveryCodesDialogProps {
  readonly codes: readonly string[]
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly title: string
  readonly description: string
  readonly securityWarning: string
  readonly copyAllLabel: string
  readonly copiedAllLabel: string
  readonly isCopied: boolean
  readonly downloadTxtLabel: string
  readonly acknowledgeLabel: string
  readonly closeLabel: string
  readonly acknowledged: boolean
  readonly onAcknowledgeChange: (checked: boolean) => void
  readonly onCopyAll: () => void
  readonly onDownloadTxt: () => void
  readonly onConfirmSavedAndPurge: () => void
}

/**
 * 原生 <dialog> 10 个一次性恢复码严格单次展示模态框：
 * - 未勾选“我已妥善保存这 10 个恢复码”前拦截 cancel（Escape）且禁用关闭按钮，防止误触永久丢失；
 * - 确认关闭后父组件立即卸载本节点并清空 React 状态，彻底抹除 DOM 中的恢复码明文。
 */
export function TwoFactorRecoveryCodesDialog({
  codes,
  viewportMode = 'auto',
  title,
  description,
  securityWarning,
  copyAllLabel,
  copiedAllLabel,
  isCopied,
  downloadTxtLabel,
  acknowledgeLabel,
  closeLabel,
  acknowledged,
  onAcknowledgeChange,
  onCopyAll,
  onDownloadTxt,
  onConfirmSavedAndPurge,
}: TwoFactorRecoveryCodesDialogProps) {
  const uid = useId()
  const titleId = `recovery-once-title-${uid}`
  const descId = `recovery-once-desc-${uid}`
  const ackId = `recovery-once-ack-${uid}`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const acknowledgedRef = useRef(acknowledged)
  const onPurgeRef = useRef(onConfirmSavedAndPurge)

  acknowledgedRef.current = acknowledged
  onPurgeRef.current = onConfirmSavedAndPurge

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.setAttribute('closedby', 'none')
    if (!dialog.open && typeof dialog.showModal === 'function') {
      dialog.showModal()
    }
  }, [])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const handleCancel = (event: Event) => {
      if (!acknowledgedRef.current) {
        event.preventDefault()
      }
    }

    const handleClose = () => {
      dialog.returnValue = ''
      if (acknowledgedRef.current) {
        onPurgeRef.current()
      }
    }

    dialog.addEventListener('cancel', handleCancel)
    dialog.addEventListener('close', handleClose)
    return () => {
      dialog.removeEventListener('cancel', handleCancel)
      dialog.removeEventListener('close', handleClose)
    }
  }, [])

  const isForcedMobile = viewportMode === 'mobile'
  const isForcedDesktop = viewportMode === 'desktop'

  return (
    <dialog
      ref={dialogRef}
      data-dialog-kind="recovery-codes-once"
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
      <div className="flex max-h-[88dvh] min-w-0 flex-col">
        <div
          aria-hidden="true"
          className={cn('mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-line-strong', isForcedMobile ? 'block' : isForcedDesktop ? 'hidden' : 'sm:hidden')}
        />

        <div className="space-y-1.5 border-b border-line px-5 py-4">
          <h2 id={titleId} className="type-h2 text-ink [overflow-wrap:anywhere]">
            {title}
          </h2>
          <p id={descId} className="type-body text-ink-muted [overflow-wrap:anywhere]">
            {description}
          </p>
        </div>

        <div className="min-w-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3.5 py-2.5">
            <p className="type-caption font-medium text-warn [overflow-wrap:anywhere]">{securityWarning}</p>
          </div>

          <ol data-testid="recovery-codes-list" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {codes.map((code, index) => (
              <li
                key={`slot-${String(index + 1)}`}
                className="flex min-w-0 items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface-muted px-3 py-2"
              >
                <span className="type-caption font-mono text-ink-subtle">{String(index + 1).padStart(2, '0')}</span>
                <code data-recovery-code-item="true" className="font-mono text-sm font-semibold tracking-wider text-ink">
                  {code}
                </code>
              </li>
            ))}
          </ol>

          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" data-action="copy-recovery-codes" onClick={onCopyAll} className="ui-press-outline min-h-11">
              <Icon name="check" size={15} />
              <span>{isCopied ? copiedAllLabel : copyAllLabel}</span>
            </Button>
            <Button type="button" variant="outline" data-action="download-recovery-codes" onClick={onDownloadTxt} className="ui-press-outline min-h-11">
              <span>{downloadTxtLabel}</span>
            </Button>
          </div>

          <div className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2">
            <div className="flex min-h-11 items-center gap-3">
              <input
                id={ackId}
                name="acknowledgeRecoveryCodesSaved"
                type="checkbox"
                checked={acknowledged}
                data-action="acknowledge-recovery-codes"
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
          <Button
            type="button"
            variant="default"
            disabled={!acknowledged}
            data-action="close-recovery-codes"
            onClick={() => {
              if (!acknowledged) return
              if (dialogRef.current?.open) {
                dialogRef.current.close()
              } else {
                onConfirmSavedAndPurge()
              }
            }}
            className="ui-press-primary min-h-11"
          >
            {closeLabel}
          </Button>
        </div>
      </div>
    </dialog>
  )
}
