'use client'

import { type FormEvent, useEffect, useRef, useState } from 'react'
import {
  buildAdminSignupHandoffUrl,
  getInviteWireMessages,
  INVITE_VERIFY_ENDPOINT,
  type InviteVerifyOutcome,
  type InviteWireLocale,
  normalizeInviteVerifyResponse,
  normalizeInviteWireLocale,
  redactRawUuid,
  resolveSafeAdminLoginHref,
  validateInviteCodeEnvelope,
} from './invite-wire-model'

export interface InviteWireWorkbenchProps {
  readonly locale: string
  readonly adminUrl: string
  readonly allowedAdminOrigins?: readonly string[]
  readonly attributionParams?: Readonly<Record<string, string>>
  readonly turnstileConfigured: boolean
  readonly turnstileSiteKey?: string | null
  readonly isProduction?: boolean
  readonly humanCheckRequired?: boolean
  readonly initialTurnstileToken?: string
  readonly initialInviteCode?: string
}

interface TurnstileWindowApi {
  render?: (
    container: HTMLElement,
    options: {
      sitekey: string
      callback?: (token: string) => void
      'expired-callback'?: () => void
      'error-callback'?: () => void
    },
  ) => string
}

const INPUT_CLASS =
  'ui-interactive mt-2 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2.5 font-mono text-base text-ink placeholder:text-ink-subtle aria-invalid:border-danger'

export function InviteWireWorkbench(props: InviteWireWorkbenchProps) {
  const instanceKey = [
    props.locale,
    props.adminUrl,
    String(props.turnstileConfigured),
    props.turnstileSiteKey ?? '',
    String(Boolean(props.isProduction)),
    String(props.humanCheckRequired ?? true),
    props.initialTurnstileToken ?? '',
    props.initialInviteCode ?? '',
  ].join('|')

  return <InviteWireWorkbenchInner key={instanceKey} {...props} />
}

function InviteWireWorkbenchInner({
  locale,
  adminUrl,
  allowedAdminOrigins,
  attributionParams,
  turnstileConfigured,
  turnstileSiteKey,
  isProduction = false,
  humanCheckRequired = true,
  initialTurnstileToken = '',
  initialInviteCode = '',
}: InviteWireWorkbenchProps) {
  const [activeLocale, setActiveLocale] = useState<InviteWireLocale>(() => normalizeInviteWireLocale(locale))
  const copy = getInviteWireMessages(activeLocale)

  const inviteInputRef = useRef<HTMLInputElement>(null)
  const turnstileBoxRef = useRef<HTMLDivElement>(null)
  const widgetRenderedRef = useRef(false)
  const inFlightRef = useRef(false)

  const [inviteCode, setInviteCode] = useState(initialInviteCode)
  const [turnstileToken, setTurnstileToken] = useState(initialTurnstileToken)
  const [fieldError, setFieldError] = useState<'empty' | 'malformed' | null>(null)
  const [turnstileError, setTurnstileError] = useState<'required' | 'failed' | null>(null)
  const [outcome, setOutcome] = useState<InviteVerifyOutcome | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [cooldownRemainingSec, setCooldownRemainingSec] = useState(0)

  const effectiveSiteKey = turnstileConfigured ? turnstileSiteKey?.trim() || 'configured-turnstile-key' : null
  const isProductionUnconfigured = !turnstileConfigured && isProduction
  const hasTurnstileToken = turnstileToken.trim().length > 0

  const effectiveAllowedOrigins = allowedAdminOrigins && allowedAdminOrigins.length > 0 ? allowedAdminOrigins : undefined
  const signInHref = resolveSafeAdminLoginHref(adminUrl, effectiveAllowedOrigins) ?? '/'

  useEffect(() => {
    if (cooldownRemainingSec <= 0) return
    const timer = setInterval(() => {
      setCooldownRemainingSec((prev) => (prev <= 1 ? 0 : prev - 1))
    }, 1000)
    return () => clearInterval(timer)
  }, [cooldownRemainingSec])

  const mountTurnstileWidgetIfAvailable = () => {
    if (!turnstileConfigured || !effectiveSiteKey || widgetRenderedRef.current || !turnstileBoxRef.current) return
    if (typeof window === 'undefined') return
    const win = window as Window & { turnstile?: TurnstileWindowApi }
    if (typeof win.turnstile?.render === 'function') {
      widgetRenderedRef.current = true
      win.turnstile.render(turnstileBoxRef.current, {
        sitekey: effectiveSiteKey,
        callback: (tok: string) => {
          setTurnstileToken(tok)
          setTurnstileError(null)
        },
        'expired-callback': () => {
          setTurnstileToken('')
        },
        'error-callback': () => {
          setTurnstileToken('')
        },
      })
      return
    }

    if (initialTurnstileToken) return
    if (!document.querySelector('script[data-turnstile-sdk="true"]')) {
      const script = document.createElement('script')
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
      script.async = true
      script.defer = true
      script.setAttribute('data-turnstile-sdk', 'true')
      script.addEventListener('load', () => {
        mountTurnstileWidgetIfAvailable()
      })
      document.head.append(script)
    }
  }

  const handleInviteChange = (nextValue: string) => {
    setInviteCode(nextValue)
    setFieldError(null)
    setOutcome((prev) => {
      if (!prev) return null
      if (prev.kind === 'valid' || prev.kind === 'invalid' || prev.kind === 'used' || prev.kind === 'expired') {
        return null
      }
      return prev
    })
  }

  const handleTurnstileChange = (nextToken: string) => {
    setTurnstileToken(nextToken)
    if (nextToken.trim().length > 0) {
      setTurnstileError(null)
    }
  }

  const executeVerification = async () => {
    if (isProductionUnconfigured || inFlightRef.current || submitting || cooldownRemainingSec > 0) {
      return
    }

    const envelope = validateInviteCodeEnvelope(inviteCode)
    if (!envelope.ok) {
      setFieldError(envelope.reason)
      setOutcome(null)
      inviteInputRef.current?.focus()
      return
    }

    const trimmedTurnstile = turnstileToken.trim()
    if (!trimmedTurnstile && humanCheckRequired) {
      setFieldError(null)
      setTurnstileError('required')
      setOutcome(null)
      return
    }

    setFieldError(null)
    setTurnstileError(null)
    inFlightRef.current = true
    setSubmitting(true)

    try {
      const response = await fetch(INVITE_VERIFY_ENDPOINT, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          inviteCode: envelope.normalizedCode,
          turnstileToken: trimmedTurnstile,
          locale: activeLocale,
        }),
      })

      let parsedBody: unknown = null
      try {
        parsedBody = await response.json()
      } catch {
        parsedBody = null
      }

      const normalized = normalizeInviteVerifyResponse(response.status, parsedBody, response.headers.get('retry-after'))

      if (normalized.kind === 'turnstile_failed') {
        setTurnstileToken('')
        setTurnstileError('failed')
        setOutcome(normalized)
        return
      }

      if (normalized.kind === 'rate_limited') {
        setCooldownRemainingSec(normalized.retryAfterSec)
        setOutcome(normalized)
        return
      }

      setOutcome(normalized)
      if (normalized.kind === 'invalid' || normalized.kind === 'used' || normalized.kind === 'expired') {
        inviteInputRef.current?.focus()
      }
    } catch {
      setOutcome({ kind: 'transient_error', refCode: null })
    } finally {
      inFlightRef.current = false
      setSubmitting(false)
    }
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void executeVerification()
  }

  const serverNegativeInviteError = outcome?.kind === 'invalid' || outcome?.kind === 'used' || outcome?.kind === 'expired' ? outcome : null

  const isInviteFieldInvalid = fieldError !== null || serverNegativeInviteError !== null

  const handoffUrl =
    outcome?.kind === 'valid'
      ? buildAdminSignupHandoffUrl(adminUrl, {
          handoffToken: outcome.handoffToken,
          referralCode: outcome.referralCode,
          allowedAdminOrigins: effectiveAllowedOrigins,
          searchParams: attributionParams ?? (typeof window !== 'undefined' ? window.location.search : undefined),
        })
      : null

  const localeOptions: readonly { readonly code: InviteWireLocale; readonly label: string }[] = [
    { code: 'zh-CN', label: copy.localeSwitcher.zhCn },
    { code: 'zh-TW', label: copy.localeSwitcher.zhTw },
    { code: 'en', label: copy.localeSwitcher.en },
  ]

  return (
    <div data-invite-wire-root="true" data-locale={activeLocale} lang={activeLocale} className="mx-auto w-full max-w-2xl min-w-0 overflow-x-clip">
      <nav className="mb-4 flex flex-wrap items-center justify-end gap-1.5" aria-label={copy.localeSwitcher.label}>
        {localeOptions.map((item) => (
          <button
            key={item.code}
            type="button"
            lang={item.code}
            data-locale-switch={item.code}
            aria-pressed={activeLocale === item.code}
            onClick={() => setActiveLocale(item.code)}
            className="ui-interactive inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink aria-pressed:border-brand aria-pressed:bg-brand-soft aria-pressed:text-brand-strong"
          >
            {item.label}
          </button>
        ))}
      </nav>

      <div data-invite-wire-content="true" className="min-w-0">
        <p className="type-caption font-medium text-brand-strong">{copy.eyebrow}</p>
        <h1 className="type-display-section mt-1 text-ink">{copy.title}</h1>
        <p className="type-body mt-3 text-ink-muted">{copy.subtitle}</p>

        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <p className="type-body-strong text-ink">{copy.assurance.tokenTitle}</p>
            <p className="type-caption mt-1 text-ink-muted">{copy.assurance.tokenBody}</p>
          </div>
          <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <p className="type-body-strong text-ink">{copy.assurance.privacyTitle}</p>
            <p className="type-caption mt-1 text-ink-muted">{humanCheckRequired ? copy.assurance.privacyBody : copy.assurance.privacyBodyNoCheck}</p>
          </div>
        </div>

        <section className="mt-6 min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] sm:p-6">
          <h2 id="invite-wire-form-heading" className="type-h2 text-ink">
            {copy.form.heading}
          </h2>

          <form
            method="post"
            action={INVITE_VERIFY_ENDPOINT}
            aria-labelledby="invite-wire-form-heading"
            onSubmit={handleSubmit}
            onFocus={mountTurnstileWidgetIfAvailable}
            onPointerEnter={mountTurnstileWidgetIfAvailable}
            noValidate
            className="mt-4 space-y-5"
          >
            <div className="min-w-0">
              <label htmlFor="invite-wire-code" className="type-body-strong block text-ink">
                {copy.form.inviteLabel}
              </label>
              <p id="invite-wire-code-hint" className="type-caption mt-1 text-ink-muted">
                {copy.form.inviteHint}
              </p>
              <input
                ref={inviteInputRef}
                id="invite-wire-code"
                name="inviteCode"
                type="text"
                required
                minLength={4}
                maxLength={64}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="done"
                placeholder={copy.form.invitePlaceholder}
                value={inviteCode}
                onChange={(e) => handleInviteChange(e.target.value)}
                aria-invalid={isInviteFieldInvalid ? 'true' : 'false'}
                aria-describedby={isInviteFieldInvalid ? 'invite-wire-code-hint invite-wire-code-error' : 'invite-wire-code-hint'}
                className={INPUT_CLASS}
              />

              {fieldError ? (
                <p id="invite-wire-code-error" role="alert" data-invite-error={fieldError} className="type-body mt-1.5 text-danger">
                  {fieldError === 'empty' ? copy.form.emptyError : copy.form.malformedError}
                </p>
              ) : null}

              {serverNegativeInviteError ? (
                <div
                  id="invite-wire-code-error"
                  role="alert"
                  data-invite-state={serverNegativeInviteError.kind}
                  className="mt-2.5 min-w-0 rounded-[var(--radius-control)] border border-danger bg-danger-soft p-3.5 text-danger"
                >
                  <p className="type-body-strong">
                    {serverNegativeInviteError.kind === 'invalid'
                      ? copy.states.invalidTitle
                      : serverNegativeInviteError.kind === 'used'
                        ? copy.states.usedTitle
                        : copy.states.expiredTitle}
                  </p>
                  <p className="type-caption mt-1">
                    {serverNegativeInviteError.kind === 'invalid'
                      ? copy.states.invalidBody
                      : serverNegativeInviteError.kind === 'used'
                        ? copy.states.usedBody
                        : copy.states.expiredBody}
                  </p>
                  {serverNegativeInviteError.refCode ? (
                    <p className="type-caption mt-1.5 font-mono">
                      {copy.states.referenceLabel}: {redactRawUuid(serverNegativeInviteError.refCode, 'REF')}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="min-w-0 space-y-2">
              {!humanCheckRequired ? null : turnstileConfigured ? (
                <div data-turnstile-section="configured" className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                  <p className="type-body-strong text-ink">{copy.turnstile.sectionLabel}</p>
                  <div
                    ref={turnstileBoxRef}
                    className="cf-turnstile mt-2 min-h-11"
                    data-turnstile-container="true"
                    data-sitekey={effectiveSiteKey ?? ''}
                    data-turnstile-state={hasTurnstileToken ? 'verified' : 'pending'}
                  />
                  <input type="hidden" name="cf-turnstile-response" data-turnstile-token-input="true" value={turnstileToken} readOnly />
                  <p className="type-caption mt-1.5 text-ink-muted">{hasTurnstileToken ? copy.turnstile.verifiedStatus : copy.turnstile.pendingHint}</p>
                </div>
              ) : isProduction ? (
                <div
                  role="status"
                  aria-live="polite"
                  data-turnstile-state="production_unconfigured"
                  className="rounded-[var(--radius-control)] border border-warn bg-warn-soft p-4 text-warn"
                >
                  <p className="type-body-strong">{copy.turnstile.productionUnconfiguredTitle}</p>
                  <p className="type-caption mt-1">{copy.turnstile.productionUnconfiguredBody}</p>
                </div>
              ) : (
                <div
                  role="status"
                  aria-live="polite"
                  data-turnstile-state="local_dev_unconfigured"
                  className="space-y-3 rounded-[var(--radius-control)] border border-info bg-info-soft p-4 text-ink"
                >
                  <p className="type-body-strong text-info">{copy.turnstile.localDevNoticeTitle}</p>
                  <p className="type-caption text-ink-muted">{copy.turnstile.localDevNoticeBody}</p>
                  <label
                    htmlFor="invite-wire-dev-turnstile"
                    className="ui-interactive inline-flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2 text-sm font-medium text-ink"
                  >
                    <input
                      id="invite-wire-dev-turnstile"
                      name="devTurnstileConfirm"
                      type="checkbox"
                      checked={hasTurnstileToken}
                      onChange={(e) => handleTurnstileChange(e.target.checked ? 'dev-local-turnstile-pass' : '')}
                      className="size-4 accent-brand"
                    />
                    <span>{copy.turnstile.localDevCheckboxLabel}</span>
                  </label>
                </div>
              )}

              {turnstileError ? (
                <p id="invite-wire-turnstile-error" role="alert" data-turnstile-error={turnstileError} className="type-body text-danger">
                  {turnstileError === 'failed' ? copy.turnstile.failedError : copy.turnstile.requiredError}
                </p>
              ) : null}
            </div>

            {outcome?.kind === 'backend_not_connected' ? (
              <div
                role="status"
                aria-live="polite"
                data-invite-state="backend_not_connected"
                className="min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface-muted p-4 text-ink"
              >
                <p className="type-body-strong">{copy.states.notConnectedTitle}</p>
                <p className="type-caption mt-1 text-ink-muted">{copy.states.notConnectedBody}</p>
              </div>
            ) : null}

            {outcome?.kind === 'rate_limited' ? (
              <div
                role="status"
                aria-live="polite"
                data-invite-state="rate_limited"
                data-retry-after-sec={String(cooldownRemainingSec)}
                className="min-w-0 rounded-[var(--radius-control)] border border-warn bg-warn-soft p-4 text-warn"
              >
                <p className="type-body-strong">{copy.states.rateLimitedTitle}</p>
                <p className="type-caption mt-1">
                  {copy.states.rateLimitedBody.replace('{seconds}', String(Math.max(1, cooldownRemainingSec || outcome.retryAfterSec)))}
                </p>
              </div>
            ) : null}

            {outcome?.kind === 'transient_error' ? (
              <div
                role="alert"
                data-invite-state="transient_error"
                className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-danger bg-danger-soft p-4 text-danger"
              >
                <div>
                  <p className="type-body-strong">{copy.states.networkErrorTitle}</p>
                  <p className="type-caption mt-1">{copy.states.networkErrorBody}</p>
                  {outcome.refCode ? (
                    <p className="type-caption mt-1.5 font-mono">
                      {copy.states.referenceLabel}: {redactRawUuid(outcome.refCode, 'REF')}
                    </p>
                  ) : null}
                </div>
                <button
                  type="button"
                  data-action="retry-verify"
                  disabled={submitting || isProductionUnconfigured}
                  onClick={() => {
                    void executeVerification()
                  }}
                  className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {copy.states.retryButton}
                </button>
              </div>
            ) : null}

            {outcome?.kind === 'valid' ? (
              <section
                role="status"
                aria-live="polite"
                data-invite-state="valid"
                data-signup-handoff-card="true"
                className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-ok bg-ok-soft p-4 text-ink"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="rounded-[var(--radius-pill)] bg-surface px-2.5 py-0.5 text-xs font-medium text-ok">{copy.states.validBadge}</span>
                  <span className="font-mono text-xs text-ink-muted">
                    {copy.states.handoffRefLabel}: {redactRawUuid(outcome.handoffRef, 'HO')}
                  </span>
                </div>
                <p className="type-body-strong text-ink">{copy.states.validTitle}</p>
                <p className="type-caption text-ink-muted">{copy.states.validBody}</p>
                <p className="type-caption text-ink-muted">
                  {copy.states.expiresMinutesNotice.replace('{minutes}', String(Math.max(1, Math.round(outcome.expiresInSec / 60))))}
                </p>

                {handoffUrl ? (
                  <a
                    href={handoffUrl}
                    data-action="continue-to-admin-signup"
                    className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2.5 text-sm font-medium text-on-brand hover:bg-brand-strong"
                  >
                    {copy.states.continueToSignupCta}
                  </a>
                ) : (
                  <p role="alert" data-handoff-origin-blocked="true" className="type-body text-danger">
                    {copy.states.unsafeAdminOriginNotice}
                  </p>
                )}
              </section>
            ) : null}

            <button
              type="submit"
              disabled={isProductionUnconfigured || submitting || cooldownRemainingSec > 0}
              aria-busy={submitting ? 'true' : undefined}
              className="ui-interactive ui-press-primary inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2.5 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting ? copy.form.submittingButton : copy.form.submitButton}
            </button>
          </form>

          <div className="mt-5 flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <a
              href={signInHref}
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.form.signInCta}
            </a>
            <a
              href="/"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] px-3 py-2 text-sm font-medium text-brand hover:text-brand-strong"
            >
              {copy.form.backHomeCta}
            </a>
          </div>
        </section>
      </div>
    </div>
  )
}
