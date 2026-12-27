'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { SkeletonCard, SkeletonLine } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  buildSignConsentRequestBody,
  buildWithdrawConsentRequestBody,
  type ConsentWorkspaceAccountSummary,
  formatTimestampInTenantTimeZone,
  MODEL_CONSENT_API_ENDPOINTS,
  type ModelConsentLifecycleState,
  type NormalizedModelConsentSnapshot,
  redactRawUuids,
  resolveModelConsentFromHttp,
} from './model-consent-model'
import { ModelConsentWithdrawDialog } from './model-consent-withdraw-dialog'

export interface ModelConsentWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly accountSummary: ConsentWorkspaceAccountSummary
  readonly initialSnapshot?: NormalizedModelConsentSnapshot | null
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
}

type ViewPhase =
  | { readonly kind: 'loading' }
  | { readonly kind: 'unconnected' }
  | { readonly kind: 'error' }
  | { readonly kind: 'ready'; readonly snapshot: NormalizedModelConsentSnapshot }

function statusBadgeTone(state: ModelConsentLifecycleState): string {
  switch (state) {
    case 'signed':
      return 'border-ok/30 bg-ok-soft text-ok'
    case 'upgrade_required':
      return 'border-warn/30 bg-warn-soft text-warn'
    case 'revoked':
      return 'border-danger/30 bg-danger-soft text-danger'
    default:
      return 'border-line bg-surface-muted text-ink-muted'
  }
}

function resolveTaskDomesticStatusAttr(
  state: ModelConsentLifecycleState,
  documentDraftPending: boolean,
  domesticOptionAvailable: boolean,
): 'active' | 'unsigned-disabled' | 'draft-pending-disabled' | 'restricted-pending-resign' | 'disabled' {
  if (domesticOptionAvailable) return 'active'
  if (state === 'revoked') return 'disabled'
  if (state === 'upgrade_required') return 'restricted-pending-resign'
  if (documentDraftPending) return 'draft-pending-disabled'
  return 'unsigned-disabled'
}

function resolveTaskStatusCopyKey(
  state: ModelConsentLifecycleState,
  documentDraftPending: boolean,
  domesticOptionAvailable: boolean,
): 'active' | 'unsigned_disabled' | 'draft_pending_disabled' | 'restricted_pending_resign' | 'revoked_disabled' {
  if (domesticOptionAvailable) return 'active'
  if (state === 'revoked') return 'revoked_disabled'
  if (state === 'upgrade_required') return 'restricted_pending_resign'
  if (documentDraftPending) return 'draft_pending_disabled'
  return 'unsigned_disabled'
}

export function ModelConsentWorkbench({ locale, accountSummary, initialSnapshot = null, autoFetch = true, viewportMode = 'auto' }: ModelConsentWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const uid = useId()
  const ackCheckboxId = `consent-ack-${uid}`
  const ackErrorId = `consent-ack-err-${uid}`

  const safeWorkspaceRef = redactRawUuids(accountSummary.workspaceShortRef, 'ORG')
  const latestScopeRef = useRef(accountSummary.scopeKey)
  latestScopeRef.current = accountSummary.scopeKey

  const [viewPhase, setViewPhase] = useState<ViewPhase>(() => {
    if (initialSnapshot) return { kind: 'ready', snapshot: initialSnapshot }
    if (autoFetch) return { kind: 'loading' }
    return { kind: 'unconnected' }
  })

  const [acknowledged, setAcknowledged] = useState(false)
  const [ackError, setAckError] = useState<string | null>(null)
  const [signBusy, setSignBusy] = useState(false)
  const [signServerError, setSignServerError] = useState<string | null>(null)

  const [withdrawDialogOpen, setWithdrawDialogOpen] = useState(false)
  const [withdrawBusy, setWithdrawBusy] = useState(false)
  const [withdrawServerError, setWithdrawServerError] = useState<string | null>(null)

  const [liveAnnouncement, setLiveAnnouncement] = useState('')
  const ackCheckboxRef = useRef<HTMLInputElement>(null)

  const announce = useCallback((message: string) => {
    setLiveAnnouncement(redactRawUuids(message, 'REF'))
  }, [])

  const loadConsentStatus = useCallback(async (requestedScope: string, signal?: AbortSignal) => {
    setViewPhase({ kind: 'loading' })
    setSignServerError(null)
    setAckError(null)
    try {
      const res = await fetch(MODEL_CONSENT_API_ENDPOINTS.consent, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal,
      })
      if (signal?.aborted || latestScopeRef.current !== requestedScope) return
      const payload: unknown = await res.json().catch(() => null)
      if (signal?.aborted || latestScopeRef.current !== requestedScope) return
      const resolved = resolveModelConsentFromHttp(res.status, payload)
      if (resolved.kind === 'unconnected') {
        setViewPhase({ kind: 'unconnected' })
      } else if (resolved.kind === 'error') {
        setViewPhase({ kind: 'error' })
      } else {
        setViewPhase({ kind: 'ready', snapshot: resolved.snapshot })
      }
    } catch (err) {
      if (signal?.aborted || latestScopeRef.current !== requestedScope || (err instanceof Error && err.name === 'AbortError')) return
      setViewPhase({ kind: 'error' })
    }
  }, [])

  useEffect(() => {
    if (!autoFetch) return
    const controller = new AbortController()
    void loadConsentStatus(accountSummary.scopeKey, controller.signal)
    return () => {
      controller.abort()
    }
  }, [autoFetch, accountSummary.scopeKey, loadConsentStatus])

  useEffect(() => {
    if (!autoFetch && initialSnapshot) {
      setViewPhase({ kind: 'ready', snapshot: initialSnapshot })
    }
  }, [autoFetch, initialSnapshot])

  const handleRetryLoad = () => {
    void loadConsentStatus(accountSummary.scopeKey)
  }

  const handleSignSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (viewPhase.kind !== 'ready') return
    const { snapshot } = viewPhase

    // 严格角色守卫与法务草案未定稿硬拦截（0 请求发出）
    if (!snapshot.access.isOwner || snapshot.documentDraftPending || snapshot.state === 'signed' || signBusy) {
      return
    }

    if (!acknowledged) {
      setAckError(copy.signForm.ackRequiredError)
      announce(copy.signForm.ackRequiredError)
      ackCheckboxRef.current?.focus()
      return
    }

    setAckError(null)
    setSignServerError(null)
    setSignBusy(true)
    try {
      const res = await fetch(MODEL_CONSENT_API_ENDPOINTS.consent, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(buildSignConsentRequestBody(snapshot)),
      })
      const payload: unknown = await res.json().catch(() => null)
      if (res.status === 404 || res.status === 501) {
        setViewPhase({ kind: 'unconnected' })
        return
      }
      if (res.status === 403) {
        const resolved403 = resolveModelConsentFromHttp(403, payload)
        if (resolved403.kind === 'ready') {
          setViewPhase({ kind: 'ready', snapshot: resolved403.snapshot })
        }
        return
      }
      if (!res.ok) {
        setSignServerError(copy.signForm.signErrorRetry)
        announce(copy.signForm.signErrorRetry)
        return
      }
      const resolved = resolveModelConsentFromHttp(res.status, payload)
      if (resolved.kind === 'ready') {
        setAcknowledged(false)
        setViewPhase({ kind: 'ready', snapshot: resolved.snapshot })
        announce(copy.signForm.signSuccessAnnouncement)
      } else {
        setSignServerError(copy.signForm.signErrorRetry)
      }
    } catch {
      setSignServerError(copy.signForm.signErrorRetry)
      announce(copy.signForm.signErrorRetry)
    } finally {
      setSignBusy(false)
    }
  }

  const handleConfirmWithdraw = async () => {
    if (viewPhase.kind !== 'ready') return
    const { snapshot } = viewPhase
    if (!snapshot.access.isOwner || withdrawBusy) return

    setWithdrawBusy(true)
    setWithdrawServerError(null)
    try {
      const res = await fetch(MODEL_CONSENT_API_ENDPOINTS.withdraw, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(buildWithdrawConsentRequestBody(snapshot)),
      })
      const payload: unknown = await res.json().catch(() => null)
      if (res.status === 404 || res.status === 501) {
        setWithdrawDialogOpen(false)
        setViewPhase({ kind: 'unconnected' })
        return
      }
      if (!res.ok) {
        setWithdrawServerError(copy.withdrawDialog.withdrawErrorRetry)
        announce(copy.withdrawDialog.withdrawErrorRetry)
        return
      }
      const resolved = resolveModelConsentFromHttp(res.status, payload)
      if (resolved.kind === 'ready') {
        setWithdrawDialogOpen(false)
        setAcknowledged(false)
        setViewPhase({ kind: 'ready', snapshot: resolved.snapshot })
        announce(copy.withdrawDialog.withdrawSuccessAnnouncement)
      } else {
        setWithdrawServerError(copy.withdrawDialog.withdrawErrorRetry)
      }
    } catch {
      setWithdrawServerError(copy.withdrawDialog.withdrawErrorRetry)
      announce(copy.withdrawDialog.withdrawErrorRetry)
    } finally {
      setWithdrawBusy(false)
    }
  }

  const isForcedMobile = viewportMode === 'mobile'
  const twoColGridClass = isForcedMobile ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2'

  if (viewPhase.kind === 'loading') {
    return (
      <section data-consent-view="loading" aria-busy="true" aria-label={copy.states.loadingTitle} className="min-w-0 space-y-5">
        <progress aria-label={copy.states.loadingTitle} className="sr-only" />
        <p role="status" className="sr-only">
          {copy.states.loadingTitle}
        </p>
        <div className={cn('grid gap-4', twoColGridClass)}>
          <SkeletonCard lines={3} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={3} label={copy.states.loadingDescription} className="min-w-0 motion-reduce:animate-none" />
        </div>
        <div className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5">
          <SkeletonLine className="h-6 w-56 max-w-full motion-reduce:animate-none" />
          <SkeletonLine className="h-4 w-96 max-w-full motion-reduce:animate-none" />
          <SkeletonLine className="h-20 w-full motion-reduce:animate-none" />
        </div>
      </section>
    )
  }

  if (viewPhase.kind === 'unconnected') {
    return (
      <section
        data-consent-view="unconnected"
        role="note"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="flex items-start gap-3">
          <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-surface-muted text-ink-muted">
            <Icon name="clock" size={20} />
          </span>
          <div className="min-w-0 flex-1 space-y-1.5 [overflow-wrap:anywhere]">
            <span className="inline-flex items-center rounded-full border border-line bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
              {copy.states.unconnectedBadge}
            </span>
            <h2 className="type-h2 text-ink">{copy.states.unconnectedTitle}</h2>
            <p className="type-body text-ink-muted">{copy.states.unconnectedDescription}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
          <Button type="button" variant="outline" data-consent-action="retry-load" onClick={handleRetryLoad} className="ui-press-outline min-h-11">
            {copy.states.recheckStatus}
          </Button>
          <Button asChild variant="default" className="ui-press-primary min-h-11">
            <Link href={MODEL_CONSENT_API_ENDPOINTS.modelRoutingOverviewHref} className="min-h-11">
              {copy.states.openModelRouting}
            </Link>
          </Button>
        </div>
      </section>
    )
  }

  if (viewPhase.kind === 'error') {
    return (
      <section data-consent-view="error" className="min-w-0">
        <div role="alert" className="space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]">
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
              <Icon name="alertTriangle" size={20} />
            </span>
            <div className="min-w-0 flex-1 space-y-1.5 [overflow-wrap:anywhere]">
              <p className="type-caption font-medium text-danger">{copy.states.errorBadge}</p>
              <h2 className="type-h2 text-ink">{copy.states.errorTitle}</h2>
              <p className="type-body text-ink-muted">{copy.states.errorDescription}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
            <Button type="button" variant="default" data-consent-action="retry-load" onClick={handleRetryLoad} className="ui-press-primary min-h-11">
              {copy.states.retryLoad}
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href={MODEL_CONSENT_API_ENDPOINTS.modelRoutingOverviewHref} className="min-h-11">
                {copy.states.openModelRouting}
              </Link>
            </Button>
          </div>
        </div>
      </section>
    )
  }

  const { snapshot } = viewPhase
  const signedAtFormatted = formatTimestampInTenantTimeZone(snapshot.signedAtIso, snapshot.tenantTimeZone, locale)
  const revokedAtFormatted = formatTimestampInTenantTimeZone(snapshot.revokedAtIso, snapshot.tenantTimeZone, locale)
  const clausesToRender = snapshot.documentClauses.length > 0 ? snapshot.documentClauses : copy.documentCard.defaultClauses
  const upgradeChangesToRender = snapshot.versionChangeSummary.length > 0 ? snapshot.versionChangeSummary : copy.upgradeGate.defaultChanges

  const memberTitle =
    snapshot.state === 'signed'
      ? copy.memberReadonly.signedTitle
      : snapshot.state === 'upgrade_required'
        ? copy.memberReadonly.upgradeTitle
        : snapshot.state === 'revoked'
          ? copy.memberReadonly.revokedTitle
          : copy.memberReadonly.unsignedTitle

  const memberDescription =
    snapshot.state === 'signed'
      ? copy.memberReadonly.signedDescription
      : snapshot.state === 'upgrade_required'
        ? copy.memberReadonly.upgradeDescription
        : snapshot.state === 'revoked'
          ? copy.memberReadonly.revokedDescription
          : copy.memberReadonly.unsignedDescription

  return (
    <div
      data-consent-view="ready"
      data-consent-state={snapshot.state}
      data-actor-role={snapshot.access.actorRole}
      data-readonly-member={snapshot.access.isReadOnlyMember ? 'true' : 'false'}
      data-viewport-mode={viewportMode}
      className="min-w-0 space-y-6"
    >
      <p role="status" aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </p>

      {/* 版本升级重签硬门禁横幅（如 1.2 -> 1.3） */}
      {snapshot.state === 'upgrade_required' ? (
        <section
          data-testid="consent-upgrade-banner"
          data-domestic-capability-status="restricted-pending-resign"
          aria-labelledby={`upgrade-gate-heading-${uid}`}
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-warn/40 bg-warn-soft p-5 shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1.5 [overflow-wrap:anywhere]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center rounded-full border border-warn/40 bg-surface px-2.5 py-0.5 text-xs font-semibold text-warn">
                  {copy.upgradeGate.badge}
                </span>
                <span className="inline-flex items-center rounded-full border border-warn/40 bg-surface px-2.5 py-0.5 text-xs font-medium text-ink">
                  {copy.upgradeGate.restrictedBadge}
                </span>
              </div>
              <h2 id={`upgrade-gate-heading-${uid}`} className="type-h2 text-ink">
                {copy.upgradeGate.titlePrefix}
                <span className="font-mono font-semibold">{snapshot.signedVersion ?? '1.0'}</span>
                {copy.upgradeGate.titleMiddle}
                <span className="font-mono font-semibold">{snapshot.requiredVersion}</span>
                {copy.upgradeGate.titleSuffix}
              </h2>
              <p className="type-body text-ink">{copy.upgradeGate.description}</p>
            </div>
          </div>

          <div className="min-w-0 rounded-[var(--radius-control)] border border-warn/30 bg-surface p-4 [overflow-wrap:anywhere]">
            <p className="type-body-strong text-ink">{copy.upgradeGate.changesHeading}</p>
            <ul data-testid="consent-upgrade-changes" className="mt-2 list-disc space-y-1.5 pl-5 type-body text-ink-muted">
              {upgradeChangesToRender.map((change) => (
                <li key={change}>{change}</li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}

      {/* 法务草案未定稿诚实拦截提示 */}
      {snapshot.documentDraftPending ? (
        <div
          role="note"
          data-testid="consent-draft-pending-notice"
          className="flex items-start gap-3 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-5"
        >
          <span aria-hidden="true" className="mt-0.5 shrink-0 text-warn">
            <Icon name="clock" size={20} />
          </span>
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <span className="inline-flex items-center rounded-full border border-warn/30 bg-surface px-2.5 py-0.5 text-xs font-semibold text-warn">
              {copy.draftPending.badge}
            </span>
            <p className="type-body-strong text-ink">{copy.draftPending.title}</p>
            <p className="type-body text-ink-muted">{copy.draftPending.description}</p>
          </div>
        </div>
      ) : null}

      {/* 非 Owner 成员只读视角说明（严格 0 写操作入口） */}
      {snapshot.access.isReadOnlyMember ? (
        <div
          role="note"
          data-testid="consent-member-readonly-banner"
          className="flex items-start gap-3 rounded-[var(--radius-card)] border border-line bg-surface-muted p-5"
        >
          <span aria-hidden="true" className="mt-0.5 shrink-0 text-ink-muted">
            <Icon name="mail" size={20} />
          </span>
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <span className="inline-flex items-center rounded-full border border-line bg-surface px-2.5 py-0.5 text-xs font-medium text-ink-muted">
              {copy.memberReadonly.badge}
            </span>
            <p className="type-body-strong text-ink">{memberTitle}</p>
            <p className="type-body text-ink-muted">{memberDescription}</p>
          </div>
        </div>
      ) : null}

      {/* 授权状态与租户时区签署/撤回回执台账 */}
      <section
        data-testid="consent-status-card"
        aria-labelledby={`status-card-heading-${uid}`}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id={`status-card-heading-${uid}`} className="type-h2 text-ink">
                {copy.statusCard.sectionTitle}
              </h2>
              <span className={cn('inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium', statusBadgeTone(snapshot.state))}>
                {copy.statusCard.badges[snapshot.state]}
              </span>
            </div>
            <p className="type-body text-ink-muted">{copy.statusCard.sectionSubtitle}</p>
          </div>
        </div>

        <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-4 [overflow-wrap:anywhere]">
          <p className="type-body-strong text-ink">{copy.statusCard.summaries[snapshot.state]}</p>
        </div>

        <dl className={cn('grid gap-3', twoColGridClass)}>
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3.5 [overflow-wrap:anywhere]">
            <dt className="type-caption text-ink-subtle">{copy.statusCard.fields.requiredVersion}</dt>
            <dd className="mt-1 font-mono text-sm font-semibold text-ink">{snapshot.requiredVersion}</dd>
          </div>

          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3.5 [overflow-wrap:anywhere]">
            <dt className="type-caption text-ink-subtle">{copy.statusCard.fields.signedVersion}</dt>
            <dd className="mt-1 font-mono text-sm text-ink">{snapshot.signedVersion ?? copy.statusCard.fields.notSignedYet}</dd>
          </div>

          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3.5 [overflow-wrap:anywhere]">
            <dt className="type-caption text-ink-subtle">{copy.statusCard.fields.workspaceRef}</dt>
            <dd className="mt-1 font-mono text-sm text-ink">{safeWorkspaceRef}</dd>
          </div>

          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3.5 [overflow-wrap:anywhere]">
            <dt className="type-caption text-ink-subtle">{copy.statusCard.fields.tenantTimeZone}</dt>
            <dd className="mt-1 font-mono text-sm text-ink">{snapshot.tenantTimeZone}</dd>
          </div>

          {snapshot.signerDisplay ? (
            <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3.5 [overflow-wrap:anywhere]">
              <dt className="type-caption text-ink-subtle">{copy.statusCard.fields.signer}</dt>
              <dd data-testid="consent-signer-value" className="mt-1 type-body-strong text-ink">
                {snapshot.signerDisplay}
              </dd>
            </div>
          ) : null}

          {signedAtFormatted ? (
            <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3.5 [overflow-wrap:anywhere]">
              <dt className="type-caption text-ink-subtle">{copy.statusCard.fields.signedAt}</dt>
              <dd data-testid="consent-signed-at-value" className="mt-1 font-mono text-sm text-ink">
                {signedAtFormatted}
              </dd>
            </div>
          ) : null}

          {snapshot.revokedByDisplay ? (
            <div className="min-w-0 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 [overflow-wrap:anywhere]">
              <dt className="type-caption font-medium text-danger">{copy.statusCard.fields.revokedBy}</dt>
              <dd data-testid="consent-revoked-by-value" className="mt-1 type-body-strong text-ink">
                {snapshot.revokedByDisplay}
              </dd>
            </div>
          ) : null}

          {revokedAtFormatted ? (
            <div className="min-w-0 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 [overflow-wrap:anywhere]">
              <dt className="type-caption font-medium text-danger">{copy.statusCard.fields.revokedAt}</dt>
              <dd data-testid="consent-revoked-at-value" className="mt-1 font-mono text-sm text-ink">
                {revokedAtFormatted}
              </dd>
            </div>
          ) : null}

          {snapshot.consentShortRef ? (
            <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3.5 [overflow-wrap:anywhere]">
              <dt className="type-caption text-ink-subtle">{copy.statusCard.fields.consentRef}</dt>
              <dd className="mt-1 font-mono text-sm text-ink">{snapshot.consentShortRef}</dd>
            </div>
          ) : null}
        </dl>
      </section>

      {/* 同意书正文与两类数据处理范围（INTERNAL 企业内部资料 + PERSONAL 买家询盘辅助处理） */}
      <section
        data-testid="consent-document-card"
        aria-labelledby={`document-card-heading-${uid}`}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
          <h2 id={`document-card-heading-${uid}`} className="type-h2 text-ink">
            {copy.documentCard.sectionTitle}
          </h2>
          <p className="type-body text-ink-muted">{copy.documentCard.sectionSubtitle}</p>
        </div>

        <div className="min-w-0 space-y-2.5">
          <h3 className="type-body-strong text-ink">{copy.documentCard.scopesHeading}</h3>
          <div data-testid="consent-data-scopes" className={cn('grid gap-3', twoColGridClass)}>
            {snapshot.dataScopes.map((scopeKey) => {
              const scopeCopy = copy.documentCard.scopes[scopeKey]
              return (
                <div
                  key={scopeKey}
                  data-scope-key={scopeKey}
                  className="min-w-0 space-y-1.5 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4 [overflow-wrap:anywhere]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="type-body-strong text-ink">{scopeCopy.title}</span>
                    <span className="inline-flex items-center rounded-full border border-line bg-surface px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                      {scopeCopy.badge}
                    </span>
                  </div>
                  <p className="type-body text-ink-muted">{scopeCopy.description}</p>
                </div>
              )
            })}
          </div>
        </div>

        <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5 type-caption text-ink-muted [overflow-wrap:anywhere]">
          {copy.documentCard.boundaryNotice}
        </div>

        <div className="min-w-0 space-y-2">
          <h3 className="type-body-strong text-ink">{copy.documentCard.providersHeading}</h3>
          <ul className="flex flex-wrap gap-2">
            {snapshot.coveredProviders.map((provider) => {
              const knownLabel =
                provider === 'deepseek'
                  ? copy.documentCard.providerLabels.deepseek
                  : provider === 'dashscope'
                    ? copy.documentCard.providerLabels.dashscope
                    : provider
              return (
                <li
                  key={provider}
                  className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-muted px-3 py-1 text-xs font-medium text-ink"
                >
                  <span className="font-mono font-semibold">{provider}</span>
                  <span className="text-ink-muted">· {knownLabel}</span>
                </li>
              )
            })}
          </ul>
        </div>

        <div className="min-w-0 space-y-2 border-t border-line pt-4 [overflow-wrap:anywhere]">
          <h3 className="type-body-strong text-ink">{copy.documentCard.clausesHeading}</h3>
          <ol data-testid="consent-clauses-list" className="list-decimal space-y-2 pl-5 type-body text-ink-muted">
            {clausesToRender.map((clause) => (
              <li key={clause}>{clause}</li>
            ))}
          </ol>
        </div>
      </section>

      {/* Owner 专属签署 / 重签表单（仅在 isOwner && state !== 'signed' 时挂载，非 Owner 严格 0 写控件） */}
      {snapshot.access.isOwner && snapshot.state !== 'signed' ? (
        <section
          aria-labelledby={`sign-form-heading-${uid}`}
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
            <h2 id={`sign-form-heading-${uid}`} className="type-h2 text-ink">
              {snapshot.state === 'upgrade_required' ? copy.signForm.resignSectionTitle : copy.signForm.sectionTitle}
            </h2>
            <p className="type-body text-ink-muted">{copy.signForm.sectionSubtitle}</p>
          </div>

          <form
            data-testid="consent-sign-form"
            method="POST"
            action={MODEL_CONSENT_API_ENDPOINTS.consent}
            noValidate
            onSubmit={handleSignSubmit}
            className="min-w-0 space-y-4"
          >
            <label
              htmlFor={ackCheckboxId}
              className={cn(
                'flex min-h-11 cursor-pointer items-start gap-3 rounded-[var(--radius-control)] border p-3.5 transition-colors motion-reduce:transition-none',
                ackError ? 'border-danger bg-danger-soft' : 'border-line bg-surface-muted hover:bg-surface-hover',
                snapshot.documentDraftPending ? 'cursor-not-allowed opacity-65' : '',
              )}
            >
              <input
                ref={ackCheckboxRef}
                id={ackCheckboxId}
                type="checkbox"
                data-testid="consent-ack-checkbox"
                checked={acknowledged}
                disabled={snapshot.documentDraftPending || signBusy}
                aria-invalid={ackError ? 'true' : 'false'}
                aria-describedby={ackError ? ackErrorId : undefined}
                onChange={(event) => {
                  setAcknowledged(event.target.checked)
                  if (event.target.checked) {
                    setAckError(null)
                  }
                }}
                className="mt-1 size-5 shrink-0 accent-[var(--color-brand)]"
              />
              <span className="min-w-0 flex-1 type-body text-ink [overflow-wrap:anywhere]">{copy.signForm.checkboxLabel}</span>
            </label>

            {ackError ? (
              <p id={ackErrorId} role="alert" data-testid="consent-ack-error" className="type-body font-medium text-danger [overflow-wrap:anywhere]">
                {ackError}
              </p>
            ) : null}

            {signServerError ? (
              <div
                role="alert"
                data-testid="consent-action-error"
                className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 type-body text-danger [overflow-wrap:anywhere]"
              >
                {signServerError}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="submit"
                variant="default"
                data-consent-action="submit-sign"
                disabled={snapshot.documentDraftPending || signBusy}
                aria-disabled={snapshot.documentDraftPending || signBusy ? 'true' : 'false'}
                className="ui-press-primary min-h-11"
              >
                {snapshot.documentDraftPending
                  ? copy.signForm.submitBlockedDraft
                  : signBusy
                    ? copy.signForm.submitting
                    : snapshot.state === 'upgrade_required'
                      ? copy.signForm.submitResign
                      : copy.signForm.submitSign}
              </Button>
            </div>
          </form>
        </section>
      ) : null}

      {/* Owner 专属撤回卡片与原生 <dialog>（仅在 isOwner && state === 'signed' 时挂载） */}
      {snapshot.access.isOwner && snapshot.state === 'signed' ? (
        <section
          aria-labelledby={`withdraw-card-heading-${uid}`}
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
              <h2 id={`withdraw-card-heading-${uid}`} className="type-h2 text-ink">
                {copy.withdrawCard.sectionTitle}
              </h2>
              <p className="type-body text-ink-muted">{copy.withdrawCard.sectionSubtitle}</p>
            </div>
            <Button
              type="button"
              variant="outline"
              data-consent-action="open-withdraw"
              disabled={snapshot.documentDraftPending || withdrawBusy}
              onClick={() => {
                setWithdrawServerError(null)
                setWithdrawDialogOpen(true)
              }}
              className="ui-press-outline min-h-11"
            >
              {copy.withdrawCard.openDialogCta}
            </Button>
          </div>

          <ModelConsentWithdrawDialog
            open={withdrawDialogOpen}
            busy={withdrawBusy}
            errorMessage={withdrawServerError}
            affectedTasks={snapshot.affectedTasks}
            copy={copy}
            viewportMode={viewportMode}
            onClose={() => {
              if (!withdrawBusy) {
                setWithdrawDialogOpen(false)
                setWithdrawServerError(null)
              }
            }}
            onConfirmWithdraw={() => {
              void handleConfirmWithdraw()
            }}
          />
        </section>
      ) : null}

      {/* 受影响智能任务与境内模型可用性清单（撤回态重点高亮并提供 /settings/model 核对入口） */}
      <section
        data-testid={snapshot.state === 'revoked' ? 'revoked-affected-tasks-card' : 'consent-affected-tasks-card'}
        aria-labelledby={`affected-tasks-heading-${uid}`}
        className={cn(
          'min-w-0 space-y-4 rounded-[var(--radius-card)] border p-5 shadow-[var(--shadow-card)]',
          snapshot.state === 'revoked' ? 'border-danger/30 bg-surface' : 'border-line bg-surface',
        )}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <h2 id={`affected-tasks-heading-${uid}`} className="type-h2 text-ink">
              {snapshot.state === 'revoked' ? copy.affectedTasks.revokedTitle : copy.affectedTasks.sectionTitle}
            </h2>
            <p className="type-body text-ink-muted">
              {snapshot.state === 'revoked' ? copy.affectedTasks.revokedDescription : copy.affectedTasks.sectionSubtitle}
            </p>
          </div>

          <Button asChild variant="outline" className="ui-press-outline h-auto min-h-11 max-w-full shrink whitespace-normal">
            <Link href={MODEL_CONSENT_API_ENDPOINTS.modelRoutingOverviewHref} data-testid="verify-model-routing-link" className="min-h-11">
              {copy.affectedTasks.verifyRoutingCta}
            </Link>
          </Button>
        </div>

        <ul className={cn('grid gap-3', twoColGridClass)}>
          {snapshot.affectedTasks.map((task) => {
            const taskCopy = copy.affectedTasks.tasks[task.taskKey]
            const statusAttr = resolveTaskDomesticStatusAttr(snapshot.state, snapshot.documentDraftPending, task.domesticOptionAvailable)
            const statusCopyKey = resolveTaskStatusCopyKey(snapshot.state, snapshot.documentDraftPending, task.domesticOptionAvailable)
            return (
              <li
                key={task.taskKey}
                data-task-key={task.taskKey}
                data-domestic-available={task.domesticOptionAvailable ? 'true' : 'false'}
                data-task-domestic-status={statusAttr}
                className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4 [overflow-wrap:anywhere]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="type-body-strong text-ink">{taskCopy.name}</span>
                  <span
                    className={cn(
                      'inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium',
                      task.domesticOptionAvailable
                        ? 'border-ok/30 bg-ok-soft text-ok'
                        : snapshot.state === 'revoked'
                          ? 'border-danger/30 bg-danger-soft text-danger'
                          : snapshot.state === 'upgrade_required'
                            ? 'border-warn/30 bg-warn-soft text-warn'
                            : 'border-line bg-surface text-ink-muted',
                    )}
                  >
                    {copy.affectedTasks.statuses[statusCopyKey]}
                  </span>
                </div>
                <p className="type-caption text-ink-muted">{taskCopy.impact}</p>
                <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-ink-subtle">
                  <span>{copy.affectedTasks.scopeBadges[task.dataScope]}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {copy.affectedTasks.providerLabel}: <span className="font-mono text-ink">{task.domesticEndpointCode || copy.affectedTasks.noModel}</span>
                  </span>
                </div>
              </li>
            )
          })}
        </ul>
      </section>
    </div>
  )
}
