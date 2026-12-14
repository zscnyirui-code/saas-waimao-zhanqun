'use client'

import { useActionState, useId } from 'react'
import { type OpsLoginFormState, signInOpsStaffAction } from './actions'

const COPY = {
  'zh-CN': {
    heading: '平台运营台员工登录',
    subtitle: 'I1-08 强制两步验证（TOTP）。所有运营操作均按最小权限审计记录。',
    emailLabel: '内部员工邮箱',
    emailPlaceholder: 'ops.admin@platform.local',
    totpLabel: '6 位 TOTP 动态验证码',
    totpHint: '请输入身份验证器生成的 6 位数字验证码。',
    devHintPrefix: '本机开发档位（APP_PROFILE=local）测试动态码：',
    submit: '验证并进入运营台',
    submitting: '正在验证…',
    unavailable: '当前档位未启用本机员工登录，须接入正式身份服务（Logto + TOTP）。',
    invalid_email: '请输入有效的内部员工邮箱地址。',
    invalid_totp: '请输入 6 位数字 TOTP 验证码。',
    totp_mismatch: 'TOTP 验证码不正确，请重试。',
  },
  en: {
    heading: 'Platform Ops Staff Sign-In',
    subtitle: 'I1-08 enforced 2FA (TOTP). All operator actions are least-privilege and audit-logged.',
    emailLabel: 'Staff work email',
    emailPlaceholder: 'ops.admin@platform.local',
    totpLabel: '6-digit TOTP authenticator code',
    totpHint: 'Enter the 6-digit code from your authenticator app.',
    devHintPrefix: 'Local development profile (APP_PROFILE=local) TOTP code: ',
    submit: 'Verify & Enter Ops Console',
    submitting: 'Verifying…',
    unavailable: 'Local staff sign-in is disabled in this profile. Connect the production identity provider (Logto + TOTP).',
    invalid_email: 'Enter a valid staff email address.',
    invalid_totp: 'Enter a 6-digit numeric TOTP code.',
    totp_mismatch: 'Invalid TOTP verification code. Please try again.',
  },
} as const

export function OpsLoginForm({
  locale,
  nextPath,
  localDevTotpHint,
}: {
  locale: string
  nextPath: string
  localDevTotpHint: string | null
}) {
  const c = locale === 'en' ? COPY.en : COPY['zh-CN']
  const [state, action, pending] = useActionState<OpsLoginFormState, FormData>(signInOpsStaffAction, {})
  const emailId = useId()
  const totpId = useId()
  const totpHintId = useId()

  const errorMessage = state.errorCode ? c[state.errorCode] : null

  return (
    <section className="mx-auto w-full max-w-md rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
      <div className="space-y-1.5">
        <h1 className="text-xl font-semibold text-ink">{c.heading}</h1>
        <p className="text-sm text-ink-muted">{c.subtitle}</p>
      </div>

      {errorMessage ? (
        <div role="alert" className="mt-4 rounded-[var(--radius-control)] border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
          {errorMessage}
        </div>
      ) : null}

      <form action={action} className="mt-5 space-y-4">
        <input type="hidden" name="next" value={nextPath} />

        <div className="space-y-1.5">
          <label htmlFor={emailId} className="block text-sm font-medium text-ink">
            {c.emailLabel}
          </label>
          <input
            id={emailId}
            name="email"
            type="email"
            required
            autoComplete="username"
            placeholder={c.emailPlaceholder}
            className="w-full min-h-11 rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink"
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor={totpId} className="block text-sm font-medium text-ink">
            {c.totpLabel}
          </label>
          <input
            id={totpId}
            name="totp"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            aria-describedby={totpHintId}
            className="w-full min-h-11 rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono text-sm tracking-widest text-ink"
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
          className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-white hover:opacity-95 disabled:opacity-60"
        >
          {pending ? c.submitting : c.submit}
        </button>
      </form>
    </section>
  )
}
