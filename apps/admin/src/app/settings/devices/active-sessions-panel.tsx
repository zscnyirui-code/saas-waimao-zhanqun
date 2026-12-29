'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useRef, useState } from 'react'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { ConfirmDialog, type ConfirmSummaryItem } from '@/components/ui/confirm-dialog'
import {
  canRevokeDeviceSession,
  type DeviceFormFactor,
  type DeviceSessionRecord,
  type DevicesPasskeysMessages,
  formatSessionTimestamp,
} from './devices-passkeys-model'

export interface ActiveSessionsPanelProps {
  readonly locale: EnabledAdminLocale
  readonly copy: DevicesPasskeysMessages
  readonly sessions: readonly DeviceSessionRecord[]
  readonly backendConnected: boolean
  readonly loading: boolean
  readonly loadError: boolean
  readonly receiptMessage: string | null
  readonly actionError: string | null
  readonly onRetry: () => void
  readonly onRevokeSingle: (session: DeviceSessionRecord) => Promise<void>
  readonly onRevokeAllOthers: () => Promise<void>
}

type PendingSessionConfirm = { readonly kind: 'single'; readonly session: DeviceSessionRecord } | { readonly kind: 'all'; readonly count: number } | null

export function ActiveSessionsPanel({
  locale,
  copy,
  sessions,
  backendConnected,
  loading,
  loadError,
  receiptMessage,
  actionError,
  onRetry,
  onRevokeSingle,
  onRevokeAllOthers,
}: ActiveSessionsPanelProps) {
  const t = copy.sessions
  const activeTriggerRef = useRef<HTMLElement | null>(null)
  const [pendingConfirm, setPendingConfirm] = useState<PendingSessionConfirm>(null)

  const otherSessions = sessions.filter((item) => canRevokeDeviceSession(item))

  const formFactorLabelOf = (kind: DeviceFormFactor): string => {
    if (kind === 'MOBILE') return t.formFactorMobile
    if (kind === 'TABLET') return t.formFactorTablet
    return t.formFactorDesktop
  }

  const resolveDisplayLabel = (session: DeviceSessionRecord): string => {
    if (session.deviceLabel.trim()) return session.deviceLabel
    return session.isCurrent ? t.defaultCurrentDeviceLabel : t.unknownDeviceLabel
  }

  const handleOpenSingleRevoke = (session: DeviceSessionRecord, trigger: HTMLButtonElement) => {
    if (!canRevokeDeviceSession(session)) return
    activeTriggerRef.current = trigger
    setPendingConfirm({ kind: 'single', session })
  }

  const handleOpenAllRevoke = (trigger: HTMLButtonElement) => {
    if (otherSessions.length === 0) return
    activeTriggerRef.current = trigger
    setPendingConfirm({ kind: 'all', count: otherSessions.length })
  }

  const confirmSummaryItems: readonly ConfirmSummaryItem[] =
    pendingConfirm?.kind === 'single'
      ? [
          { label: t.confirmSingleSummaryDevice, value: `${resolveDisplayLabel(pendingConfirm.session)} (${pendingConfirm.session.code})` },
          { label: t.confirmSingleSummaryClient, value: `${pendingConfirm.session.browser || t.unknownBrowser} · ${pendingConfirm.session.os || t.unknownOs}` },
          { label: t.confirmSingleSummaryRegion, value: pendingConfirm.session.region || t.regionUnknown },
          {
            label: t.confirmSingleSummaryLastActive,
            value: formatSessionTimestamp(pendingConfirm.session.lastActiveAt, locale, t.lastActiveJustNow),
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
      data-slot="active-sessions-panel"
      aria-labelledby="active-sessions-heading"
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 grow basis-64 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="active-sessions-heading" className="type-h2 text-ink">
              {t.heading}
            </h2>
            <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
              {t.activeCountBadge}: {sessions.length}
            </span>
          </div>
          <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">{t.description}</p>
        </div>

        <Button
          type="button"
          variant="outline"
          data-action="revoke-all-others"
          disabled={otherSessions.length === 0 || loading}
          onClick={(event) => handleOpenAllRevoke(event.currentTarget)}
          className="min-h-11"
        >
          {t.revokeAllOthersButton}
        </Button>
      </div>

      {!backendConnected && !loadError ? (
        <div
          role="status"
          data-slot="sessions-backend-pending"
          className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/60 px-4 py-3 text-sm text-ink"
        >
          <p className="font-medium text-warn">{t.backendPendingTitle}</p>
          <p className="mt-1 text-xs leading-5 text-ink-muted">{t.backendPendingBody}</p>
        </div>
      ) : null}

      {loadError ? (
        <div
          role="alert"
          data-slot="sessions-load-error"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="font-medium">{t.loadErrorTitle}</p>
            <p className="text-xs text-ink-muted">{t.loadErrorBody}</p>
          </div>
          <Button type="button" variant="outline" data-action="retry-sessions" onClick={onRetry} className="min-h-11">
            {t.retryButton}
          </Button>
        </div>
      ) : null}

      {actionError ? (
        <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger">
          {actionError}
        </div>
      ) : null}

      {receiptMessage ? (
        <div
          role="status"
          data-slot="sessions-receipt"
          className="rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-4 py-3 text-sm font-medium text-ok"
        >
          {receiptMessage}
        </div>
      ) : null}

      <ul data-slot="device-sessions-list" className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
        {sessions.map((session) => {
          const displayLabel = resolveDisplayLabel(session)
          const formattedTime = formatSessionTimestamp(session.lastActiveAt, locale, t.lastActiveJustNow)
          const browserText = session.browser || t.unknownBrowser
          const osText = session.os || t.unknownOs
          const regionText = session.region || (session.isCurrent ? t.regionCurrentBrowser : t.regionUnknown)

          return (
            <li
              key={session.code}
              data-slot="device-session-item"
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
                  <div className="flex items-center gap-1" data-slot="session-browser-os">
                    <dt className="sr-only">{t.browserOsLabel}</dt>
                    <dd className="text-ink">
                      {browserText} · {osText}
                    </dd>
                  </div>
                  <div className="flex items-center gap-1" data-slot="session-region">
                    <dt>{t.regionLabel}:</dt>
                    <dd>{regionText}</dd>
                  </div>
                  <div className="flex items-center gap-1" data-slot="session-last-active">
                    <dt>{t.lastActiveLabel}:</dt>
                    <dd>
                      <ReaderTime value={formattedTime} />
                    </dd>
                  </div>
                </dl>

                {session.isCurrent ? <p className="text-xs text-ink-muted">{t.cannotRevokeCurrentHint}</p> : null}
              </div>

              <div className="flex shrink-0 items-center">
                {session.isCurrent ? (
                  <Button type="button" variant="outline" data-action="current-session-protected" disabled className="min-h-11">
                    {t.cannotRevokeCurrentButton}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    data-action="revoke-session"
                    onClick={(event) => handleOpenSingleRevoke(session, event.currentTarget)}
                    className="min-h-11"
                  >
                    {t.revokeSingleButton}
                  </Button>
                )}
              </div>
            </li>
          )
        })}
      </ul>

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
