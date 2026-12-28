'use client'

import { TENANT_GOVERNANCE_ROLES } from '@platform/core'
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { asTenantRefQuery, toMerchantRef } from '@/app/merchant-ref'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'
import { FiveQueuesPanel } from '../queues/five-queues-panel'
import type { OpsTicketRecord } from '../queues/queues-tickets-model'
import { emergencySwitchNotice, restoredStillFrozenNotice } from './emergency-switch-notice'
import {
  createClientIdempotencyKey,
  fetchOpsQueuePageClientRequest,
  OpsClientApiError,
  type OpsLiveReadState,
  type OpsLiveSectionData,
  type OpsOverviewQueueId,
  type OpsQueuePagePayload,
  type OpsTenantRecord,
  submitOpsGovernanceClientRequest,
} from './ops-live-client'
import { KpiCard, OpsDrawerDialog, OpsModalDialog, type OpsWorkbenchCopy, PolicyNotice, ResponsiveTable, StatusBadge } from './primitives'

type OverviewQueueId = OpsOverviewQueueId

const OVERVIEW_QUEUE_ORDER: readonly OverviewQueueId[] = ['kyb', 'trust-safety', 'billing-dispute', 'high-risk-payout', 'compliance-dsar']
const DEFAULT_OVERVIEW_QUEUE_PAGE_SIZE = 20

export function OverviewWorkbench({
  wb,
  locale = 'zh-CN',
  liveData,
  queueItems,
  nowMs,
  queuePageFetcher,
}: {
  wb: OpsWorkbenchCopy
  locale?: string
  liveData?: OpsLiveSectionData
  queueItems?: readonly OpsTicketRecord[]
  nowMs?: number
  queuePageFetcher?: typeof fetch
}) {
  const ovMetrics = liveData?.overviewMetrics
  const initialPagination = ovMetrics?.queuePagination
  const [activeQueue, setActiveQueue] = useState<OverviewQueueId>(() => initialPagination?.queue ?? 'kyb')
  const [fetchedPages, setFetchedPages] = useState<Partial<Record<OverviewQueueId, OpsQueuePagePayload>>>(() =>
    initialPagination ? { [initialPagination.queue]: initialPagination } : {},
  )
  const [pagingQueue, setPagingQueue] = useState<OverviewQueueId | null>(null)
  const [paginationError, setPaginationError] = useState<string>('')

  useEffect(() => {
    if (initialPagination) {
      setActiveQueue(initialPagination.queue)
      setFetchedPages((prev) => ({ ...prev, [initialPagination.queue]: initialPagination }))
    }
  }, [initialPagination])

  const ov = wb.overview
  const currentQueue = ov.queues[activeQueue]

  const isLive = Boolean(liveData?.connected)
  const isEn = locale === 'en'
  const liveBadge = isEn ? 'Live DB' : '真库已连接'
  const queryFailedBadge = isEn ? 'Query failed' : '查询失败'
  const unknownHealth = isEn ? 'Unknown' : '未知'

  const liveTenants = liveData?.tenants ?? []
  const liveReports = liveData?.reports ?? []
  const activeTenantCount = ovMetrics ? ovMetrics.activeTenantsCount : liveTenants.filter((item) => item.status === 'ACTIVE').length
  const openAbuseReports = liveReports.filter((item) => item.status === 'NEW' || item.status === 'IN_REVIEW')

  const resolveQueueReadState = (qId: OverviewQueueId): OpsLiveReadState | 'pending' => {
    if (!isLive) return 'pending'
    if (ovMetrics) return ovMetrics.queueReadStates?.[qId] ?? 'verified'
    if (qId === 'trust-safety' && liveData?.reports !== undefined) return 'verified'
    return 'pending'
  }

  const resolveKpiReadState = (key: 'activeTenants' | 'inquiriesToday' | 'modelCostToday'): OpsLiveReadState | 'pending' => {
    if (!isLive) return 'pending'
    if (ovMetrics) return ovMetrics.kpiReadStates?.[key] ?? 'verified'
    if (key === 'activeTenants' && liveData?.tenants !== undefined) return 'verified'
    return 'pending'
  }

  const resolveQueueCount = (qId: OverviewQueueId): number => {
    const paged = fetchedPages[qId]
    if (paged) return paged.totalCount
    if (ovMetrics) return ovMetrics.queueCounts[qId]
    if (qId === 'trust-safety') return openAbuseReports.length
    return 0
  }

  const activeQueueReadState = resolveQueueReadState(activeQueue)
  const activeFetchedPage = fetchedPages[activeQueue]
  const activePageSize = activeFetchedPage?.pageSize ?? DEFAULT_OVERVIEW_QUEUE_PAGE_SIZE
  const activePageNumber = activeFetchedPage?.page ?? 1
  const activeTotalCount = resolveQueueCount(activeQueue)
  const activeTotalPages = activeFetchedPage?.totalPages ?? Math.max(1, Math.ceil(activeTotalCount / activePageSize))
  const activeRowsList = activeFetchedPage ? activeFetchedPage.items : (ovMetrics?.queueRows[activeQueue] ?? [])
  const activeHasPrevious = activeFetchedPage ? activeFetchedPage.hasPrevious : activePageNumber > 1
  const activeHasMore = activeFetchedPage ? activeFetchedPage.hasMore : Boolean(ovMetrics && activeTotalCount > activeRowsList.length)
  const showOverviewPagination = activeQueueReadState === 'verified' && Boolean(ovMetrics) && (activeTotalCount > activePageSize || activePageNumber > 1)
  const rangeStart = activeTotalCount === 0 || activeRowsList.length === 0 ? 0 : (activePageNumber - 1) * activePageSize + 1
  const rangeEnd = activeRowsList.length === 0 ? 0 : rangeStart + activeRowsList.length - 1

  const handleLoadOverviewQueuePage = async (targetQueue: OverviewQueueId, targetPage: number) => {
    if (targetPage < 1 || pagingQueue !== null) return
    setPagingQueue(targetQueue)
    setPaginationError('')
    try {
      const payload = await fetchOpsQueuePageClientRequest(
        {
          queue: targetQueue,
          page: targetPage,
          pageSize: activePageSize,
        },
        queuePageFetcher,
      )
      setFetchedPages((prev) => ({ ...prev, [targetQueue]: payload }))
    } catch (error) {
      const code = error instanceof OpsClientApiError ? error.code : 'request_failed'
      setPaginationError(isEn ? `Failed to load queue page (${code}).` : `队列分页加载失败（${code}）。`)
    } finally {
      setPagingQueue(null)
    }
  }

  const liveQueueRows =
    activeQueueReadState === 'verified'
      ? ovMetrics
        ? activeRowsList.map((row) => ({
            id: row.id,
            cells: [
              row.href ? (
                <a key={row.id} href={row.href} className="inline-flex min-h-11 items-center font-medium text-brand underline-offset-2 hover:underline">
                  {row.ticketLabel}
                </a>
              ) : (
                row.ticketLabel
              ),
              row.subjectLabel,
              formatOpsMalaysiaDateTime(row.oldestIso),
              currentQueue.sla,
              row.ownerLabel ?? wb.common.emptyDash,
            ],
          }))
        : activeQueue === 'trust-safety'
          ? openAbuseReports.map((report) => ({
              id: report.id,
              cells: [
                `${report.id.slice(0, 8)} · ${report.source}`,
                `${report.category} · ${report.targetUrl}`,
                report.receivedAt,
                currentQueue.sla,
                report.assigneeId ?? wb.common.emptyDash,
              ],
            }))
          : []
      : undefined

  const activeQueueEmptyMessage =
    activeQueueReadState === 'verified'
      ? isEn
        ? '0 open items in the live database.'
        : '当前数据库实时查询结果：0 条待处理工单。'
      : activeQueueReadState === 'query_failed'
        ? isEn
          ? 'Live database query failed; unable to verify queue items.'
          : '实时数据库查询失败，暂无法核验当前队列工单。'
        : ov.queueEmptyRow

  const renderKpiValue = (state: OpsLiveReadState | 'pending', value: string): string => (state === 'verified' ? value : wb.common.emptyDash)
  const renderKpiBadge = (state: OpsLiveReadState | 'pending'): string =>
    state === 'verified' ? liveBadge : state === 'query_failed' ? queryFailedBadge : wb.common.pendingBadge

  const activeTenantsKpiState = resolveKpiReadState('activeTenants')
  const inquiriesTodayKpiState = resolveKpiReadState('inquiriesToday')
  const modelCostKpiState = resolveKpiReadState('modelCostToday')
  const siteAvailKpiState = isLive ? (ovMetrics?.kpiReadStates?.siteAvailability ?? 'unmeasured') : 'pending'

  return (
    <div className="space-y-6">
      <section aria-labelledby="ops-overview-kpis">
        <h2 id="ops-overview-kpis" className="text-sm font-semibold text-ink">
          {ov.kpiSectionTitle}
        </h2>
        <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label={ov.kpis.activeTenants.label}
            value={renderKpiValue(activeTenantsKpiState, String(activeTenantCount))}
            badge={renderKpiBadge(activeTenantsKpiState)}
            hint={isLive ? (isEn ? 'Live count from tenant table (ACTIVE)' : '实时汇总自 tenant 表在任活跃租户') : ov.kpis.activeTenants.hint}
          />
          <KpiCard
            label={ov.kpis.inquiriesToday.label}
            value={renderKpiValue(inquiriesTodayKpiState, String(ovMetrics?.inquiriesTodayCount ?? 0))}
            badge={renderKpiBadge(inquiriesTodayKpiState)}
            hint={isLive ? (isEn ? 'Live count from inquiry table today' : '实时汇总自 inquiry 表今日入库询盘') : ov.kpis.inquiriesToday.hint}
          />
          <KpiCard
            label={ov.kpis.modelCostToday.label}
            value={renderKpiValue(modelCostKpiState, ovMetrics?.modelCostTodayUsd ?? '$0.00')}
            badge={renderKpiBadge(modelCostKpiState)}
            hint={isLive ? (isEn ? 'Live sum from usage_charge table today' : '实时汇总自 usage_charge 表今日计量费用') : ov.kpis.modelCostToday.hint}
          />
          <KpiCard
            label={ov.kpis.siteAvailability.label}
            value={siteAvailKpiState === 'verified' ? (ovMetrics?.siteAvailabilityText ?? unknownHealth) : unknownHealth}
            badge={siteAvailKpiState === 'query_failed' ? queryFailedBadge : siteAvailKpiState === 'verified' ? liveBadge : unknownHealth}
            hint={
              isEn
                ? 'Requires measured storefront probes; database connectivity and release counts do not establish availability.'
                : '须由买家站实际探测测量；数据库连通和发布数量不代表可用性。'
            }
          />
        </div>
      </section>

      <section aria-labelledby="ops-overview-queues" className="space-y-4">
        <div>
          <h2 id="ops-overview-queues" className="text-base font-semibold text-ink">
            {ov.queuesTitle}
          </h2>
          <p className="mt-1 text-sm text-ink-muted">{ov.queuesSubtitle}</p>
        </div>

        <fieldset className="grid grid-cols-1 gap-3 border-0 p-0 sm:grid-cols-2 lg:grid-cols-5">
          <legend className="sr-only">{ov.queuesTitle}</legend>
          {OVERVIEW_QUEUE_ORDER.map((queueId) => {
            const q = ov.queues[queueId]
            const isSelected = activeQueue === queueId
            const qState = resolveQueueReadState(queueId)
            const badgeTone = qState === 'verified' ? 'ok' : qState === 'query_failed' ? 'danger' : isSelected ? 'info' : 'pending'
            const badgeLabel = qState === 'verified' ? liveBadge : qState === 'query_failed' ? queryFailedBadge : wb.common.pendingBadge
            return (
              <button
                key={queueId}
                type="button"
                data-ops-queue-tab={queueId}
                data-ops-queue-state={qState}
                aria-pressed={isSelected}
                onClick={() => {
                  setPaginationError('')
                  setActiveQueue(queueId)
                }}
                className={`ui-interactive flex min-h-11 min-w-0 flex-col items-start gap-2 rounded-[var(--radius-card)] border p-3.5 text-left shadow-[var(--shadow-card)] ${
                  isSelected ? 'border-brand bg-brand-soft/60 text-ink' : 'border-line bg-surface text-ink hover:bg-surface-hover'
                }`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium text-ink">{q.label}</span>
                  <StatusBadge tone={badgeTone}>{badgeLabel}</StatusBadge>
                </div>
                <span className="type-metric text-ink">{qState === 'verified' ? String(resolveQueueCount(queueId)) : wb.common.emptyDash}</span>
                <span className="text-xs text-ink-muted">{q.sla}</span>
              </button>
            )
          })}
        </fieldset>

        <div
          data-ops-active-queue={activeQueue}
          data-ops-active-queue-state={activeQueueReadState}
          className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-ink">{currentQueue.label}</h3>
                <StatusBadge tone="info">{currentQueue.sla}</StatusBadge>
              </div>
              <p className="mt-1 text-sm text-ink-muted">{currentQueue.policy}</p>
            </div>
            {currentQueue.href.startsWith('/') ? (
              <a
                href={currentQueue.href}
                className="ui-interactive inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
              >
                {wb.common.openModule}
              </a>
            ) : null}
          </div>

          <ResponsiveTable
            caption={`${ov.queueTableCaption} · ${currentQueue.label}`}
            columns={[ov.queueCols.ticket, ov.queueCols.subject, ov.queueCols.oldest, ov.queueCols.sla, ov.queueCols.owner]}
            emptyMessage={activeQueueEmptyMessage}
            rows={liveQueueRows}
          />

          {showOverviewPagination ? (
            <div
              data-ops-queue-pagination={activeQueue}
              data-ops-queue-page={String(activePageNumber)}
              data-ops-queue-total={String(activeTotalCount)}
              className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3"
            >
              <p className="text-xs text-ink-muted">
                {isEn
                  ? `Showing ${rangeStart}-${rangeEnd} of ${activeTotalCount} · Page ${activePageNumber} of ${activeTotalPages}`
                  : `显示第 ${rangeStart}-${rangeEnd} 条 / 共 ${activeTotalCount} 条 · 第 ${activePageNumber} / ${activeTotalPages} 页`}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-ops-queue-page-action="prev"
                  disabled={!activeHasPrevious || pagingQueue === activeQueue}
                  onClick={() => {
                    void handleLoadOverviewQueuePage(activeQueue, activePageNumber - 1)
                  }}
                  className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isEn ? 'Previous page' : '上一页'}
                </button>
                <button
                  type="button"
                  data-ops-queue-page-action="next"
                  disabled={!activeHasMore || pagingQueue === activeQueue}
                  onClick={() => {
                    void handleLoadOverviewQueuePage(activeQueue, activePageNumber + 1)
                  }}
                  className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isEn ? 'Next page' : '下一页'}
                </button>
              </div>
            </div>
          ) : null}

          {paginationError ? (
            <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
              {paginationError}
            </p>
          ) : null}
        </div>

        <FiveQueuesPanel
          locale={locale}
          isLiveConnected={isLive}
          items={queueItems}
          liveReports={liveData?.reports}
          liveOverviewMetrics={ovMetrics}
          nowMs={nowMs}
          queuePageFetcher={queuePageFetcher}
        />
      </section>

      <section aria-labelledby="ops-overview-alerts" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="ops-overview-alerts" className="text-base font-semibold text-ink">
              {ov.alertsTitle}
            </h2>
            <p className="mt-1 text-sm text-ink-muted">{ov.alertsSubtitle}</p>
          </div>
          <a
            href="/observability"
            className="ui-interactive inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
          >
            {ov.alertsLink}
          </a>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] bg-surface-muted px-3.5 py-2.5 text-xs text-ink-muted">
          <span>{ov.sreStatusLabel}</span>
          <StatusBadge tone="pending">{unknownHealth}</StatusBadge>
        </div>

        <ul className="mt-4 grid grid-cols-1 gap-2.5 md:grid-cols-2">
          {Object.entries(ov.p0Rules).map(([key, ruleText]) => (
            <li
              key={key}
              className="flex items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5 text-sm text-ink"
            >
              <span className="min-w-0 flex-1">{ruleText}</span>
              <StatusBadge tone="pending">{unknownHealth}</StatusBadge>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

export interface TenantDirectoryItem {
  tenantId: string
  name: string
  billing: string
  trustTier: string
  domain: string
  wallet: string
  inquiries30d: string
  status: string
}

export function TenantsWorkbench({
  wb,
  tenants,
  locale = 'zh-CN',
  liveData,
}: {
  wb: OpsWorkbenchCopy
  tenants?: readonly TenantDirectoryItem[]
  locale?: string
  liveData?: OpsLiveSectionData
}) {
  const tn = wb.tenants
  const isLive = Boolean(liveData?.connected) && !tenants
  const isEn = locale === 'en'
  const liveBadge = isEn ? 'Live DB' : '真库已连接'

  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('all')
  const [trust, setTrust] = useState('all')
  const [drawerOpen, setDrawerOpen] = useState(false)

  const [targetRef, setTargetRef] = useState('')
  const [scope, setScope] = useState('kyb-summary')
  const [duration, setDuration] = useState('30m')
  const [reason, setReason] = useState('')
  const [reasonError, setReasonError] = useState(false)
  const [submitMessage, setSubmitMessage] = useState('')

  const [liveTenants, setLiveTenants] = useState<readonly OpsTenantRecord[]>(liveData?.tenants ?? [])
  const [emergencyModalOpen, setEmergencyModalOpen] = useState(false)
  const [emergencyTenant, setEmergencyTenant] = useState<OpsTenantRecord | null>(null)
  const [emergencyReason, setEmergencyReason] = useState('')
  const [emergencyReasonError, setEmergencyReasonError] = useState(false)
  const [emergencyNotice, setEmergencyNotice] = useState('')
  const [restoreNotice, setRestoreNotice] = useState('')
  const [emergencySubmitting, setEmergencySubmitting] = useState(false)

  useEffect(() => {
    if (liveData?.tenants) {
      setLiveTenants(liveData.tenants)
    }
  }, [liveData?.tenants])

  const searchId = useId()
  const statusId = useId()
  const trustId = useId()
  const targetInputId = useId()
  const scopeInputId = useId()
  const durationInputId = useId()
  const reasonInputId = useId()
  const reasonErrorId = useId()
  const emergencyReasonId = useId()
  const emergencyReasonErrorId = useId()
  const reasonRef = useRef<HTMLTextAreaElement>(null)
  const emergencyReasonRef = useRef<HTMLTextAreaElement>(null)

  const hasFilter = query.trim() !== '' || status !== 'all' || trust !== 'all'
  // mutateOpsTenantGovernanceInDb accepts these roles only
  const staffRole = liveData?.staff?.staffRole
  const canGovern = !staffRole || TENANT_GOVERNANCE_ROLES.includes(staffRole)

  const filteredLiveTenants = isLive
    ? liveTenants.filter((item) => {
        const q = asTenantRefQuery(query).toLowerCase()
        if (q) {
          const codes = `${toMerchantRef(item.tenantId, 'TNT')} ${liveData?.tenantPaymentCodes?.[item.tenantId] ?? ''}`
          const hay = `${item.tenantId} ${item.slug} ${item.legalName} ${item.primaryDomain ?? ''} ${codes}`.toLowerCase()
          if (!hay.includes(q)) return false
        }
        if (status !== 'all') {
          const normalized = status.toLowerCase()
          if (normalized === 'frozen' || normalized === 'suspended') {
            if (item.status !== 'SUSPENDED' && item.siteStatus !== 'FROZEN' && item.siteStatus !== 'OFFLINE') return false
          } else if (item.status.toLowerCase() !== normalized) {
            return false
          }
        }
        if (trust !== 'all' && item.trustLevel.toLowerCase() !== trust.toLowerCase()) {
          return false
        }
        return true
      })
    : []

  // with real data the link must lead somewhere: the one match, or a search of every tenant when none of the listed ones matches
  const typed = query.trim()
  const drilldownHref = !isLive
    ? `/tenants/${encodeURIComponent(typed || 'tenant-lookup')}`
    : !typed
      ? null
      : filteredLiveTenants.length === 0
        ? `/tenant-directory?q=${encodeURIComponent(typed)}`
        : filteredLiveTenants.length === 1
          ? `/tenants/${encodeURIComponent(filteredLiveTenants[0]?.tenantId ?? '')}`
          : null

  const liveTableRows = isLive
    ? filteredLiveTenants.map((item) => {
        const isOffline = item.siteStatus === 'OFFLINE'
        return {
          id: item.tenantId,
          cells: [
            <div key={`name-${item.tenantId}`} className="space-y-0.5">
              <a href={`/tenants/${encodeURIComponent(item.tenantId)}`} className="font-medium text-brand underline-offset-2 hover:underline">
                {item.legalName}
              </a>
              <p className="text-xs text-ink-muted">{item.slug}</p>
            </div>,
            [item.country, item.industryPack, item.industryPackVersion].filter(Boolean).join(' · ') || wb.common.emptyDash,
            <StatusBadge key={`trust-${item.tenantId}`} tone="info">
              {item.trustLevel}
            </StatusBadge>,
            item.primaryDomain ?? item.slug,
            liveData?.tenantWallets?.[item.tenantId] ?? wb.common.emptyDash,
            String(item.inquiries30dCount),
            <div key={`status-${item.tenantId}`} className="flex flex-wrap items-center gap-2">
              <StatusBadge tone={item.status === 'ACTIVE' && !isOffline ? 'ok' : 'danger'}>{`${item.status} · ${item.siteStatus}`}</StatusBadge>
              {canGovern ? (
                <button
                  type="button"
                  data-ops-emergency-tenant={item.tenantId}
                  onClick={() => {
                    setEmergencyTenant(item)
                    setEmergencyReason('')
                    setEmergencyReasonError(false)
                    setEmergencyNotice('')
                    setEmergencyModalOpen(true)
                  }}
                  className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-danger/40 bg-surface px-3 text-xs font-medium text-danger hover:bg-danger-soft"
                >
                  {isOffline ? (isEn ? 'Restore site' : '恢复上线') : isEn ? 'Emergency offline' : '应急下线'}
                </button>
              ) : null}
            </div>,
          ],
        }
      })
    : undefined

  const staticTableRows = tenants?.map((item) => ({
    id: item.tenantId,
    cells: [
      <a
        key={`link-${item.tenantId}`}
        href={`/tenants/${encodeURIComponent(item.tenantId)}`}
        className="font-medium text-brand underline-offset-2 hover:underline"
      >
        {item.name}
      </a>,
      item.billing,
      item.trustTier,
      item.domain,
      item.wallet,
      item.inquiries30d,
      item.status,
    ],
  }))

  const tableRows = isLive ? liveTableRows : staticTableRows

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (reason.trim() === '') {
      setReasonError(true)
      setSubmitMessage('')
      reasonRef.current?.focus()
      return
    }
    setReasonError(false)
    setSubmitMessage(wb.common.pendingSubmitNotice)
  }

  const handleEmergencySubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!emergencyTenant) return
    const trimmed = emergencyReason.trim()
    if (trimmed.length < 4) {
      setEmergencyReasonError(true)
      setEmergencyNotice('')
      emergencyReasonRef.current?.focus()
      return
    }
    setEmergencyReasonError(false)
    setEmergencySubmitting(true)
    setEmergencyNotice('')
    try {
      const nextOp = emergencyTenant.siteStatus === 'OFFLINE' ? 'EMERGENCY_RESTORE' : 'EMERGENCY_OFFLINE'
      const result = await submitOpsGovernanceClientRequest(emergencyTenant.tenantId, {
        operation: nextOp,
        reason: trimmed,
        idempotencyKey: createClientIdempotencyKey('ops-tnt-emg'),
      })
      setLiveTenants((prev) => prev.map((row) => (row.tenantId === result.tenant.tenantId ? result.tenant : row)))
      setRestoreNotice(nextOp === 'EMERGENCY_RESTORE' && result.tenant.siteStatus === 'FROZEN' ? restoredStillFrozenNotice(isEn) : '')
      setEmergencyModalOpen(false)
      setEmergencyTenant(null)
    } catch (error) {
      const code = error instanceof OpsClientApiError ? error.code : 'request_failed'
      setEmergencyNotice(isEn ? `Request failed (${code}).` : `治理操作执行失败（${code}）。`)
    } finally {
      setEmergencySubmitting(false)
    }
  }

  return (
    <div className="space-y-5">
      <PolicyNotice tone="info">{tn.privacyBanner}</PolicyNotice>
      {restoreNotice ? (
        <p role="status" className="rounded-[var(--radius-control)] bg-warn-soft px-3 py-2 text-sm text-warn">
          {restoreNotice}
        </p>
      ) : null}

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0">
            <label htmlFor={searchId} className="block text-xs font-medium text-ink-muted">
              {tn.searchLabel}
            </label>
            <input
              id={searchId}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tn.searchPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>

          <div className="min-w-0">
            <label htmlFor={statusId} className="block text-xs font-medium text-ink-muted">
              {tn.statusLabel}
            </label>
            <select
              id={statusId}
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(tn.statusOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0">
            <label htmlFor={trustId} className="block text-xs font-medium text-ink-muted">
              {tn.trustLabel}
            </label>
            <select
              id={trustId}
              value={trust}
              onChange={(e) => setTrust(e.target.value)}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(tn.trustOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            {/* 临时只读申请接口未接通：连接真库时不显示这个按钮。 */}
            {isLive ? null : (
              <button
                type="button"
                data-ops-drawer-trigger="jit-readonly"
                onClick={() => {
                  setReasonError(false)
                  setSubmitMessage('')
                  setDrawerOpen(true)
                }}
                className="ui-interactive ui-press-primary inline-flex min-h-11 flex-1 items-center justify-center rounded-[var(--radius-control)] bg-brand px-3.5 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {tn.requestJitButton}
              </button>
            )}
            {hasFilter ? (
              <button
                type="button"
                onClick={() => {
                  setQuery('')
                  setStatus('all')
                  setTrust('all')
                }}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
              >
                {wb.common.resetFilters}
              </button>
            ) : null}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
          <span>
            {hasFilter
              ? wb.common.filterActiveHint
              : isLive
                ? isEn
                  ? `${filteredLiveTenants.length} tenants loaded from app_platform`
                  : `已从 app_platform 真库加载 ${filteredLiveTenants.length} 个租户`
                : tn.emptyRow}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {drilldownHref ? (
              <a
                data-ops-tenant-drilldown=""
                href={drilldownHref}
                title={tn.openDetailHint}
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
              >
                {tn.openDetailButton}
              </a>
            ) : null}
            <StatusBadge tone={isLive ? 'ok' : 'pending'}>{isLive ? liveBadge : wb.common.pendingBadge}</StatusBadge>
          </div>
        </div>
      </section>

      <ResponsiveTable
        caption={tn.tableCaption}
        columns={[tn.cols.tenant, tn.cols.billing, tn.cols.trustTier, tn.cols.domain, tn.cols.wallet, tn.cols.inquiries30d, tn.cols.status]}
        emptyMessage={tn.emptyRow}
        rows={tableRows}
      />

      <OpsDrawerDialog
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        drawerId="jit-readonly"
        title={tn.drawer.title}
        subtitle={tn.drawer.subtitle}
        closeLabel={wb.common.close}
      >
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <PolicyNotice tone="warn">{tn.drawer.auditNotice}</PolicyNotice>

          <div>
            <label htmlFor={targetInputId} className="block text-xs font-medium text-ink-muted">
              {tn.drawer.targetLabel}
            </label>
            <input
              id={targetInputId}
              name="targetRef"
              type="text"
              value={targetRef}
              onChange={(e) => setTargetRef(e.target.value)}
              placeholder={tn.drawer.targetPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>

          <div>
            <label htmlFor={scopeInputId} className="block text-xs font-medium text-ink-muted">
              {tn.drawer.scopeLabel}
            </label>
            <select
              id={scopeInputId}
              name="scope"
              value={scope}
              onChange={(e) => setScope(e.target.value)}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(tn.drawer.scopeOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={durationInputId} className="block text-xs font-medium text-ink-muted">
              {tn.drawer.durationLabel}
            </label>
            <select
              id={durationInputId}
              name="duration"
              value={duration}
              onChange={(e) => setDuration(e.target.value)}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(tn.drawer.durationOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={reasonInputId} className="block text-xs font-medium text-ink-muted">
              {tn.drawer.reasonLabel}
            </label>
            <textarea
              ref={reasonRef}
              id={reasonInputId}
              name="reason"
              rows={3}
              required
              aria-invalid={reasonError ? 'true' : 'false'}
              aria-describedby={reasonError ? reasonErrorId : undefined}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value)
                if (reasonError && e.target.value.trim() !== '') setReasonError(false)
              }}
              placeholder={tn.drawer.reasonPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
            {reasonError ? (
              <p id={reasonErrorId} role="alert" className="mt-1 text-xs text-danger">
                {tn.drawer.reasonError}
              </p>
            ) : null}
          </div>

          {submitMessage ? (
            <p role="status" aria-live="polite" className="rounded-[var(--radius-control)] bg-info-soft px-3 py-2 text-xs text-info">
              {submitMessage}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {wb.common.cancel}
            </button>
            <button
              type="submit"
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {tn.drawer.submitButton}
            </button>
          </div>
        </form>
      </OpsDrawerDialog>

      {isLive ? (
        <OpsModalDialog
          open={emergencyModalOpen}
          onClose={() => setEmergencyModalOpen(false)}
          modalId="tenant-emergency-takedown"
          title={
            emergencyTenant?.siteStatus === 'OFFLINE'
              ? isEn
                ? 'Restore tenant site online'
                : '恢复租户站点上线'
              : isEn
                ? 'Emergency site takedown'
                : '站点应急下线开关'
          }
          subtitle={emergencyTenant ? `${emergencyTenant.legalName} (${emergencyTenant.primaryDomain ?? emergencyTenant.slug})` : ''}
          closeLabel={wb.common.close}
        >
          <form onSubmit={handleEmergencySubmit} className="space-y-4" noValidate>
            <PolicyNotice tone="warn">{emergencyTenant ? emergencySwitchNotice(emergencyTenant, isEn) : null}</PolicyNotice>

            <div>
              <label htmlFor={emergencyReasonId} className="block text-xs font-medium text-ink-muted">
                {tn.drawer.reasonLabel}
              </label>
              <textarea
                ref={emergencyReasonRef}
                id={emergencyReasonId}
                name="reason"
                rows={3}
                required
                aria-invalid={emergencyReasonError ? 'true' : 'false'}
                aria-describedby={emergencyReasonError ? emergencyReasonErrorId : undefined}
                value={emergencyReason}
                onChange={(e) => {
                  setEmergencyReason(e.target.value)
                  if (emergencyReasonError && e.target.value.trim().length >= 4) setEmergencyReasonError(false)
                }}
                placeholder={tn.drawer.reasonPlaceholder}
                className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
              />
              {emergencyReasonError ? (
                <p id={emergencyReasonErrorId} role="alert" className="mt-1 text-xs text-danger">
                  {isEn ? 'Please enter an audit reason (at least 4 characters).' : '请填写不少于 4 个字符的审计原因。'}
                </p>
              ) : null}
            </div>

            {emergencyNotice ? (
              <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
                {emergencyNotice}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
              <button
                type="button"
                data-safe-cancel=""
                // biome-ignore lint/a11y/noAutofocus: mwg dialog rule requires autofocus on safe cancel button in destructive modal
                autoFocus
                onClick={() => setEmergencyModalOpen(false)}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {wb.common.cancel}
              </button>
              <button
                type="submit"
                disabled={emergencySubmitting}
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-danger px-4 text-sm font-medium text-on-brand hover:opacity-95 disabled:opacity-50"
              >
                {emergencyTenant?.siteStatus === 'OFFLINE' ? (isEn ? 'Confirm restore' : '确认恢复上线') : isEn ? 'Confirm takedown' : '确认应急下线'}
              </button>
            </div>
          </form>
        </OpsModalDialog>
      ) : null}
    </div>
  )
}
