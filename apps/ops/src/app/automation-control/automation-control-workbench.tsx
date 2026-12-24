'use client'

import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import {
  AUTOMATION_INDUSTRY_CODES,
  AUTOMATION_SNAPSHOT_ENDPOINT,
  type AutomationControlSnapshot,
  type AutomationFilterParams,
  buildSnapshotUrlWithFilters,
  canRoleMutateAutomation,
  classifyHttpFailureStatus,
  createDefaultAutomationSnapshot,
  isAutomationSnapshotEmpty,
  type OpsViewModeState,
  parseAutomationControlSnapshotPayload,
} from './automation-control-model'
import { AutomationPausePanel } from './automation-pause-panel'
import { AutomationResumePanel } from './automation-resume-panel'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'

export interface AutomationControlWorkbenchProps {
  readonly locale: string
  readonly currentStaffId: string
  readonly currentStaffRole: string
  readonly viewState?: OpsViewModeState | null
  readonly initialSnapshot?: AutomationControlSnapshot
  readonly initialFilters?: Partial<AutomationFilterParams>
  readonly autoFetchOnMount?: boolean
  /** The real page: the panels start with nothing in them, read the database and re-read it after every write. */
  readonly live?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowProvider?: () => number
  readonly onSnapshotUpdate?: (next: AutomationControlSnapshot) => void
}

export function AutomationControlWorkbench({
  locale,
  currentStaffId,
  currentStaffRole,
  viewState = null,
  initialSnapshot,
  initialFilters,
  autoFetchOnMount = false,
  live = false,
  viewportMode = 'auto',
  nowProvider,
  onSnapshotUpdate,
}: AutomationControlWorkbenchProps) {
  const copy = locale === 'en' ? enCopy : zhCopy
  const filterHeadingId = useId()
  const keywordInputId = useId()
  const industrySelectId = useId()

  const [activeFilters, setActiveFilters] = useState<AutomationFilterParams>(() => ({
    industry: initialFilters?.industry?.trim() || 'ALL',
    keyword: initialFilters?.keyword?.trim() || '',
  }))
  const [draftKeyword, setDraftKeyword] = useState(() => initialFilters?.keyword?.trim() || '')
  const [draftIndustry, setDraftIndustry] = useState(() => initialFilters?.industry?.trim() || 'ALL')

  const [runtimeState, setRuntimeState] = useState<'ready' | OpsViewModeState>(() => {
    if (viewState) return viewState
    if (autoFetchOnMount && !initialSnapshot) return 'loading'
    if (initialSnapshot && isAutomationSnapshotEmpty(initialSnapshot)) return 'empty'
    return 'ready'
  })

  const [snapshot, setSnapshot] = useState<AutomationControlSnapshot>(
    () =>
      initialSnapshot ??
      // A live page starts empty: it must never show the built-in sample tenants
      (live || autoFetchOnMount
        ? { ...createDefaultAutomationSnapshot({ currentRole: currentStaffRole }), tenants: [], pauseReceipts: [], delayedResumes: [] }
        : createDefaultAutomationSnapshot({ currentRole: currentStaffRole })),
  )

  const [liveAnnouncement, setLiveAnnouncement] = useState('')
  const [firstReadPending, setFirstReadPending] = useState(live)
  const initialMountFetchedRef = useRef(false)
  const initialFiltersRef = useRef(activeFilters)

  const applySnapshotChange = useCallback(
    (next: AutomationControlSnapshot) => {
      setSnapshot(next)
      onSnapshotUpdate?.(next)
    },
    [onSnapshotUpdate],
  )

  const loadSnapshotFromApi = useCallback(
    async (filtersToFetch: AutomationFilterParams, keepPanels = false) => {
      // After a write the panels stay mounted, so their receipts and form state survive the reload
      if (!keepPanels) setRuntimeState('loading')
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
        const parsed = parseAutomationControlSnapshotPayload(json, {
          currentRole: currentStaffRole,
        })
        if (!parsed.ok) {
          setRuntimeState('error')
          return
        }
        applySnapshotChange(parsed.snapshot)
        setRuntimeState(isAutomationSnapshotEmpty(parsed.snapshot) ? 'empty' : 'ready')
      } catch {
        setRuntimeState('error')
      }
    },
    [applySnapshotChange, currentStaffRole],
  )

  useEffect(() => {
    if (!(autoFetchOnMount || live) || viewState || initialSnapshot) return
    if (initialMountFetchedRef.current) return
    initialMountFetchedRef.current = true
    void loadSnapshotFromApi(initialFiltersRef.current, live).finally(() => setFirstReadPending(false))
  }, [autoFetchOnMount, live, viewState, initialSnapshot, loadSnapshotFromApi])

  const effectiveState = viewState ?? runtimeState
  const reloadAfterWrite = live ? () => loadSnapshotFromApi(activeFilters, true) : undefined
  const canWrite = canRoleMutateAutomation(currentStaffRole) && snapshot.canWrite

  function handleFilterSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const nextFilters: AutomationFilterParams = {
      industry: draftIndustry,
      keyword: draftKeyword.trim(),
    }
    setActiveFilters(nextFilters)
    setLiveAnnouncement(copy.liveAnnouncer.filterApplied)
    if (autoFetchOnMount || live) {
      void loadSnapshotFromApi(nextFilters)
    }
  }

  function handleFilterReset() {
    const resetFilters: AutomationFilterParams = { industry: 'ALL', keyword: '' }
    setDraftIndustry('ALL')
    setDraftKeyword('')
    setActiveFilters(resetFilters)
    setLiveAnnouncement(copy.liveAnnouncer.filterApplied)
    if (autoFetchOnMount || live) {
      void loadSnapshotFromApi(resetFilters)
    }
  }

  if (effectiveState === 'loading') {
    return (
      <section
        data-automation-state="loading"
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
        data-automation-state="not_connected"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <h2 className="type-h2 text-ink">{copy.states.notConnectedTitle}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.notConnectedBody}</p>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-automation-action="retry"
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

  if (effectiveState === 'forbidden') {
    return (
      <section
        data-automation-state="forbidden"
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
        data-automation-state="error"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div role="alert" className="space-y-1 rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-danger">
          <h2 className="type-h3 font-semibold">{copy.states.errorTitle}</h2>
          <p className="text-xs [overflow-wrap:anywhere]">{copy.states.errorBody}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-automation-action="retry"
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
        data-automation-state="empty"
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

  return (
    <div data-automation-state="ready" className="min-w-0 space-y-6">
      <div aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </div>

      {firstReadPending ? (
        <p data-automation-first-read="" className="flex items-center gap-3 text-xs text-ink-muted">
          <progress aria-label={copy.states.loadingTitle} className="h-2 w-28 accent-brand" />
          <span>{copy.states.loadingTitle}</span>
        </p>
      ) : null}

      <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.page.subtitle}</p>

      {!canWrite ? (
        <section
          data-readonly-guard="true"
          aria-label={copy.states.readonlyBannerTitle}
          className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-warn bg-warn-soft px-4 py-3"
        >
          <h2 className="type-h3 text-warn">{copy.states.readonlyBannerTitle}</h2>
          <p className="text-xs text-ink [overflow-wrap:anywhere]">{copy.states.readonlyBannerBody}</p>
        </section>
      ) : null}

      <search className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <form method="GET" action={AUTOMATION_SNAPSHOT_ENDPOINT} aria-labelledby={filterHeadingId} onSubmit={handleFilterSubmit} className="space-y-3">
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
              <label htmlFor={industrySelectId} className="block text-xs font-medium text-ink">
                {copy.filters.industryLabel}
              </label>
              <select
                id={industrySelectId}
                name="industry"
                value={draftIndustry}
                onChange={(e) => setDraftIndustry(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                <option value="ALL">{copy.filters.allIndustriesOption}</option>
                {AUTOMATION_INDUSTRY_CODES.map((ind) => (
                  <option key={ind} value={ind}>
                    {copy.industries[ind]}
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

      <AutomationPausePanel
        reloadAfterWrite={reloadAfterWrite}
        copy={copy}
        snapshot={snapshot}
        filters={activeFilters}
        canWrite={canWrite}
        currentStaffId={currentStaffId}
        currentStaffRole={currentStaffRole}
        viewportMode={viewportMode}
        nowProvider={nowProvider}
        onSnapshotChange={applySnapshotChange}
        onAnnounce={setLiveAnnouncement}
      />

      <AutomationResumePanel
        reloadAfterWrite={reloadAfterWrite}
        copy={copy}
        snapshot={snapshot}
        canWrite={canWrite}
        currentStaffId={currentStaffId}
        currentStaffRole={currentStaffRole}
        viewportMode={viewportMode}
        nowProvider={nowProvider}
        onSnapshotChange={applySnapshotChange}
        onAnnounce={setLiveAnnouncement}
      />
    </div>
  )
}
