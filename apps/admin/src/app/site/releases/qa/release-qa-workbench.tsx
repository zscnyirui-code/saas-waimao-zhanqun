'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import publishEn from '@/app/editor/publish-messages/en.json'
import publishZhCN from '@/app/editor/publish-messages/zh-CN.json'
import { Button } from '@/components/ui/button'
import { rollbackWords } from '../rollback-words'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import { QaGapInspector, type QaReportFetchState } from './qa-gap-inspector'
import { ReleaseHistorySelector, type ReleasesLoadState } from './release-history-selector'
import {
  evaluateRollbackPreflight,
  parseReleaseQaReportPayload,
  parseReleasesSnapshotPayload,
  parseRollbackBlockedFindings,
  type QaDimensionFilter,
  type QaDimensionKey,
  type QaSeverityFilter,
  resolveCurrentLiveRelease,
  type SiteReleaseQaRow,
  type SiteReleasesQaSnapshot,
} from './release-qa-rollback-model'
import { RollbackConfirmDialog, type RollbackServerErrorState } from './rollback-confirm-dialog'

export interface ReleaseQaWorkbenchProps {
  readonly canPublish?: boolean
  readonly locale: 'zh-CN' | 'en'
  readonly initialSnapshot?: SiteReleasesQaSnapshot | null
  readonly checkedDimensions?: readonly QaDimensionKey[]
  /** where publishing puts this workspace's site */
  readonly siteHostname?: string | null
}

interface RollbackReceiptBanner {
  readonly fromVersion: number
  readonly toVersion: number
  readonly recordsSite: boolean
}

function findPreferredSlotIndex(snapshot: SiteReleasesQaSnapshot | null, preferredReleaseId?: string | null): number {
  const releases = snapshot?.releases ?? []
  if (releases.length === 0) return -1
  if (preferredReleaseId) {
    const matched = releases.findIndex((row) => row.id === preferredReleaseId)
    if (matched >= 0) return matched
  }
  const live = resolveCurrentLiveRelease(snapshot)
  if (live) {
    const liveIdx = releases.findIndex((row) => row.id === live.id)
    if (liveIdx >= 0) return liveIdx
  }
  return 0
}

export function ReleaseQaWorkbench({ locale, initialSnapshot = null, checkedDimensions, canPublish = true, siteHostname = null }: ReleaseQaWorkbenchProps) {
  const copy = locale === 'en' ? en : zhCN
  // memoised: a new object on every render restarts the report request forever
  const normalizedInitial = useMemo(() => (initialSnapshot ? parseReleasesSnapshotPayload(initialSnapshot) : null), [initialSnapshot])

  const [snapshot, setSnapshot] = useState<SiteReleasesQaSnapshot | null>(normalizedInitial)
  const [loadState, setLoadState] = useState<ReleasesLoadState>(normalizedInitial ? 'ready' : 'loading')
  const [refreshing, setRefreshing] = useState(false)
  const [selectedSlotIndex, setSelectedSlotIndex] = useState<number>(() => findPreferredSlotIndex(normalizedInitial))

  const [reportState, setReportState] = useState<QaReportFetchState>({ kind: 'idle' })
  const [severityFilter, setSeverityFilter] = useState<QaSeverityFilter>('ALL')
  const [dimensionFilter, setDimensionFilter] = useState<QaDimensionFilter>('ALL')

  const [rollbackDialogOpen, setRollbackDialogOpen] = useState(false)
  const [rollbackSubmitting, setRollbackSubmitting] = useState(false)
  const [rollbackError, setRollbackError] = useState<RollbackServerErrorState | null>(null)
  const [rollbackReceipt, setRollbackReceipt] = useState<RollbackReceiptBanner | null>(null)

  const [failedBrandSites, setFailedBrandSites] = useState<readonly string[]>([])

  const releasesReqSeq = useRef(0)
  const reportReqSeq = useRef(0)

  const fetchQaReportForRelease = useCallback(async (releaseId: string) => {
    const seq = reportReqSeq.current + 1
    reportReqSeq.current = seq
    setReportState({ kind: 'loading' })

    try {
      const res = await fetch(`/api/releases/${encodeURIComponent(releaseId)}/qa-report`, {
        method: 'GET',
        cache: 'no-store',
        mode: 'same-origin',
      })
      if (reportReqSeq.current !== seq) return

      if (!res.ok) {
        const errorKind = res.status === 403 ? 'forbidden' : res.status === 404 ? 'not_found' : 'generic'
        setReportState({ kind: 'error', errorKind })
        return
      }

      const raw = (await res.json()) as unknown
      if (reportReqSeq.current !== seq) return
      const parsed = parseReleaseQaReportPayload(raw)
      if (!parsed) {
        setReportState({ kind: 'error', errorKind: 'generic' })
        return
      }
      setReportState({ kind: 'loaded', report: parsed.report })
    } catch {
      if (reportReqSeq.current !== seq) return
      setReportState({ kind: 'error', errorKind: 'generic' })
    }
  }, [])

  const loadReleasesSnapshot = useCallback(
    async (options?: { readonly isRefresh?: boolean; readonly preferredReleaseId?: string | null }) => {
      const seq = releasesReqSeq.current + 1
      releasesReqSeq.current = seq
      if (options?.isRefresh) {
        setRefreshing(true)
      } else {
        setLoadState('loading')
      }

      try {
        const res = await fetch('/api/releases', {
          method: 'GET',
          cache: 'no-store',
          mode: 'same-origin',
        })
        if (releasesReqSeq.current !== seq) return

        if (!res.ok) {
          setLoadState(res.status === 403 ? 'error_forbidden' : 'error_unavailable')
          return
        }

        const raw = (await res.json()) as unknown
        if (releasesReqSeq.current !== seq) return
        const parsed = parseReleasesSnapshotPayload(raw)
        if (!parsed) {
          setLoadState('error_unavailable')
          return
        }

        setSnapshot(parsed)
        setLoadState('ready')

        const nextSlot = findPreferredSlotIndex(parsed, options?.preferredReleaseId)
        setSelectedSlotIndex(nextSlot)
        const target = nextSlot >= 0 ? (parsed.releases[nextSlot] ?? null) : null
        if (target) {
          void fetchQaReportForRelease(target.id)
        } else {
          setReportState({ kind: 'idle' })
        }
      } catch {
        if (releasesReqSeq.current !== seq) return
        setLoadState('error_unavailable')
      } finally {
        if (releasesReqSeq.current === seq) {
          setRefreshing(false)
        }
      }
    },
    [fetchQaReportForRelease],
  )

  useEffect(() => {
    if (normalizedInitial) {
      const initialSlot = findPreferredSlotIndex(normalizedInitial)
      const initialTarget = initialSlot >= 0 ? (normalizedInitial.releases[initialSlot] ?? null) : null
      if (initialTarget) {
        void fetchQaReportForRelease(initialTarget.id)
      }
      return
    }
    void loadReleasesSnapshot()
  }, [normalizedInitial, fetchQaReportForRelease, loadReleasesSnapshot])

  const releases = snapshot?.releases ?? []
  const selectedRelease: SiteReleaseQaRow | null = selectedSlotIndex >= 0 && selectedSlotIndex < releases.length ? (releases[selectedSlotIndex] ?? null) : null

  const currentLive = resolveCurrentLiveRelease(snapshot)
  const preflight = evaluateRollbackPreflight(snapshot, selectedRelease)

  const handleSelectSlot = (slotIndex: number) => {
    const nextRelease = releases[slotIndex] ?? null
    setSelectedSlotIndex(slotIndex)
    setSeverityFilter('ALL')
    setDimensionFilter('ALL')
    setRollbackError(null)
    if (nextRelease) {
      void fetchQaReportForRelease(nextRelease.id)
    }
  }

  const handleExecuteRollback = async (reason: string) => {
    if (!selectedRelease || rollbackSubmitting) return
    const sourceVersion = selectedRelease.version
    const targetId = selectedRelease.id

    setRollbackSubmitting(true)
    setRollbackError(null)
    setFailedBrandSites([])

    try {
      const res = await fetch(`/api/releases/${encodeURIComponent(targetId)}/rollback`, {
        method: 'POST',
        cache: 'no-store',
        mode: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ reason }),
      })

      let body: unknown = null
      try {
        body = await res.json()
      } catch {
        body = null
      }

      if (res.status === 422) {
        const findings = parseRollbackBlockedFindings(body)
        setRollbackError({ code: '422', findings })
        return
      }

      if (res.status === 409) {
        setRollbackError({ code: '409' })
        return
      }

      if (res.status === 403) {
        setRollbackError({ code: '403' })
        return
      }

      if (res.status === 404) {
        setRollbackError({ code: '404' })
        return
      }

      if (!res.ok) {
        setRollbackError({ code: '503' })
        return
      }

      const promoted =
        body && typeof body === 'object' && 'release' in body && body.release && typeof body.release === 'object'
          ? (body.release as { id?: unknown; version?: unknown })
          : null

      const newReleaseId = typeof promoted?.id === 'string' ? promoted.id : null
      const newVersion = typeof promoted?.version === 'number' ? promoted.version : sourceVersion + 1

      const failed = body && typeof body === 'object' && 'failedBrandSites' in body ? body.failedBrandSites : null
      setFailedBrandSites(Array.isArray(failed) ? failed.filter((name): name is string => typeof name === 'string') : [])

      setRollbackDialogOpen(false)
      setRollbackReceipt({ fromVersion: sourceVersion, toVersion: newVersion, recordsSite: selectedRelease?.recordsSite !== false })
      await loadReleasesSnapshot({ isRefresh: true, preferredReleaseId: newReleaseId })
    } catch {
      setRollbackError({ code: '503' })
    } finally {
      setRollbackSubmitting(false)
    }
  }

  const enabledLocales = snapshot?.site?.locales ?? []

  return (
    <div className="min-w-0 space-y-6">
      {/* 回滚成功上线回执 */}
      {rollbackReceipt ? (
        <div
          role="status"
          data-rollback-receipt=""
          className="space-y-1 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-4 shadow-[var(--shadow-card)]"
        >
          <p className="type-body-strong text-ok">{copy.rollback.receiptTitle}</p>
          <p className="type-body text-ink">
            {copy.rollback.receiptBody.replace('{fromVersion}', String(rollbackReceipt.fromVersion)).replace('{toVersion}', String(rollbackReceipt.toVersion))}
          </p>
          <p className="type-body text-ink">{rollbackWords(locale, rollbackReceipt.recordsSite).drafts}</p>
          {siteHostname ? (
            <Button asChild className="min-h-11">
              <a data-rollback-open-site="" href={`https://${siteHostname}`} target="_blank" rel="noopener">
                {(locale === 'en' ? publishEn : publishZhCN).openSite}
              </a>
            </Button>
          ) : null}
        </div>
      ) : null}

      {failedBrandSites.length > 0 ? (
        <p role="alert" className="type-body rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 text-warn [overflow-wrap:anywhere]">
          {copy.rollback.brandSitesFailed.replace('{names}', () => failedBrandSites.join(locale === 'en' ? ', ' : '、'))}
        </p>
      ) : null}

      {/* 顶部概览指标栏 */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.overview.liveVersionLabel}</p>
          <p className="mt-1 font-mono text-lg font-semibold text-ink">{currentLive ? `v${currentLive.version}` : copy.overview.noLiveVersion}</p>
        </div>
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.overview.snapshotCountLabel}</p>
          <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-ink">{releases.length}</p>
        </div>
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.overview.draftPagesLabel}</p>
          <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-ink">{snapshot?.site?.draftPageCount ?? 0}</p>
        </div>
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.overview.enabledLocalesLabel}</p>
          <p className="mt-1 font-mono text-sm font-semibold text-ink">{enabledLocales.length > 0 ? enabledLocales.join(', ') : copy.overview.noLocales}</p>
        </div>
      </div>

      {/* 主工作区：左侧发布历史选择器 + 右侧四维质检差距检视器与安全回滚预检 */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.65fr)]">
        <ReleaseHistorySelector
          locale={locale}
          loadState={loadState}
          refreshing={refreshing}
          snapshot={snapshot}
          selectedSlotIndex={selectedSlotIndex}
          currentLiveId={currentLive?.id ?? null}
          onSelectSlot={handleSelectSlot}
          onRefresh={() => {
            void loadReleasesSnapshot({ isRefresh: snapshot !== null, preferredReleaseId: selectedRelease?.id ?? null })
          }}
        />

        <div className="min-w-0 space-y-6">
          <QaGapInspector
            locale={locale}
            checkedDimensions={checkedDimensions}
            selectedRelease={selectedRelease}
            reportState={reportState}
            severityFilter={severityFilter}
            dimensionFilter={dimensionFilter}
            onSeverityFilterChange={setSeverityFilter}
            onDimensionFilterChange={setDimensionFilter}
            onRetryReport={() => {
              if (selectedRelease) {
                void fetchQaReportForRelease(selectedRelease.id)
              }
            }}
          />

          {canPublish ? (
            <RollbackConfirmDialog
              locale={locale}
              selectedRelease={selectedRelease}
              preflight={preflight}
              open={rollbackDialogOpen}
              submitting={rollbackSubmitting}
              serverError={rollbackError}
              onOpenChange={(nextOpen) => {
                if (!nextOpen) setRollbackError(null)
                setRollbackDialogOpen(nextOpen)
              }}
              onExecuteRollback={handleExecuteRollback}
              onRefreshSnapshots={() => {
                setRollbackError(null)
                setRollbackDialogOpen(false)
                void loadReleasesSnapshot({ isRefresh: true })
              }}
            />
          ) : (
            <p data-publish-role-note="" className="type-body text-ink-muted">
              {locale === 'en'
                ? 'Only a workspace owner, an admin, or an editor granted publishing can publish or roll back.'
                : '只有工作区所有者、管理员，或获得发布授权的编辑可以发布和回滚。'}
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
