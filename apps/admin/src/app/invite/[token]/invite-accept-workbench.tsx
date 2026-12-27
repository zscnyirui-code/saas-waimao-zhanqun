'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import {
  buildInitialInviteSnapshot,
  buildInviteLoginRedirectHref,
  classifyInviteAcceptResult,
  formatInviteExpiry,
  type InviteAcceptSnapshot,
  isSafeInviteToken,
  normalizeInviteInspectionResponse,
} from './invite-accept-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export interface InviteAcceptWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly token: string
  readonly hasSession?: boolean
  readonly initialSnapshot?: InviteAcceptSnapshot
  readonly autoFetch?: boolean
}

export function InviteAcceptWorkbench({ locale, token, hasSession = true, initialSnapshot, autoFetch = true }: InviteAcceptWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const runtimeFetch = typeof fetch === 'function' ? fetch : undefined

  const [snapshot, setSnapshot] = useState<InviteAcceptSnapshot>(() => initialSnapshot ?? buildInitialInviteSnapshot(token, hasSession))
  const [accepting, setAccepting] = useState(false)
  const [acceptError, setAcceptError] = useState<string | null>(null)

  const inspectSeqRef = useRef(0)
  const acceptInFlightRef = useRef(false)
  const loginHref = buildInviteLoginRedirectHref(token)

  const inspectInvite = useCallback(async () => {
    if (!isSafeInviteToken(token)) {
      setSnapshot((prev) => ({ ...prev, viewState: 'invalid_token' }))
      return
    }
    if (!runtimeFetch) return

    inspectSeqRef.current += 1
    const seq = inspectSeqRef.current
    setAcceptError(null)
    setSnapshot((prev) => ({ ...prev, viewState: 'loading' }))

    try {
      const res = await runtimeFetch(`/api/invites/${encodeURIComponent(token.trim())}`, {
        method: 'GET',
        cache: 'no-store',
      })
      if (seq !== inspectSeqRef.current) return

      let payload: unknown = null
      try {
        payload = await res.json()
      } catch {
        payload = null
      }
      if (seq !== inspectSeqRef.current) return

      setSnapshot(normalizeInviteInspectionResponse(res.status, payload, { hasSession }))
    } catch {
      if (seq !== inspectSeqRef.current) return
      setSnapshot((prev) => ({ ...prev, viewState: 'load_error' }))
    }
  }, [hasSession, runtimeFetch, token])

  useEffect(() => {
    if (!autoFetch) return
    void inspectInvite()
  }, [autoFetch, inspectInvite])

  const handleAcceptInvite = async () => {
    if (acceptInFlightRef.current || accepting || !isSafeInviteToken(token)) return
    acceptInFlightRef.current = true
    setAccepting(true)
    setAcceptError(null)

    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : ''
      const res = await fetch(`/api/invites/${encodeURIComponent(token.trim())}/accept`, {
        method: 'POST',
        headers: origin ? { 'Content-Type': 'application/json', Origin: origin } : { 'Content-Type': 'application/json' },
        cache: 'no-store',
      })

      let payload: unknown = null
      try {
        payload = await res.json()
      } catch {
        payload = null
      }

      const outcome = classifyInviteAcceptResult(res.status, payload, snapshot)
      setSnapshot(outcome.nextSnapshot)
      if (outcome.transientError) {
        setAcceptError(copy.valid.acceptFailedError)
      }
    } catch {
      setAcceptError(copy.valid.acceptFailedError)
    } finally {
      acceptInFlightRef.current = false
      setAccepting(false)
    }
  }

  const roleText = snapshot.role ? copy.roles[snapshot.role] : copy.fields.fallbackRole
  const workspaceText = snapshot.workspaceName || copy.fields.fallbackWorkspace
  const expiryText = formatInviteExpiry(snapshot.expiresAt, locale, copy.fields.fallbackExpiry)

  const renderMetadataSummary = (includeCurrentEmail = false) => (
    <dl className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2 py-2 first:pt-0 last:pb-0">
        <dt className="text-xs text-ink-muted">{copy.fields.workspaceLabel}</dt>
        <dd className="font-medium text-ink [overflow-wrap:anywhere]">{workspaceText}</dd>
      </div>
      {snapshot.role ? (
        <div className="flex flex-wrap items-baseline justify-between gap-2 py-2 first:pt-0 last:pb-0">
          <dt className="text-xs text-ink-muted">{copy.fields.roleLabel}</dt>
          <dd className="font-medium text-ink">{roleText}</dd>
        </div>
      ) : null}
      {snapshot.invitedEmail ? (
        <div className="flex flex-wrap items-baseline justify-between gap-2 py-2 first:pt-0 last:pb-0">
          <dt className="text-xs text-ink-muted">{copy.fields.invitedEmailLabel}</dt>
          <dd className="font-mono text-xs font-medium text-ink [overflow-wrap:anywhere]">{snapshot.invitedEmail}</dd>
        </div>
      ) : null}
      {includeCurrentEmail && snapshot.currentEmail ? (
        <div className="flex flex-wrap items-baseline justify-between gap-2 py-2 first:pt-0 last:pb-0">
          <dt className="text-xs text-ink-muted">{copy.fields.currentEmailLabel}</dt>
          <dd className="font-mono text-xs font-medium text-danger [overflow-wrap:anywhere]">{snapshot.currentEmail}</dd>
        </div>
      ) : null}
      {snapshot.expiresAt ? (
        <div className="flex flex-wrap items-baseline justify-between gap-2 py-2 first:pt-0 last:pb-0">
          <dt className="text-xs text-ink-muted">{copy.fields.expiresAtLabel}</dt>
          <dd className="text-xs text-ink-muted">{expiryText}</dd>
        </div>
      ) : null}
    </dl>
  )

  return (
    <div data-workbench="invite-accept" className="mx-auto w-full min-w-0 max-w-xl space-y-6">
      <header className="space-y-1.5 text-center">
        <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface px-3 py-1 text-xs font-medium text-ink-muted">
          {copy.pageBadge}
        </span>
        <h1 className="type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
      </header>

      {snapshot.viewState === 'loading' ? (
        <section
          data-invite-state="loading"
          aria-busy="true"
          className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-6 text-center shadow-[var(--shadow-card)]"
        >
          <p className="type-h2 text-ink">{copy.loading.title}</p>
          <p className="text-sm leading-5 text-ink-muted">{copy.loading.body}</p>
        </section>
      ) : null}

      {snapshot.viewState === 'valid' ? (
        <section data-invite-state="valid" className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-brand/25 bg-brand-soft px-3 py-1 text-xs font-medium text-brand-strong">
              <Icon name="mail" size={14} />
              <span>{copy.valid.badge}</span>
            </span>
            <h2 className="type-h2 text-ink">{copy.valid.title}</h2>
            <p className="text-sm leading-5 text-ink-muted">{copy.valid.body}</p>
          </div>

          {renderMetadataSummary(false)}

          {acceptError ? (
            <div
              role="alert"
              data-slot="accept-error"
              className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
            >
              {acceptError}
            </div>
          ) : null}

          {!snapshot.authenticated ? (
            <div className="space-y-3 rounded-[var(--radius-control)] border border-info/25 bg-info-soft/70 p-4">
              <p className="text-xs leading-5 text-ink">{copy.valid.signInHint}</p>
              <Button asChild variant="default" className="ui-press-primary min-h-11 w-full">
                <Link href={loginHref} data-action="sign-in-to-accept">
                  {copy.valid.signInButton}
                </Link>
              </Button>
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              <Button
                type="button"
                variant="default"
                data-action="accept-invite"
                disabled={accepting}
                aria-busy={accepting ? 'true' : undefined}
                onClick={() => void handleAcceptInvite()}
                className="ui-press-primary min-h-11 w-full"
              >
                {accepting ? copy.valid.acceptingButton : copy.valid.acceptButton}
              </Button>
            </div>
          )}
        </section>
      ) : null}

      {snapshot.viewState === 'memberok' ? (
        <section
          role="status"
          data-invite-state="memberok"
          className="space-y-5 rounded-[var(--radius-card)] border border-ok/30 bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-ok/25 bg-ok-soft px-3 py-1 text-xs font-medium text-ok">
              <Icon name="check" size={14} />
              <span>{copy.accepted.badge}</span>
            </span>
            <h2 className="type-h2 text-ink">{copy.accepted.title}</h2>
            <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">
              {snapshot.workspaceName && snapshot.role
                ? copy.accepted.joinedBody.replace('{company}', () => workspaceText).replace('{role}', () => roleText)
                : copy.accepted.body}
            </p>
          </div>

          {renderMetadataSummary(false)}

          <div className="flex flex-col gap-2.5 sm:flex-row">
            <Button asChild variant="default" className="ui-press-primary min-h-11 flex-1">
              <Link href="/" data-action="enter-workspace">
                {copy.accepted.enterWorkspaceButton}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11 flex-1">
              <Link href="/settings/members">{copy.accepted.membersDirectoryButton}</Link>
            </Button>
          </div>
        </section>
      ) : null}

      {snapshot.viewState === 'expired' ? (
        <section
          data-invite-state="expired"
          className="space-y-5 rounded-[var(--radius-card)] border border-warn/30 bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-warn/25 bg-warn-soft px-3 py-1 text-xs font-medium text-warn">
              <Icon name="clock" size={14} />
              <span>{copy.expired.badge}</span>
            </span>
            <h2 className="type-h2 text-ink">{copy.expired.title}</h2>
            <p className="text-sm leading-5 text-ink-muted">{copy.expired.body}</p>
          </div>

          {snapshot.workspaceName || snapshot.invitedEmail ? renderMetadataSummary(false) : null}

          <div className="flex flex-col gap-2.5 sm:flex-row">
            <Button asChild variant="default" className="ui-press-primary min-h-11 flex-1">
              <Link href="/login">{copy.expired.backToLoginButton}</Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11 flex-1">
              <Link href="/">{copy.expired.backToHomeButton}</Link>
            </Button>
          </div>
        </section>
      ) : null}

      {snapshot.viewState === 'email_mismatch' ? (
        <section
          data-invite-state="email_mismatch"
          className="space-y-5 rounded-[var(--radius-card)] border border-warn/30 bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-warn/25 bg-warn-soft px-3 py-1 text-xs font-medium text-warn">
              <Icon name="alertTriangle" size={14} />
              <span>{copy.emailMismatch.badge}</span>
            </span>
            <h2 className="type-h2 text-ink">{copy.emailMismatch.title}</h2>
            <p className="text-sm leading-5 text-ink-muted">{copy.emailMismatch.body}</p>
          </div>

          {renderMetadataSummary(true)}

          <div className="flex flex-col gap-2.5 sm:flex-row">
            <Button asChild variant="default" className="ui-press-primary min-h-11 flex-1">
              <Link href={loginHref} data-action="switch-account">
                {copy.emailMismatch.switchAccountButton}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11 flex-1">
              <Link href="/">{copy.emailMismatch.backToHomeButton}</Link>
            </Button>
          </div>
        </section>
      ) : null}

      {snapshot.viewState === 'already_member' ? (
        <section
          data-invite-state="already_member"
          className="space-y-5 rounded-[var(--radius-card)] border border-ok/25 bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-ok/25 bg-ok-soft px-3 py-1 text-xs font-medium text-ok">
              <Icon name="check" size={14} />
              <span>{copy.alreadyMember.badge}</span>
            </span>
            <h2 className="type-h2 text-ink">{copy.alreadyMember.title}</h2>
            <p className="text-sm leading-5 text-ink-muted">{copy.alreadyMember.body}</p>
          </div>

          {snapshot.workspaceName || snapshot.invitedEmail ? renderMetadataSummary(false) : null}

          <Button asChild variant="default" className="ui-press-primary min-h-11 w-full">
            <Link href="/" data-action="enter-workspace">
              {copy.alreadyMember.enterWorkspaceButton}
            </Link>
          </Button>
        </section>
      ) : null}

      {snapshot.viewState === 'seat_full' ? (
        <section
          data-invite-state="seat_full"
          className="space-y-5 rounded-[var(--radius-card)] border border-warn/30 bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-warn/25 bg-warn-soft px-3 py-1 text-xs font-medium text-warn">
              <Icon name="alertTriangle" size={14} />
              <span>{copy.seatFull.badge}</span>
            </span>
            <h2 className="type-h2 text-ink">{copy.seatFull.title}</h2>
            <p className="text-sm leading-5 text-ink-muted">{copy.seatFull.body}</p>
          </div>

          {snapshot.workspaceName || snapshot.invitedEmail || snapshot.expiresAt ? renderMetadataSummary(false) : null}

          <div className="flex flex-col gap-2.5 sm:flex-row">
            <Button
              type="button"
              variant="default"
              data-action="retry-invite-check"
              onClick={() => void inspectInvite()}
              className="ui-press-primary min-h-11 flex-1"
            >
              {copy.seatFull.retryCheckButton}
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11 flex-1">
              <Link href="/">{copy.seatFull.backToHomeButton}</Link>
            </Button>
          </div>
        </section>
      ) : null}

      {snapshot.viewState === 'backend_pending' ? (
        <section
          role="status"
          data-invite-state="backend_pending"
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
            <Button type="button" variant="outline" data-action="retry-invite-check" onClick={() => void inspectInvite()} className="min-h-11 flex-1">
              {copy.backendPending.retryCheckButton}
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11 flex-1">
              <Link href="/login">{copy.backendPending.backToLoginButton}</Link>
            </Button>
          </div>
        </section>
      ) : null}

      {snapshot.viewState === 'invalid_token' ? (
        <section
          role="alert"
          data-invite-state="invalid_token"
          className="space-y-5 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-danger/25 bg-danger-soft px-3 py-1 text-xs font-medium text-danger">
              <Icon name="alertTriangle" size={14} />
              <span>{copy.invalidToken.badge}</span>
            </span>
            <h2 className="type-h2 text-ink">{copy.invalidToken.title}</h2>
            <p className="text-sm leading-5 text-ink-muted">{copy.invalidToken.body}</p>
          </div>

          <Button asChild variant="outline" className="ui-press-outline min-h-11 w-full">
            <Link href="/login">{copy.invalidToken.backToLoginButton}</Link>
          </Button>
        </section>
      ) : null}

      {snapshot.viewState === 'load_error' ? (
        <section
          role="alert"
          data-invite-state="load_error"
          className="space-y-5 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-danger/25 bg-danger-soft px-3 py-1 text-xs font-medium text-danger">
              <Icon name="alertTriangle" size={14} />
              <span>{copy.loadError.badge}</span>
            </span>
            <h2 className="type-h2 text-ink">{copy.loadError.title}</h2>
            <p className="text-sm leading-5 text-ink-muted">{copy.loadError.body}</p>
          </div>

          <div className="flex flex-col gap-2.5 sm:flex-row">
            <Button
              type="button"
              variant="default"
              data-action="retry-invite-check"
              onClick={() => void inspectInvite()}
              className="ui-press-primary min-h-11 flex-1"
            >
              {copy.loadError.retryCheckButton}
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11 flex-1">
              <Link href="/">{copy.loadError.backToHomeButton}</Link>
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  )
}
