'use client'

import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import { type InspectionTargetRef, Tenant360Panel } from './tenant-360-panel'
import {
  buildTenant360Url,
  buildTenantsDirectoryUrl,
  buildTenantsOverviewUrl,
  classifyDirectoryHttpFailure,
  classifyTenant360HttpFailure,
  createUnconnectedOverviewKpis,
  filterTenantDirectoryItems,
  formatKpiMetricValue,
  type OpsDirectoryViewState,
  parseTenant360Payload,
  parseTenantDirectoryPayload,
  parseTenantOverviewPayload,
  scrubSensitivePiiText,
  TENANT_ACCOUNT_STATUSES,
  TENANT_DIRECTORY_ENDPOINT,
  TENANT_TRUST_TIERS,
  type Tenant360AuditReceipt,
  type Tenant360Summary,
  type Tenant360ViewState,
  type TenantDirectoryFilterParams,
  type TenantDirectoryItem,
  type TenantOverviewKpis,
  toDomSafeKey,
  toShortEntityRef,
} from './tenant-directory-model'

export interface TenantDirectoryWorkbenchProps {
  readonly locale: string
  readonly currentStaffId: string
  readonly currentStaffRole: string
  readonly viewState?: OpsDirectoryViewState | null
  readonly initialOverview?: TenantOverviewKpis
  readonly initialTenants?: readonly TenantDirectoryItem[]
  readonly initialFilters?: Partial<TenantDirectoryFilterParams>
  readonly autoFetchOnMount?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowProvider?: () => number
}

export function TenantDirectoryWorkbench({
  locale,
  viewState = null,
  initialOverview,
  initialTenants,
  initialFilters,
  autoFetchOnMount = false,
  viewportMode = 'auto',
  nowProvider,
}: TenantDirectoryWorkbenchProps) {
  const copy = locale === 'en' ? enCopy : zhCopy

  const kpiSectionHeadingId = useId()
  const filterHeadingId = useId()
  const queryInputId = useId()
  const statusSelectId = useId()
  const tierSelectId = useId()
  const directLookupHeadingId = useId()
  const directLookupInputId = useId()
  const directLookupErrorId = useId()
  const directoryHeadingId = useId()

  const directInputRef = useRef<HTMLInputElement>(null)

  const [activeFilters, setActiveFilters] = useState<TenantDirectoryFilterParams>(() => ({
    q: initialFilters?.q?.trim() || '',
    status: initialFilters?.status?.trim() || 'ALL',
    tier: initialFilters?.tier?.trim() || 'ALL',
  }))
  const [draftQ, setDraftQ] = useState(() => initialFilters?.q?.trim() || '')
  const [draftStatus, setDraftStatus] = useState(() => initialFilters?.status?.trim() || 'ALL')
  const [draftTier, setDraftTier] = useState(() => initialFilters?.tier?.trim() || 'ALL')

  const [directTenantInput, setDirectTenantInput] = useState('')
  const [directTenantError, setDirectTenantError] = useState(false)

  const [overview, setOverview] = useState<TenantOverviewKpis>(() => initialOverview ?? createUnconnectedOverviewKpis())
  const [allTenants, setAllTenants] = useState<readonly TenantDirectoryItem[]>(() => initialTenants ?? [])
  const [directoryHttpStatus, setDirectoryHttpStatus] = useState<number | null>(null)

  const [runtimeDirectoryState, setRuntimeDirectoryState] = useState<'ready' | OpsDirectoryViewState>(() => {
    if (viewState) return viewState
    if (autoFetchOnMount && !initialTenants) return 'loading'
    if (initialTenants && initialTenants.length === 0) return 'empty'
    if (!initialTenants) return 'empty'
    return 'ready'
  })

  const [dialogOpen, setDialogOpen] = useState(false)
  const [dialogSubmitting, setDialogSubmitting] = useState(false)
  const [dialogTarget, setDialogTarget] = useState<InspectionTargetRef | null>(null)

  const [panelState, setPanelState] = useState<Tenant360ViewState>('idle')
  const [activeTarget, setActiveTarget] = useState<InspectionTargetRef | null>(null)
  const [lastConfirmedReason, setLastConfirmedReason] = useState<string>('')
  const [summary360, setSummary360] = useState<Tenant360Summary | null>(null)
  const [detailHttpStatus, setDetailHttpStatus] = useState<number | null>(null)
  const [auditHistory, setAuditHistory] = useState<readonly Tenant360AuditReceipt[]>([])

  const [liveAnnouncement, setLiveAnnouncement] = useState('')

  const initialFetchedRef = useRef(false)
  const initialFiltersRef = useRef(activeFilters)

  const loadOverviewFromApi = useCallback(async () => {
    try {
      const resp = await fetch(buildTenantsOverviewUrl(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
      })
      if (!resp.ok) {
        return
      }
      const json = (await resp.json()) as unknown
      setOverview(parseTenantOverviewPayload(json))
    } catch {
      // 总览未接入或异常时保持 null（诚实渲染「待接入 / Not connected」，绝不伪造 0）
    }
  }, [])

  const loadDirectoryFromApi = useCallback(async (filtersToFetch: TenantDirectoryFilterParams) => {
    setRuntimeDirectoryState('loading')
    setDirectoryHttpStatus(null)
    try {
      const resp = await fetch(buildTenantsDirectoryUrl(filtersToFetch), {
        method: 'GET',
        headers: { Accept: 'application/json' },
      })
      if (!resp.ok) {
        const classified = classifyDirectoryHttpFailure(resp.status)
        setDirectoryHttpStatus(classified.httpStatus)
        setRuntimeDirectoryState(classified.state)
        return
      }
      const json = (await resp.json()) as unknown
      const parsed = parseTenantDirectoryPayload(json)
      if (!parsed.ok) {
        setDirectoryHttpStatus(500)
        setRuntimeDirectoryState('error')
        return
      }
      setAllTenants(parsed.tenants)
      const matched = filterTenantDirectoryItems(parsed.tenants, filtersToFetch)
      setRuntimeDirectoryState(matched.length === 0 ? 'empty' : 'ready')
    } catch {
      setDirectoryHttpStatus(500)
      setRuntimeDirectoryState('error')
    }
  }, [])

  useEffect(() => {
    if (!autoFetchOnMount || viewState) return
    if (initialFetchedRef.current) return
    initialFetchedRef.current = true
    if (!initialOverview) {
      void loadOverviewFromApi()
    }
    if (!initialTenants) {
      void loadDirectoryFromApi(initialFiltersRef.current)
    }
  }, [autoFetchOnMount, viewState, initialOverview, initialTenants, loadOverviewFromApi, loadDirectoryFromApi])

  const visibleTenants = useMemo(() => filterTenantDirectoryItems(allTenants, activeFilters), [allTenants, activeFilters])

  const effectiveDirectoryState: 'ready' | OpsDirectoryViewState = useMemo(() => {
    if (viewState) return viewState
    if (runtimeDirectoryState !== 'ready' && runtimeDirectoryState !== 'empty') {
      return runtimeDirectoryState
    }
    return visibleTenants.length === 0 ? 'empty' : 'ready'
  }, [viewState, runtimeDirectoryState, visibleTenants.length])

  function handleFilterSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const nextFilters: TenantDirectoryFilterParams = {
      q: draftQ.trim(),
      status: draftStatus,
      tier: draftTier,
    }
    setDraftQ(nextFilters.q)
    setActiveFilters(nextFilters)
    setLiveAnnouncement(copy.liveAnnouncer.filterApplied)
    if (autoFetchOnMount) {
      void loadDirectoryFromApi(nextFilters)
    }
  }

  function handleFilterReset() {
    const resetFilters: TenantDirectoryFilterParams = {
      q: '',
      status: 'ALL',
      tier: 'ALL',
    }
    setDraftQ('')
    setDraftStatus('ALL')
    setDraftTier('ALL')
    setActiveFilters(resetFilters)
    setLiveAnnouncement(copy.liveAnnouncer.filterReset)
    if (autoFetchOnMount) {
      void loadDirectoryFromApi(resetFilters)
    }
  }

  function openReasonDialogForTenant(item: TenantDirectoryItem) {
    setDialogTarget({
      safeKey: item.safeKey,
      shortRef: item.shortRef,
      lookupId: item.lookupId,
      merchantName: item.merchantName,
      primaryDomain: item.primaryDomain,
    })
    setDialogOpen(true)
  }

  function handleDirectLookupSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const cleaned = scrubSensitivePiiText(directTenantInput.trim())
    if (!cleaned) {
      setDirectTenantError(true)
      directInputRef.current?.focus()
      return
    }
    setDirectTenantError(false)
    const [matched, ...others] = allTenants.filter((t) => t.shortRef.toLowerCase() === cleaned.toLowerCase())
    // two tenants can share a short code: list them and let the person pick the row
    if (matched && others.length > 0) {
      setDraftQ(cleaned)
      setActiveFilters({ ...activeFilters, q: cleaned })
      return
    }
    if (matched) {
      openReasonDialogForTenant(matched)
      return
    }
    const shortRef = toShortEntityRef(cleaned, 'TNT')
    setDialogTarget({
      safeKey: toDomSafeKey(cleaned, 'td'),
      shortRef,
      lookupId: cleaned,
      merchantName: shortRef,
      primaryDomain: '—',
    })
    setDialogOpen(true)
  }

  const executeTenant360Fetch = useCallback(
    async (target: InspectionTargetRef, validatedReason: string) => {
      setActiveTarget(target)
      setLastConfirmedReason(validatedReason)
      setDetailHttpStatus(null)
      setPanelState('loading')

      const fallbackTenant = allTenants.find((t) => t.safeKey === target.safeKey)

      try {
        const resp = await fetch(buildTenant360Url(target.lookupId, validatedReason), {
          method: 'GET',
          headers: { Accept: 'application/json' },
        })
        if (!resp.ok) {
          const classified = classifyTenant360HttpFailure(resp.status)
          setDetailHttpStatus(classified.httpStatus)
          setPanelState(classified.state)
          return
        }
        const json = (await resp.json()) as unknown
        const nowMs = nowProvider ? nowProvider() : Date.now()
        const parsed = parseTenant360Payload(json, {
          fallbackTenant,
          reason: validatedReason,
          nowMs,
        })
        if (!parsed.ok) {
          setDetailHttpStatus(500)
          setPanelState('error')
          return
        }
        setSummary360(parsed.summary)
        setAuditHistory((prev) => [parsed.summary.auditReceipt, ...prev])
        setPanelState('ready')
        setLiveAnnouncement(copy.liveAnnouncer.tenant360Loaded)
      } catch {
        setDetailHttpStatus(500)
        setPanelState('error')
      }
    },
    [allTenants, copy.liveAnnouncer.tenant360Loaded, nowProvider],
  )

  const handleConfirmInspection = useCallback(
    async (target: InspectionTargetRef, validatedReason: string) => {
      setDialogSubmitting(true)
      setDialogOpen(false)
      try {
        await executeTenant360Fetch(target, validatedReason)
      } finally {
        setDialogSubmitting(false)
      }
    },
    [executeTenant360Fetch],
  )

  const handleRetryLastInspection = useCallback(() => {
    if (!activeTarget || !lastConfirmedReason) return
    void executeTenant360Fetch(activeTarget, lastConfirmedReason)
  }, [activeTarget, lastConfirmedReason, executeTenant360Fetch])

  const kpiCards = [
    {
      key: 'totalTenants' as const,
      label: copy.kpis.totalTenantsLabel,
      hint: copy.kpis.totalTenantsHint,
      metric: formatKpiMetricValue(overview.totalTenants, copy.kpis.notConnectedValue),
    },
    {
      key: 'pendingQueueCount' as const,
      label: copy.kpis.pendingQueueCountLabel,
      hint: copy.kpis.pendingQueueCountHint,
      metric: formatKpiMetricValue(overview.pendingQueueCount, copy.kpis.notConnectedValue),
    },
    {
      key: 'failedWorkflowsToday' as const,
      label: copy.kpis.failedWorkflowsTodayLabel,
      hint: copy.kpis.failedWorkflowsTodayHint,
      metric: formatKpiMetricValue(overview.failedWorkflowsToday, copy.kpis.notConnectedValue),
    },
    {
      key: 'externalTelemetryRate' as const,
      label: copy.kpis.externalTelemetryRateLabel,
      hint: copy.kpis.externalTelemetryRateHint,
      metric: formatKpiMetricValue(overview.externalTelemetryRate, copy.kpis.notConnectedValue),
    },
  ]

  if (effectiveDirectoryState === 'forbidden') {
    return (
      <section
        data-tenant-directory-state="forbidden"
        data-http-status={directoryHttpStatus ?? 403}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-warn bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div role="alert" className="space-y-1 rounded-[var(--radius-control)] bg-warn-soft px-4 py-3 text-warn">
          <h2 className="type-h2">{copy.states.forbiddenTitle}</h2>
          <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.states.forbiddenBody}</p>
        </div>
        <div>
          <a
            href="/"
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.states.backToOverview}
          </a>
        </div>
      </section>
    )
  }

  return (
    <div className="min-w-0 space-y-6">
      <div aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </div>

      <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.page.subtitle}</p>

      {/* 1. 总览 KPI 诚实指标栏（null 一律展示「待接入 / Not connected」，绝不伪造为 0） */}
      <section data-tenant-overview-kpis="" aria-labelledby={kpiSectionHeadingId} className="min-w-0 space-y-3">
        <h2 id={kpiSectionHeadingId} className="type-h3 text-ink">
          {copy.kpis.sectionTitle}
        </h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {kpiCards.map((card) => (
            <article
              key={card.key}
              data-kpi-card={card.key}
              data-kpi-status={card.metric.connected ? 'connected' : 'not_connected'}
              className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
            >
              <p className="type-caption font-medium text-ink-muted">{card.label}</p>
              <p data-kpi-value="" className={card.metric.connected ? 'type-metric text-ink' : 'type-h2 font-semibold text-ink-muted'}>
                {card.metric.display}
              </p>
              <p className="type-caption text-ink-subtle [overflow-wrap:anywhere]">{card.hint}</p>
            </article>
          ))}
        </div>
      </section>

      {/* 2. 语义 <search> 租户目录检索与筛选栏（错误重试态下亦完整保留输入） */}
      <search className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <form
          data-tenant-filter-form=""
          method="GET"
          action={TENANT_DIRECTORY_ENDPOINT}
          aria-labelledby={filterHeadingId}
          onSubmit={handleFilterSubmit}
          className="min-w-0 space-y-3"
        >
          <h2 id={filterHeadingId} className="type-h3 text-ink">
            {copy.filters.heading}
          </h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
            <div className="min-w-0 space-y-1">
              <label htmlFor={queryInputId} className="block text-xs font-medium text-ink">
                {copy.filters.queryLabel}
              </label>
              <input
                id={queryInputId}
                name="q"
                type="search"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={draftQ}
                placeholder={copy.filters.queryPlaceholder}
                onChange={(e) => setDraftQ(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              />
            </div>

            <div className="min-w-0 space-y-1">
              <label htmlFor={statusSelectId} className="block text-xs font-medium text-ink">
                {copy.filters.statusLabel}
              </label>
              <select
                id={statusSelectId}
                name="status"
                value={draftStatus}
                onChange={(e) => setDraftStatus(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                <option value="ALL">{copy.filters.allStatusesOption}</option>
                {TENANT_ACCOUNT_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {copy.accountStatuses[st]}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0 space-y-1">
              <label htmlFor={tierSelectId} className="block text-xs font-medium text-ink">
                {copy.filters.tierLabel}
              </label>
              <select
                id={tierSelectId}
                name="tier"
                value={draftTier}
                onChange={(e) => setDraftTier(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                <option value="ALL">{copy.filters.allTiersOption}</option>
                {TENANT_TRUST_TIERS.map((tier) => (
                  <option key={tier} value={tier}>
                    {copy.trustTiers[tier]}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-end gap-2">
              <button
                type="submit"
                data-filter-action="apply"
                className="ui-interactive ui-press-primary inline-flex min-h-11 flex-1 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {copy.filters.applyButton}
              </button>
              <button
                type="button"
                data-filter-action="reset"
                onClick={handleFilterReset}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {copy.filters.resetButton}
              </button>
            </div>
          </div>
        </form>
      </search>

      {/* 按短码直接发起 360 巡检（独立表单，严禁嵌套在 <search> 表单内） */}
      <section className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <form
          data-direct-360-lookup-form=""
          noValidate
          aria-labelledby={directLookupHeadingId}
          onSubmit={handleDirectLookupSubmit}
          className="min-w-0 space-y-2"
        >
          <h2 id={directLookupHeadingId} className="type-h3 text-ink">
            {copy.filters.directLookupHeading}
          </h2>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="min-w-0 flex-1 space-y-1">
              <label htmlFor={directLookupInputId} className="block text-xs font-medium text-ink">
                {copy.filters.directLookupLabel}
              </label>
              <input
                id={directLookupInputId}
                ref={directInputRef}
                name="directTenantId"
                type="text"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={directTenantInput}
                placeholder={copy.filters.directLookupPlaceholder}
                aria-invalid={directTenantError ? 'true' : 'false'}
                aria-describedby={directTenantError ? directLookupErrorId : undefined}
                onChange={(e) => {
                  setDirectTenantInput(e.target.value)
                  if (directTenantError && e.target.value.trim()) {
                    setDirectTenantError(false)
                  }
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              />
            </div>
            <button
              type="submit"
              data-tenant-action="open-direct-360-dialog"
              className="ui-interactive ui-press-outline inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.filters.directLookupButton}
            </button>
          </div>
          {directTenantError ? (
            <p id={directLookupErrorId} role="alert" className="text-xs font-medium text-danger">
              {copy.errors.DIRECT_TENANT_REQUIRED}
            </p>
          ) : null}
        </form>
      </section>

      {/* 3. 租户只读目录主体（覆盖 loading / not_found / error 500·501 保留筛选原路重试 / empty / ready 桌面语义表+移动卡片） */}
      {effectiveDirectoryState === 'loading' ? (
        <section
          data-tenant-directory-state="loading"
          aria-busy="true"
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="flex items-center gap-3 text-xs text-ink-muted">
            <progress aria-label={copy.states.loadingTitle} className="h-2 w-28 accent-brand" />
            <span>{copy.states.loadingTitle}</span>
          </div>
          <div className="space-y-3">
            {[0, 1, 2].map((idx) => (
              <div key={idx} aria-hidden="true" className="flex items-center justify-between gap-4 rounded-[var(--radius-control)] border border-line p-4">
                <div className="h-4 w-1/3 rounded bg-surface-muted motion-safe:animate-pulse" />
                <div className="h-4 w-1/4 rounded bg-surface-muted motion-safe:animate-pulse" />
                <div className="h-4 w-20 rounded bg-surface-muted motion-safe:animate-pulse" />
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {effectiveDirectoryState === 'not_found' ? (
        <section
          data-tenant-directory-state="not_found"
          data-http-status={directoryHttpStatus ?? 404}
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-warn bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div role="alert" className="space-y-1 rounded-[var(--radius-control)] bg-warn-soft px-4 py-3 text-warn">
            <h2 className="type-h3 font-semibold">{copy.states.notFoundTitle}</h2>
            <p className="text-xs text-ink [overflow-wrap:anywhere]">{copy.states.notFoundBody}</p>
          </div>
          <div>
            <a
              href="/"
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.states.backToOverview}
            </a>
          </div>
        </section>
      ) : null}

      {effectiveDirectoryState === 'error' ? (
        <section
          data-tenant-directory-state="error"
          data-http-status={directoryHttpStatus ?? 500}
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div role="alert" className="space-y-1 rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-danger">
            <h2 className="type-h3 font-semibold">{copy.states.errorTitle}</h2>
            <p className="text-xs [overflow-wrap:anywhere]">{copy.states.errorBody}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              data-tenant-directory-action="retry"
              onClick={() => {
                void loadDirectoryFromApi(activeFilters)
              }}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.states.retryAction}
            </button>
            <a
              href="/"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] px-3 py-2 text-sm font-medium text-brand hover:text-brand-strong"
            >
              {copy.states.backToOverview}
            </a>
          </div>
        </section>
      ) : null}

      {effectiveDirectoryState === 'empty' ? (
        <section
          data-tenant-directory-state="empty"
          className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <h2 className="type-h2 text-ink">{copy.states.emptyTitle}</h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.emptyBody}</p>
        </section>
      ) : null}

      {effectiveDirectoryState === 'ready' ? (
        <section
          data-tenant-directory-state="ready"
          aria-labelledby={directoryHeadingId}
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="min-w-0 space-y-1">
            <h2 id={directoryHeadingId} className="type-h2 text-ink">
              {copy.directory.sectionTitle}
            </h2>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.directory.sectionSubtitle}</p>
          </div>

          {viewportMode !== 'mobile' ? (
            <div className={viewportMode === 'desktop' ? 'overflow-x-auto' : 'hidden overflow-x-auto md:block'}>
              <table className="w-full min-w-0 border-collapse text-left text-xs">
                <caption className="sr-only">{copy.directory.tableCaption}</caption>
                <thead>
                  <tr className="border-b border-line bg-surface-muted text-ink-muted">
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.directory.cols.shortRef}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.directory.cols.merchant}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.directory.cols.accountStatus}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.directory.cols.trustTier}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.directory.cols.walletBalance}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.directory.cols.riskFlags}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.directory.cols.updatedAt}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.directory.cols.actions}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {visibleTenants.map((item) => (
                    <tr key={item.safeKey} data-tenant-row={item.safeKey} className="align-top hover:bg-surface-hover">
                      <td className="px-3 py-3 font-semibold text-ink">{item.shortRef}</td>
                      <td className="min-w-0 px-3 py-3">
                        <p className="font-medium text-ink [overflow-wrap:anywhere]">{item.merchantName}</p>
                        <p className="text-ink-muted [overflow-wrap:anywhere]">{item.primaryDomain}</p>
                      </td>
                      <td className="px-3 py-3">
                        <span
                          className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 font-medium ${
                            item.accountStatus === 'ACTIVE'
                              ? 'bg-ok-soft text-ok'
                              : item.accountStatus === 'FROZEN' || item.accountStatus === 'CLOSED'
                                ? 'bg-danger-soft text-danger'
                                : 'bg-warn-soft text-warn'
                          }`}
                        >
                          {copy.accountStatuses[item.accountStatus]}
                        </span>
                      </td>
                      <td className="px-3 py-3 font-medium text-ink">{copy.trustTiers[item.trustTier]}</td>
                      <td className="px-3 py-3 tabular-nums">
                        {item.wallets.length > 0 ? (
                          <div className="space-y-0.5">
                            {item.wallets.map((w) => (
                              <div key={w.currency} className="font-semibold text-ink [overflow-wrap:anywhere]">
                                {w.formatted}
                              </div>
                            ))}
                          </div>
                        ) : (
                          <span className="text-ink-muted">{copy.directory.walletNotConnected}</span>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex flex-wrap gap-1">
                          {item.riskFlags.map((flag) => (
                            <span
                              key={flag}
                              className={`rounded-[var(--radius-pill)] px-2 py-0.5 font-medium ${
                                flag === 'NONE' ? 'bg-surface-muted text-ink-muted' : 'bg-warn-soft text-warn'
                              }`}
                            >
                              {copy.riskFlags[flag]}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-ink-muted">{item.updatedAtUtc8}</td>
                      <td className="px-3 py-3">
                        <button
                          type="button"
                          data-tenant-action="open-360-dialog"
                          data-tenant-safe-key={item.safeKey}
                          onClick={() => openReasonDialogForTenant(item)}
                          className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
                        >
                          {copy.directory.inspectAction}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {viewportMode !== 'desktop' ? (
            <div className={viewportMode === 'mobile' ? 'space-y-3' : 'space-y-3 md:hidden'}>
              {visibleTenants.map((item) => (
                <article
                  key={item.safeKey}
                  data-mobile-card={item.safeKey}
                  className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-ink-muted">{item.shortRef}</p>
                      <h3 className="type-h3 font-semibold text-ink [overflow-wrap:anywhere]">{item.merchantName}</h3>
                      <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{item.primaryDomain}</p>
                    </div>
                    <span
                      className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${
                        item.accountStatus === 'ACTIVE'
                          ? 'bg-ok-soft text-ok'
                          : item.accountStatus === 'FROZEN' || item.accountStatus === 'CLOSED'
                            ? 'bg-danger-soft text-danger'
                            : 'bg-warn-soft text-warn'
                      }`}
                    >
                      {copy.accountStatuses[item.accountStatus]}
                    </span>
                  </div>

                  <dl className="grid grid-cols-1 gap-2 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <dt className="text-ink-muted">{copy.directory.cols.trustTier}</dt>
                      <dd className="font-medium text-ink">{copy.trustTiers[item.trustTier]}</dd>
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <dt className="text-ink-muted">{copy.directory.cols.walletBalance}</dt>
                      <dd className="font-semibold tabular-nums text-ink">
                        {item.wallets.length > 0 ? item.wallets.map((w) => w.formatted).join(' · ') : copy.directory.walletNotConnected}
                      </dd>
                    </div>
                    <div className="min-w-0 space-y-1">
                      <dt className="text-ink-muted">{copy.directory.cols.riskFlags}</dt>
                      <dd className="flex flex-wrap gap-1">
                        {item.riskFlags.map((flag) => (
                          <span
                            key={flag}
                            className={`rounded-[var(--radius-pill)] px-2 py-0.5 font-medium ${
                              flag === 'NONE' ? 'bg-surface text-ink-muted' : 'bg-warn-soft text-warn'
                            }`}
                          >
                            {copy.riskFlags[flag]}
                          </span>
                        ))}
                      </dd>
                    </div>
                  </dl>

                  <button
                    type="button"
                    data-tenant-action="open-360-dialog"
                    data-tenant-safe-key={item.safeKey}
                    onClick={() => openReasonDialogForTenant(item)}
                    className="ui-interactive ui-press-outline inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
                  >
                    {copy.directory.inspectAction}
                  </button>
                </article>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}

      {/* 4. 租户 360 原生 <dialog> 理由确认闸门与五维只读元数据详情区 */}
      <Tenant360Panel
        copy={copy}
        dialogOpen={dialogOpen}
        dialogSubmitting={dialogSubmitting}
        dialogTarget={dialogTarget}
        onDialogOpenChange={setDialogOpen}
        onConfirmInspection={handleConfirmInspection}
        panelState={panelState}
        activeTarget={activeTarget}
        summary={summary360}
        httpStatus={detailHttpStatus}
        auditHistory={auditHistory}
        onRetryLastInspection={handleRetryLastInspection}
        onAnnounce={setLiveAnnouncement}
        viewportMode={viewportMode}
      />
    </div>
  )
}
