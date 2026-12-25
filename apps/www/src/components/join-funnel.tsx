'use client'

import { type FormEvent, useRef, useState } from 'react'
import {
  getInviteWireMessages,
  INVITE_VERIFY_ENDPOINT,
  type InviteVerifyOutcome,
  normalizeInviteVerifyResponse,
} from '@/app/join/invite-wire/invite-wire-model'
import {
  buildSignupHandoffUrl,
  hasMarketingJoinHandoff,
  type MarketingBillingCycle,
  type MarketingIndustryId,
  type MarketingJoinHandoffContext,
  type MarketingLocale,
  type MarketingPlanId,
  resolveSafeAdminLoginUrl,
} from './join-handoff'
import { type JoinInput, type JoinValidationResult, normalizeJoinReferralCode, validateJoinInput } from './join-validation'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

const inputClass =
  'ui-interactive mt-2 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2.5 text-base text-ink placeholder:text-ink-subtle aria-invalid:border-danger'

/**
 * 官网 /join 开户与登录漏斗（Figma 2:5 · 237:73937）：
 * - 所有者 2026-12-18 裁定（ADR-0009）：注册不需要邀请码；邀请码/推荐码一栏选填，填了才校验格式，
 *   /join?ref=CODE（或 ?referral=CODE）预填推荐码，交接时以 referral 参数传给商户后台；
 * - 接收并预填来自 /pricing、/rates、/cases 的套餐预设、预算视图、行业样板与语种参数，展示清晰交接摘要；
 * - 按 mwg: forms / accessible-error-announcement 初始 aria-invalid="false"，显式提交后才标错并聚焦首错；
 * - 预检通过后展示诚实的双语“下一步交接卡片”，携带安全 /login 交接链接（含 invite/referral、白名单偏好枚举与 utm/ref，不含邮箱或公司明文）；
 * - 不发真实验证邮件、不创建假账号、不写入商户询盘、全部交互链接与按钮 >=44px（min-h-11）。
 */
export function JoinFunnel({
  locale,
  adminUrl,
  attributionParams,
  marketingHandoff,
  initialReferralCode,
  enableLiveSignup = false,
}: {
  locale: string
  adminUrl: string
  attributionParams?: Readonly<Record<string, string>>
  marketingHandoff?: MarketingJoinHandoffContext
  /** 由 /join?ref= 解析出的规范化推荐码（选填） */
  initialReferralCode?: string
  /** 线上官网启用直达商户工作台自助开户入口（默认关闭以保持既有预检单测 100% 兼容） */
  enableLiveSignup?: boolean
}) {
  const normalizedLocale: MarketingLocale = locale === 'en' ? 'en' : 'zh-CN'
  const copy = (normalizedLocale === 'en' ? en : zhCN).join
  const loginHref = resolveSafeAdminLoginUrl(adminUrl) ?? '/'

  const companyRef = useRef<HTMLInputElement>(null)
  const emailRef = useRef<HTMLInputElement>(null)
  const inviteRef = useRef<HTMLInputElement>(null)

  const [input, setInput] = useState<JoinInput>({ company: '', email: '', inviteCode: initialReferralCode ?? '' })
  const [selectedPlan, setSelectedPlan] = useState<MarketingPlanId | ''>(marketingHandoff?.plan ?? '')
  const [selectedBilling, setSelectedBilling] = useState<MarketingBillingCycle | ''>(marketingHandoff?.billing ?? '')
  const [selectedIndustry, setSelectedIndustry] = useState<MarketingIndustryId | ''>(marketingHandoff?.industry ?? '')
  const [selectedLang, setSelectedLang] = useState<MarketingLocale>(marketingHandoff?.lang ?? normalizedLocale)
  const [result, setResult] = useState<JoinValidationResult | null>(null)
  const [handoffUrl, setHandoffUrl] = useState<string | null>(null)

  // Answer of the server check for a typed code; anything but "valid" blocks the next step
  const [codeProblem, setCodeProblem] = useState<InviteVerifyOutcome | null>(null)
  const [checking, setChecking] = useState(false)
  const checkSeq = useRef(0)

  const dropPendingCheck = () => {
    checkSeq.current += 1
    setChecking(false)
  }

  const editField = (field: keyof JoinInput, value: string) => {
    dropPendingCheck()
    if (field === 'inviteCode') setCodeProblem(null)
    setInput((current) => ({ ...current, [field]: value }))
    setHandoffUrl(null)
    // 通过只适用于上次提交的整组值；未改字段的错误仍然有效。
    setResult((current) => {
      if (current?.ok) return null
      if (!current?.errors[field]) return current
      return { ok: false, errors: { ...current.errors, [field]: false } }
    })
  }

  const resetPrecheckOnPrefChange = () => {
    dropPendingCheck()
    setHandoffUrl(null)
    setResult((current) => (current?.ok ? null : current))
  }

  const checkCode = async (code: string): Promise<InviteVerifyOutcome> => {
    try {
      const response = await fetch(INVITE_VERIFY_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ inviteCode: normalizeJoinReferralCode(code) ?? code }),
      })
      return normalizeInviteVerifyResponse(response.status, await response.json().catch(() => null), response.headers.get('retry-after'))
    } catch {
      return { kind: 'transient_error', refCode: null }
    }
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const next = validateJoinInput(input)
    setCodeProblem(null)
    const code = input.inviteCode.trim()
    // Referral codes and codes that arrived in a link are checked against stored records before the next step
    if (next.ok && enableLiveSignup && code && (normalizeJoinReferralCode(code) !== null || code === initialReferralCode?.trim())) {
      setHandoffUrl(null)
      setResult(null)
      setChecking(true)
      checkSeq.current += 1
      const seq = checkSeq.current
      const outcome = await checkCode(code)
      if (seq !== checkSeq.current) return
      setChecking(false)
      if (outcome.kind !== 'valid') {
        setCodeProblem(outcome)
        inviteRef.current?.focus()
        return
      }
    }
    setResult(next)
    if (!next.ok) {
      setHandoffUrl(null)
      if (next.errors.company) companyRef.current?.focus()
      else if (next.errors.email) emailRef.current?.focus()
      else if (next.errors.inviteCode) inviteRef.current?.focus()
      return
    }

    let sourceParams: Readonly<Record<string, string>> | string | undefined =
      attributionParams ?? (typeof window !== 'undefined' ? window.location.search : undefined)
    // Signup reads ?ref= before ?referral=, so ?ref= must not override the field (typed, changed or cleared referral code)
    if (enableLiveSignup && typeof sourceParams === 'object' && (normalizeJoinReferralCode(sourceParams.ref) || normalizeJoinReferralCode(input.inviteCode))) {
      const { ref: _ref, ...rest } = sourceParams
      sourceParams = rest
    }
    setHandoffUrl(
      buildSignupHandoffUrl(adminUrl, {
        inviteCode: input.inviteCode,
        locale: selectedLang,
        plan: selectedPlan || undefined,
        billing: selectedBilling || undefined,
        industry: selectedIndustry || undefined,
        searchParams: sourceParams,
      }),
    )
  }

  const companyInvalid = result?.errors.company ?? false
  const emailInvalid = result?.errors.email ?? false
  const states = getInviteWireMessages(normalizedLocale).states
  const stop = normalizedLocale === 'en' ? '. ' : '。'
  const codeProblemText = !codeProblem
    ? null
    : codeProblem.kind === 'invalid'
      ? `${states.invalidTitle}${stop}${states.invalidBody}`
      : codeProblem.kind === 'used'
        ? `${states.usedTitle}${stop}${states.usedBody}`
        : codeProblem.kind === 'expired'
          ? `${states.expiredTitle}${stop}${states.expiredBody}`
          : codeProblem.kind === 'rate_limited'
            ? `${states.rateLimitedTitle}${stop}${states.rateLimitedBody.replace('{seconds}', String(codeProblem.retryAfterSec))}`
            : `${states.networkErrorTitle}${stop}${states.networkErrorBody}`
  const inviteInvalid = (result?.errors.inviteCode ?? false) || codeProblem !== null

  const showHandoffSummary = Boolean(hasMarketingJoinHandoff(marketingHandoff) || selectedPlan || selectedBilling || selectedIndustry)

  const sourceLabel =
    marketingHandoff?.from === 'pricing'
      ? copy.prefillSourcePricing
      : marketingHandoff?.from === 'rates'
        ? copy.prefillSourceRates
        : marketingHandoff?.from === 'cases'
          ? copy.prefillSourceCases
          : copy.prefillSourceDirect

  const planLabel =
    selectedPlan === 'starter'
      ? copy.prefillPlanStarter
      : selectedPlan === 'growth'
        ? copy.prefillPlanGrowth
        : selectedPlan === 'scale'
          ? copy.prefillPlanScale
          : copy.prefillPlanUnset

  const billingLabel =
    selectedBilling === 'monthly' ? copy.prefillBillingMonthly : selectedBilling === 'annual' ? copy.prefillBillingAnnual : copy.prefillBillingUnset

  const industryLabel =
    selectedIndustry === 'lighting'
      ? copy.prefillIndustryLighting
      : selectedIndustry === 'appliances'
        ? copy.prefillIndustryAppliances
        : copy.prefillIndustryUnset

  const langLabel = selectedLang === 'en' ? copy.prefillLangEn : copy.prefillLangZh

  return (
    <div className="mx-auto max-w-2xl">
      <p className="type-caption font-medium text-brand-strong">{copy.eyebrow}</p>
      <h1 className="type-display-section mt-1 text-ink">{copy.title}</h1>
      <p className="type-body mt-3 text-ink-muted">{copy.subtitle}</p>

      {showHandoffSummary ? (
        <section
          data-join-handoff-summary="true"
          aria-labelledby="join-handoff-summary-heading"
          className="mt-6 rounded-[var(--radius-card)] border border-brand bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="join-handoff-summary-heading" className="type-h3 font-bold text-ink">
              {copy.prefillHeading}
            </h2>
            <span className="rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand-strong">{sourceLabel}</span>
          </div>
          <p className="type-caption mt-1.5 text-ink-muted">{copy.prefillNote}</p>
          <dl className="mt-4 grid gap-3 sm:grid-cols-2">
            <div className="rounded-[var(--radius-control)] bg-canvas px-3.5 py-2.5">
              <dt className="type-caption text-ink-muted">{copy.prefillPlanLabel}</dt>
              <dd className="type-body-strong mt-0.5 text-ink">{planLabel}</dd>
            </div>
            <div className="rounded-[var(--radius-control)] bg-canvas px-3.5 py-2.5">
              <dt className="type-caption text-ink-muted">{copy.prefillBillingLabel}</dt>
              <dd className="type-body-strong mt-0.5 text-ink">{billingLabel}</dd>
            </div>
            <div className="rounded-[var(--radius-control)] bg-canvas px-3.5 py-2.5">
              <dt className="type-caption text-ink-muted">{copy.prefillIndustryLabel}</dt>
              <dd className="type-body-strong mt-0.5 text-ink">{industryLabel}</dd>
            </div>
            <div className="rounded-[var(--radius-control)] bg-canvas px-3.5 py-2.5">
              <dt className="type-caption text-ink-muted">{copy.prefillLangLabel}</dt>
              <dd className="type-body-strong mt-0.5 text-ink">{langLabel}</dd>
            </div>
          </dl>
        </section>
      ) : null}

      <div className="mt-6 grid gap-3 sm:grid-cols-2">
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.prepLabel}</p>
          <p className="type-body-strong mt-1 text-ink">{copy.prepValue}</p>
        </div>
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.pricingLabel}</p>
          <p className="type-body-strong mt-1 text-ink">{copy.pricingValue}</p>
        </div>
      </div>

      <section className="mt-6 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
        <form onSubmit={handleSubmit} noValidate className="space-y-5">
          <fieldset className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <legend className="type-caption px-1 font-medium text-ink-muted">{copy.prefsSectionHeading}</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="join-plan" className="type-body-strong block text-ink">
                  {copy.prefillPlanLabel}
                </label>
                <select
                  id="join-plan"
                  name="plan"
                  value={selectedPlan}
                  onChange={(e) => {
                    setSelectedPlan(e.target.value as MarketingPlanId | '')
                    resetPrecheckOnPrefChange()
                  }}
                  className={inputClass}
                >
                  <option value="">{copy.prefillPlanUnset}</option>
                  <option value="starter">{copy.prefillPlanStarter}</option>
                  <option value="growth">{copy.prefillPlanGrowth}</option>
                  <option value="scale">{copy.prefillPlanScale}</option>
                </select>
              </div>

              <div>
                <label htmlFor="join-billing" className="type-body-strong block text-ink">
                  {copy.prefillBillingLabel}
                </label>
                <select
                  id="join-billing"
                  name="billing"
                  value={selectedBilling}
                  onChange={(e) => {
                    setSelectedBilling(e.target.value as MarketingBillingCycle | '')
                    resetPrecheckOnPrefChange()
                  }}
                  className={inputClass}
                >
                  <option value="">{copy.prefillBillingUnset}</option>
                  <option value="monthly">{copy.prefillBillingMonthly}</option>
                  <option value="annual">{copy.prefillBillingAnnual}</option>
                </select>
              </div>

              <div>
                <label htmlFor="join-industry" className="type-body-strong block text-ink">
                  {copy.prefillIndustryLabel}
                </label>
                <select
                  id="join-industry"
                  name="industry"
                  value={selectedIndustry}
                  onChange={(e) => {
                    setSelectedIndustry(e.target.value as MarketingIndustryId | '')
                    resetPrecheckOnPrefChange()
                  }}
                  className={inputClass}
                >
                  <option value="">{copy.prefillIndustryUnset}</option>
                  <option value="lighting">{copy.prefillIndustryLighting}</option>
                  <option value="appliances">{copy.prefillIndustryAppliances}</option>
                </select>
              </div>

              <div>
                <label htmlFor="join-lang" className="type-body-strong block text-ink">
                  {copy.prefillLangLabel}
                </label>
                <select
                  id="join-lang"
                  name="lang"
                  value={selectedLang}
                  onChange={(e) => {
                    setSelectedLang((e.target.value === 'en' ? 'en' : 'zh-CN') as MarketingLocale)
                    resetPrecheckOnPrefChange()
                  }}
                  className={inputClass}
                >
                  <option value="zh-CN">{copy.prefillLangZh}</option>
                  <option value="en">{copy.prefillLangEn}</option>
                </select>
              </div>
            </div>
          </fieldset>

          <div>
            <label htmlFor="join-company" className="type-body-strong block text-ink">
              {copy.companyLabel}
            </label>
            <p id="join-company-hint" className="type-caption mt-1 text-ink-muted">
              {copy.companyHint}
            </p>
            <input
              ref={companyRef}
              id="join-company"
              name="company"
              type="text"
              required
              autoComplete="organization"
              enterKeyHint="next"
              placeholder={copy.companyPlaceholder}
              value={input.company}
              onChange={(e) => editField('company', e.target.value)}
              aria-describedby={companyInvalid ? 'join-company-hint join-company-error' : 'join-company-hint'}
              aria-invalid={companyInvalid ? 'true' : 'false'}
              className={inputClass}
            />
            {companyInvalid ? (
              <p id="join-company-error" role="alert" className="type-body mt-1.5 text-danger">
                {copy.companyError}
              </p>
            ) : null}
          </div>

          <div>
            <label htmlFor="join-email" className="type-body-strong block text-ink">
              {copy.emailLabel}
            </label>
            <p id="join-email-hint" className="type-caption mt-1 text-ink-muted">
              {copy.emailHint}
            </p>
            <input
              ref={emailRef}
              id="join-email"
              name="email"
              type="email"
              required
              autoComplete="email"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="next"
              placeholder={copy.emailPlaceholder}
              value={input.email}
              onChange={(e) => editField('email', e.target.value)}
              aria-describedby={emailInvalid ? 'join-email-hint join-email-error' : 'join-email-hint'}
              aria-invalid={emailInvalid ? 'true' : 'false'}
              className={inputClass}
            />
            {emailInvalid ? (
              <p id="join-email-error" role="alert" className="type-body mt-1.5 text-danger">
                {copy.emailError}
              </p>
            ) : null}
          </div>

          <div>
            <label htmlFor="join-invite" className="type-body-strong block text-ink">
              {copy.inviteLabel}
            </label>
            <p id="join-invite-hint" className="type-caption mt-1 text-ink-muted">
              {copy.inviteHint}
            </p>
            <input
              ref={inviteRef}
              id="join-invite"
              name="inviteCode"
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="done"
              placeholder={copy.invitePlaceholder}
              value={input.inviteCode}
              onChange={(e) => editField('inviteCode', e.target.value)}
              aria-describedby={inviteInvalid ? 'join-invite-hint join-invite-error' : 'join-invite-hint'}
              aria-invalid={inviteInvalid ? 'true' : 'false'}
              className={`font-mono ${inputClass}`}
            />
            {inviteInvalid ? (
              <p id="join-invite-error" role="alert" className="type-body mt-1.5 text-danger">
                {codeProblemText ?? copy.inviteError}
                {codeProblem?.kind === 'turnstile_failed' ? (
                  <a href="/join/invite-wire" className="ui-interactive flex min-h-11 items-center underline">
                    {getInviteWireMessages(normalizedLocale).form.submitButton}
                  </a>
                ) : null}
              </p>
            ) : null}
          </div>

          {result?.ok ? (
            <div className="space-y-3">
              <p role="status" className="type-body rounded-[var(--radius-control)] bg-ok-soft px-4 py-3 text-ok">
                {copy.precheckReady}
              </p>
              <div data-signup-handoff-card="true" className="space-y-3 rounded-[var(--radius-card)] border border-brand/25 bg-surface-muted p-4">
                <p className="type-body-strong font-semibold text-ink">{copy.handoffTitle}</p>
                <p className="type-caption text-ink-muted">{handoffUrl ? copy.handoffBody : copy.handoffUnsafeNotice}</p>
                {handoffUrl && enableLiveSignup ? (
                  <a
                    href={handoffUrl.replace(/\/login(?=\?|$)/, '/signup')}
                    data-action="open-live-signup"
                    className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                  >
                    {normalizedLocale === 'en' ? 'Create Merchant Workspace Now' : '立即创建企业工作台并进入后台'}
                  </a>
                ) : null}
                {handoffUrl ? (
                  <a
                    href={handoffUrl}
                    data-action="continue-to-console"
                    className={
                      enableLiveSignup
                        ? 'ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover'
                        : 'ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong'
                    }
                  >
                    {copy.handoffContinue}
                  </a>
                ) : null}
              </div>
            </div>
          ) : null}

          <button
            type="submit"
            disabled={checking}
            aria-busy={checking ? 'true' : undefined}
            className="ui-interactive ui-press-primary inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
          >
            {copy.submitButton}
          </button>
        </form>

        <div className="mt-4 flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:items-center sm:justify-between">
          <a
            href={loginHref}
            className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.signInButton}
          </a>
          <a
            href="/"
            className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] px-2 text-sm font-medium text-brand hover:text-brand-strong"
          >
            {copy.backHome}
          </a>
        </div>
      </section>
    </div>
  )
}
