'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useRef, useState } from 'react'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { ConfirmDialog, type ConfirmSummaryItem } from '@/components/ui/confirm-dialog'
import {
  type AccountLoginEventRecord,
  type AccountSessionRecord,
  canRevokeAccountSession,
  type DeviceFormFactor,
  type DeviceSignOutReceipt,
  formatSecurityTimestamp,
  type RolesDevicesMessages,
} from './roles-devices-model'

export interface AccountSessionsEventsPanelProps {
  readonly locale: EnabledAdminLocale
  readonly copy: RolesDevicesMessages
  readonly backendConnected: boolean
  readonly sessions: readonly AccountSessionRecord[]
  readonly loginEvents: readonly AccountLoginEventRecord[]
  readonly loading: boolean
  readonly loadError: boolean
  readonly actionError: string | null
  readonly signOutReceipt: DeviceSignOutReceipt | null
  readonly onDismissReceipt: () => void
  readonly onRetry: () => void
  readonly onRevokeSingle: (session: AccountSessionRecord) => Promise<void>
  readonly onRevokeAllOthers: () => Promise<void>
}

type PendingSessionConfirm = { readonly kind: 'single'; readonly session: AccountSessionRecord } | { readonly kind: 'all'; readonly count: number } | null

export function AccountSessionsEventsPanel({
  locale,
  copy,
  backendConnected,
  sessions,
  loginEvents,
  loading,
  loadError,
  actionError,
  signOutReceipt,
  onDismissReceipt,
  onRetry,
  onRevokeSingle,
  onRevokeAllOthers,
}: AccountSessionsEventsPanelProps) {
  const t = copy.accountSessions
  const activeTriggerRef = useRef<HTMLElement | null>(null)
  const [pendingConfirm, setPendingConfirm] = useState<PendingSessionConfirm>(null)

  const revocableOtherSessions = sessions.filter((s) => canRevokeAccountSession(s))

  const formFactorLabelOf = (kind: DeviceFormFactor): string => {
    if (kind === 'MOBILE') return t.formFactorMobile
    if (kind === 'TABLET') return t.formFactorTablet
    return t.formFactorDesktop
  }

  const resolveDeviceLabel = (session: AccountSessionRecord): string => {
    if (session.deviceLabel.trim()) return session.deviceLabel
    return session.isCurrent ? t.defaultCurrentDeviceLabel : t.unknownDeviceLabel
  }

  const resolveEventTypeLabel = (eventType: string): string => {
    const map = copy.loginEvents.events as Record<string, string>
    return map[eventType] ?? copy.loginEvents.events.UNKNOWN
  }

  const resolveLoginMethodLabel = (method: string): string => {
    const map = copy.loginEvents.methods as Record<string, string>
    return map[method] ?? copy.loginEvents.methods.UNKNOWN
  }

  const confirmSummaryItems: readonly ConfirmSummaryItem[] =
    pendingConfirm?.kind === 'single'
      ? [
          { label: t.confirmSingleSummaryDevice, value: `${resolveDeviceLabel(pendingConfirm.session)} (${pendingConfirm.session.code})` },
          { label: t.confirmSingleSummaryClient, value: `${pendingConfirm.session.browser} · ${pendingConfirm.session.os}` },
          {
            label: t.confirmSingleSummaryRegion,
            value: `${pendingConfirm.session.region || t.regionCurrentBrowser} · ${pendingConfirm.session.maskedIp}`,
          },
        ]
      : pendingConfirm?.kind === 'all'
        ? [
            { label: t.confirmAllSummaryCount, value: String(pendingConfirm.count) },
            { label: t.confirmAllSummaryRetained, value: t.confirmAllRetainedValue },
          ]
        : []

  const confirmConsequences: readonly string[] =
    pendingConfirm?.kind === 'single'
      ? [t.confirmSingleConsequence1, t.confirmSingleConsequence2]
      : pendingConfirm?.kind === 'all'
        ? [t.confirmAllConsequence1, t.confirmAllConsequence2]
        : []

  return (
    <section
      data-slot="account-sessions-panel"
      className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="type-h2 text-ink">{t.heading}</h2>
            <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
              {t.activeCountBadge}: {sessions.length}
            </span>
          </div>
          <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">{t.description}</p>
        </div>

        <Button
          type="button"
          variant="outline"
          data-action="revoke-all-other-sessions"
          disabled={revocableOtherSessions.length === 0 || loading}
          onClick={(event) => {
            if (revocableOtherSessions.length === 0) return
            activeTriggerRef.current = event.currentTarget
            setPendingConfirm({ kind: 'all', count: revocableOtherSessions.length })
          }}
          className="min-h-11"
        >
          {t.revokeAllOthersButton}
        </Button>
      </div>

      {!backendConnected && !loadError ? (
        <div
          role="status"
          data-slot="account-sessions-backend-pending"
          className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/60 px-4 py-3 text-sm text-ink"
        >
          <p className="font-medium text-warn">{t.backendPendingTitle}</p>
          <p className="mt-1 text-xs leading-5 text-ink-muted">{t.backendPendingBody}</p>
        </div>
      ) : null}

      {loadError ? (
        <div
          role="alert"
          data-slot="account-sessions-load-error"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="font-medium">{t.loadErrorTitle}</p>
            <p className="text-xs text-ink-muted">{t.loadErrorBody}</p>
          </div>
          <Button type="button" variant="outline" data-action="retry-account-sessions" onClick={onRetry} className="min-h-11">
            {t.retryButton}
          </Button>
        </div>
      ) : null}

      {actionError ? (
        <div
          role="alert"
          data-slot="account-sessions-action-error"
          className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
        >
          {actionError}
        </div>
      ) : null}

      {signOutReceipt ? (
        <div
          role="status"
          data-slot="deviceout-receipt"
          className="flex flex-wrap items-start justify-between gap-3 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-4 py-3.5 text-sm text-ink"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <p className="font-semibold text-ok">{signOutReceipt.kind === 'all_others' ? t.signOutReceiptAllTitle : t.signOutReceiptSingleTitle}</p>
            <p className="text-sm leading-5 text-ink [overflow-wrap:anywhere]">
              {signOutReceipt.kind === 'all_others'
                ? t.signOutReceiptAllBody.replace('{count}', String(signOutReceipt.revokedCount))
                : t.signOutReceiptSingleBody.replace('{device}', signOutReceipt.deviceLabel).replace('{code}', signOutReceipt.sessionCode)}
            </p>
          </div>
          <Button type="button" variant="outline" data-action="dismiss-deviceout-receipt" onClick={onDismissReceipt} className="min-h-11">
            {t.dismissReceiptButton}
          </Button>
        </div>
      ) : null}

      <ul data-slot="account-sessions-list" className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
        {sessions.map((session) => {
          const displayLabel = resolveDeviceLabel(session)
          const formattedTime = formatSecurityTimestamp(session.lastActiveAt, locale, t.lastActiveJustNow)
          const regionText = session.region || t.regionCurrentBrowser
          const canRevoke = canRevokeAccountSession(session)

          return (
            <li
              key={session.code}
              data-slot="account-session-item"
              data-session-code={session.code}
              data-current-session={session.isCurrent ? 'true' : 'false'}
              className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-ink [overflow-wrap:anywhere]">{displayLabel}</span>
                  <span className="rounded bg-surface-muted px-2 py-0.5 font-mono text-xs text-ink-muted">{session.code}</span>
                  <span className="rounded-[var(--radius-pill)] border border-line bg-surface px-2 py-0.5 text-xs text-ink-muted">
                    {formFactorLabelOf(session.formFactor)}
                  </span>
                  {session.isCurrent ? (
                    <span
                      data-slot="current-session-badge"
                      className="inline-flex items-center rounded-[var(--radius-pill)] border border-ok/25 bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok"
                    >
                      {t.currentSessionBadge}
                    </span>
                  ) : null}
                </div>

                <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted">
                  <div className="flex items-center gap-1">
                    <dt className="sr-only">{t.browserOsLabel}</dt>
                    <dd className="text-ink">
                      {session.browser} · {session.os}
                    </dd>
                  </div>
                  <div className="flex items-center gap-1">
                    <dt>{t.regionLabel}:</dt>
                    <dd>{regionText}</dd>
                  </div>
                  {session.maskedIp !== '—' ? (
                    <div className="flex items-center gap-1">
                      <dt>{t.ipLabel}:</dt>
                      <dd className="font-mono">{session.maskedIp}</dd>
                    </div>
                  ) : null}
                  <div className="flex items-center gap-1">
                    <dt>{t.lastActiveLabel}:</dt>
                    <dd>
                      <ReaderTime value={formattedTime} />
                    </dd>
                  </div>
                </dl>

                {session.isCurrent ? <p className="text-xs text-ink-muted">{t.cannotRevokeCurrentHint}</p> : null}
              </div>

              <div className="flex shrink-0 items-center">
                {canRevoke ? (
                  <Button
                    type="button"
                    variant="outline"
                    data-action="revoke-account-session"
                    disabled={loading}
                    onClick={(event) => {
                      activeTriggerRef.current = event.currentTarget
                      setPendingConfirm({ kind: 'single', session })
                    }}
                    className="min-h-11"
                  >
                    {t.revokeSingleButton}
                    <span className="sr-only"> {displayLabel}</span>
                  </Button>
                ) : (
                  <Button type="button" variant="outline" data-action="current-session-protected" disabled className="min-h-11">
                    {t.cannotRevokeCurrentButton}
                  </Button>
                )}
              </div>
            </li>
          )
        })}
      </ul>

      <div data-slot="login-events-section" className="space-y-3 pt-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold text-ink">{t.eventsHeading}</h3>
            <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
              {t.eventsCapBadge}
            </span>
          </div>
          <p className="text-xs leading-5 text-ink-muted [overflow-wrap:anywhere]">{t.eventsDescription}</p>
        </div>

        {loginEvents.length === 0 ? (
          <div data-slot="login-events-empty" className="rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-6 text-center">
            <p className="text-sm font-medium text-ink">{t.eventsEmptyTitle}</p>
            <p className="mt-1 text-xs leading-5 text-ink-muted">{t.eventsEmptyBody}</p>
          </div>
        ) : (
          <div className="@container w-full min-w-0">
            <table className="block w-full border-collapse text-left md:table">
              <caption className="sr-only">{t.eventsTableCaption}</caption>
              <thead className="hidden border-b border-line bg-surface-muted md:table-header-group">
                <tr>
                  <th scope="col" className="px-4 py-3 text-xs font-medium text-ink-muted">
                    {t.colEventTime}
                  </th>
                  <th scope="col" className="px-4 py-3 text-xs font-medium text-ink-muted">
                    {t.colEventDevice}
                  </th>
                  <th scope="col" className="px-4 py-3 text-xs font-medium text-ink-muted">
                    {t.colEventIpRegion}
                  </th>
                  <th scope="col" className="px-4 py-3 text-xs font-medium text-ink-muted">
                    {t.colEventOutcome}
                  </th>
                </tr>
              </thead>
              <tbody className="block space-y-2.5 md:table-row-group md:space-y-0 md:divide-y md:divide-line">
                {loginEvents.map((evt) => {
                  const timeText = formatSecurityTimestamp(evt.occurredAt, locale, t.lastActiveJustNow)
                  const isFailure = evt.outcome === 'FAILURE'

                  return (
                    <tr
                      key={evt.code}
                      data-slot="login-event-row"
                      data-event-code={evt.code}
                      data-event-outcome={evt.outcome}
                      className="block rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 md:table-row md:rounded-none md:border-0 md:bg-transparent md:p-0"
                    >
                      <th scope="row" className="block pb-1.5 text-xs font-medium text-ink md:table-cell md:px-4 md:py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span>
                            <ReaderTime value={timeText} />
                          </span>
                          <span className="rounded bg-surface-muted px-1.5 py-0.5 font-mono text-xs font-normal text-ink-muted">{evt.code}</span>
                        </div>
                      </th>

                      <td className="flex flex-wrap items-baseline justify-between gap-2 py-1 text-xs text-ink md:table-cell md:px-4 md:py-3">
                        <span className="font-medium text-ink-muted md:hidden">{t.colEventDevice}</span>
                        <div className="min-w-0 space-x-1.5 [overflow-wrap:anywhere]">
                          <span className="font-medium text-ink">{evt.deviceSummary}</span>
                          <span className="text-ink-muted">· {resolveLoginMethodLabel(evt.method)}</span>
                        </div>
                      </td>

                      <td className="flex flex-wrap items-baseline justify-between gap-2 py-1 text-xs md:table-cell md:px-4 md:py-3">
                        <span className="font-medium text-ink-muted md:hidden">{t.colEventIpRegion}</span>
                        <span className="font-mono text-ink">
                          {evt.maskedIp}
                          {evt.region ? ` · ${evt.region}` : ''}
                        </span>
                      </td>

                      <td className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs md:table-cell md:px-4 md:py-3">
                        <span className="font-medium text-ink-muted md:hidden">{t.colEventOutcome}</span>
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`inline-flex items-center gap-1 rounded-[var(--radius-pill)] border px-2.5 py-0.5 font-medium ${
                              isFailure ? 'border-danger/25 bg-danger-soft text-danger' : 'border-ok/25 bg-ok-soft text-ok'
                            }`}
                          >
                            <span aria-hidden="true">{isFailure ? '✕' : '✓'}</span>
                            <span>{isFailure ? t.outcomeFailure : t.outcomeSuccess}</span>
                          </span>
                          <span className="text-ink-muted">{resolveEventTypeLabel(evt.eventType)}</span>
                          {evt.failureReason ? (
                            <span className="rounded bg-surface-muted px-1.5 py-0.5 font-mono text-xs text-ink-muted">
                              {t.failureReasonPrefix}
                              {evt.failureReason}
                            </span>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={pendingConfirm !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingConfirm(null)
        }}
        locale={locale}
        tone="danger"
        title={pendingConfirm?.kind === 'all' ? t.confirmAllTitle : t.confirmSingleTitle}
        description={pendingConfirm?.kind === 'all' ? t.confirmAllDescription : t.confirmSingleDescription}
        summaryItems={confirmSummaryItems}
        consequences={confirmConsequences}
        confirmLabel={pendingConfirm?.kind === 'all' ? t.confirmAllSubmit : t.confirmSingleSubmit}
        cancelLabel={pendingConfirm?.kind === 'all' ? t.confirmAllCancel : t.confirmSingleCancel}
        returnFocusRef={activeTriggerRef}
        onConfirm={async () => {
          if (!pendingConfirm) return
          if (pendingConfirm.kind === 'single') {
            await onRevokeSingle(pendingConfirm.session)
          } else {
            await onRevokeAllOthers()
          }
        }}
      />
    </section>
  )
}
