'use client'

import { type FormEvent, useRef, useState } from 'react'
import { buildSignupHandoffUrl, resolveSafeAdminLoginUrl } from './join-handoff'
import { type JoinInput, type JoinValidationResult, validateJoinInput } from './join-validation'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

const inputClass =
  'ui-interactive mt-2 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2.5 text-base text-ink placeholder:text-ink-subtle aria-invalid:border-danger'

/**
 * 官网 /join 凭邀请码开户与登录漏斗（Figma 2:5 · 237:73937）：
 * - 按 mwg: forms / accessible-error-announcement 初始 aria-invalid="false"，显式提交后才标错并聚焦首错；
 * - 预检通过后展示诚实的双语“下一步交接卡片”，携带安全 /login 交接链接（含 invite 与白名单 utm/ref，不含邮箱明文）；
 * - 不发真实验证邮件、不创建假账号、不写入商户询盘、全部交互链接与按钮 >=44px（min-h-11）。
 */
export function JoinFunnel({
  locale,
  adminUrl,
  attributionParams,
}: {
  locale: string
  adminUrl: string
  attributionParams?: Readonly<Record<string, string>>
}) {
  const copy = (locale === 'en' ? en : zhCN).join
  const loginHref = resolveSafeAdminLoginUrl(adminUrl) ?? '/'

  const companyRef = useRef<HTMLInputElement>(null)
  const emailRef = useRef<HTMLInputElement>(null)
  const inviteRef = useRef<HTMLInputElement>(null)

  const [input, setInput] = useState<JoinInput>({ company: '', email: '', inviteCode: '' })
  const [result, setResult] = useState<JoinValidationResult | null>(null)
  const [handoffUrl, setHandoffUrl] = useState<string | null>(null)

  const editField = (field: keyof JoinInput, value: string) => {
    setInput((current) => ({ ...current, [field]: value }))
    setHandoffUrl(null)
    // 通过只适用于上次提交的整组值；未改字段的错误仍然有效。
    setResult((current) => {
      if (current?.ok) return null
      if (!current?.errors[field]) return current
      return { ok: false, errors: { ...current.errors, [field]: false } }
    })
  }

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const next = validateJoinInput(input)
    setResult(next)
    if (!next.ok) {
      setHandoffUrl(null)
      if (next.errors.company) companyRef.current?.focus()
      else if (next.errors.email) emailRef.current?.focus()
      else if (next.errors.inviteCode) inviteRef.current?.focus()
      return
    }

    const sourceParams = attributionParams ?? (typeof window !== 'undefined' ? window.location.search : undefined)
    setHandoffUrl(
      buildSignupHandoffUrl(adminUrl, {
        inviteCode: input.inviteCode,
        locale: locale === 'en' ? 'en' : 'zh-CN',
        searchParams: sourceParams,
      }),
    )
  }

  const companyInvalid = result?.errors.company ?? false
  const emailInvalid = result?.errors.email ?? false
  const inviteInvalid = result?.errors.inviteCode ?? false

  return (
    <div className="mx-auto max-w-2xl">
      <p className="text-xs font-medium text-brand-strong">{copy.eyebrow}</p>
      <h1 className="mt-1 text-[32px] font-bold leading-[40px] text-ink">{copy.title}</h1>
      <p className="mt-3 text-sm leading-6 text-ink-muted">{copy.subtitle}</p>

      <div className="mt-6 grid gap-3 sm:grid-cols-2">
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="text-xs text-ink-muted">{copy.prepLabel}</p>
          <p className="mt-1 text-sm font-medium text-ink">{copy.prepValue}</p>
        </div>
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="text-xs text-ink-muted">{copy.pricingLabel}</p>
          <p className="mt-1 text-sm font-medium text-ink">{copy.pricingValue}</p>
        </div>
      </div>

      <section className="mt-6 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
        <form onSubmit={handleSubmit} noValidate className="space-y-5">
          <div>
            <label htmlFor="join-company" className="block text-sm font-medium text-ink">
              {copy.companyLabel}
            </label>
            <p id="join-company-hint" className="mt-1 text-xs text-ink-muted">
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
              <p id="join-company-error" role="alert" className="mt-1.5 text-sm text-danger">
                {copy.companyError}
              </p>
            ) : null}
          </div>

          <div>
            <label htmlFor="join-email" className="block text-sm font-medium text-ink">
              {copy.emailLabel}
            </label>
            <p id="join-email-hint" className="mt-1 text-xs text-ink-muted">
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
              <p id="join-email-error" role="alert" className="mt-1.5 text-sm text-danger">
                {copy.emailError}
              </p>
            ) : null}
          </div>

          <div>
            <label htmlFor="join-invite" className="block text-sm font-medium text-ink">
              {copy.inviteLabel}
            </label>
            <p id="join-invite-hint" className="mt-1 text-xs text-ink-muted">
              {copy.inviteHint}
            </p>
            <input
              ref={inviteRef}
              id="join-invite"
              name="inviteCode"
              type="text"
              required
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
              <p id="join-invite-error" role="alert" className="mt-1.5 text-sm text-danger">
                {copy.inviteError}
              </p>
            ) : null}
          </div>

          {result?.ok ? (
            <div className="space-y-3">
              <p role="status" className="rounded-[var(--radius-control)] bg-ok-soft px-4 py-3 text-sm text-ok">
                {copy.precheckReady}
              </p>
              <div data-signup-handoff-card="true" className="space-y-3 rounded-[var(--radius-card)] border border-brand/25 bg-surface-muted p-4">
                <p className="text-sm font-semibold text-ink">{copy.handoffTitle}</p>
                <p className="text-xs leading-5 text-ink-muted">{handoffUrl ? copy.handoffBody : copy.handoffUnsafeNotice}</p>
                {handoffUrl ? (
                  <a
                    href={handoffUrl}
                    data-action="continue-to-console"
                    className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                  >
                    {copy.handoffContinue}
                  </a>
                ) : null}
              </div>
            </div>
          ) : null}

          <button
            type="submit"
            className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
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
