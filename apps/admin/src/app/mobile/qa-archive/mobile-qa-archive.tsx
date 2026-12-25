'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import en from '@/app/site/releases/delivery-receipt-messages.en.json'
import zhCN from '@/app/site/releases/delivery-receipt-messages.zh-CN.json'
import { deriveDeliveryReceipt } from '@/app/site/releases/delivery-receipt-model'
import { QaReportDrawer, type QaReportDrawerTarget } from '@/app/site/releases/qa-report-drawer'
import type { SiteReleasesSnapshotView } from '@/app/site/releases/site-releases-console'
import { Button } from '@/components/ui/button'
import { SkeletonCard, SkeletonLine } from '@/components/ui/skeleton'

export interface MobileQaArchiveProps {
  readonly locale: string
  readonly initialSnapshot?: SiteReleasesSnapshotView | null
}

export function MobileQaArchive({ locale, initialSnapshot }: MobileQaArchiveProps) {
  const lang = locale === 'en' ? 'en' : 'zh-CN'
  const dict = lang === 'en' ? en : zhCN
  const m = dict.mobileArchive
  const r = dict.receipt

  const hasInitialSnapshot = initialSnapshot !== undefined
  const [snapshot, setSnapshot] = useState<SiteReleasesSnapshotView | null>(initialSnapshot ?? null)
  const [loading, setLoading] = useState<boolean>(!hasInitialSnapshot)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [forbidden, setForbidden] = useState(false)
  const [drawerTarget, setDrawerTarget] = useState<QaReportDrawerTarget | null>(null)
  const activeTriggerRef = useRef<HTMLElement | null>(null)

  const fetchReleases = useCallback(async () => {
    setLoading(true)
    setErrorMsg(null)
    try {
      const res = await fetch('/api/releases', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (res.status === 403) {
        setForbidden(true)
        return
      }
      if (!res.ok) {
        setErrorMsg(m.errorBody)
        return
      }
      const data = (await res.json()) as SiteReleasesSnapshotView
      setSnapshot(data)
    } catch {
      setErrorMsg(m.errorBody)
    } finally {
      setLoading(false)
    }
  }, [m.errorBody])

  useEffect(() => {
    if (!hasInitialSnapshot) {
      void fetchReleases()
    }
  }, [hasInitialSnapshot, fetchReleases])

  const receipt = deriveDeliveryReceipt(snapshot)
  const releases = snapshot?.releases ?? []

  const phaseBadgeText =
    receipt.phase === 'smoke_rolled_back'
      ? r.phases.smoke_rolled_back.badge.replace('{version}', String(receipt.revertedToVersion ?? '—'))
      : receipt.phase === 'smoke_verifying'
        ? r.phases.smoke_verifying.badge
        : receipt.phase === 'live_verified'
          ? r.phases.live_verified.badge
          : r.phases.idle.badge

  const phaseBadgeTone =
    receipt.phase === 'live_verified'
      ? 'bg-ok-soft text-ok'
      : receipt.phase === 'smoke_rolled_back'
        ? 'bg-warn-soft text-warn'
        : receipt.phase === 'smoke_verifying'
          ? 'bg-info-soft text-info'
          : 'bg-surface-muted text-ink-muted'

  return (
    <div data-mobile-qa-archive="" className="mx-auto w-full min-w-0 max-w-md space-y-4">
      <header className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="min-w-0 space-y-1">
          <h1 className="type-h2 text-ink">{m.heading}</h1>
          <p className="type-caption text-ink-muted">{m.subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            data-mobile-qa-action="refresh"
            disabled={loading}
            onClick={() => void fetchReleases()}
            className="min-h-11 flex-1"
          >
            {loading ? m.refreshing : m.refreshBtn}
          </Button>
          <Button asChild variant="outline" className="min-h-11 flex-1">
            <Link href="/site/releases">{m.desktopConsoleLink}</Link>
          </Button>
        </div>
      </header>

      {loading && snapshot === null ? (
        <section data-mobile-qa-state="loading" className="min-w-0 space-y-3">
          <progress aria-label={m.loadingLabel} className="sr-only" />
          <SkeletonLine className="h-6 w-40 max-w-full motion-reduce:animate-none" />
          <SkeletonCard lines={3} label={m.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={3} label={m.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
        </section>
      ) : null}

      {errorMsg ? (
        <div
          role="alert"
          data-mobile-qa-state="error"
          className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-4 text-sm text-danger"
        >
          <p className="font-semibold">{m.errorTitle}</p>
          <p className="type-caption [overflow-wrap:anywhere]">{errorMsg}</p>
          <Button
            type="button"
            variant="outline"
            data-mobile-qa-action="retry"
            disabled={loading}
            onClick={() => void fetchReleases()}
            className="min-h-11 w-full"
          >
            {m.retryBtn}
          </Button>
        </div>
      ) : null}

      {forbidden ? (
        <p data-mobile-qa-state="forbidden" role="status" className="rounded-[var(--radius-card)] border border-line bg-surface p-4 text-sm text-ink-muted">
          {m.forbiddenBody}
        </p>
      ) : null}

      {!forbidden && (!loading || snapshot !== null) ? (
        <>
          <section
            data-mobile-publish-check=""
            className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="type-caption text-ink-muted">{m.currentLiveLabel}</p>
                <p data-mobile-live-version="" className="mt-0.5 text-base font-semibold text-ink">
                  {receipt.liveVersion !== null ? `v${receipt.liveVersion} · LIVE` : m.noLiveYet}
                </p>
              </div>
              <span
                data-mobile-smoke-phase={receipt.phase}
                className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-1 type-caption font-medium ${phaseBadgeTone}`}
              >
                {phaseBadgeText}
              </span>
            </div>

            {receipt.phase === 'smoke_rolled_back' && receipt.revertedToVersion !== null ? (
              <div
                data-mobile-smoke-rollback=""
                className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3 text-xs text-warn"
              >
                <p className="font-semibold">{r.phases.smoke_rolled_back.title.replace('{version}', String(receipt.revertedToVersion))}</p>
                <p className="text-ink [overflow-wrap:anywhere]">
                  {r.phases.smoke_rolled_back.summary
                    .replace('{failedVersion}', String(receipt.failedCandidateVersion ?? '—'))
                    .replace('{version}', String(receipt.revertedToVersion))}
                </p>
              </div>
            ) : null}

            <dl className="min-w-0 space-y-2 border-t border-line pt-3 text-xs">
              <div className="min-w-0">
                <dt className="text-ink-muted">{r.tls.label}</dt>
                <dd data-mobile-tls-status={receipt.tls.state} className="mt-0.5 font-medium text-ink [overflow-wrap:anywhere]">
                  {r.tls.states[receipt.tls.state]}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-ink-muted">{r.locales.enabledLabel}</dt>
                <dd className="mt-0.5 font-medium text-ink [overflow-wrap:anywhere]">
                  {receipt.localeSummary.enabledLocales.length > 0 ? receipt.localeSummary.enabledLocales.join(', ') : r.locales.noLocales}
                </dd>
              </div>
            </dl>
          </section>

          <section data-mobile-qa-history="" aria-labelledby="mobile-qa-history-heading" className="min-w-0 space-y-3">
            <h2 id="mobile-qa-history-heading" className="type-h3 px-1 text-ink">
              {m.historyHeading}
            </h2>

            {releases.length === 0 ? (
              <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 text-center shadow-[var(--shadow-card)]">
                <p className="type-body-strong text-ink">{m.emptyTitle}</p>
                <p className="mt-1 type-caption text-ink-muted">{m.emptyBody}</p>
              </div>
            ) : (
              <div className="min-w-0 space-y-3">
                {releases.map((rel) => {
                  const statusTone =
                    rel.status === 'LIVE'
                      ? 'bg-ok-soft text-ok'
                      : rel.status === 'FAILED'
                        ? 'bg-danger-soft text-danger'
                        : rel.status === 'READY' || rel.status === 'BUILDING'
                          ? 'bg-info-soft text-info'
                          : 'bg-surface-muted text-ink-muted'

                  const qaText = rel.qaStatus
                    ? m.qaSummary
                        .replace('{status}', rel.qaStatus)
                        .replace('{blockers}', String(rel.blockingCount))
                        .replace('{warnings}', String(rel.warningCount))
                    : m.qaUnrecorded

                  return (
                    <article
                      key={rel.id}
                      data-mobile-release-card={rel.id}
                      className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="text-base font-semibold text-ink">v{rel.version}</span>
                          {rel.rollbackOfVersion !== null ? (
                            <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 type-caption text-ink-muted">
                              {m.rollbackFrom.replace('{version}', String(rel.rollbackOfVersion))}
                            </span>
                          ) : null}
                        </div>
                        <span className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${statusTone}`}>{rel.status}</span>
                      </div>

                      <div className="min-w-0 space-y-1 text-xs text-ink-muted">
                        <p className="[overflow-wrap:anywhere]">{qaText}</p>
                        <p className="tabular-nums">{(rel.publishedAt ?? rel.createdAt).slice(0, 19).replace('T', ' ')}</p>
                      </div>

                      <Button
                        type="button"
                        variant="outline"
                        data-mobile-qa-action="inspect-qa"
                        data-release-id={rel.id}
                        className="min-h-11 w-full"
                        onClick={(event) => {
                          activeTriggerRef.current = event.currentTarget
                          setDrawerTarget({ releaseId: rel.id, version: rel.version, releaseStatus: rel.status })
                        }}
                      >
                        {m.viewReportBtn}
                        <span className="sr-only"> v{rel.version}</span>
                      </Button>
                    </article>
                  )
                })}
              </div>
            )}
          </section>
        </>
      ) : null}

      <QaReportDrawer
        locale={lang}
        open={drawerTarget !== null}
        target={drawerTarget}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDrawerTarget(null)
        }}
        returnFocusRef={activeTriggerRef}
      />
    </div>
  )
}
