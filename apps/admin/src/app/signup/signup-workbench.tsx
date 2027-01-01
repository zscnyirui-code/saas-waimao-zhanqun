'use client'

import { INDUSTRY_NAMES, type SignupIndustry } from '@platform/core/industries'
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { IndustryCards } from '@/components/industry-choice'
import { Button } from '@/components/ui/button'
import { OneTimeCodeInput } from '@/components/ui/one-time-code-input'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  areAllRequiredAgreementsAccepted,
  DEFAULT_SIGNUP_LEGAL_LEDGER,
  isValidEmailVerificationCode,
  isValidSignupEmail,
  isValidWorkspaceName,
  normalizeEmailCodeResponse,
  normalizeReferralCodeInput,
  normalizeSignupCompleteResponse,
  type ReferralReasonCode,
  type RiskRejectionCategory,
  redactRawUuid,
  type SignupCompleteSuccessSummary,
  type SignupHandoffContext,
  type SignupLegalDocKind,
  type SignupLegalDocVersion,
  type SignupMailTransportMode,
  type SignupViewState,
  validateWorkspaceSlug,
} from './signup-model'

export interface SignupWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly handoff?: SignupHandoffContext
  readonly mailTransportMode?: SignupMailTransportMode
  readonly siteDomain?: string
  readonly hasSession?: boolean
  readonly initialLegalLedger?: readonly SignupLegalDocVersion[]
  /** with a list, one of these must be chosen; without it the link's value is sent as it is */
  readonly industries?: readonly SignupIndustry[]
  readonly defaultIndustry?: SignupIndustry | undefined
}

const INPUT_CLASS =
  'ui-interactive mt-1.5 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2.5 text-base text-ink placeholder:text-ink-subtle aria-invalid:border-danger'

const FETCH_INSTANCE_IDS = new WeakMap<object, number>()
let nextFetchInstanceId = 1

function resolveRuntimeFetchKey(): number {
  const currentFetch = typeof fetch === 'function' ? (fetch as unknown as object) : null
  if (!currentFetch) return 0
  let id = FETCH_INSTANCE_IDS.get(currentFetch)
  if (!id) {
    id = nextFetchInstanceId
    nextFetchInstanceId += 1
    FETCH_INSTANCE_IDS.set(currentFetch, id)
  }
  return id
}

export function SignupWorkbench(props: SignupWorkbenchProps) {
  const instanceKey = `${resolveRuntimeFetchKey()}:${props.mailTransportMode ?? 'local_dev'}`
  return <SignupWorkbenchInner key={instanceKey} {...props} />
}

function SignupWorkbenchInner({
  locale,
  handoff,
  mailTransportMode = 'local_dev',
  siteDomain = 'sites.localhost',
  hasSession = false,
  initialLegalLedger = DEFAULT_SIGNUP_LEGAL_LEDGER,
  industries,
  defaultIndustry,
}: SignupWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages

  const emailRef = useRef<HTMLInputElement>(null)
  const codeRef = useRef<HTMLInputElement>(null)
  const workspaceNameRef = useRef<HTMLInputElement>(null)
  const slugRef = useRef<HTMLInputElement>(null)
  const referralCodeRef = useRef<HTMLInputElement>(null)
  const firstCheckboxRef = useRef<HTMLInputElement>(null)
  const firstIndustryRef = useRef<HTMLInputElement>(null)

  const sendInFlightRef = useRef(false)
  const completeInFlightRef = useRef(false)

  const [viewState, setViewState] = useState<SignupViewState>('form')
  const [effectiveMailMode, setEffectiveMailMode] = useState<SignupMailTransportMode>(mailTransportMode)
  const [legalLedger, setLegalLedger] = useState<readonly SignupLegalDocVersion[]>(initialLegalLedger)

  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [workspaceName, setWorkspaceName] = useState('')
  const [workspaceSlug, setWorkspaceSlug] = useState('')
  const [referralCodeInput, setReferralCodeInput] = useState(handoff?.referralCode ?? '')
  const [acceptedKinds, setAcceptedKinds] = useState<ReadonlySet<SignupLegalDocKind>>(() => new Set())

  const [industry, setIndustry] = useState<string | null>(defaultIndustry ?? null)
  const [industryProblem, setIndustryProblem] = useState<'missing' | 'unavailable' | null>(null)

  const [challengeId, setChallengeId] = useState<string | null>(null)
  const [devCode, setDevCode] = useState<string | null>(null)
  const [cooldownRemainingSec, setCooldownRemainingSec] = useState(0)
  const [codeExpiresInSec, setCodeExpiresInSec] = useState<number | null>(null)
  const [codeExpired, setCodeExpired] = useState(false)

  const [sendingCode, setSendingCode] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const [emailError, setEmailError] = useState<string | null>(null)
  const [codeError, setCodeError] = useState<string | null>(null)
  const [workspaceNameError, setWorkspaceNameError] = useState<string | null>(null)
  const [slugError, setSlugError] = useState<string | null>(null)
  const [referralError, setReferralError] = useState<ReferralReasonCode | null>(handoff?.referralMistyped ? 'INVALID_CODE' : null)
  const [agreementsError, setAgreementsError] = useState<string | null>(null)
  const [transientFailedAction, setTransientFailedAction] = useState<'send_code' | 'complete' | null>(null)

  const [completedSummary, setCompletedSummary] = useState<SignupCompleteSuccessSummary | null>(null)
  const [riskCategory, setRiskCategory] = useState<RiskRejectionCategory>('general_review')
  const [deviceLimitHours, setDeviceLimitHours] = useState(24)

  // The website's /join page passes the company name in the URL fragment: fill it in once, then drop it from the address
  useEffect(() => {
    const company = new URLSearchParams(window.location.hash.slice(1)).get('company')
    if (company === null) return
    if (isValidWorkspaceName(company)) setWorkspaceName((current) => current || company.trim())
    window.history.replaceState(null, '', window.location.pathname + window.location.search)
  }, [])

  useEffect(() => {
    setEffectiveMailMode(mailTransportMode)
  }, [mailTransportMode])

  useEffect(() => {
    if (cooldownRemainingSec <= 0) return
    const timer = setInterval(() => {
      setCooldownRemainingSec((prev) => (prev <= 1 ? 0 : prev - 1))
    }, 1000)
    return () => clearInterval(timer)
  }, [cooldownRemainingSec])

  useEffect(() => {
    if (codeExpiresInSec === null || codeExpiresInSec <= 0 || codeExpired) return
    const timer = setTimeout(() => {
      setCodeExpired(true)
      setCodeExpiresInSec(0)
    }, codeExpiresInSec * 1000)
    return () => clearTimeout(timer)
  }, [codeExpired, codeExpiresInSec])

  const resolveSlugErrorMessage = (reason: 'empty' | 'reserved' | 'brand' | 'double_hyphen' | 'invalid_format'): string => {
    if (reason === 'empty') return copy.workspaceStep.slugEmptyError
    if (reason === 'reserved') return copy.workspaceStep.slugReservedError
    if (reason === 'brand') return copy.workspaceStep.slugBrandError
    if (reason === 'double_hyphen') return copy.workspaceStep.slugDoubleHyphenError
    return copy.workspaceStep.slugFormatError
  }

  const agreementsChangedText =
    locale === 'en'
      ? 'Legal document versions have updated. Please review and re-confirm the current versions before submitting.'
      : '协议版本已更新，请重新核对并勾选当前生效版本后再提交。'

  const handleRequestEmailCode = async () => {
    if (effectiveMailMode === 'production_unconfigured' || sendInFlightRef.current || sendingCode || cooldownRemainingSec > 0) {
      return
    }

    const trimmedEmail = email.trim().toLowerCase()
    if (!isValidSignupEmail(trimmedEmail)) {
      setEmailError(copy.emailStep.emailError)
      emailRef.current?.focus()
      return
    }

    sendInFlightRef.current = true
    setSendingCode(true)
    setEmailError(null)
    setCodeError(null)
    setTransientFailedAction(null)

    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : ''
      const res = await fetch('/api/signup/email-code', {
        method: 'POST',
        headers: origin ? { 'Content-Type': 'application/json', Origin: origin } : { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          email: trimmedEmail,
          ...(handoff?.handoffToken ? { handoffToken: handoff.handoffToken } : {}),
          ...(handoff?.inviteCode ? { inviteCode: handoff.inviteCode } : {}),
        }),
      })

      let payload: unknown = null
      try {
        payload = await res.json()
      } catch {
        payload = null
      }

      const outcome = normalizeEmailCodeResponse(res.status, payload, effectiveMailMode)
      if (outcome.kind === 'backend_pending') {
        setViewState('backend_pending')
        return
      }
      if (outcome.kind === 'mail_unconfigured') {
        setEffectiveMailMode('production_unconfigured')
        return
      }
      if (outcome.kind === 'device_limited') {
        setDeviceLimitHours(outcome.retryAfterHours)
        setViewState('device_limited')
        return
      }
      if (outcome.kind === 'invalid_email') {
        setEmailError(copy.emailStep.emailError)
        emailRef.current?.focus()
        return
      }
      if (outcome.kind === 'transient_error') {
        setTransientFailedAction('send_code')
        return
      }

      setChallengeId(outcome.challengeId)
      setDevCode(outcome.devCode)
      setCooldownRemainingSec(outcome.cooldownSec)
      setCodeExpiresInSec(outcome.expiresInSec)
      setCodeExpired(false)
      if (outcome.legalDocs) {
        // a tick counts only for the version it was given for
        const changed = new Set(
          outcome.legalDocs.filter((doc) => legalLedger.find((shown) => shown.kind === doc.kind)?.version !== doc.version).map((doc) => doc.kind),
        )
        setLegalLedger(outcome.legalDocs)
        if (changed.size > 0) {
          setAcceptedKinds((prev) => new Set([...prev].filter((kind) => !changed.has(kind))))
          setAgreementsError(agreementsChangedText)
        }
      }
    } catch {
      setTransientFailedAction('send_code')
    } finally {
      sendInFlightRef.current = false
      setSendingCode(false)
    }
  }

  const executeCompleteSignup = async () => {
    if (effectiveMailMode === 'production_unconfigured' || completeInFlightRef.current || submitting) {
      return
    }

    // 必签协议逐份勾选硬门禁：未全部勾选时严格 0 写请求发出
    if (!areAllRequiredAgreementsAccepted(legalLedger, acceptedKinds)) {
      setAgreementsError(copy.agreements.requiredError)
      firstCheckboxRef.current?.focus()
      return
    }

    const trimmedEmail = email.trim().toLowerCase()
    if (!isValidSignupEmail(trimmedEmail)) {
      setEmailError(copy.emailStep.emailError)
      emailRef.current?.focus()
      return
    }

    if (!challengeId) {
      setCodeError(copy.emailStep.codeMissingChallengeError)
      codeRef.current?.focus()
      return
    }

    if (codeExpired) {
      codeRef.current?.focus()
      return
    }

    const trimmedCode = code.trim()
    if (!isValidEmailVerificationCode(trimmedCode)) {
      setCodeError(copy.emailStep.codeFormatError)
      codeRef.current?.focus()
      return
    }

    const trimmedName = workspaceName.trim()
    if (!isValidWorkspaceName(trimmedName)) {
      setWorkspaceNameError(copy.workspaceStep.nameError)
      workspaceNameRef.current?.focus()
      return
    }

    const slugValidation = validateWorkspaceSlug(workspaceSlug)
    if (!slugValidation.ok) {
      setSlugError(resolveSlugErrorMessage(slugValidation.reason))
      slugRef.current?.focus()
      return
    }

    const trimmedReferral = referralCodeInput.trim()
    let normalizedReferralCode: string | null = null
    if (trimmedReferral.length > 0) {
      normalizedReferralCode = normalizeReferralCodeInput(trimmedReferral)
      if (normalizedReferralCode === null) {
        setReferralError('INVALID_CODE')
        referralCodeRef.current?.focus()
        return
      }
    }

    if (industries && !industry) {
      setIndustryProblem('missing')
      firstIndustryRef.current?.focus()
      return
    }

    completeInFlightRef.current = true
    setSubmitting(true)
    setTransientFailedAction(null)
    setEmailError(null)
    setCodeError(null)
    setWorkspaceNameError(null)
    setSlugError(null)
    setReferralError(null)
    setAgreementsError(null)

    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : ''
      const res = await fetch('/api/signup/complete', {
        method: 'POST',
        headers: origin ? { 'Content-Type': 'application/json', Origin: origin } : { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          email: trimmedEmail,
          challengeId,
          code: trimmedCode,
          workspaceName: trimmedName,
          workspaceSlug: slugValidation.slug,
          locale,
          acceptedLegalVersions: legalLedger.filter((doc) => acceptedKinds.has(doc.kind)).map((doc) => ({ kind: doc.kind, version: doc.version })),
          ...(handoff?.handoffToken ? { handoffToken: handoff.handoffToken } : {}),
          ...(handoff?.inviteCode ? { inviteCode: handoff.inviteCode } : {}),
          ...(normalizedReferralCode ? { referralCode: normalizedReferralCode } : {}),
          ...(industries ? { industry } : handoff?.industry ? { industry: handoff.industry } : {}),
        }),
      })

      let payload: unknown = null
      try {
        payload = await res.json()
      } catch {
        payload = null
      }

      const outcome = normalizeSignupCompleteResponse(res.status, payload, {
        workspaceName: trimmedName,
        workspaceSlug: slugValidation.slug,
        email: trimmedEmail,
        siteDomain,
      })

      if (outcome.kind === 'completed') {
        setCompletedSummary(outcome.summary)
        setViewState('completed')
        return
      }
      if (outcome.kind === 'referral_invalid') {
        setReferralError(outcome.reason)
        referralCodeRef.current?.focus()
        return
      }
      if (outcome.kind === 'backend_pending') {
        setViewState('backend_pending')
        return
      }
      if (outcome.kind === 'device_limited') {
        setDeviceLimitHours(outcome.retryAfterHours)
        setViewState('device_limited')
        return
      }
      if (outcome.kind === 'risk_rejected') {
        setRiskCategory(outcome.category)
        setViewState('risk_rejected')
        return
      }
      if (outcome.kind === 'code_expired') {
        setCodeExpired(true)
        codeRef.current?.focus()
        return
      }
      if (outcome.kind === 'code_invalid') {
        setCodeError(copy.emailStep.codeInvalidError)
        codeRef.current?.focus()
        return
      }
      if (outcome.kind === 'already_member') {
        setViewState('already_member')
        return
      }
      if (outcome.kind === 'industry_unavailable') {
        setIndustryProblem('unavailable')
        firstIndustryRef.current?.focus()
        return
      }
      if (outcome.kind === 'slug_conflict') {
        setSlugError(copy.workspaceStep.slugConflictError)
        slugRef.current?.focus()
        return
      }
      if (res.status === 409 && payload && typeof payload === 'object' && (payload as { code?: unknown }).code === 'legal_version_changed') {
        const rawVersions = (payload as { effectiveVersions?: unknown }).effectiveVersions
        if (Array.isArray(rawVersions)) {
          const updatedMap = new Map<SignupLegalDocKind, string>()
          for (const entry of rawVersions) {
            if (!entry || typeof entry !== 'object') continue
            const docType = (entry as { docType?: unknown }).docType
            const version = (entry as { version?: unknown }).version
            if (typeof docType !== 'string' || typeof version !== 'string' || !version.trim()) continue
            const kind: SignupLegalDocKind | null =
              docType === 'AUP' ? 'ACCEPTABLE_USE' : docType === 'TERMS' || docType === 'PRIVACY' || docType === 'DPA' ? docType : null
            if (kind) updatedMap.set(kind, version.trim())
          }
          if (updatedMap.size > 0) {
            setLegalLedger((prev) => prev.map((doc) => (updatedMap.has(doc.kind) ? { ...doc, version: updatedMap.get(doc.kind) as string } : doc)))
          }
        }
        setAcceptedKinds(new Set())
        setAgreementsError(agreementsChangedText)
        firstCheckboxRef.current?.focus()
        return
      }

      setTransientFailedAction('complete')
    } catch {
      setTransientFailedAction('complete')
    } finally {
      completeInFlightRef.current = false
      setSubmitting(false)
    }
  }

  const handleCompleteSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    void executeCompleteSignup()
  }

  const handleToggleAgreement = (kind: SignupLegalDocKind) => {
    setAgreementsError(null)
    setAcceptedKinds((prev) => {
      const next = new Set(prev)
      if (next.has(kind)) next.delete(kind)
      else next.add(kind)
      return next
    })
  }

  const requiredDocs = legalLedger.filter((doc) => doc.required)
  const acceptedRequiredCount = requiredDocs.filter((doc) => acceptedKinds.has(doc.kind)).length
  const allRequiredAccepted = areAllRequiredAgreementsAccepted(legalLedger, acceptedKinds)
  const isMailDisabled = effectiveMailMode === 'production_unconfigured'
  const isSubmitDisabled = !allRequiredAccepted || submitting || isMailDisabled

  const safePreviewSlug = workspaceSlug.trim() && /^[a-z0-9-]+$/.test(workspaceSlug.trim()) ? workspaceSlug.trim() : 'your-workspace'
  const safeSiteDomain = /^[a-z0-9.-]+$/i.test(siteDomain) ? siteDomain.toLowerCase() : 'sites.localhost'

  return (
    <div data-workbench="signup-verify-tenant" className="mx-auto w-full min-w-0 max-w-xl space-y-6">
      <header className="space-y-1.5 text-center">
        <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface px-3 py-1 text-xs font-medium text-ink-muted">
          {copy.pageBadge}
        </span>
        <h1 className="type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
      </header>

      {handoff?.hadUnsafeParam ? (
        <div
          role="status"
          data-handoff-status="sanitized"
          className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-4 py-3 text-sm text-ink"
        >
          <p className="font-medium text-warn">{copy.handoff.sanitizedTitle}</p>
          <p className="text-xs leading-5 text-ink-muted">{copy.handoff.sanitizedBody}</p>
        </div>
      ) : null}

      {handoff?.handoffToken && handoff.handoffRef ? (
        <div
          data-handoff-status="verified"
          className="space-y-1.5 rounded-[var(--radius-control)] border border-brand/25 bg-brand-soft px-4 py-3 text-sm text-ink"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand-strong">
              <Icon name="check" size={14} />
              <span>{copy.handoff.verifiedBadge}</span>
            </span>
            {handoff.inviteCode ? (
              <span className="font-mono text-xs text-ink-muted">
                {copy.handoff.inviteLabel}: {handoff.inviteCode}
              </span>
            ) : null}
          </div>
          <p className="text-xs leading-5 text-ink-muted">{copy.handoff.verifiedBody.replace('{ref}', handoff.handoffRef)}</p>
        </div>
      ) : null}

      {hasSession && viewState === 'form' ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-surface px-4 py-3 text-xs text-ink-muted">
          <p className="min-w-0 flex-1">{copy.sessionNotice.body}</p>
          <Button asChild variant="outline" className="ui-press-outline min-h-11">
            <Link href="/">{copy.sessionNotice.backToWorkspaceButton}</Link>
          </Button>
        </div>
      ) : null}

      {viewState === 'completed' && completedSummary ? (
        <section
          role="status"
          aria-live="polite"
          data-signup-state="completed"
          className="space-y-5 rounded-[var(--radius-card)] border border-ok/30 bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-ok/25 bg-ok-soft px-3 py-1 text-xs font-medium text-ok">
              <Icon name="check" size={14} />
              <span>{copy.completed.badge}</span>
            </span>
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.completed.title}</h2>
            <p className="text-sm leading-5 text-ink-muted">{copy.completed.body}</p>
          </div>

          <dl className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2 py-2 first:pt-0 last:pb-0">
              <dt className="text-xs text-ink-muted">{copy.completed.workspaceNameLabel}</dt>
              <dd className="font-medium text-ink [overflow-wrap:anywhere]">{completedSummary.workspaceName}</dd>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-2 py-2 first:pt-0 last:pb-0">
              <dt className="text-xs text-ink-muted">{copy.completed.subdomainLabel}</dt>
              <dd className="font-mono text-xs font-medium text-ink [overflow-wrap:anywhere]">{completedSummary.subdomainHost}</dd>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-2 py-2 first:pt-0 last:pb-0">
              <dt className="text-xs text-ink-muted">{copy.completed.ownerEmailLabel}</dt>
              <dd className="font-mono text-xs font-medium text-ink [overflow-wrap:anywhere]">{completedSummary.ownerEmail}</dd>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-2 py-2 first:pt-0 last:pb-0">
              <dt className="text-xs text-ink-muted">{copy.completed.workspaceRefLabel}</dt>
              <dd className="font-mono text-xs text-ink-muted">{completedSummary.workspaceRef}</dd>
            </div>
          </dl>

          {completedSummary.referralOutcome?.bound === true ? (
            <div data-referral-outcome="bound" className="space-y-1 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-4 py-3 text-xs text-ink">
              <p className="font-semibold text-ok">{copy.referral.boundBadge}</p>
              {completedSummary.referralOutcome.code ? (
                <p className="font-mono text-ink-muted">{copy.referral.boundBody.replace('{code}', completedSummary.referralOutcome.code)}</p>
              ) : null}
            </div>
          ) : completedSummary.referralOutcome?.bound === false ? (
            <div
              role="status"
              data-referral-outcome="unbound"
              data-referral-reason={completedSummary.referralOutcome.reason}
              className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-4 py-3 text-xs text-ink"
            >
              <p className="font-semibold text-warn">{copy.referral.unlinkedNoticeTitle}</p>
              <p className="leading-5 text-ink-muted">{copy.referral.reasons[completedSummary.referralOutcome.reason]}</p>
            </div>
          ) : null}

          <div className="flex flex-col gap-2.5 sm:flex-row">
            <Button asChild variant="default" className="ui-press-primary min-h-11 flex-1">
              <Link href={completedSummary.onboardingPath} data-action="continue-to-onboarding">
                {copy.completed.continueButton}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11 flex-1">
              <Link href="/">{copy.completed.backHomeButton}</Link>
            </Button>
          </div>
        </section>
      ) : null}

      {viewState === 'already_member' ? (
        <section
          role="alert"
          data-signup-state="already_member"
          className="space-y-5 rounded-[var(--radius-card)] border border-warn/30 bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5">
            <h2 className="type-h2 text-ink">{copy.alreadyMember.title}</h2>
            <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">
              {copy.alreadyMember.body.replace('{email}', email.trim().toLowerCase())}
            </p>
          </div>
          <Button asChild variant="default" className="ui-press-primary min-h-11 w-full">
            <Link href="/login">{copy.alreadyMember.signInButton}</Link>
          </Button>
        </section>
      ) : null}

      {viewState === 'risk_rejected' ? (
        <section
          role="alert"
          data-signup-state="risk_rejected"
          data-risk-category={riskCategory}
          className="space-y-5 rounded-[var(--radius-card)] border border-warn/30 bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-warn/25 bg-warn-soft px-3 py-1 text-xs font-medium text-warn">
              <Icon name="alertTriangle" size={14} />
              <span>{copy.riskRejected.badge}</span>
            </span>
            <h2 className="type-h2 text-ink">{copy.riskRejected.title}</h2>
            <p className="text-sm leading-5 text-ink-muted">{copy.riskRejected.body}</p>
          </div>

          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <p className="text-xs text-ink-muted">{copy.riskRejected.categoryLabel}</p>
            <p className="mt-1 text-sm font-medium text-ink">{copy.riskRejected.categories[riskCategory]}</p>
          </div>

          <div data-slot="manual-review-channel" className="space-y-1.5 rounded-[var(--radius-control)] border border-info/25 bg-info-soft p-4">
            <h3 className="text-sm font-semibold text-ink">{copy.riskRejected.manualChannelTitle}</h3>
            <p className="text-xs leading-5 text-ink-muted">{copy.riskRejected.manualChannelBody}</p>
          </div>

          <div className="flex flex-col gap-2.5 sm:flex-row">
            <Button
              type="button"
              variant="outline"
              data-action="back-to-signup-form"
              onClick={() => {
                setChallengeId(null)
                setDevCode(null)
                setCode('')
                setCodeExpired(false)
                setViewState('form')
              }}
              className="ui-press-outline min-h-11 flex-1"
            >
              {copy.riskRejected.switchEmailButton}
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11 flex-1">
              <Link href="/login">{copy.riskRejected.backToLoginButton}</Link>
            </Button>
          </div>
        </section>
      ) : null}

      {viewState === 'device_limited' ? (
        <section
          role="alert"
          data-signup-state="device_limited"
          className="space-y-5 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-danger/25 bg-danger-soft px-3 py-1 text-xs font-medium text-danger">
              <Icon name="clock" size={14} />
              <span>{copy.deviceLimited.badge}</span>
            </span>
            <h2 className="type-h2 text-ink">{copy.deviceLimited.title}</h2>
            <p className="text-sm leading-5 text-ink-muted">{copy.deviceLimited.body.replace('{hours}', String(deviceLimitHours))}</p>
          </div>

          <Button asChild variant="default" className="ui-press-primary min-h-11 w-full">
            <Link href="/login">{copy.deviceLimited.backToLoginButton}</Link>
          </Button>
        </section>
      ) : null}

      {viewState === 'backend_pending' ? (
        <section
          role="status"
          data-signup-state="backend_pending"
          className="space-y-5 rounded-[var(--radius-card)] border border-warn/30 bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-warn/25 bg-warn-soft px-3 py-1 text-xs font-medium text-warn">
              <Icon name="clock" size={14} />
              <span>{copy.backendPending.badge}</span>
            </span>
            <h2 className="type-h2 text-ink">{copy.backendPending.title}</h2>
            <p className="text-sm leading-5 text-ink-muted">{copy.backendPending.body}</p>
          </div>

          <div className="flex flex-col gap-2.5 sm:flex-row">
            <Button
              type="button"
              variant="outline"
              data-action="back-to-signup-form"
              onClick={() => setViewState('form')}
              className="ui-press-outline min-h-11 flex-1"
            >
              {copy.backendPending.backToFormButton}
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11 flex-1">
              <Link href="/login">{copy.backendPending.backToLoginButton}</Link>
            </Button>
          </div>
        </section>
      ) : null}

      {viewState === 'form' ? (
        <section className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
          <h2 id="signup-form-heading" className="sr-only">
            {copy.formHeading}
          </h2>

          <form
            method="post"
            action="/api/signup/complete"
            onSubmit={handleCompleteSubmit}
            noValidate
            aria-labelledby="signup-form-heading"
            className="space-y-6"
          >
            {/* 第一步：开户邮箱与 6 位验证码 */}
            <fieldset className="space-y-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <legend className="px-1 text-sm font-semibold text-ink">{copy.emailStep.legend}</legend>

              {isMailDisabled ? (
                <div
                  role="status"
                  data-mail-status="unconfigured"
                  className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3.5 py-3 text-xs text-ink"
                >
                  <p className="font-semibold text-warn">{copy.mailStatus.unconfiguredBadge}</p>
                  <p className="leading-5 text-ink-muted">{copy.mailStatus.unconfiguredBody}</p>
                </div>
              ) : null}

              <div>
                <label htmlFor="signup-email" className="block text-sm font-medium text-ink">
                  {copy.emailStep.emailLabel}
                </label>
                <p id="signup-email-hint" className="mt-0.5 text-xs text-ink-muted">
                  {copy.emailStep.emailHint}
                </p>
                <input
                  ref={emailRef}
                  id="signup-email"
                  name="email"
                  type="email"
                  required
                  maxLength={254}
                  autoComplete="email"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="next"
                  placeholder={copy.emailStep.emailPlaceholder}
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value)
                    setEmailError(null)
                  }}
                  onBlur={() => {
                    if (email.trim().length > 0 && !isValidSignupEmail(email)) {
                      setEmailError(copy.emailStep.emailError)
                    }
                  }}
                  aria-invalid={emailError ? 'true' : 'false'}
                  aria-describedby={emailError ? 'signup-email-hint signup-email-error' : 'signup-email-hint'}
                  className={INPUT_CLASS}
                />
                {emailError ? (
                  <p id="signup-email-error" role="alert" className="mt-1.5 text-xs font-medium text-danger">
                    {emailError}
                  </p>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                {!challengeId ? (
                  <Button
                    type="button"
                    variant="outline"
                    data-action="send-email-code"
                    disabled={isMailDisabled || sendingCode}
                    aria-busy={sendingCode ? 'true' : undefined}
                    onClick={() => void handleRequestEmailCode()}
                    className="ui-press-outline min-h-11 w-full"
                  >
                    <Icon name="mail" size={16} />
                    <span>{sendingCode ? copy.emailStep.sendingCodeButton : copy.emailStep.sendCodeButton}</span>
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    data-action="resend-email-code"
                    disabled={isMailDisabled || sendingCode || cooldownRemainingSec > 0}
                    aria-busy={sendingCode ? 'true' : undefined}
                    onClick={() => void handleRequestEmailCode()}
                    className="ui-press-outline min-h-11 w-full"
                  >
                    <Icon name="mail" size={16} />
                    <span>
                      {sendingCode
                        ? copy.emailStep.sendingCodeButton
                        : cooldownRemainingSec > 0
                          ? copy.emailStep.resendCooldownButton.replace('{seconds}', String(cooldownRemainingSec))
                          : copy.emailStep.resendCodeButton}
                    </span>
                  </Button>
                )}
              </div>

              {challengeId && devCode ? (
                <div
                  role="status"
                  aria-live="polite"
                  data-mail-status="local-dev-code"
                  className="space-y-1.5 rounded-[var(--radius-control)] border border-info/25 bg-info-soft px-3.5 py-3 text-xs text-ink"
                >
                  <p className="font-semibold text-brand-strong">{copy.mailStatus.localDevBadge}</p>
                  <p className="leading-5 text-ink-muted">{copy.mailStatus.localDevBody}</p>
                  <p className="font-mono text-base font-bold tracking-widest text-ink">{devCode}</p>
                </div>
              ) : null}

              {challengeId && !devCode ? (
                <div
                  role="status"
                  aria-live="polite"
                  data-mail-status="sent"
                  className="space-y-1 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-3.5 py-3 text-xs text-ink"
                >
                  <p className="font-semibold text-ok">{copy.mailStatus.sentBadge}</p>
                  <p className="leading-5 text-ink-muted">{copy.mailStatus.sentBody.replace('{email}', redactRawUuid(email.trim().toLowerCase(), 'EML'))}</p>
                </div>
              ) : null}

              {codeExpired ? (
                <div
                  role="alert"
                  data-signup-notice="code-expired"
                  className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-3 text-xs font-medium text-danger"
                >
                  {copy.emailStep.codeExpiredAlert}
                </div>
              ) : null}

              <div>
                <label htmlFor="signup-code" className="block text-sm font-medium text-ink">
                  {copy.emailStep.codeLabel}
                </label>
                <p id="signup-code-hint" className="mt-0.5 text-xs text-ink-muted">
                  {copy.emailStep.codeHint}
                </p>
                <OneTimeCodeInput
                  ref={codeRef}
                  id="signup-code"
                  name="code"
                  minLength={6}
                  required
                  autoComplete="one-time-code"
                  enterKeyHint="next"
                  placeholder={copy.emailStep.codePlaceholder}
                  value={code}
                  onChange={(next) => {
                    setCode(next)
                    setCodeError(null)
                  }}
                  onBlur={() => {
                    if (code.trim().length > 0 && !isValidEmailVerificationCode(code)) {
                      setCodeError(copy.emailStep.codeFormatError)
                    }
                  }}
                  aria-invalid={codeError || codeExpired ? 'true' : 'false'}
                  aria-describedby={codeError ? 'signup-code-hint signup-code-error' : 'signup-code-hint'}
                />
                {codeError ? (
                  <p id="signup-code-error" role="alert" className="mt-1.5 text-xs font-medium text-danger">
                    {codeError}
                  </p>
                ) : null}
              </div>
            </fieldset>

            {/* 第二步：工作区名称与专属子域 Slug */}
            <fieldset className="space-y-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <legend className="px-1 text-sm font-semibold text-ink">{copy.workspaceStep.legend}</legend>

              <div>
                <label htmlFor="signup-workspace-name" className="block text-sm font-medium text-ink">
                  {copy.workspaceStep.nameLabel}
                </label>
                <p id="signup-workspace-name-hint" className="mt-0.5 text-xs text-ink-muted">
                  {copy.workspaceStep.nameHint}
                </p>
                <input
                  ref={workspaceNameRef}
                  id="signup-workspace-name"
                  name="workspaceName"
                  type="text"
                  required
                  minLength={2}
                  maxLength={80}
                  autoComplete="organization"
                  enterKeyHint="next"
                  placeholder={copy.workspaceStep.namePlaceholder}
                  value={workspaceName}
                  onChange={(e) => {
                    setWorkspaceName(e.target.value)
                    setWorkspaceNameError(null)
                  }}
                  onBlur={() => {
                    if (workspaceName.trim().length > 0 && !isValidWorkspaceName(workspaceName)) {
                      setWorkspaceNameError(copy.workspaceStep.nameError)
                    }
                  }}
                  aria-invalid={workspaceNameError ? 'true' : 'false'}
                  aria-describedby={workspaceNameError ? 'signup-workspace-name-hint signup-workspace-name-error' : 'signup-workspace-name-hint'}
                  className={INPUT_CLASS}
                />
                {workspaceNameError ? (
                  <p id="signup-workspace-name-error" role="alert" className="mt-1.5 text-xs font-medium text-danger">
                    {workspaceNameError}
                  </p>
                ) : null}
              </div>

              <div>
                <label htmlFor="signup-workspace-slug" className="block text-sm font-medium text-ink">
                  {copy.workspaceStep.slugLabel}
                </label>
                <p id="signup-workspace-slug-hint" className="mt-0.5 text-xs text-ink-muted">
                  {copy.workspaceStep.slugHint}
                </p>
                <input
                  ref={slugRef}
                  id="signup-workspace-slug"
                  name="workspaceSlug"
                  type="text"
                  required
                  minLength={3}
                  maxLength={32}
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="done"
                  placeholder={copy.workspaceStep.slugPlaceholder}
                  value={workspaceSlug}
                  onChange={(e) => {
                    setWorkspaceSlug(e.target.value)
                    setSlugError(null)
                  }}
                  onBlur={() => {
                    if (workspaceSlug.trim().length > 0) {
                      const check = validateWorkspaceSlug(workspaceSlug)
                      if (!check.ok) setSlugError(resolveSlugErrorMessage(check.reason))
                    }
                  }}
                  aria-invalid={slugError ? 'true' : 'false'}
                  aria-describedby={slugError ? 'signup-workspace-slug-hint signup-workspace-slug-error' : 'signup-workspace-slug-hint'}
                  className={`font-mono ${INPUT_CLASS}`}
                />
                <p className="mt-1.5 text-xs text-ink-muted [overflow-wrap:anywhere]">
                  <span>{copy.workspaceStep.slugPreviewLabel} </span>
                  <span className="font-mono font-medium text-ink">
                    {safePreviewSlug}.{safeSiteDomain}
                  </span>
                </p>
                {slugError ? (
                  <p id="signup-workspace-slug-error" role="alert" className="mt-1.5 text-xs font-medium text-danger">
                    {slugError}
                  </p>
                ) : null}
              </div>

              <div>
                <label htmlFor="signup-referral-code" className="block text-sm font-medium text-ink">
                  {copy.referral.label}
                </label>
                <p id="signup-referral-code-hint" className="mt-0.5 text-xs text-ink-muted">
                  {copy.referral.hint}
                </p>
                <input
                  ref={referralCodeRef}
                  id="signup-referral-code"
                  name="referralCode"
                  type="text"
                  maxLength={32}
                  autoComplete="off"
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="done"
                  placeholder={copy.referral.placeholder}
                  value={referralCodeInput}
                  onChange={(e) => {
                    setReferralCodeInput(e.target.value)
                    setReferralError(null)
                  }}
                  onBlur={() => {
                    if (referralCodeInput.trim().length > 0 && normalizeReferralCodeInput(referralCodeInput) === null) {
                      setReferralError('INVALID_CODE')
                    }
                  }}
                  aria-invalid={referralError ? 'true' : 'false'}
                  aria-describedby={referralError ? 'signup-referral-code-hint signup-referral-code-error' : 'signup-referral-code-hint'}
                  className={`font-mono uppercase ${INPUT_CLASS}`}
                />
                {referralError ? (
                  <div
                    id="signup-referral-code-error"
                    role="alert"
                    data-referral-notice="invalid"
                    data-referral-reason={referralError}
                    className="mt-2 space-y-2 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3.5 py-3 text-xs text-ink"
                  >
                    <p className="font-semibold text-warn">{copy.referral.invalidAlertTitle}</p>
                    <p className="leading-5 text-ink-muted">
                      {referralCodeInput.trim().length === 0 && handoff?.referralInvalid
                        ? copy.handoff.referralInvalidHint
                        : copy.referral.reasons[referralError]}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      data-action="clear-referral-code"
                      onClick={() => {
                        setReferralCodeInput('')
                        setReferralError(null)
                      }}
                      className="ui-press-outline min-h-11"
                    >
                      {copy.referral.clearButton}
                    </Button>
                  </div>
                ) : null}
              </div>
            </fieldset>

            {industries ? (
              <fieldset
                data-signup-industry=""
                // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: radiogroup is the role that may carry required and invalid; the legend still names it
                role="radiogroup"
                aria-required="true"
                aria-invalid={industryProblem ? true : undefined}
                aria-describedby={`signup-industry-hint${industryProblem ? ' signup-industry-error' : ''}`}
                className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4 aria-invalid:border-danger"
              >
                <legend className="px-1 text-sm font-semibold text-ink">{copy.industry.legend}</legend>
                <p id="signup-industry-hint" className="text-xs text-ink-muted">
                  {copy.industry.hint}
                </p>
                {/* above the choices: on a phone they are taller than the screen, and the focus goes to the first one */}
                {industryProblem ? (
                  <p id="signup-industry-error" role="alert" className="text-xs font-medium text-danger">
                    {industryProblem === 'missing' ? copy.industry.error : copy.industry.unavailable}
                  </p>
                ) : null}
                <IndustryCards
                  name="industry"
                  options={industries.map((value) => ({ code: value, label: INDUSTRY_NAMES[value][locale] }))}
                  selected={industry}
                  onSelect={(value) => {
                    setIndustry(value)
                    setIndustryProblem(null)
                  }}
                  firstRef={firstIndustryRef}
                />
              </fieldset>
            ) : null}

            {/* 第三步：必签协议台账逐份勾选 */}
            <fieldset className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <legend className="px-1 text-sm font-semibold text-ink">{copy.agreements.legend}</legend>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                <p>{copy.agreements.helper}</p>
                <span className="font-medium text-ink">
                  {copy.agreements.progressText.replace('{accepted}', String(acceptedRequiredCount)).replace('{total}', String(requiredDocs.length))}
                </span>
              </div>

              <ul className="space-y-3">
                {legalLedger.map((doc, idx) => {
                  const docCopy = copy.agreements.docs[doc.kind]
                  const checked = acceptedKinds.has(doc.kind)
                  const checkboxId = `signup-legal-${doc.kind.toLowerCase()}`
                  return (
                    <li key={doc.kind} className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-ink">{docCopy.title}</span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-[var(--radius-pill)] border border-line bg-canvas px-2.5 py-0.5 font-mono text-xs text-ink-muted">
                            {copy.agreements.versionPrefix} {doc.version}
                          </span>
                          {!doc.finalized ? (
                            <span
                              data-legal-finalized="false"
                              className="rounded-[var(--radius-pill)] border border-warn/25 bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn"
                            >
                              {copy.agreements.pendingFinalizationTag}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <p className="text-xs leading-5 text-ink-muted">{docCopy.summary}</p>
                      {!doc.finalized ? (
                        <p className="text-xs leading-5 text-ink-subtle">{copy.agreements.pendingFinalizationNote}</p>
                      ) : doc.documentUrl ? (
                        <a
                          href={
                            /[?&]version=/.test(doc.documentUrl)
                              ? doc.documentUrl
                              : `${doc.documentUrl}${doc.documentUrl.includes('?') ? '&' : '?'}version=${encodeURIComponent(doc.version)}`
                          }
                          // The form lives only in this page: leaving it would drop every field and the sent code
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-h-11 items-center text-xs font-medium text-brand hover:text-brand-strong"
                        >
                          {copy.agreements.viewDocumentLink}
                        </a>
                      ) : null}

                      <label
                        htmlFor={checkboxId}
                        data-legal-label={doc.kind}
                        className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs text-ink hover:bg-surface-hover"
                      >
                        <input
                          ref={idx === 0 ? firstCheckboxRef : undefined}
                          id={checkboxId}
                          name={`accept_${doc.kind}`}
                          data-legal-checkbox={doc.kind}
                          type="checkbox"
                          required={doc.required}
                          checked={checked}
                          onChange={() => handleToggleAgreement(doc.kind)}
                          aria-invalid={agreementsError && !checked ? 'true' : 'false'}
                          className="size-4 shrink-0 accent-brand"
                        />
                        <span className="[overflow-wrap:anywhere]">
                          {copy.agreements.checkboxPrefix}
                          <strong className="font-semibold">{docCopy.title}</strong> ({doc.version})
                        </span>
                      </label>
                    </li>
                  )
                })}
              </ul>

              {agreementsError ? (
                <p role="alert" className="text-xs font-medium text-danger">
                  {agreementsError}
                </p>
              ) : null}
            </fieldset>

            {transientFailedAction ? (
              <div
                role="alert"
                data-signup-notice="transient-error"
                className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4 text-sm text-ink"
              >
                <div className="space-y-1">
                  <p className="font-semibold text-danger">{copy.transientError.title}</p>
                  <p className="text-xs leading-5 text-ink-muted">{copy.transientError.body}</p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  data-action="retry-last-request"
                  onClick={() => {
                    if (transientFailedAction === 'send_code') {
                      void handleRequestEmailCode()
                    } else {
                      void executeCompleteSignup()
                    }
                  }}
                  className="ui-press-outline min-h-11 w-full"
                >
                  {copy.transientError.retryButton}
                </Button>
              </div>
            ) : null}

            {submitting ? (
              <div
                role="status"
                aria-live="polite"
                aria-busy="true"
                data-signup-progress="provisioning"
                className="space-y-1 rounded-[var(--radius-control)] border border-brand/25 bg-brand-soft p-4 text-sm text-ink"
              >
                <p className="font-semibold text-brand-strong">{copy.submit.progressTitle}</p>
                <p className="text-xs leading-5 text-ink-muted">{copy.submit.progressBody}</p>
              </div>
            ) : null}

            <Button
              type="submit"
              variant="default"
              data-action="complete-signup"
              disabled={isSubmitDisabled}
              aria-busy={submitting ? 'true' : undefined}
              className="ui-press-primary min-h-11 w-full"
            >
              {submitting ? copy.submit.submittingButton : copy.submit.idleButton}
            </Button>

            <div className="border-t border-line pt-4 text-center">
              <Link
                href="/login"
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] px-3 text-sm font-medium text-brand hover:text-brand-strong"
              >
                {copy.submit.backToLoginLink}
              </Link>
            </div>
          </form>
        </section>
      ) : null}
    </div>
  )
}
