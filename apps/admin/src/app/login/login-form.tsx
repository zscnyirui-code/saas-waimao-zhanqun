'use client'

import { useLocale, useTranslations } from 'next-intl'
import { type FormEvent, useActionState, useEffect, useRef, useState } from 'react'
import { forgetAllAiAnswers } from '@/components/ai/metered-text-box'
import { OneTimeCodeInput } from '@/components/ui/one-time-code-input'
import { requestCode, verifyCode } from './actions'
import {
  formatCountdownClock,
  formatLoginMessage,
  LIMITED_LOCKOUT_SEC,
  type LoginReason,
  parseLoginReason,
  SMS_RESEND_COOLDOWN_SEC,
  type SmsChannelMode,
  sanitizeLoginNextPath,
  suspendedMessage,
} from './login-guard-model'
import enCopy from './messages/en.json'
import zhCnCopy from './messages/zh-CN.json'
import {
  clearSmsCodeError,
  formatSmsContextValue,
  INITIAL_SMS_FLOW_STATE,
  isValidSmsCodeInput,
  type LoginChannel,
  markSmsCodeError,
  SMS_DIAL_CODES,
  type SmsDialCode,
  type SmsFlowState,
  submitSmsPhone,
} from './sms-flow'
import { INITIAL_LOGIN_STATE, type LoginState } from './state'

const inputClass =
  'ui-interactive block min-h-11 min-w-0 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2.5 text-base text-ink placeholder:text-ink-subtle aria-invalid:border-danger'
const primaryButton =
  'ui-interactive ui-press-primary mt-5 inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-60'
const secondaryButton =
  'ui-interactive ui-press-outline mt-3 inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover disabled:opacity-60'

export interface LoginFormProps {
  available: boolean
  reason?: LoginReason | null
  /** Set when the browser still holds a session of a workspace that was suspended */
  suspendedCategory?: string | null
  nextPath?: string | null
  smsChannelMode?: SmsChannelMode
  signupHref?: string
}

interface LoginFormBodyProps extends LoginFormProps {
  onResetToEmail: () => void
}

/**
 * 两步登录：填邮箱发码 → 填 6 位验证码；并支持手机短信验证流程、连错 5 次后第 6 次 limited 锁定倒计时、
 * 会话过期横幅（reason=expired + 安全站内 next 回跳）与短信通道降级 / 60 秒重发倒计时。
 * 字段写法按现代 Web 指南 forms、accessibility、validate-input-after-interaction、sms-otp-form 与 accessible-error-announcement：
 * 验证码用单个 type=text + inputMode=numeric + autoComplete=one-time-code，提示写在输入框上方；
 * 动态倒计时使用 aria-live="polite"，会话过期通知使用 role="status"，避免与行内校验 role="alert" 冲突。
 */
export function LoginForm(props: LoginFormProps) {
  const [sessionKey, setSessionKey] = useState(0)
  return <LoginFormBody key={sessionKey} {...props} onResetToEmail={() => setSessionKey((prev) => prev + 1)} />
}

function LoginFormBody({
  available,
  reason = null,
  suspendedCategory = null,
  nextPath = null,
  smsChannelMode = 'interactive-fallback',
  signupHref = '/signup',
  onResetToEmail,
}: LoginFormBodyProps) {
  // whoever signs in next in this tab finds no paid AI answer of the member before
  useEffect(forgetAllAiAnswers, [])
  const t = useTranslations('auth')
  const locale = useLocale()
  const loginCopy = locale === 'en' ? enCopy : zhCnCopy
  const activeReason = parseLoginReason(reason)
  const safeNext = sanitizeLoginNextPath(nextPath)

  const [channel, setChannel] = useState<LoginChannel>('email')
  const [sms, setSms] = useState<SmsFlowState>(INITIAL_SMS_FLOW_STATE)
  const [smsCodeValue, setSmsCodeValue] = useState('')
  const [smsCooldownSec, setSmsCooldownSec] = useState(0)
  const [elapsedLockSec, setElapsedLockSec] = useState(0)
  const lastLockAttemptRef = useRef<number | undefined>(undefined)

  const [emailState, sendAction, sending] = useActionState(requestCode, INITIAL_LOGIN_STATE)
  const [codeState, verifyAction, verifying] = useActionState<LoginState, FormData>(verifyCode, INITIAL_LOGIN_STATE)
  const onCodeStep = emailState.step === 'code' && codeState.error !== 'unavailable'

  const codeRef = useRef<HTMLInputElement>(null)
  const smsPhoneRef = useRef<HTMLInputElement>(null)
  const smsCodeRef = useRef<HTMLInputElement>(null)

  const isLimited = codeState.error === 'limited'
  const serverRetrySec = isLimited ? Math.max(1, codeState.retryAfterSec ?? LIMITED_LOCKOUT_SEC) : 0
  if (isLimited) {
    const attemptTag = codeState.failedAttempts ?? 6
    if (lastLockAttemptRef.current !== attemptTag) {
      lastLockAttemptRef.current = attemptTag
      if (elapsedLockSec !== 0) setElapsedLockSec(0)
    }
  } else if (lastLockAttemptRef.current !== undefined) {
    lastLockAttemptRef.current = undefined
    if (elapsedLockSec !== 0) setElapsedLockSec(0)
  }
  const activeRetrySec = isLimited ? Math.max(0, serverRetrySec - elapsedLockSec) : 0
  const isLimitedLocked = isLimited && activeRetrySec > 0
  const hasLimitedCountdown = isLimited && activeRetrySec > 0

  // 进入第二步时把焦点放到验证码框（键盘用户不用再按 Tab 找）
  useEffect(() => {
    if (channel === 'email' && onCodeStep) codeRef.current?.focus()
  }, [channel, onCodeStep])

  useEffect(() => {
    if (channel === 'sms' && smsChannelMode !== 'b008-disabled' && sms.step === 'code') {
      smsCodeRef.current?.focus()
    }
  }, [channel, sms.step, smsChannelMode])

  // limited 锁定态每秒实时递减解锁倒计时
  useEffect(() => {
    if (!hasLimitedCountdown) return
    const timer = window.setInterval(() => {
      setElapsedLockSec((prev) => prev + 1)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [hasLimitedCountdown])

  // 短信通道已接通时，验证码步 60 秒重发冷却倒计时
  const hasSmsCooldown = channel === 'sms' && smsChannelMode === 'connected' && sms.step === 'code' && smsCooldownSec > 0
  useEffect(() => {
    if (!hasSmsCooldown) return
    const timer = window.setInterval(() => {
      setSmsCooldownSec((prev) => (prev > 0 ? prev - 1 : 0))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [hasSmsCooldown])

  // once a code is being entered it may be for another account, so the notice about this browser's session goes away
  const expiredBanner =
    suspendedCategory && !onCodeStep ? (
      <p
        data-login-reason="suspended"
        role="status"
        className="mt-5 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft px-4 py-3 text-sm text-warn break-words"
      >
        {suspendedMessage(loginCopy, suspendedCategory)}
      </p>
    ) : activeReason === 'expired' ? (
      <div
        data-login-reason="expired"
        role="status"
        className="mt-5 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft px-4 py-3 text-sm text-warn break-words"
      >
        <p className="font-semibold">{loginCopy.sessionExpiredTitle}</p>
        <p className="mt-1 text-xs text-ink-muted">{loginCopy.sessionExpiredBody}</p>
      </div>
    ) : null

  if (!available) {
    return (
      <>
        <p data-login-subtitle="" className="mt-3 text-sm text-ink-muted">
          {t('subtitle')}
        </p>
        {expiredBanner}
        <p role="alert" className="mt-8 rounded-[var(--radius-control)] bg-warn-soft px-4 py-3 text-sm text-warn">
          {t('unavailable')}
        </p>
      </>
    )
  }

  if (channel === 'sms') {
    if (smsChannelMode === 'b008-disabled') {
      return (
        <>
          <p data-login-subtitle="" className="mt-3 text-sm text-ink-muted">
            {loginCopy.smsChannelSubtitle}
          </p>
          {expiredBanner}
          <div data-login-channel="sms" data-sms-b008-degraded="true" className="mt-8 min-w-0">
            <div role="status" className="rounded-[var(--radius-card)] border border-line bg-surface-muted p-5 text-sm text-ink break-words">
              <p className="text-xs font-medium text-brand-strong">{loginCopy.secureSignIn}</p>
              <h2 className="mt-1 text-lg font-semibold text-ink">{loginCopy.smsDegradedTitle}</h2>
              <p className="mt-2 text-sm text-ink">{loginCopy.smsNoSendNotice}</p>
              <p className="mt-1.5 text-xs text-ink-muted">{loginCopy.smsDegradedDetail}</p>
              <button
                type="button"
                data-sms-action="back-to-email"
                onClick={() => {
                  setSms((prev) => ({ ...prev, phoneInvalid: false, codeError: false }))
                  setChannel('email')
                }}
                className={primaryButton}
              >
                {loginCopy.backToEmail}
              </button>
            </div>
          </div>
        </>
      )
    }

    const contextValue = formatSmsContextValue(loginCopy.methodSmsPrefix, sms.dialCode, sms.phone, loginCopy.originalPhoneFallback)

    if (sms.step === 'phone') {
      const handlePhoneSubmit = (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault()
        const next = submitSmsPhone(sms, sms.dialCode, sms.phone)
        setSms(next)
        if (next.step === 'code') {
          setSmsCodeValue('')
          if (smsChannelMode === 'connected') {
            setSmsCooldownSec(SMS_RESEND_COOLDOWN_SEC)
          }
        } else {
          smsPhoneRef.current?.focus()
        }
      }

      return (
        <>
          <p data-login-subtitle="" className="mt-3 text-sm text-ink-muted">
            {loginCopy.smsChannelSubtitle}
          </p>
          {expiredBanner}
          <div data-login-channel="sms" data-sms-step="phone" className="mt-8 min-w-0">
            <p className="text-xs font-normal text-brand-strong">{loginCopy.secureSignIn}</p>
            <h2 className="mt-1 text-xl font-bold text-ink">{loginCopy.smsTitle}</h2>
            <p className="mt-1.5 text-sm text-ink-muted">{loginCopy.smsSubtitle}</p>

            <form onSubmit={handlePhoneSubmit} noValidate className="mt-6">
              <label htmlFor="sms-phone" className="block text-sm font-medium text-ink">
                {loginCopy.phoneLabel}
              </label>
              <p id="sms-phone-hint" className="mt-1 text-xs text-ink-muted">
                {loginCopy.phoneHint}
              </p>
              <div className="mt-2 flex min-w-0 gap-2">
                <select
                  aria-label={loginCopy.dialCodeLabel}
                  name="dialCode"
                  value={sms.dialCode}
                  onChange={(e) => setSms((prev) => ({ ...prev, dialCode: e.target.value as SmsDialCode, phoneInvalid: false }))}
                  className="ui-interactive min-h-11 w-24 shrink-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-2.5 py-2.5 text-sm text-ink"
                >
                  {SMS_DIAL_CODES.map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </select>
                <input
                  ref={smsPhoneRef}
                  id="sms-phone"
                  name="phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel-national"
                  placeholder={loginCopy.phonePlaceholder}
                  value={sms.phone}
                  onChange={(e) => setSms((prev) => ({ ...prev, phone: e.target.value, phoneInvalid: false }))}
                  aria-describedby={sms.phoneInvalid ? 'sms-phone-hint sms-phone-error' : 'sms-phone-hint'}
                  aria-invalid={sms.phoneInvalid ? 'true' : 'false'}
                  className={inputClass}
                />
              </div>
              {sms.phoneInvalid ? (
                <p
                  id="sms-phone-error"
                  role="alert"
                  className="mt-2 rounded-[var(--radius-control)] border border-danger/25 bg-danger-soft px-3 py-2 text-sm text-danger"
                >
                  {loginCopy.invalidPhone}
                </p>
              ) : null}
              <button type="submit" className={primaryButton}>
                {loginCopy.sendSmsCode}
              </button>
            </form>

            <button
              type="button"
              data-sms-action="back-to-email"
              onClick={() => {
                setSms((prev) => ({ ...prev, phoneInvalid: false, codeError: false }))
                setChannel('email')
              }}
              className={secondaryButton}
            >
              {loginCopy.backToEmail}
            </button>
            {smsChannelMode !== 'connected' ? <p className="mt-4 text-xs text-ink-subtle">{loginCopy.smsNoSendNotice}</p> : null}
          </div>
        </>
      )
    }

    const handleSmsVerifySubmit = (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault()
      if (!isValidSmsCodeInput(smsCodeValue)) {
        setSms((prev) => markSmsCodeError(prev))
        smsCodeRef.current?.focus()
        return
      }
      setSms((prev) => markSmsCodeError(prev))
      smsCodeRef.current?.focus()
    }

    const handleSmsResend = () => {
      if (smsCooldownSec > 0) return
      setSmsCodeValue('')
      setSms((prev) => clearSmsCodeError(prev))
      setSmsCooldownSec(SMS_RESEND_COOLDOWN_SEC)
      smsCodeRef.current?.focus()
    }

    return (
      <>
        <p data-login-subtitle="" className="mt-3 text-sm text-ink-muted">
          {loginCopy.smsChannelSubtitle}
        </p>
        {expiredBanner}
        <div data-login-channel="sms" data-sms-step="code" className="mt-8 min-w-0">
          <p className="text-xs font-normal text-brand-strong">{loginCopy.secureSignIn}</p>
          <h2 className="mt-1 text-xl font-bold text-ink">{loginCopy.verifyPhoneTitle}</h2>
          <p className="mt-1.5 text-sm text-ink-muted">{loginCopy.verifyPhoneSubtitle}</p>

          <div data-sms-context-card="" className="mt-4 rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-2.5 break-words">
            <p className="text-xs text-ink-muted">{loginCopy.methodLabel}</p>
            <p className="mt-0.5 text-sm font-medium text-ink">{contextValue}</p>
          </div>

          <form onSubmit={handleSmsVerifySubmit} noValidate className="mt-5">
            <label htmlFor="sms-code" className="block text-sm font-medium text-ink">
              {loginCopy.smsCodeLabel}
            </label>
            <p id="sms-code-hint" className="mt-1 text-xs text-ink-muted">
              {loginCopy.smsCodeHint}
            </p>
            <OneTimeCodeInput
              ref={smsCodeRef}
              id="sms-code"
              name="smsCode"
              autoComplete="one-time-code"
              minLength={6}
              enterKeyHint="done"
              required
              value={smsCodeValue}
              onChange={(next) => {
                setSmsCodeValue(next)
                setSms((prev) => clearSmsCodeError(prev))
              }}
              aria-describedby={sms.codeError ? 'sms-code-hint sms-code-error' : 'sms-code-hint'}
              aria-invalid={sms.codeError ? 'true' : 'false'}
              className="mt-2"
            />
            {sms.codeError ? (
              <p
                id="sms-code-error"
                role="alert"
                className="mt-2 rounded-[var(--radius-control)] border border-danger/25 bg-danger-soft px-3 py-2 text-sm text-danger"
              >
                {loginCopy.smsCodeError}
              </p>
            ) : null}
            <button type="submit" className={primaryButton}>
              {loginCopy.verifyAndContinue}
            </button>
          </form>

          {smsChannelMode === 'connected' ? (
            <div className="mt-4 flex min-w-0 flex-col gap-2 rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
              <p data-sms-resend-countdown="" aria-live="polite" className="text-xs text-ink-muted break-words">
                {smsCooldownSec > 0 ? formatLoginMessage(loginCopy.smsResendCountdown, { seconds: smsCooldownSec }) : loginCopy.smsResendReady}
              </p>
              <button
                type="button"
                data-sms-action="resend-code"
                disabled={smsCooldownSec > 0}
                onClick={handleSmsResend}
                className="ui-interactive ui-press-outline inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:opacity-60"
              >
                {loginCopy.smsResendAction}
              </button>
            </div>
          ) : null}

          <button
            type="button"
            data-sms-action="fallback-email"
            onClick={() => {
              setSms((prev) => clearSmsCodeError(prev))
              setChannel('email')
            }}
            className={secondaryButton}
          >
            {loginCopy.switchToEmail}
          </button>
          {smsChannelMode !== 'connected' ? <p className="mt-4 text-xs text-ink-subtle">{loginCopy.smsNoSendNotice}</p> : null}
        </div>
      </>
    )
  }

  if (!onCodeStep) {
    const error = emailState.error
    return (
      <>
        <p data-login-subtitle="" className="mt-3 text-sm text-ink-muted">
          {t('subtitle')}
        </p>
        {expiredBanner}
        <div data-login-channel="email" className="mt-8 min-w-0">
          <form action={sendAction}>
            {safeNext ? <input type="hidden" name="next" value={safeNext} /> : null}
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
                {error === 'mailFailed' || error === 'noAccount' ? loginCopy[error] : t(error as Exclude<typeof error, 'suspended'>)}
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
              setSms((prev) => ({ ...prev, step: 'phone', phoneInvalid: false, codeError: false }))
              setChannel('sms')
            }}
            className={secondaryButton}
          >
            {loginCopy.usePhone}
          </button>
        </div>
      </>
    )
  }

  const devCode = emailState.devCode
  const error = codeState.error
  const nonLimitedError = error && error !== 'limited' ? error : undefined

  return (
    <>
      <p data-login-subtitle="" className="mt-3 text-sm text-ink-muted">
        {t('subtitle')}
      </p>
      {expiredBanner}
      <div data-login-channel="email" className="mt-8 min-w-0">
        <form action={verifyAction}>
          {safeNext ? <input type="hidden" name="next" value={safeNext} /> : null}
          <p className="text-sm text-ink-muted break-words">{t('codeSentTo', { email: emailState.email ?? '' })}</p>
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
          <OneTimeCodeInput
            ref={codeRef}
            id="code"
            name="code"
            autoComplete="one-time-code"
            minLength={6}
            enterKeyHint="done"
            required
            readOnly={isLimitedLocked}
            aria-describedby={isLimited ? 'code-hint code-limited-notice' : nonLimitedError ? 'code-hint code-error' : 'code-hint'}
            aria-invalid={
              nonLimitedError && nonLimitedError !== 'noAccount' && nonLimitedError !== 'accessEnded' && nonLimitedError !== 'suspended' ? true : undefined
            }
            className="mt-2"
          />
          {nonLimitedError ? (
            <p id="code-error" role="alert" className="mt-2 text-sm text-danger">
              {nonLimitedError === 'suspended'
                ? suspendedMessage(loginCopy, codeState.suspendedCategory)
                : nonLimitedError === 'accessEnded'
                  ? loginCopy.accessEnded
                  : nonLimitedError === 'noAccount' || nonLimitedError === 'mailFailed'
                    ? loginCopy[nonLimitedError]
                    : t(nonLimitedError)}
            </p>
          ) : null}
          {nonLimitedError === 'noAccount' || nonLimitedError === 'accessEnded' ? (
            <a
              href={signupHref}
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] text-sm font-medium text-brand hover:text-brand-strong"
            >
              {loginCopy.noAccountSignup}
            </a>
          ) : null}
          {isLimited ? (
            <div
              id="code-limited-notice"
              data-login-limited="true"
              className="mt-4 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-4 text-sm text-ink break-words"
            >
              <p className="font-semibold text-danger">{loginCopy.limitedTitle}</p>
              <p className="mt-1 text-xs text-ink-muted">{loginCopy.limitedBody}</p>
              <p data-limited-countdown="" aria-live="polite" className="mt-2.5 font-mono text-xs font-medium text-danger">
                {activeRetrySec > 0
                  ? formatLoginMessage(loginCopy.limitedCountdown, {
                      time: formatCountdownClock(activeRetrySec),
                      seconds: activeRetrySec,
                    })
                  : loginCopy.limitedUnlockedHint}
              </p>
              <div className="mt-3 flex flex-col gap-2">
                <button
                  type="button"
                  data-limited-action="switch-email"
                  onClick={onResetToEmail}
                  className="ui-interactive ui-press-outline inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                >
                  {loginCopy.limitedSwitchEmail}
                </button>
                <a
                  href="/help"
                  data-limited-action="contact-support"
                  className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] px-4 text-sm font-medium text-brand hover:bg-surface-hover hover:text-brand-strong"
                >
                  {loginCopy.limitedContactSupport}
                </a>
              </div>
            </div>
          ) : null}
          <button type="submit" disabled={verifying || isLimitedLocked} className={primaryButton}>
            {t('signIn')}
          </button>
          {!isLimited ? (
            <a
              href="/login"
              className="ui-interactive mt-3 inline-flex min-h-11 items-center rounded-[var(--radius-control)] text-sm text-brand hover:text-brand-strong"
            >
              {t('changeEmail')}
            </a>
          ) : null}
        </form>
      </div>
    </>
  )
}
