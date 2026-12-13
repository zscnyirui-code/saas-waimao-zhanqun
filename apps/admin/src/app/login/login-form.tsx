'use client'

import { useTranslations } from 'next-intl'
import { useActionState, useEffect, useRef } from 'react'
import { requestCode, verifyCode } from './actions'
import { INITIAL_LOGIN_STATE, type LoginState } from './state'

const inputClass =
  'ui-interactive block w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2.5 text-base text-ink placeholder:text-ink-subtle aria-invalid:border-danger'
const primaryButton =
  'ui-interactive ui-press-primary mt-5 inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-60'

/**
 * 两步登录：填邮箱发码 → 填 6 位验证码。都是原生表单提交给服务端动作，脚本没加载完也能用。
 * 字段写法按现代 Web 指南 autofill-sign-in-form 与 sms-otp-form：type=email + autocomplete=username；
 * 验证码用单个 type=text + inputmode=numeric + autocomplete=one-time-code，提示写在输入框上方。
 */
export function LoginForm({ available }: { available: boolean }) {
  const t = useTranslations('auth')
  const [emailState, sendAction, sending] = useActionState(requestCode, INITIAL_LOGIN_STATE)
  // 第二步单独一份状态；“换一个邮箱”是回到 /login 的普通链接，重新从第一步开始
  const [codeState, verifyAction, verifying] = useActionState<LoginState, FormData>(verifyCode, INITIAL_LOGIN_STATE)
  const onCodeStep = emailState.step === 'code' && codeState.error !== 'unavailable'
  const codeRef = useRef<HTMLInputElement>(null)

  // 进入第二步时把焦点放到验证码框（键盘用户不用再按 Tab 找）
  useEffect(() => {
    if (onCodeStep) codeRef.current?.focus()
  }, [onCodeStep])

  if (!available) {
    return (
      <p role="alert" className="mt-8 rounded-[var(--radius-control)] bg-warn-soft px-4 py-3 text-sm text-warn">
        {t('unavailable')}
      </p>
    )
  }

  if (!onCodeStep) {
    const error = emailState.error
    return (
      <form action={sendAction} className="mt-8">
        <label htmlFor="email" className="block text-sm font-medium text-ink">
          {t('email')}
        </label>
        <p id="email-hint" className="mt-1 text-xs text-ink-muted">
          {t('emailHint')}
        </p>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          spellCheck={false}
          enterKeyHint="send"
          required
          maxLength={254}
          defaultValue={emailState.email ?? ''}
          aria-describedby={error ? 'email-hint email-error' : 'email-hint'}
          aria-invalid={error ? true : undefined}
          className={`mt-2 ${inputClass}`}
        />
        {error ? (
          <p id="email-error" role="alert" className="mt-2 text-sm text-danger">
            {t(error)}
          </p>
        ) : null}
        <button type="submit" disabled={sending} className={primaryButton}>
          {t('sendCode')}
        </button>
        <p className="mt-4 text-xs text-ink-subtle">{t('localOnlyNotice')}</p>
      </form>
    )
  }

  const devCode = emailState.devCode
  const error = codeState.error
  return (
    <form action={verifyAction} className="mt-8">
      <p className="text-sm text-ink-muted">{t('codeSentTo', { email: emailState.email ?? '' })}</p>
      {devCode ? (
        <p role="status" className="mt-3 rounded-[var(--radius-control)] bg-warn-soft px-3 py-2 text-sm text-warn">
          {t('devCodeNotice', { code: devCode })}
        </p>
      ) : null}
      <label htmlFor="code" className="mt-5 block text-sm font-medium text-ink">
        {t('code')}
      </label>
      <p id="code-hint" className="mt-1 text-xs text-ink-muted">
        {t('codeHint')}
      </p>
      <input
        ref={codeRef}
        id="code"
        name="code"
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="\d{6}"
        maxLength={6}
        enterKeyHint="done"
        required
        aria-describedby={error ? 'code-hint code-error' : 'code-hint'}
        aria-invalid={error ? true : undefined}
        className={`mt-2 font-mono tracking-[0.35em] ${inputClass}`}
      />
      {error ? (
        <p id="code-error" role="alert" className="mt-2 text-sm text-danger">
          {t(error)}
        </p>
      ) : null}
      <button type="submit" disabled={verifying} className={primaryButton}>
        {t('signIn')}
      </button>
      <a href="/login" className="ui-interactive mt-4 inline-block rounded-[var(--radius-control)] text-sm text-brand hover:text-brand-strong">
        {t('changeEmail')}
      </a>
    </form>
  )
}
