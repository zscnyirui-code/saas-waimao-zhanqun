'use client'

import { useLocale, useTranslations } from 'next-intl'
import { type FormEvent, useActionState, useEffect, useRef, useState } from 'react'
import { requestCode, verifyCode } from './actions'
import enSms from './messages/en.json'
import zhCnSms from './messages/zh-CN.json'
import {
  enterSmsCodeError,
  formatSmsContextValue,
  INITIAL_SMS_FLOW_STATE,
  type LoginChannel,
  returnToSmsVerification,
  SMS_DIAL_CODES,
  type SmsDialCode,
  type SmsFlowState,
  submitSmsPhone,
} from './sms-flow'
import { INITIAL_LOGIN_STATE, type LoginState } from './state'

const inputClass =
  'ui-interactive block w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2.5 text-base text-ink placeholder:text-ink-subtle aria-invalid:border-danger'
const primaryButton =
  'ui-interactive ui-press-primary mt-5 inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-60'
const secondaryButton =
  'ui-interactive ui-press-outline mt-3 inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover disabled:opacity-60'

/**
 * 两步登录：填邮箱发码 → 填 6 位验证码；并按 Figma 2:4（237:53709 / 237:53749 / 2243:19458）支持手机短信验证流程。
 * 字段写法按现代 Web 指南 autofill-sign-in-form、sms-otp-form 与 accessible-error-announcement：
 * 验证码用单个 type=text + inputMode=numeric + autoComplete=one-time-code，提示写在输入框上方；
 * 短信验证码无效或过期时留在同一短信验证流程并保留原手机号，仅在显式选择备用邮箱时切换渠道。
 */
export function LoginForm({ available }: { available: boolean }) {
  const t = useTranslations('auth')
  const locale = useLocale()
  const smsCopy = locale === 'en' ? enSms : zhCnSms
  const [channel, setChannel] = useState<LoginChannel>('email')
  const [balanceFallback, setBalanceFallback] = useState(false)
  const [sms, setSms] = useState<SmsFlowState>(INITIAL_SMS_FLOW_STATE)
  const [smsCodeValue, setSmsCodeValue] = useState('')
  const [emailState, sendAction, sending] = useActionState(requestCode, INITIAL_LOGIN_STATE)
  // 第二步单独一份状态；“换一个邮箱”是回到 /login 的普通链接，重新从第一步开始
  const [codeState, verifyAction, verifying] = useActionState<LoginState, FormData>(verifyCode, INITIAL_LOGIN_STATE)
  const onCodeStep = emailState.step === 'code' && codeState.error !== 'unavailable'
  const codeRef = useRef<HTMLInputElement>(null)
  const smsCodeRef = useRef<HTMLInputElement>(null)

  // 进入第二步时把焦点放到验证码框（键盘用户不用再按 Tab 找）
  useEffect(() => {
    if (channel === 'email' && onCodeStep) codeRef.current?.focus()
  }, [channel, onCodeStep])

  useEffect(() => {
    if (channel === 'sms' && sms.step === 'code') smsCodeRef.current?.focus()
  }, [channel, sms.step])

  if (!available) {
    return (
      <p role="alert" className="mt-8 rounded-[var(--radius-control)] bg-warn-soft px-4 py-3 text-sm text-warn">
        {t('unavailable')}
      </p>
    )
  }

  if (channel === 'sms') {
    const contextValue = formatSmsContextValue(smsCopy.methodSmsPrefix, sms.dialCode, sms.phone, smsCopy.originalPhoneFallback)

    if (sms.step === 'phone') {
      const handlePhoneSubmit = (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault()
        const next = submitSmsPhone(sms, sms.dialCode, sms.phone)
        setSms(next)
        if (next.step === 'code') setSmsCodeValue('')
      }

      return (
        <div data-login-channel="sms" data-sms-step="phone" className="mt-8">
          <p className="text-xs font-normal text-brand-strong">{smsCopy.secureSignIn}</p>
          <h2 className="mt-1 text-xl font-bold text-ink">{smsCopy.smsTitle}</h2>
          <p className="mt-1.5 text-sm text-ink-muted">{smsCopy.smsSubtitle}</p>

          <form onSubmit={handlePhoneSubmit} noValidate className="mt-6">
            <label htmlFor="sms-phone" className="block text-sm font-medium text-ink">
              {smsCopy.phoneLabel}
            </label>
            <p id="sms-phone-hint" className="mt-1 text-xs text-ink-muted">
              {smsCopy.phoneHint}
            </p>
            <div className="mt-2 flex gap-2">
              <select
                aria-label={smsCopy.dialCodeLabel}
                name="dialCode"
                value={sms.dialCode}
                onChange={(e) => setSms((prev) => ({ ...prev, dialCode: e.target.value as SmsDialCode, phoneInvalid: false }))}
                className="ui-interactive w-24 shrink-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-2.5 py-2.5 text-sm text-ink"
              >
                {SMS_DIAL_CODES.map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </select>
              <input
                id="sms-phone"
                name="phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel-national"
                placeholder={smsCopy.phonePlaceholder}
                value={sms.phone}
                onChange={(e) => setSms((prev) => ({ ...prev, phone: e.target.value, phoneInvalid: false }))}
                aria-describedby={sms.phoneInvalid ? 'sms-phone-hint sms-phone-error' : 'sms-phone-hint'}
                aria-invalid={sms.phoneInvalid ? 'true' : 'false'}
                className={inputClass}
              />
            </div>
            {sms.phoneInvalid ? (
              <p id="sms-phone-error" role="alert" className="mt-2 text-sm text-danger">
                {smsCopy.invalidPhone}
              </p>
            ) : null}
            <button type="submit" className={primaryButton}>
              {smsCopy.sendSmsCode}
            </button>
          </form>

          <button
            type="button"
            data-sms-action="insufficient-balance"
            onClick={() => {
              setBalanceFallback(true)
              setChannel('email')
            }}
            className={secondaryButton}
          >
            {smsCopy.insufficientBalance}
          </button>
          <button
            type="button"
            data-sms-action="back-to-email"
            onClick={() => {
              setBalanceFallback(false)
              setChannel('email')
            }}
            className={secondaryButton}
          >
            {smsCopy.backToEmail}
          </button>
          <p className="mt-4 text-xs text-ink-subtle">{smsCopy.smsNoSendNotice}</p>
        </div>
      )
    }

    if (sms.step === 'code') {
      const handleSmsVerifySubmit = (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault()
        // FRZ09-UI-SMS-ERROR：当前阶段不发送真实短信、不授权登录；校验失败或过期留在同一短信验证流程
        setSms((prev) => enterSmsCodeError(prev))
      }

      return (
        <div data-login-channel="sms" data-sms-step="code" className="mt-8">
          <p className="text-xs font-normal text-brand-strong">{smsCopy.secureSignIn}</p>
          <h2 className="mt-1 text-xl font-bold text-ink">{smsCopy.verifyPhoneTitle}</h2>
          <p className="mt-1.5 text-sm text-ink-muted">{smsCopy.verifyPhoneSubtitle}</p>

          <div className="mt-4 rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-2.5">
            <p className="text-xs text-ink-muted">{smsCopy.methodLabel}</p>
            <p className="mt-0.5 text-sm font-medium text-ink">{contextValue}</p>
          </div>

          <form onSubmit={handleSmsVerifySubmit} className="mt-5">
            <label htmlFor="sms-code" className="block text-sm font-medium text-ink">
              {smsCopy.smsCodeLabel}
            </label>
            <p id="sms-code-hint" className="mt-1 text-xs text-ink-muted">
              {smsCopy.smsCodeHint}
            </p>
            <input
              ref={smsCodeRef}
              id="sms-code"
              name="smsCode"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
              enterKeyHint="done"
              required
              value={smsCodeValue}
              onChange={(e) => setSmsCodeValue(e.target.value)}
              aria-describedby="sms-code-hint"
              aria-invalid="false"
              className={`mt-2 font-mono tracking-[0.35em] ${inputClass}`}
            />
            <button type="submit" className={primaryButton}>
              {smsCopy.verifyAndContinue}
            </button>
          </form>

          <button type="button" data-sms-action="sms-code-error" onClick={() => setSms((prev) => enterSmsCodeError(prev))} className={secondaryButton}>
            {smsCopy.codeInvalidOrExpiredAction}
          </button>
          <button
            type="button"
            data-sms-action="fallback-email"
            onClick={() => {
              setBalanceFallback(false)
              setChannel('email')
            }}
            className={secondaryButton}
          >
            {smsCopy.switchToEmail}
          </button>
          <p className="mt-4 text-xs text-ink-subtle">{smsCopy.smsNoSendNotice}</p>
        </div>
      )
    }

    return (
      <div data-login-channel="sms" data-sms-step="error" className="mt-8">
        <p className="text-xs font-normal text-brand-strong">{smsCopy.secureSignIn}</p>
        <div role="alert" className="mt-1">
          <h2 className="text-[28px] font-bold leading-[36px] text-ink">{smsCopy.smsErrorTitle}</h2>
          <p className="mt-2 text-sm text-ink-muted">{smsCopy.smsErrorBody}</p>
        </div>

        <div data-sms-context-card="" className="mt-5 rounded-[var(--radius-control)] border border-line bg-surface px-4 py-3">
          <p className="text-xs text-ink-muted">{smsCopy.methodLabel}</p>
          <p className="mt-0.5 text-sm font-medium text-ink">{contextValue}</p>
        </div>

        <button
          type="button"
          data-sms-action="retry-sms"
          onClick={() => {
            setSmsCodeValue('')
            setSms((prev) => returnToSmsVerification(prev))
          }}
          className={primaryButton}
        >
          {smsCopy.backToSmsVerify}
        </button>
        <button
          type="button"
          data-sms-action="fallback-email"
          onClick={() => {
            setBalanceFallback(false)
            setChannel('email')
          }}
          className={secondaryButton}
        >
          {smsCopy.useEmailCode}
        </button>
      </div>
    )
  }

  if (!onCodeStep) {
    const error = emailState.error
    return (
      <div data-login-channel="email" className="mt-8">
        {balanceFallback ? (
          <p role="status" className="mb-4 rounded-[var(--radius-control)] bg-warn-soft px-3 py-2 text-sm text-warn">
            {smsCopy.balanceFallbackNotice}
          </p>
        ) : null}
        <form action={sendAction}>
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
        <button
          type="button"
          data-sms-action="open-sms"
          onClick={() => {
            setBalanceFallback(false)
            setSms((prev) => ({ ...prev, step: 'phone', phoneInvalid: false }))
            setChannel('sms')
          }}
          className={secondaryButton}
        >
          {smsCopy.usePhone}
        </button>
      </div>
    )
  }

  const devCode = emailState.devCode
  const error = codeState.error
  return (
    <div data-login-channel="email" className="mt-8">
      <form action={verifyAction}>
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
    </div>
  )
}
