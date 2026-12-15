'use client'

import { type FormEvent, useRef, useState } from 'react'
import { type JoinInput, type JoinValidationResult, validateJoinInput } from './join-validation'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

const inputClass =
  'ui-interactive mt-2 block w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2.5 text-base text-ink placeholder:text-ink-subtle aria-invalid:border-danger'

/**
 * 官网 /join 凭邀请码开户与登录漏斗（Figma 2:5 · 237:73937）：
 * 按 mwg: forms / accessible-error-announcement 初始 aria-invalid="false"，交互提交后才展示字段校验错误，
 * 并在提交失败时自动将焦点移至首个错误字段；不发送真实验证邮件、不伪造已注册账号。
 */
export function JoinFunnel({ locale, adminUrl }: { locale: string; adminUrl: string }) {
  const copy = (locale === 'en' ? en : zhCN).join
  const loginHref = `${adminUrl.replace(/\/$/, '')}/login`

  const companyRef = useRef<HTMLInputElement>(null)
  const emailRef = useRef<HTMLInputElement>(null)
  const inviteRef = useRef<HTMLInputElement>(null)

  const [input, setInput] = useState<JoinInput>({ company: '', email: '', inviteCode: '' })
  const [result, setResult] = useState<JoinValidationResult | null>(null)

  const editField = (field: keyof JoinInput, value: string) => {
    setInput((current) => ({ ...current, [field]: value }))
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
      if (next.errors.company) companyRef.current?.focus()
      else if (next.errors.email) emailRef.current?.focus()
      else if (next.errors.inviteCode) inviteRef.current?.focus()
    }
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
            <p role="status" className="rounded-[var(--radius-control)] bg-ok-soft px-4 py-3 text-sm text-ok">
              {copy.precheckReady}
            </p>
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
            className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.signInButton}
          </a>
          <a href="/" className="ui-interactive text-sm font-medium text-brand hover:text-brand-strong">
            {copy.backHome}
          </a>
        </div>
      </section>
    </div>
  )
}
