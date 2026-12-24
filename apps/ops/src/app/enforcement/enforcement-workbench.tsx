'use client'

import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { EnforcementClosurePanel } from './enforcement-closure-panel'
import {
  buildSnapshotUrlWithFilters,
  canRoleMutateEnforcement,
  classifyHttpFailureStatus,
  createDefaultEnforcementSnapshot,
  ENFORCEMENT_POLICY_CODES,
  ENFORCEMENT_SNAPSHOT_ENDPOINT,
  type EnforcementFilterParams,
  type EnforcementSnapshot,
  isEnforcementSnapshotEmpty,
  type OpsViewModeState,
  parseEnforcementSnapshotPayload,
} from './enforcement-model'
import { EnforcementTriagePanel } from './enforcement-triage-panel'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'

export interface EnforcementWorkbenchProps {
  readonly locale: string
  readonly currentStaffId: string
  readonly currentStaffRole: string
  readonly viewState?: OpsViewModeState | null
  readonly initialSnapshot?: EnforcementSnapshot
  readonly initialFilters?: Partial<EnforcementFilterParams>
  readonly autoFetchOnMount?: boolean
  /** The real page: the panels start with nothing in them, read the database and re-read it after every write. */
  readonly live?: boolean
  readonly expectedTotpCode?: string
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowProvider?: () => number
  readonly onSnapshotUpdate?: (next: EnforcementSnapshot) => void
}

export function EnforcementWorkbench({
  locale,
  currentStaffId,
  currentStaffRole,
  viewState = null,
  initialSnapshot,
  initialFilters,
  autoFetchOnMount = false,
  live = false,
  expectedTotpCode,
  viewportMode = 'auto',
  nowProvider,
  onSnapshotUpdate,
}: EnforcementWorkbenchProps) {
  const copy = locale === 'en' ? enCopy : zhCopy
  const filterHeadingId = useId()
  const keywordInputId = useId()
  const categorySelectId = useId()

  const [activeFilters, setActiveFilters] = useState<EnforcementFilterParams>(() => ({
    category: initialFilters?.category?.trim() || 'ALL',
    keyword: initialFilters?.keyword?.trim() || '',
  }))
  const [draftKeyword, setDraftKeyword] = useState(() => initialFilters?.keyword?.trim() || '')
  const [draftCategory, setDraftCategory] = useState(() => initialFilters?.category?.trim() || 'ALL')

  const [runtimeState, setRuntimeState] = useState<'ready' | OpsViewModeState>(() => {
    if (viewState) return viewState
    if (autoFetchOnMount && !initialSnapshot) return 'loading'
    if (initialSnapshot && isEnforcementSnapshotEmpty(initialSnapshot)) return 'empty'
    return 'ready'
  })

  const [snapshot, setSnapshot] = useState<EnforcementSnapshot>(
    () =>
      initialSnapshot ??
      // A live page starts empty: it must never show the built-in sample tenants
      (live || autoFetchOnMount
        ? { ...createDefaultEnforcementSnapshot({ currentRole: currentStaffRole }), tenants: [], queueItems: [], activeActions: [], pendingReviews: [] }
        : createDefaultEnforcementSnapshot({ currentRole: currentStaffRole })),
  )

  const [liveAnnouncement, setLiveAnnouncement] = useState('')
  const [firstReadPending, setFirstReadPending] = useState(live)
  const initialMountFetchedRef = useRef(false)
  const initialFiltersRef = useRef(activeFilters)

  const applySnapshotChange = useCallback(
    (next: EnforcementSnapshot) => {
      setSnapshot(next)
      onSnapshotUpdate?.(next)
    },
    [onSnapshotUpdate],
  )

  const loadSnapshotFromApi = useCallback(
    async (filtersToFetch: EnforcementFilterParams, keepPanels = false) => {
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
        const parsed = parseEnforcementSnapshotPayload(json, {
          currentRole: currentStaffRole,
        })
        if (!parsed.ok) {
          setRuntimeState('error')
          return
        }
        applySnapshotChange(parsed.snapshot)
        setRuntimeState(isEnforcementSnapshotEmpty(parsed.snapshot) ? 'empty' : 'ready')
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
  const canWrite = canRoleMutateEnforcement(currentStaffRole) && snapshot.canWrite

  function handleFilterSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const nextFilters: EnforcementFilterParams = {
      category: draftCategory,
      keyword: draftKeyword.trim(),
    }
    setActiveFilters(nextFilters)
    setLiveAnnouncement(copy.liveAnnouncer.filterApplied)
    if (autoFetchOnMount || live) {
      void loadSnapshotFromApi(nextFilters)
    }
  }

  function handleFilterReset() {
    const resetFilters: EnforcementFilterParams = { category: 'ALL', keyword: '' }
    setDraftCategory('ALL')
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
        data-enforcement-state="loading"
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
        data-enforcement-state="not_connected"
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
        data-enforcement-state="forbidden"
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
        data-enforcement-state="error"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div role="alert" className="space-y-1 rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-danger">
          <h2 className="type-h3 font-semibold">{copy.states.errorTitle}</h2>
          <p className="text-xs [overflow-wrap:anywhere]">{copy.states.errorBody}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-enforcement-action="retry"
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
        data-enforcement-state="empty"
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
    <div data-enforcement-state="ready" className="min-w-0 space-y-6">
      <div aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </div>

      {firstReadPending ? (
        <p data-enforcement-first-read="" className="flex items-center gap-3 text-xs text-ink-muted">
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
        <form method="GET" action={ENFORCEMENT_SNAPSHOT_ENDPOINT} aria-labelledby={filterHeadingId} onSubmit={handleFilterSubmit} className="space-y-3">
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
              <label htmlFor={categorySelectId} className="block text-xs font-medium text-ink">
                {copy.filters.categoryLabel}
              </label>
              <select
                id={categorySelectId}
                name="category"
                value={draftCategory}
                onChange={(e) => setDraftCategory(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                <option value="ALL">{copy.filters.allCategoriesOption}</option>
                {ENFORCEMENT_POLICY_CODES.map((code) => (
                  <option key={code} value={code}>
                    {code} · {copy.categories[code]}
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

      <EnforcementTriagePanel
        reloadAfterWrite={reloadAfterWrite}
        copy={copy}
        snapshot={snapshot}
        filters={activeFilters}
        canWrite={canWrite}
        currentStaffId={currentStaffId}
        currentStaffRole={currentStaffRole}
        expectedTotpCode={expectedTotpCode}
        viewportMode={viewportMode}
        nowProvider={nowProvider}
        onSnapshotChange={applySnapshotChange}
        onAnnounce={setLiveAnnouncement}
      />

      <EnforcementClosurePanel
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
    </div>
  )
}
