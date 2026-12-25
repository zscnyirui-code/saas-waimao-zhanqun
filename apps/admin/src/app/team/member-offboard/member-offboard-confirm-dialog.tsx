'use client'

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { validateSixDigitDynamicCode } from './member-offboard-model'

export interface MemberOffboardConfirmDialogProps {
  readonly id?: string
  readonly open: boolean
  readonly busy?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly actionPath: string
  readonly badge: string
  readonly title: string
  readonly description: string
  readonly closeAriaLabel: string
  readonly slaSummary: string
  readonly sessionSummary: string
  readonly codeLabel: string
  readonly codeHint: string
  readonly codePlaceholder: string
  readonly codeInvalidError: string
  readonly codeRequired?: boolean
  readonly noCodeHint?: string
  /** The server refused the code that was sent */
  readonly rejectedError?: string | null
  readonly cancelLabel: string
  readonly confirmLabel: string
  readonly processingLabel: string
  readonly onCancel: () => void
  readonly onConfirmWithCode: (verificationCode: string) => void
}

/**
 * 原生 <dialog> 6 位动态码二次验证离任交接确认弹窗：
 * - 严格调用 showModal() 打开，仅设置 aria-labelledby / aria-describedby，零冗余模态角色属性；
 * - 单个 <input type="text" inputMode="numeric" autoComplete="one-time-code"> 承载 6 位动态码，提示文案置于输入框上方；
 * - 初始 aria-invalid="false"，仅在校验失败时切为 "true" 并将错误元素 id 纳入 aria-describedby，同时聚焦输入框；
 * - 取消或未通过 6 位动态码校验时绝不触发 onConfirmWithCode（0 写请求发出）。
 */
export function MemberOffboardConfirmDialog({
  id,
  open,
  busy = false,
  viewportMode = 'auto',
  actionPath,
  badge,
  title,
  description,
  closeAriaLabel,
  slaSummary,
  sessionSummary,
  codeLabel,
  codeHint,
  codePlaceholder,
  codeInvalidError,
  codeRequired = true,
  noCodeHint,
  rejectedError,
  cancelLabel,
  confirmLabel,
  processingLabel,
  onCancel,
  onConfirmWithCode,
}: MemberOffboardConfirmDialogProps) {
  const generatedId = useId()
  const dialogId = id || `member-offboard-dialog-${generatedId}`
  const titleId = `${dialogId}-title`
  const descId = `${dialogId}-desc`
  const codeInputId = `${dialogId}-otp`
  const codeHintId = `${dialogId}-otp-hint`
  const codeErrorId = `${dialogId}-otp-error`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const codeInputRef = useRef<HTMLInputElement>(null)
  const pressedOutsideRef = useRef(false)
  const busyRef = useRef(busy)
  const onCancelRef = useRef(onCancel)
  const submittedCloseRef = useRef(false)

  const [codeValue, setCodeValue] = useState('')
  const [hasEditedCode, setHasEditedCode] = useState(false)
  const [codeInvalid, setCodeInvalid] = useState(false)

  busyRef.current = busy
  onCancelRef.current = onCancel

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.setAttribute('closedby', busy ? 'none' : 'closerequest')
  }, [busy])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open) {
      submittedCloseRef.current = false
      setCodeValue('')
      setHasEditedCode(false)
      setCodeInvalid(false)
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
      codeInputRef.current?.focus()
    } else if (dialog.open) {
      submittedCloseRef.current = true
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
      if (!submittedCloseRef.current) {
        onCancelRef.current()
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
      if (dialog.open) {
        submittedCloseRef.current = true
        dialog.close()
      }
    }
  }, [])

  const triggerCancel = () => {
    if (busy) return
    const dialog = dialogRef.current
    if (dialog?.open) {
      dialog.close()
    } else {
      onCancel()
    }
  }

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return

    if (!codeRequired) {
      onConfirmWithCode('')
      return
    }

    const trimmed = codeValue.trim()
    if (!validateSixDigitDynamicCode(trimmed)) {
      setCodeInvalid(true)
      codeInputRef.current?.focus()
      return
    }

    setCodeInvalid(false)
    onConfirmWithCode(trimmed)
  }

  const isForcedMobile = viewportMode === 'mobile'
  const isForcedDesktop = viewportMode === 'desktop'

  return (
    <dialog
      id={dialogId}
      ref={dialogRef}
      data-dialog-kind="confirm-member-offboard"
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
          <div className="min-w-0 space-y-1.5">
            <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-warn/30 bg-warn-soft px-2.5 py-0.5 type-caption font-medium text-warn">
              {badge}
            </span>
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
            data-dialog-close="true"
            aria-label={closeAriaLabel}
            onClick={triggerCancel}
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-45"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <form
          data-stepup-form="true"
          method="POST"
          action={actionPath}
          aria-labelledby={titleId}
          noValidate
          onSubmit={handleFormSubmit}
          className="flex min-w-0 flex-1 flex-col overflow-y-auto"
        >
          <div className="min-w-0 flex-1 space-y-4 px-5 py-4">
            <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <div data-dialog-sla-notice="true" className="flex items-start gap-2.5 type-body text-ink">
                <span aria-hidden="true" className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-info-soft text-info">
                  <Icon name="clock" size={14} />
                </span>
                <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">{slaSummary}</p>
              </div>
              <div data-dialog-session-notice="true" className="flex items-start gap-2.5 type-body text-ink">
                <span aria-hidden="true" className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
                  <Icon name="logOut" size={14} />
                </span>
                <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">{sessionSummary}</p>
              </div>
            </div>

            {codeRequired ? (
              <div className="space-y-1.5">
                <label htmlFor={codeInputId} className="block type-body-strong text-ink">
                  {codeLabel}
                </label>
                <p id={codeHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {codeHint}
                </p>
                <input
                  ref={codeInputRef}
                  id={codeInputId}
                  name="verificationCode"
                  type="text"
                  data-stepup-code-input="true"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  enterKeyHint="done"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                  disabled={busy}
                  placeholder={codePlaceholder}
                  value={codeValue}
                  aria-invalid={codeInvalid ? 'true' : 'false'}
                  aria-describedby={codeInvalid ? `${codeHintId} ${codeErrorId}` : codeHintId}
                  onChange={(event) => {
                    const nextVal = event.target.value
                    setCodeValue(nextVal)
                    setHasEditedCode(true)
                    if (codeInvalid && validateSixDigitDynamicCode(nextVal)) {
                      setCodeInvalid(false)
                    }
                  }}
                  onBlur={() => {
                    if (hasEditedCode && codeValue.trim().length > 0 && !validateSixDigitDynamicCode(codeValue)) {
                      setCodeInvalid(true)
                    }
                  }}
                  className={cn(
                    'block min-h-11 w-full rounded-[var(--radius-control)] border bg-surface px-3.5 py-2 font-mono text-base tracking-widest text-ink',
                    codeInvalid ? 'border-danger bg-danger-soft/40' : 'border-line-strong',
                  )}
                />
                {codeInvalid ? (
                  <p
                    id={codeErrorId}
                    role="alert"
                    data-stepup-code-error="true"
                    className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3 py-2 type-caption font-medium text-danger"
                  >
                    {codeInvalidError}
                  </p>
                ) : null}
              </div>
            ) : (
              <p data-stepup-not-enrolled="true" className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                {noCodeHint}
              </p>
            )}
            {rejectedError ? (
              <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3 py-2 type-caption font-medium text-danger">
                {rejectedError}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-end">
            <Button type="button" variant="outline" disabled={busy} data-dialog-cancel="true" onClick={triggerCancel} className="ui-press-outline min-h-11">
              {cancelLabel}
            </Button>
            <Button type="submit" variant="danger" disabled={busy} aria-busy={busy ? 'true' : undefined} data-dialog-confirm="true" className="min-h-11">
              {busy ? processingLabel : confirmLabel}
            </Button>
          </div>
        </form>
      </div>
    </dialog>
  )
}
