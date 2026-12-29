'use client'

import { type FormEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Button } from './button'
import { OneTimeCodeInput } from './one-time-code-input'
import { validateStepUpTotpCode } from './toast-store'

const COPY = {
  'zh-CN': {
    badge: '高敏操作二次验证（Step-up 2FA）',
    codeLabel: '6 位 TOTP 动态验证码',
    codeHint: '请输入身份验证器生成的 6 位数字验证码以确认本次高敏操作。',
    invalidCode: '请输入 6 位数字验证码。',
    cancel: '取消',
    confirm: '验证并继续',
  },
  en: {
    badge: 'Sensitive Action Verification (Step-up 2FA)',
    codeLabel: '6-digit TOTP authenticator code',
    codeHint: 'Enter the 6-digit code from your authenticator app to authorize this sensitive action.',
    invalidCode: 'Enter a valid 6-digit numeric code.',
    cancel: 'Cancel',
    confirm: 'Verify & Continue',
  },
} as const

export function StepUpDialog({
  open,
  locale = 'zh-CN',
  actionTitle,
  riskSummary,
  onClose,
  onVerified,
}: {
  open: boolean
  locale?: string
  actionTitle: string
  riskSummary: string
  onClose: () => void
  onVerified: (totpCode: string) => void
}) {
  const c = locale === 'en' ? COPY.en : COPY['zh-CN']
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDialogElement | null>(null)
  const codeId = useId()
  const hintId = useId()

  // whoever had the focus gets it back, also when the parent takes the dialog away without closing it (mwg: dialog)
  const openerRef = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const dlg = dialogRef.current
    return () => {
      if (dlg?.open) dlg.close()
      if (openerRef.current?.isConnected) openerRef.current.focus()
    }
  }, [])

  useEffect(() => {
    const dlg = dialogRef.current
    if (!dlg) return
    if (open) {
      setCode('')
      setError(null)
      if (!dlg.open && typeof dlg.showModal === 'function') {
        openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        dlg.showModal()
        dlg.querySelector('input')?.focus()
      }
    } else if (dlg.open) {
      dlg.close()
      openerRef.current?.focus()
    }
  }, [open])

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const trimmed = code.trim()
    if (!validateStepUpTotpCode(trimmed)) {
      setError(c.invalidCode)
      return
    }
    setError(null)
    onVerified(trimmed)
  }

  return (
    <dialog
      ref={dialogRef}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      aria-labelledby={`${codeId}-title`}
      className="w-full max-w-md rounded-[var(--radius-card)] border border-line bg-surface p-5 text-ink shadow-xl backdrop:bg-black/40"
    >
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <div className="space-y-1.5">
          <span className="inline-flex rounded-full bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">{c.badge}</span>
          <h2 id={`${codeId}-title`} className="text-base font-semibold text-ink">
            {actionTitle}
          </h2>
          <p className="text-sm text-ink-muted">{riskSummary}</p>
        </div>

        {error ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
            {error}
          </p>
        ) : null}

        <div className="space-y-1.5">
          <label htmlFor={codeId} className="block text-sm font-medium text-ink">
            {c.codeLabel}
          </label>
          <OneTimeCodeInput id={codeId} name="totpCode" autoComplete="one-time-code" minLength={6} value={code} onChange={setCode} aria-describedby={hintId} />
          <p id={hintId} className="text-xs text-ink-muted">
            {c.codeHint}
          </p>
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>
            {c.cancel}
          </Button>
          <Button type="submit" className="min-h-11">
            {c.confirm}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
