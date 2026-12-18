'use client'

import { type FormEvent, useActionState, useEffect, useId, useRef, useState } from 'react'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'
import { type OpsLoginFormState, signInOpsStaffAction } from './actions'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const TOTP_RE = /^\d{6}$/

const COPY = {
  'zh-CN': {
    heading: '平台运营台员工登录',
    subtitle: 'I1-08 强制两步验证（TOTP）。所有运营操作均按最小权限审计记录。',
    emailLabel: '内部员工邮箱',
    emailPlaceholder: 'ops.admin@platform.local',
    totpLabel: '6 位 TOTP 动态验证码',
    totpHint: '请输入员工本人身份验证器生成的 6 位数字验证码。',
    devHintPrefix: '本机开发档位（APP_PROFILE=local）未绑定因子账号兜底动态码：',
    submit: '验证并进入运营台',
    submitting: '正在验证…',
    unavailable: '当前环境尚未完成会话签名密钥或平台数据库连接配置，暂时无法登录。',
    invalid_email: '请输入有效的内部员工邮箱地址。',
    invalid_totp: '请输入 6 位数字 TOTP 验证码。',
    totp_mismatch: 'TOTP 验证码不正确或尚未启用验证器，请重试。',
    forbidden: '该邮箱不是有效在职的平台运营员工账号，拒绝签发会话。',
    lockedFallback: '账号因连续 5 次验证失败已锁定，请 15 分钟后再试。',
    lockedWithTime: (unlockAt: string) => `账号因连续 5 次验证失败已锁定，请在 ${unlockAt} 后再试。`,
  },
  en: {
    heading: 'Platform Ops Staff Sign-In',
    subtitle: 'I1-08 enforced 2FA (TOTP). All operator actions are least-privilege and audit-logged.',
    emailLabel: 'Staff work email',
    emailPlaceholder: 'ops.admin@platform.local',
    totpLabel: '6-digit TOTP authenticator code',
    totpHint: 'Enter the 6-digit code from your personal authenticator app.',
    devHintPrefix: 'Local development profile (APP_PROFILE=local) fallback TOTP code: ',
    submit: 'Verify & Enter Ops Console',
    submitting: 'Verifying…',
    unavailable: 'Session signing key or platform database is not configured in this environment.',
    invalid_email: 'Enter a valid staff email address.',
    invalid_totp: 'Enter a 6-digit numeric TOTP code.',
    totp_mismatch: 'Invalid TOTP verification code or authenticator not enrolled. Please try again.',
    forbidden: 'This email is not registered as an active platform operations staff member.',
    lockedFallback: 'Account locked after 5 consecutive failed attempts. Try again in 15 minutes.',
    lockedWithTime: (unlockAt: string) => `Account locked after 5 consecutive failed attempts. Try again after ${unlockAt}.`,
  },
} as const

type LoginErrorCode = NonNullable<OpsLoginFormState['errorCode']>

export function OpsLoginForm({ locale, nextPath, localDevTotpHint }: { locale: string; nextPath: string; localDevTotpHint: string | null }) {
  const c = locale === 'en' ? COPY.en : COPY['zh-CN']
  const [state, action, pending] = useActionState<OpsLoginFormState, FormData>(signInOpsStaffAction, {})
  const [email, setEmail] = useState('')
  const [totp, setTotp] = useState('')
  const [clientError, setClientError] = useState<LoginErrorCode | null>(null)
  const [dismissedServerState, setDismissedServerState] = useState<OpsLoginFormState | null>(null)

  const emailId = useId()
  const totpId = useId()
  const totpHintId = useId()
  const errorId = useId()

  const emailRef = useRef<HTMLInputElement>(null)
  const totpRef = useRef<HTMLInputElement>(null)
  const alertRef = useRef<HTMLDivElement>(null)

  const activeServerError = state === dismissedServerState ? null : (state.errorCode ?? null)
  const activeError: LoginErrorCode | null = clientError ?? activeServerError

  let errorMessage: string | null = null
  if (activeError === 'locked') {
    const formattedUnlock = state.lockedUntil ? formatOpsMalaysiaDateTime(state.lockedUntil) : '—'
    errorMessage = formattedUnlock !== '—' ? c.lockedWithTime(formattedUnlock) : c.lockedFallback
  } else if (activeError) {
    errorMessage = c[activeError]
  }

  const emailInvalid = activeError === 'invalid_email' || activeError === 'forbidden'
  const totpInvalid = activeError === 'invalid_totp' || activeError === 'totp_mismatch'

  useEffect(() => {
    if (!state.errorCode) return
    if (state.errorCode === 'invalid_email') {
      emailRef.current?.focus()
    } else if (state.errorCode === 'invalid_totp' || state.errorCode === 'totp_mismatch') {
      totpRef.current?.focus()
    } else {
      alertRef.current?.focus()
    }
  }, [state])

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    const normalizedEmail = email.trim().toLowerCase()
    const normalizedTotp = totp.trim()

    if (normalizedEmail.length === 0 || normalizedEmail.length > 254 || !EMAIL_RE.test(normalizedEmail)) {
      event.preventDefault()
      setClientError('invalid_email')
      setDismissedServerState(state)
      emailRef.current?.focus()
      return
    }
    if (!TOTP_RE.test(normalizedTotp)) {
      event.preventDefault()
      setClientError('invalid_totp')
      setDismissedServerState(state)
      totpRef.current?.focus()
      return
    }
    setClientError(null)
    setDismissedServerState(null)
  }

  return (
    <section className="mx-auto w-full max-w-md rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
      <div className="space-y-1.5">
        <h1 className="type-h2 text-ink">{c.heading}</h1>
        <p className="text-sm text-ink-muted">{c.subtitle}</p>
      </div>

      {errorMessage ? (
        <div
          ref={alertRef}
          id={errorId}
          tabIndex={-1}
          role="alert"
          data-ops-login-error={activeError ?? undefined}
          data-ops-locked-until={activeError === 'locked' ? state.lockedUntil : undefined}
          className="mt-4 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger"
        >
          {errorMessage}
        </div>
      ) : null}

      <form action={action} onSubmit={handleSubmit} noValidate className="mt-5 space-y-4">
        <input type="hidden" name="next" value={nextPath} />

        <div className="space-y-1.5">
          <label htmlFor={emailId} className="block text-sm font-medium text-ink">
            {c.emailLabel}
          </label>
          <input
            ref={emailRef}
            id={emailId}
            name="email"
            type="email"
            required
            value={email}
            onChange={(e) => {
              setEmail(e.target.value)
              if (emailInvalid) {
                setClientError(null)
                setDismissedServerState(state)
              }
            }}
            autoComplete="username"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="next"
            aria-invalid={emailInvalid ? 'true' : 'false'}
            aria-describedby={emailInvalid ? errorId : undefined}
            placeholder={c.emailPlaceholder}
            className="ui-interactive w-full min-h-11 rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink placeholder:text-ink-subtle"
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor={totpId} className="block text-sm font-medium text-ink">
            {c.totpLabel}
          </label>
          <input
            ref={totpRef}
            id={totpId}
            name="totp"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="done"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            value={totp}
            onChange={(e) => {
              setTotp(e.target.value)
              if (totpInvalid) {
                setClientError(null)
                setDismissedServerState(state)
              }
            }}
            aria-invalid={totpInvalid ? 'true' : 'false'}
            aria-describedby={totpInvalid ? `${totpHintId} ${errorId}` : totpHintId}
            className="ui-interactive w-full min-h-11 rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono text-sm tracking-widest text-ink"
          />
          <p id={totpHintId} className="text-xs text-ink-muted">
            {c.totpHint}
          </p>
        </div>

        {localDevTotpHint ? (
          <p className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs text-ink-muted">
            {c.devHintPrefix}
            <code className="font-mono font-semibold text-ink">{localDevTotpHint}</code>
          </p>
        ) : null}

        <button
          type="submit"
          disabled={pending}
          className="ui-interactive ui-press-primary inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-60"
        >
          {pending ? c.submitting : c.submit}
        </button>
      </form>
    </section>
  )
}
