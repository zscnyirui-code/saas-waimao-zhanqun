'use client'

import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { WALLET_METERING_RELOAD_EVENT } from './bank-topup-panel'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import { MeteringReconciliationPanel } from './metering-reconciliation-panel'
import { type PrefillAdjustmentContext, WalletAdjustmentPanel } from './wallet-adjustment-panel'
import {
  buildSnapshotUrlWithFilters,
  canRoleMutateWalletMetering,
  classifyHttpFailureStatus,
  createDefaultWalletMeteringSnapshot,
  isSnapshotEmpty,
  type OpsViewModeState,
  parseWalletMeteringSnapshotPayload,
  WALLET_METERING_SNAPSHOT_ENDPOINT,
  type WalletMeteringFilterParams,
  type WalletMeteringSnapshot,
} from './wallet-metering-model'

export interface WalletMeteringWorkbenchProps {
  readonly locale: string
  readonly currentStaffId: string
  readonly currentStaffRole: string
  readonly viewState?: OpsViewModeState | null
  readonly providerConnected?: boolean
  readonly initialSnapshot?: WalletMeteringSnapshot
  readonly initialFilters?: Partial<WalletMeteringFilterParams>
  readonly autoFetchOnMount?: boolean
  /** 页面用：数据全部来自服务端。首屏先渲染空壳，挂载后读取。 */
  readonly liveData?: boolean
  readonly expectedTotpCode?: string
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowProvider?: () => number
}

export function WalletMeteringWorkbench({
  locale,
  currentStaffId,
  currentStaffRole,
  viewState = null,
  providerConnected = true,
  initialSnapshot,
  initialFilters,
  autoFetchOnMount = false,
  liveData = false,
  expectedTotpCode,
  viewportMode = 'auto',
  nowProvider,
}: WalletMeteringWorkbenchProps) {
  const copy = locale === 'en' ? enCopy : zhCopy
  const serverBacked = autoFetchOnMount || liveData
  const [firstLoadPending, setFirstLoadPending] = useState(liveData && !initialSnapshot && !viewState)
  const filterHeadingId = useId()
  const keywordInputId = useId()
  const periodSelectId = useId()

  const [activeFilters, setActiveFilters] = useState<WalletMeteringFilterParams>(() => ({
    periodMonth: initialFilters?.periodMonth?.trim() || 'ALL',
    keyword: initialFilters?.keyword?.trim() || '',
  }))
  const [draftKeyword, setDraftKeyword] = useState(() => initialFilters?.keyword?.trim() || '')
  const [draftPeriod, setDraftPeriod] = useState(() => initialFilters?.periodMonth?.trim() || 'ALL')

  const [runtimeState, setRuntimeState] = useState<'ready' | OpsViewModeState>(() => {
    if (viewState) return viewState
    if (autoFetchOnMount && !initialSnapshot) return 'loading'
    if (initialSnapshot && isSnapshotEmpty(initialSnapshot)) return 'empty'
    return 'ready'
  })

  const [snapshot, setSnapshot] = useState<WalletMeteringSnapshot>(
    () =>
      initialSnapshot ??
      (serverBacked
        ? // 读取服务端数据的页面在拿到结果前不放任何示例公司。
          { canWrite: false, providerConnected: false, tenants: [], ledgerEntries: [], pendingReviews: [], reconciliationItems: [], monthlyFeeLedger: [] }
        : createDefaultWalletMeteringSnapshot({
            currentRole: currentStaffRole,
            providerConnected,
          })),
  )

  const [prefillContext, setPrefillContext] = useState<PrefillAdjustmentContext | null>(null)
  const [liveAnnouncement, setLiveAnnouncement] = useState('')
  const prefillSeqRef = useRef(0)
  const initialMountFetchedRef = useRef(false)
  const initialFiltersRef = useRef(activeFilters)
  const activeFiltersRef = useRef(activeFilters)
  activeFiltersRef.current = activeFilters

  const loadSnapshotFromApi = useCallback(
    async (filtersToFetch: WalletMeteringFilterParams, background = false) => {
      // 写入后的后台重读不卸载面板，回执与弹窗状态得以保留。
      if (!background) setRuntimeState('loading')
      try {
        const resp = await fetch(buildSnapshotUrlWithFilters(filtersToFetch), {
          method: 'GET',
          headers: { Accept: 'application/json' },
        })
        if (!resp.ok) {
          setRuntimeState(classifyHttpFailureStatus(resp.status))
          return
        }
        const json = (await resp.json()) as unknown
        const parsed = parseWalletMeteringSnapshotPayload(json, {
          currentRole: currentStaffRole,
          forceProviderDisconnected: !providerConnected,
        })
        if (!parsed.ok) {
          setRuntimeState('error')
          return
        }
        setSnapshot(parsed.snapshot)
        // a search or month with no match keeps the page, so the search can be changed
        const filtered = Boolean(filtersToFetch.keyword.trim()) || filtersToFetch.periodMonth !== 'ALL'
        setRuntimeState(!filtered && isSnapshotEmpty(parsed.snapshot) ? 'empty' : 'ready')
      } catch {
        setRuntimeState('error')
      } finally {
        setFirstLoadPending(false)
      }
    },
    [currentStaffRole, providerConnected],
  )

  useEffect(() => {
    if (!serverBacked || viewState || initialSnapshot) return
    if (initialMountFetchedRef.current) return
    initialMountFetchedRef.current = true
    void loadSnapshotFromApi(initialFiltersRef.current, liveData)
  }, [serverBacked, liveData, viewState, initialSnapshot, loadSnapshotFromApi])

  useEffect(() => {
    if (!serverBacked || typeof window === 'undefined') return
    const onExternalReload = () => {
      void loadSnapshotFromApi(activeFiltersRef.current, true)
    }
    window.addEventListener(WALLET_METERING_RELOAD_EVENT, onExternalReload)
    return () => {
      window.removeEventListener(WALLET_METERING_RELOAD_EVENT, onExternalReload)
    }
  }, [serverBacked, loadSnapshotFromApi])

  const onReload = serverBacked ? () => loadSnapshotFromApi(activeFilters, true) : undefined
  const effectiveState = viewState ?? runtimeState
  const canWrite = canRoleMutateWalletMetering(currentStaffRole) && snapshot.canWrite

  function handleFilterSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const nextFilters: WalletMeteringFilterParams = {
      periodMonth: draftPeriod,
      keyword: draftKeyword.trim(),
    }
    setActiveFilters(nextFilters)
    setLiveAnnouncement(copy.liveAnnouncer.filterApplied)
    if (serverBacked) {
      void loadSnapshotFromApi(nextFilters)
    }
  }

  function handleFilterReset() {
    const resetFilters: WalletMeteringFilterParams = { periodMonth: 'ALL', keyword: '' }
    setDraftPeriod('ALL')
    setDraftKeyword('')
    setActiveFilters(resetFilters)
    setLiveAnnouncement(copy.liveAnnouncer.filterApplied)
    if (serverBacked) {
      void loadSnapshotFromApi(resetFilters)
    }
  }

  if (effectiveState === 'loading') {
    return (
      <section
        data-wallet-metering-state="loading"
        aria-busy="true"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="flex items-center gap-3 text-xs text-ink-muted">
          <progress aria-label={copy.states.loadingTitle} className="h-2 w-28 accent-brand" />
          <span>{copy.states.loadingTitle}</span>
        </div>
        <div className="space-y-3">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} aria-hidden="true" className="flex items-center justify-between gap-4 rounded-[var(--radius-control)] border border-line p-4">
              <div className="h-4 w-1/3 rounded bg-surface-muted motion-safe:animate-pulse" />
              <div className="h-4 w-1/4 rounded bg-surface-muted motion-safe:animate-pulse" />
              <div className="h-4 w-20 rounded bg-surface-muted motion-safe:animate-pulse" />
            </div>
          ))}
        </div>
      </section>
    )
  }

  if (effectiveState === 'not_connected') {
    return (
      <section
        data-wallet-metering-state="not_connected"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <h2 className="type-h2 text-ink">{copy.states.notConnectedTitle}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.notConnectedBody}</p>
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

  if (effectiveState === 'forbidden') {
    return (
      <section
        data-wallet-metering-state="forbidden"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-warn bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <h2 className="type-h2 text-ink">{copy.states.forbiddenTitle}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.forbiddenBody}</p>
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

  if (effectiveState === 'error') {
    return (
      <section
        data-wallet-metering-state="error"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div role="alert" className="space-y-1 rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-danger">
          <h2 className="type-h3 font-semibold">{copy.states.errorTitle}</h2>
          <p className="text-xs [overflow-wrap:anywhere]">{copy.states.errorBody}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-wallet-metering-action="retry"
            onClick={() => {
              void loadSnapshotFromApi(activeFilters)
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
    )
  }

  if (effectiveState === 'empty') {
    return (
      <section
        data-wallet-metering-state="empty"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <h2 className="type-h2 text-ink">{copy.states.emptyTitle}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.emptyBody}</p>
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

  // finance confirms bank top-ups in the panel above (R-046) while the forms below stay closed to it
  const isFinance = currentStaffRole.trim().toUpperCase() === 'FINANCE_OPS'
  const bannerTitle = isFinance ? copy.states.financeBannerTitle : copy.states.readonlyBannerTitle
  const bannerBody = isFinance ? copy.states.financeBannerBody : copy.states.readonlyBannerBody

  const availablePeriods = Array.from(
    new Set([
      ...(activeFilters.periodMonth !== 'ALL' ? [activeFilters.periodMonth] : []),
      ...snapshot.reconciliationItems.map((i) => i.periodMonth),
      ...snapshot.monthlyFeeLedger.map((r) => r.periodMonth),
    ]),
  ).sort((a, b) => b.localeCompare(a))

  return (
    <div data-wallet-metering-state="ready" className="min-w-0 space-y-6">
      <div aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </div>

      <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.page.subtitle}</p>

      {!firstLoadPending && (activeFilters.keyword.trim() || activeFilters.periodMonth !== 'ALL') && isSnapshotEmpty(snapshot) ? (
        <p data-wallet-metering-no-match="" role="status" className="rounded-[var(--radius-control)] border border-line bg-surface px-4 py-3 text-sm text-ink">
          {copy.states.noMatch}
        </p>
      ) : null}

      {firstLoadPending ? (
        <div aria-busy="true" className="flex items-center gap-3 text-xs text-ink-muted">
          <progress aria-label={copy.states.loadingTitle} className="h-2 w-28 accent-brand" />
          <span>{copy.states.loadingTitle}</span>
        </div>
      ) : null}

      {!canWrite && !firstLoadPending ? (
        <section
          data-readonly-guard="true"
          aria-label={bannerTitle}
          className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-warn bg-warn-soft px-4 py-3"
        >
          <h2 className="type-h3 text-warn">{bannerTitle}</h2>
          <p className="text-xs text-ink [overflow-wrap:anywhere]">{bannerBody}</p>
        </section>
      ) : null}

      <search className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <form method="GET" action={WALLET_METERING_SNAPSHOT_ENDPOINT} aria-labelledby={filterHeadingId} onSubmit={handleFilterSubmit} className="space-y-3">
          <h2 id={filterHeadingId} className="type-h3 text-ink">
            {copy.filters.heading}
          </h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="min-w-0 space-y-1">
              <label htmlFor={keywordInputId} className="block text-xs font-medium text-ink">
                {copy.filters.keywordLabel}
              </label>
              <input
                id={keywordInputId}
                name="keyword"
                type="search"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={draftKeyword}
                placeholder={copy.filters.keywordPlaceholder}
                onChange={(e) => setDraftKeyword(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              />
            </div>

            <div className="min-w-0 space-y-1">
              <label htmlFor={periodSelectId} className="block text-xs font-medium text-ink">
                {copy.filters.periodMonthLabel}
              </label>
              <select
                id={periodSelectId}
                name="periodMonth"
                value={draftPeriod}
                onChange={(e) => setDraftPeriod(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                <option value="ALL">{copy.filters.allPeriodsOption}</option>
                {availablePeriods.map((period) => (
                  <option key={period} value={period}>
                    {period}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-end gap-2">
              <button
                type="submit"
                className="ui-interactive ui-press-primary inline-flex min-h-11 flex-1 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {copy.filters.applyButton}
              </button>
              <button
                type="button"
                onClick={handleFilterReset}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {copy.filters.resetButton}
              </button>
            </div>
          </div>
        </form>
      </search>

      <WalletAdjustmentPanel
        copy={copy}
        snapshot={snapshot}
        canWrite={canWrite}
        currentStaffId={currentStaffId}
        currentStaffRole={currentStaffRole}
        expectedTotpCode={expectedTotpCode}
        viewportMode={viewportMode}
        prefillContext={prefillContext}
        nowProvider={nowProvider}
        onSnapshotChange={setSnapshot}
        onAnnounce={setLiveAnnouncement}
        onReload={onReload}
      />

      <MeteringReconciliationPanel
        copy={copy}
        snapshot={snapshot}
        filters={activeFilters}
        canWrite={canWrite}
        currentStaffId={currentStaffId}
        currentStaffRole={currentStaffRole}
        viewportMode={viewportMode}
        nowProvider={nowProvider}
        onSnapshotChange={setSnapshot}
        onTransferToAdjust={(item, amountMajor) => {
          prefillSeqRef.current += 1
          setPrefillContext({
            nonce: prefillSeqRef.current,
            tenantSafeKey: item.tenantSafeKey,
            amountMajor,
            suggestedReason: `${item.billingDate} ${item.providerCode} (${item.shortRef})`,
          })
        }}
        onAnnounce={setLiveAnnouncement}
        onReload={onReload}
      />
    </div>
  )
}
