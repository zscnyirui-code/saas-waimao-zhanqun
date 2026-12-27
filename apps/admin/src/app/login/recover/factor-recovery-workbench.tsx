'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { OneTimeCodeInput } from '@/components/ui/one-time-code-input'
import {
  type AppealCooldownReceipt,
  type AppealFieldErrors,
  type AppealFormValues,
  classifyAppealSubmitResponse,
  classifyFactorVerifyResponse,
  FACTOR_LIMITED_LOCKOUT_SEC,
  type FactorRecoveryMode,
  type FactorRecoveryStage,
  formatCooldownHms,
  formatCountdownClock,
  formatLoginMessage,
  type RecoveryCodeVerifiedReceipt,
  sanitizeChallengeToken,
  sanitizeRecoveryNextPath,
  validateAppealForm,
  validateRecoveryCode,
  validateTotpCode,
} from './factor-recovery-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export interface FactorRecoveryWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly nextPath?: string | null
  readonly challengeId?: string | null
  readonly initialMode?: FactorRecoveryMode
  readonly emailVerifiedPendingFactor?: boolean
  readonly onNavigate?: (safeInternalPath: string) => void
}

type PendingRetryAction =
  | { readonly kind: 'totp'; readonly normalizedCode: string }
  | { readonly kind: 'recovery_code'; readonly normalizedCode: string }
  | { readonly kind: 'appeal'; readonly normalizedAppeal: AppealFormValues }

const EMPTY_APPEAL_VALUES: AppealFormValues = {
  workspaceIdentifier: '',
  accountEmail: '',
  businessDocumentNumber: '',
  alternateContact: '',
}

export function FactorRecoveryWorkbench({
  locale,
  nextPath,
  challengeId,
  initialMode = 'totp',
  emailVerifiedPendingFactor = false,
  onNavigate,
}: FactorRecoveryWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const safeNextPath = sanitizeRecoveryNextPath(nextPath, '/')
  const safeChallengeId = sanitizeChallengeToken(challengeId)
  const entryKey = `${locale}::${initialMode}::${safeNextPath}::${safeChallengeId}`

  const [prevEntryKey, setPrevEntryKey] = useState(entryKey)
  const [mode, setMode] = useState<FactorRecoveryMode>(initialMode)
  const [stage, setStage] = useState<FactorRecoveryStage>('form')
  const [sessionCompleted, setSessionCompleted] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  // 6 位动态口令状态
  const [totpCode, setTotpCode] = useState('')
  const [totpError, setTotpError] = useState<string | null>(null)

  // 一次性恢复码状态与当前挑战会话已消耗恢复码集合
  const [recoveryCode, setRecoveryCode] = useState('')
  const [recoveryCodeError, setRecoveryCodeError] = useState<string | null>(null)
  const [recoveryConsumedAlert, setRecoveryConsumedAlert] = useState<string | null>(null)
  const [recoveryReceipt, setRecoveryReceipt] = useState<RecoveryCodeVerifiedReceipt | null>(null)
  const consumedCodesRef = useRef<Set<string>>(new Set())

  // 72 小时人工申诉表单与冷静期回执状态
  const [appealValues, setAppealValues] = useState<AppealFormValues>(EMPTY_APPEAL_VALUES)
  const [appealErrors, setAppealErrors] = useState<AppealFieldErrors>({})
  const [appealReceipt, setAppealReceipt] = useState<AppealCooldownReceipt | null>(null)
  const [cooldownSecLeft, setCooldownSecLeft] = useState(0)

  // 连续错误限次锁定与 500 重试记忆
  const [failedAttempts, setFailedAttempts] = useState(0)
  const [limitedSecLeft, setLimitedSecLeft] = useState(FACTOR_LIMITED_LOCKOUT_SEC)
  const [verifiedRedirectTo, setVerifiedRedirectTo] = useState(safeNextPath)
  const lastActionRef = useRef<PendingRetryAction | null>(null)
  const inFlightRef = useRef(false)

  // 当路由上下文参数（challengeId / initialMode / nextPath / locale）切换时同步复位会话态
  if (prevEntryKey !== entryKey) {
    setPrevEntryKey(entryKey)
    setMode(initialMode)
    setStage('form')
    setSessionCompleted(false)
    setSubmitting(false)
    setTotpCode('')
    setTotpError(null)
    setRecoveryCode('')
    setRecoveryCodeError(null)
    setRecoveryConsumedAlert(null)
    setRecoveryReceipt(null)
    setAppealValues(EMPTY_APPEAL_VALUES)
    setAppealErrors({})
    setAppealReceipt(null)
    setCooldownSecLeft(0)
    setFailedAttempts(0)
    setLimitedSecLeft(FACTOR_LIMITED_LOCKOUT_SEC)
    setVerifiedRedirectTo(safeNextPath)
  }

  const cooldownActive = stage === 'cooldown_hold' && cooldownSecLeft > 0
  useEffect(() => {
    if (!cooldownActive) return
    const timer = setInterval(() => {
      setCooldownSecLeft((prev) => (prev > 0 ? prev - 1 : 0))
    }, 1_000)
    return () => clearInterval(timer)
  }, [cooldownActive])

  const limitedActive = stage === 'limited' && limitedSecLeft > 0
  useEffect(() => {
    if (!limitedActive) return
    const timer = setInterval(() => {
      setLimitedSecLeft((prev) => (prev > 0 ? prev - 1 : 0))
    }, 1_000)
    return () => clearInterval(timer)
  }, [limitedActive])

  const triggerSafeNavigation = useCallback(
    (rawTarget: string) => {
      const target = sanitizeRecoveryNextPath(rawTarget, safeNextPath)
      if (onNavigate) {
        onNavigate(target)
        return
      }
      if (typeof window !== 'undefined' && typeof window.location?.assign === 'function') {
        window.location.assign(target)
      }
    },
    [onNavigate, safeNextPath],
  )

  const switchMode = (nextMode: FactorRecoveryMode) => {
    setMode(nextMode)
    setStage('form')
    setTotpError(null)
    setRecoveryCodeError(null)
    setRecoveryConsumedAlert(null)
    setAppealErrors({})
  }

  const executeFactorVerify = async (verifyMode: 'totp' | 'recovery_code', normalizedCode: string) => {
    if (inFlightRef.current) return
    if (verifyMode === 'recovery_code' && consumedCodesRef.current.has(normalizedCode)) {
      setSessionCompleted(false)
      setStage('form')
      setRecoveryConsumedAlert(copy.recoveryCode.alreadyConsumedError)
      setRecoveryCodeError(copy.recoveryCode.alreadyConsumedError)
      return
    }

    lastActionRef.current = { kind: verifyMode, normalizedCode }
    inFlightRef.current = true
    setSubmitting(true)
    setTotpError(null)
    setRecoveryCodeError(null)
    setRecoveryConsumedAlert(null)

    try {
      const bodyPayload: Record<string, string> = {
        method: verifyMode,
        code: normalizedCode,
        next: safeNextPath,
      }
      if (safeChallengeId) {
        bodyPayload.challengeId = safeChallengeId
      }

      const res = await fetch('/api/account/2fa/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify(bodyPayload),
      })

      let payload: unknown = null
      try {
        payload = await res.json()
      } catch {
        payload = null
      }

      const classified = classifyFactorVerifyResponse({
        httpStatus: res.status,
        payload,
        mode: verifyMode,
        normalizedCode,
        safeNextPath,
        prevFailedAttempts: failedAttempts,
        consumedCodes: consumedCodesRef.current,
      })

      if (classified.outcome === 'verified_totp') {
        setFailedAttempts(0)
        setSessionCompleted(true)
        setVerifiedRedirectTo(classified.redirectTo)
        setStage('verified_totp')
        triggerSafeNavigation(classified.redirectTo)
        return
      }

      if (classified.outcome === 'verified_recovery_code') {
        consumedCodesRef.current.add(normalizedCode)
        setFailedAttempts(0)
        setSessionCompleted(true)
        setRecoveryReceipt(classified.receipt)
        setVerifiedRedirectTo(classified.receipt.redirectTo)
        setStage('verified_recovery_code')
        return
      }

      setSessionCompleted(false)

      if (classified.outcome === 'recovery_code_consumed') {
        setStage('form')
        setRecoveryConsumedAlert(copy.recoveryCode.alreadyConsumedError)
        setRecoveryCodeError(copy.recoveryCode.alreadyConsumedError)
        return
      }

      if (classified.outcome === 'invalid_code') {
        setFailedAttempts(classified.failedAttempts)
        setStage('form')
        if (verifyMode === 'totp') {
          setTotpError(copy.totp.invalidError)
        } else {
          setRecoveryCodeError(copy.recoveryCode.invalidError)
        }
        return
      }

      if (classified.outcome === 'limited') {
        setFailedAttempts(classified.failedAttempts)
        setLimitedSecLeft(classified.retryAfterSec)
        setStage('limited')
        return
      }

      if (classified.outcome === 'not_connected') {
        setStage('not_connected')
        return
      }

      setStage('server_error')
    } catch {
      setSessionCompleted(false)
      setStage('server_error')
    } finally {
      inFlightRef.current = false
      setSubmitting(false)
    }
  }

  const executeAppealSubmit = async (normalizedAppeal: AppealFormValues) => {
    if (inFlightRef.current) return
    lastActionRef.current = { kind: 'appeal', normalizedAppeal }
    inFlightRef.current = true
    setSubmitting(true)

    try {
      const res = await fetch('/api/account/recovery/appeals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify(normalizedAppeal),
      })

      let payload: unknown = null
      try {
        payload = await res.json()
      } catch {
        payload = null
      }

      const classified = classifyAppealSubmitResponse({
        httpStatus: res.status,
        payload,
        requestSeed: `${normalizedAppeal.workspaceIdentifier}:${normalizedAppeal.businessDocumentNumber}`,
      })

      setSessionCompleted(false)

      if (classified.outcome === 'cooldown_hold') {
        setAppealReceipt(classified.receipt)
        setCooldownSecLeft(classified.receipt.cooldownRemainingSec)
        setStage('cooldown_hold')
        return
      }

      if (classified.outcome === 'limited') {
        setLimitedSecLeft(classified.retryAfterSec)
        setStage('limited')
        return
      }

      if (classified.outcome === 'not_connected') {
        setStage('not_connected')
        return
      }

      setStage('server_error')
    } catch {
      setSessionCompleted(false)
      setStage('server_error')
    } finally {
      inFlightRef.current = false
      setSubmitting(false)
    }
  }

  const handleTotpSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const check = validateTotpCode(totpCode)
    if (!check.valid) {
      setTotpError(check.reason === 'required' ? copy.totp.requiredError : copy.totp.formatError)
      return
    }
    void executeFactorVerify('totp', check.normalized)
  }

  const handleRecoveryCodeSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setRecoveryConsumedAlert(null)
    const check = validateRecoveryCode(recoveryCode)
    if (!check.valid) {
      setRecoveryCodeError(check.reason === 'required' ? copy.recoveryCode.requiredError : copy.recoveryCode.formatError)
      return
    }
    void executeFactorVerify('recovery_code', check.normalized)
  }

  const handleAppealSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const check = validateAppealForm(appealValues)
    if (!check.valid) {
      setAppealErrors(check.errors)
      return
    }
    setAppealErrors({})
    void executeAppealSubmit(check.normalized)
  }

  const handleRetryLastRequest = () => {
    const pending = lastActionRef.current
    if (!pending) {
      setStage('form')
      return
    }
    if (pending.kind === 'totp' || pending.kind === 'recovery_code') {
      void executeFactorVerify(pending.kind, pending.normalizedCode)
      return
    }
    void executeAppealSubmit(pending.normalizedAppeal)
  }

  const resolveAppealFieldError = (field: keyof AppealFormValues): string | undefined => {
    const err = appealErrors[field]
    if (!err) return undefined
    if (field === 'workspaceIdentifier') {
      return err === 'required' ? copy.appeal.workspaceRequiredError : copy.appeal.workspaceFormatError
    }
    if (field === 'accountEmail') {
      return err === 'required' ? copy.appeal.emailRequiredError : copy.appeal.emailFormatError
    }
    if (field === 'businessDocumentNumber') {
      return err === 'required' ? copy.appeal.documentRequiredError : copy.appeal.documentFormatError
    }
    return err === 'required' ? copy.appeal.contactRequiredError : copy.appeal.contactFormatError
  }

  const updateAppealField = (field: keyof AppealFormValues, value: string) => {
    setAppealValues((prev) => ({ ...prev, [field]: value }))
    if (appealErrors[field]) {
      setAppealErrors((prev) => {
        const next = { ...prev }
        delete next[field]
        return next
      })
    }
  }

  return (
    <div
      data-workbench="login-factor-recovery"
      data-session-completed={sessionCompleted ? 'true' : 'false'}
      className="mx-auto w-full min-w-0 max-w-xl space-y-6"
    >
      <header className="space-y-1.5 text-center">
        <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface px-3 py-1 text-xs font-medium text-ink-muted">
          {copy.pageBadge}
        </span>
        <h1 className="type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
      </header>

      {emailVerifiedPendingFactor && mode !== 'appeal' && !sessionCompleted && stage === 'form' ? (
        <div
          role="status"
          data-slot="pending-factor-banner"
          className="space-y-1 rounded-[var(--radius-control)] border border-info/25 bg-info-soft px-4 py-3 text-left"
        >
          <p className="text-sm font-medium text-ink">{copy.pendingFactorBanner.title}</p>
          <p className="text-xs leading-5 text-ink-muted">{copy.pendingFactorBanner.body}</p>
        </div>
      ) : !emailVerifiedPendingFactor && !sessionCompleted && stage === 'form' ? (
        <div
          role="status"
          data-slot="unverified-factor-banner"
          className="space-y-2 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-4 py-3 text-left"
        >
          <p className="text-sm font-medium text-ink">{copy.unverifiedFactorBanner.title}</p>
          <p className="text-xs leading-5 text-ink-muted">{copy.unverifiedFactorBanner.body}</p>
          <Link
            href="/login"
            data-action="go-email-sign-in"
            className="inline-flex min-h-11 items-center text-xs font-semibold text-brand underline underline-offset-2 hover:text-brand-strong"
          >
            {copy.unverifiedFactorBanner.signInLink}
          </Link>
        </div>
      ) : null}

      {stage === 'form' ? (
        <div className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] sm:p-6">
          <nav aria-label={copy.modes.switcherLabel} className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <Button
              type="button"
              variant={mode === 'totp' ? 'default' : 'outline'}
              data-action="switch-to-totp"
              aria-pressed={mode === 'totp'}
              disabled={submitting}
              onClick={() => switchMode('totp')}
              className="min-h-11 w-full whitespace-normal text-center"
            >
              {copy.modes.totpTab}
            </Button>
            <Button
              type="button"
              variant={mode === 'recovery_code' ? 'default' : 'outline'}
              data-action="switch-to-recovery-code"
              aria-pressed={mode === 'recovery_code'}
              disabled={submitting}
              onClick={() => switchMode('recovery_code')}
              className="min-h-11 w-full whitespace-normal text-center"
            >
              {copy.modes.recoveryCodeTab}
            </Button>
            <Button
              type="button"
              variant={mode === 'appeal' ? 'default' : 'outline'}
              data-action="switch-to-appeal"
              aria-pressed={mode === 'appeal'}
              disabled={submitting}
              onClick={() => switchMode('appeal')}
              className="min-h-11 w-full whitespace-normal text-center"
            >
              {copy.modes.appealTab}
            </Button>
          </nav>

          {mode === 'totp' ? (
            <form data-recovery-mode="totp" data-recovery-stage="form" noValidate onSubmit={handleTotpSubmit} className="space-y-5">
              <div className="space-y-1">
                <h2 className="type-h2 text-ink">{copy.totp.title}</h2>
                <p className="text-sm leading-5 text-ink-muted">{copy.totp.description}</p>
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor="totp-code-input" className="type-body-strong text-ink">
                  {copy.totp.inputLabel}
                </label>
                <OneTimeCodeInput
                  id="totp-code-input"
                  name="totpCode"
                  autoComplete="one-time-code"
                  minLength={6}
                  placeholder={copy.totp.inputPlaceholder}
                  disabled={submitting}
                  aria-invalid={totpError ? 'true' : undefined}
                  aria-describedby={totpError ? 'totp-code-input-error' : 'totp-code-input-hint'}
                  value={totpCode}
                  onChange={(next) => {
                    setTotpCode(next)
                    if (totpError) setTotpError(null)
                  }}
                />
                {totpError ? (
                  <p id="totp-code-input-error" role="alert" className="type-caption text-danger">
                    {totpError}
                  </p>
                ) : (
                  <p id="totp-code-input-hint" className="type-caption text-ink-muted">
                    {copy.totp.inputHint}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-2.5">
                <Button
                  type="submit"
                  variant="default"
                  data-action="submit-totp"
                  disabled={submitting}
                  aria-busy={submitting ? 'true' : undefined}
                  className="ui-press-primary min-h-11 w-full whitespace-normal"
                >
                  {submitting ? copy.totp.submittingButton : copy.totp.submitButton}
                </Button>

                <Button
                  type="button"
                  variant="outline"
                  data-action="use-recovery-code-inline"
                  disabled={submitting}
                  onClick={() => switchMode('recovery_code')}
                  className="ui-press-outline min-h-11 w-full whitespace-normal"
                >
                  {copy.totp.switchRecoveryHint}
                </Button>

                <Button
                  type="button"
                  variant="ghost"
                  data-action="open-appeal-inline"
                  disabled={submitting}
                  onClick={() => switchMode('appeal')}
                  className="min-h-11 w-full whitespace-normal"
                >
                  {copy.totp.switchAppealHint}
                </Button>
              </div>
            </form>
          ) : null}

          {mode === 'recovery_code' ? (
            <form data-recovery-mode="recovery_code" data-recovery-stage="form" noValidate onSubmit={handleRecoveryCodeSubmit} className="space-y-5">
              <div className="space-y-1">
                <h2 className="type-h2 text-ink">{copy.recoveryCode.title}</h2>
                <p className="text-sm leading-5 text-ink-muted">{copy.recoveryCode.description}</p>
              </div>

              {recoveryConsumedAlert ? (
                <div
                  role="alert"
                  data-slot="recovery-code-consumed-error"
                  className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm leading-5 text-danger"
                >
                  {recoveryConsumedAlert}
                </div>
              ) : null}

              <Input
                id="recovery-code-input"
                name="recoveryCode"
                type="text"
                autoComplete="off"
                spellCheck={false}
                maxLength={9}
                label={copy.recoveryCode.inputLabel}
                placeholder={copy.recoveryCode.inputPlaceholder}
                hint={copy.recoveryCode.inputHint}
                error={recoveryConsumedAlert ? undefined : (recoveryCodeError ?? undefined)}
                aria-invalid={recoveryConsumedAlert || recoveryCodeError ? 'true' : undefined}
                disabled={submitting}
                value={recoveryCode}
                onChange={(e) => {
                  setRecoveryCode(e.target.value)
                  if (recoveryCodeError) setRecoveryCodeError(null)
                  if (recoveryConsumedAlert) setRecoveryConsumedAlert(null)
                }}
              />

              <div className="flex flex-col gap-2.5">
                <Button
                  type="submit"
                  variant="default"
                  data-action="submit-recovery-code"
                  disabled={submitting}
                  aria-busy={submitting ? 'true' : undefined}
                  className="ui-press-primary min-h-11 w-full whitespace-normal"
                >
                  {submitting ? copy.recoveryCode.submittingButton : copy.recoveryCode.submitButton}
                </Button>

                <Button
                  type="button"
                  variant="outline"
                  data-action="back-to-totp-inline"
                  disabled={submitting}
                  onClick={() => switchMode('totp')}
                  className="ui-press-outline min-h-11 w-full whitespace-normal"
                >
                  {copy.recoveryCode.switchTotpButton}
                </Button>

                <Button
                  type="button"
                  variant="ghost"
                  data-action="recovery-to-appeal-inline"
                  disabled={submitting}
                  onClick={() => switchMode('appeal')}
                  className="min-h-11 w-full whitespace-normal"
                >
                  {copy.recoveryCode.switchAppealButton}
                </Button>
              </div>
            </form>
          ) : null}

          {mode === 'appeal' ? (
            <form data-recovery-mode="appeal" data-recovery-stage="form" noValidate onSubmit={handleAppealSubmit} className="space-y-4">
              <div className="space-y-1">
                <h2 className="type-h2 text-ink">{copy.appeal.title}</h2>
                <p className="text-sm leading-5 text-ink-muted">{copy.appeal.description}</p>
              </div>

              <Input
                id="appeal-workspace-id"
                name="workspaceIdentifier"
                type="text"
                autoComplete="organization"
                maxLength={64}
                label={copy.appeal.workspaceLabel}
                placeholder={copy.appeal.workspacePlaceholder}
                hint={copy.appeal.workspaceHint}
                error={resolveAppealFieldError('workspaceIdentifier')}
                disabled={submitting}
                value={appealValues.workspaceIdentifier}
                onChange={(e) => updateAppealField('workspaceIdentifier', e.target.value)}
              />

              <Input
                id="appeal-account-email"
                name="accountEmail"
                type="email"
                autoComplete="email"
                maxLength={254}
                label={copy.appeal.emailLabel}
                placeholder={copy.appeal.emailPlaceholder}
                hint={copy.appeal.emailHint}
                error={resolveAppealFieldError('accountEmail')}
                disabled={submitting}
                value={appealValues.accountEmail}
                onChange={(e) => updateAppealField('accountEmail', e.target.value)}
              />

              <Input
                id="appeal-business-doc"
                name="businessDocumentNumber"
                type="text"
                autoComplete="off"
                maxLength={64}
                label={copy.appeal.documentLabel}
                placeholder={copy.appeal.documentPlaceholder}
                hint={copy.appeal.documentHint}
                error={resolveAppealFieldError('businessDocumentNumber')}
                disabled={submitting}
                value={appealValues.businessDocumentNumber}
                onChange={(e) => updateAppealField('businessDocumentNumber', e.target.value)}
              />

              <Input
                id="appeal-alternate-contact"
                name="alternateContact"
                type="text"
                autoComplete="tel"
                maxLength={254}
                label={copy.appeal.contactLabel}
                placeholder={copy.appeal.contactPlaceholder}
                hint={copy.appeal.contactHint}
                error={resolveAppealFieldError('alternateContact')}
                disabled={submitting}
                value={appealValues.alternateContact}
                onChange={(e) => updateAppealField('alternateContact', e.target.value)}
              />

              <div className="flex flex-col gap-2.5 pt-1">
                <Button
                  type="submit"
                  variant="default"
                  data-action="submit-appeal"
                  disabled={submitting}
                  aria-busy={submitting ? 'true' : undefined}
                  className="ui-press-primary min-h-11 w-full whitespace-normal"
                >
                  {submitting ? copy.appeal.submittingButton : copy.appeal.submitButton}
                </Button>

                <Button
                  type="button"
                  variant="outline"
                  data-action="appeal-back-to-totp"
                  disabled={submitting}
                  onClick={() => switchMode('totp')}
                  className="ui-press-outline min-h-11 w-full whitespace-normal"
                >
                  {copy.appeal.backToTotpButton}
                </Button>
              </div>
            </form>
          ) : null}
        </div>
      ) : null}

      {stage === 'verified_totp' ? (
        <section
          role="status"
          data-recovery-stage="verified_totp"
          className="space-y-5 rounded-[var(--radius-card)] border border-ok/30 bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-ok/25 bg-ok-soft px-3 py-1 text-xs font-medium text-ok">
              <Icon name="check" size={14} />
              <span>{copy.totp.verifiedTitle}</span>
            </span>
            <h2 className="type-h2 text-ink">{copy.totp.verifiedTitle}</h2>
            <p className="text-sm leading-5 text-ink-muted">{copy.totp.verifiedBody}</p>
          </div>

          <Button asChild variant="default" className="ui-press-primary min-h-11 w-full">
            <Link href={verifiedRedirectTo} data-action="continue-to-next">
              {copy.totp.continueButton}
            </Link>
          </Button>
        </section>
      ) : null}

      {stage === 'verified_recovery_code' && recoveryReceipt ? (
        <section
          role="status"
          data-recovery-stage="verified_recovery_code"
          className="space-y-5 rounded-[var(--radius-card)] border border-ok/30 bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-ok/25 bg-ok-soft px-3 py-1 text-xs font-medium text-ok">
              <Icon name="check" size={14} />
              <span>{copy.recoveryCode.verifiedBadge}</span>
            </span>
            <h2 className="type-h2 text-ink">{copy.recoveryCode.verifiedTitle}</h2>
            <p className="text-sm leading-5 text-ink-muted">{copy.recoveryCode.verifiedBody}</p>
          </div>

          <dl className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <dt className="text-xs text-ink-muted">{copy.recoveryCode.remainingLabel}</dt>
              <dd
                data-slot="remaining-recovery-codes"
                data-remaining-codes={String(recoveryReceipt.remainingCodes)}
                className="font-mono text-sm font-semibold text-ink"
              >
                {formatLoginMessage(copy.recoveryCode.remainingValue, { count: recoveryReceipt.remainingCodes })}
              </dd>
            </div>
          </dl>

          {recoveryReceipt.lowRemainingWarning ? (
            <div
              role="status"
              data-slot="low-recovery-codes-warning"
              className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-4 py-3"
            >
              <p className="text-sm font-semibold text-warn">{copy.recoveryCode.lowRemainingTitle}</p>
              <p className="text-xs leading-5 text-ink">{formatLoginMessage(copy.recoveryCode.lowRemainingBody, { count: recoveryReceipt.remainingCodes })}</p>
            </div>
          ) : null}

          <div className="flex flex-col gap-2.5">
            <Button asChild variant="default" className="ui-press-primary min-h-11 w-full">
              <Link href={recoveryReceipt.redirectTo} data-action="continue-to-next">
                {copy.recoveryCode.continueButton}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11 w-full">
              <Link href="/settings" data-action="manage-recovery-codes">
                {copy.recoveryCode.manageSecurityButton}
              </Link>
            </Button>
          </div>
        </section>
      ) : null}

      {stage === 'cooldown_hold' && appealReceipt ? (
        <section
          role="status"
          data-recovery-stage="cooldown_hold"
          className="space-y-5 rounded-[var(--radius-card)] border border-info/30 bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-info/25 bg-info-soft px-3 py-1 text-xs font-medium text-info">
              <Icon name="clock" size={14} />
              <span>{copy.cooldownHold.badge}</span>
            </span>
            <h2 className="type-h2 text-ink">{copy.cooldownHold.title}</h2>
            <p className="text-sm leading-5 text-ink-muted">{copy.cooldownHold.neutralBody}</p>
          </div>

          <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <p className="text-xs font-medium text-ink-muted">{copy.cooldownHold.countdownLabel}</p>
            <p data-slot="cooldown-countdown" aria-live="polite" className="font-mono text-2xl font-semibold text-ink">
              {formatCooldownHms(cooldownSecLeft)}
            </p>
            <p className="text-xs leading-5 text-ink-muted">{copy.cooldownHold.countdownUnitHint}</p>
          </div>

          <dl className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <dt className="text-xs text-ink-muted">{copy.cooldownHold.ticketLabel}</dt>
              <dd data-slot="appeal-ticket-code" className="font-mono text-sm font-semibold text-ink">
                {appealReceipt.ticketCode}
              </dd>
            </div>
          </dl>

          <div
            data-slot="admin-notify-notice"
            data-notification-channel={appealReceipt.notificationChannel}
            className="space-y-2 rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft p-4"
          >
            <p className="text-sm font-semibold text-ink">{copy.cooldownHold.adminNotifyTitle}</p>
            <p className="text-xs leading-5 text-ink">{copy.cooldownHold.adminNotifyBody}</p>
            <p data-slot="notification-channel-disclosure" className="text-xs leading-5 text-ink-muted">
              {appealReceipt.notificationChannel === 'in_app_and_email' ? copy.cooldownHold.channelInAppAndEmail : copy.cooldownHold.channelInAppOnly}
            </p>
          </div>

          <Button asChild variant="outline" className="ui-press-outline min-h-11 w-full">
            <Link href="/login" data-action="back-to-login">
              {copy.cooldownHold.backToLoginButton}
            </Link>
          </Button>
        </section>
      ) : null}

      {stage === 'limited' ? (
        <section
          role="alert"
          data-recovery-stage="limited"
          className="space-y-5 rounded-[var(--radius-card)] border border-warn/30 bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-warn/25 bg-warn-soft px-3 py-1 text-xs font-medium text-warn">
              <Icon name="clock" size={14} />
              <span>{copy.limited.badge}</span>
            </span>
            <h2 className="type-h2 text-ink">{copy.limited.title}</h2>
            <p className="text-sm leading-5 text-ink-muted">{copy.limited.body}</p>
          </div>

          <div className="space-y-1 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <p className="text-xs text-ink-muted">{copy.limited.countdownLabel}</p>
            <p data-slot="limited-countdown" aria-live="polite" className="font-mono text-xl font-semibold text-ink">
              {formatCountdownClock(limitedSecLeft)}
            </p>
          </div>

          <div className="flex flex-col gap-2.5">
            <Button type="button" variant="default" data-action="limited-submit-disabled" disabled className="min-h-11 w-full whitespace-normal">
              {copy.limited.disabledSubmitButton}
            </Button>

            <Button
              type="button"
              variant="outline"
              data-action="limited-go-appeal"
              onClick={() => switchMode('appeal')}
              className="ui-press-outline min-h-11 w-full whitespace-normal"
            >
              {copy.limited.appealButton}
            </Button>

            <Button asChild variant="ghost" className="min-h-11 w-full">
              <Link href="/login" data-action="back-to-login">
                {copy.limited.backToLoginButton}
              </Link>
            </Button>
          </div>
        </section>
      ) : null}

      {stage === 'not_connected' ? (
        <section
          role="status"
          data-recovery-stage="not_connected"
          className="space-y-5 rounded-[var(--radius-card)] border border-warn/30 bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-warn/25 bg-warn-soft px-3 py-1 text-xs font-medium text-warn">
              <Icon name="clock" size={14} />
              <span>{copy.notConnected.badge}</span>
            </span>
            <h2 className="type-h2 text-ink">{copy.notConnected.title}</h2>
            <p className="text-sm leading-5 text-ink-muted">{copy.notConnected.body}</p>
          </div>

          <div className="flex flex-col gap-2.5 sm:flex-row">
            <Button
              type="button"
              variant="outline"
              data-action="retry-from-not-connected"
              onClick={() => setStage('form')}
              className="ui-press-outline min-h-11 flex-1 whitespace-normal"
            >
              {copy.notConnected.retryButton}
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11 flex-1">
              <Link href="/login" data-action="back-to-login">
                {copy.notConnected.backToLoginButton}
              </Link>
            </Button>
          </div>
        </section>
      ) : null}

      {stage === 'server_error' ? (
        <section
          role="alert"
          data-recovery-stage="server_error"
          className="space-y-5 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-danger/25 bg-danger-soft px-3 py-1 text-xs font-medium text-danger">
              <Icon name="alertTriangle" size={14} />
              <span>{copy.serverError.badge}</span>
            </span>
            <h2 className="type-h2 text-ink">{copy.serverError.title}</h2>
            <p className="text-sm leading-5 text-ink-muted">{copy.serverError.body}</p>
          </div>

          <div className="flex flex-col gap-2.5">
            <Button
              type="button"
              variant="default"
              data-action="retry-request"
              disabled={submitting}
              aria-busy={submitting ? 'true' : undefined}
              onClick={handleRetryLastRequest}
              className="ui-press-primary min-h-11 w-full whitespace-normal"
            >
              {copy.serverError.retryButton}
            </Button>
            <Button
              type="button"
              variant="outline"
              data-action="edit-before-retry"
              disabled={submitting}
              onClick={() => setStage('form')}
              className="ui-press-outline min-h-11 w-full whitespace-normal"
            >
              {copy.serverError.editButton}
            </Button>
            <Button asChild variant="ghost" className="min-h-11 w-full">
              <Link href="/login" data-action="back-to-login">
                {copy.serverError.backToLoginButton}
              </Link>
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  )
}
