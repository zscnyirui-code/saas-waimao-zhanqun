'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { SkeletonCard, SkeletonLine, SkeletonTable } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { type MetaDialogServerFeedback, PageMetaEditDialog } from './page-meta-edit-dialog'
import {
  evaluatePagesActorAccess,
  filterSitePages,
  type NormalizedAnalyticsConsentSnapshot,
  type NormalizedPageMeta,
  type NormalizedPagesWorkspaceSnapshot,
  type NormalizedSitePageRow,
  normalizeAnalyticsSettingsPayload,
  normalizePagesWorkspacePayload,
  SITE_PAGES_LIVE_ENDPOINTS,
} from './site-pages-live-model'

export interface SitePagesLiveWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: unknown
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
}

function formatTemplate(template: string, vars: Readonly<Record<string, string | number>>): string {
  let out = template
  for (const [key, value] of Object.entries(vars)) {
    out = out.replaceAll(`{${key}}`, String(value))
  }
  return out
}

async function safeReadJson(res: Response): Promise<unknown> {
  try {
    return await res.json()
  } catch {
    return null
  }
}

function publishStatusBadgeClass(status: NormalizedSitePageRow['publishStatus']): string {
  if (status === 'published') return 'border-ok/30 bg-ok-soft text-ok'
  if (status === 'modified') return 'border-warn/30 bg-warn-soft text-warn'
  return 'border-line bg-surface-muted text-ink-muted'
}

function localeBadgeClass(status: 'up_to_date' | 'stale' | 'draft'): string {
  if (status === 'up_to_date') return 'border-brand/25 bg-brand-soft text-brand'
  if (status === 'stale') return 'border-warn/30 bg-warn-soft text-warn'
  return 'border-line bg-canvas text-ink-muted'
}

export function SitePagesLiveWorkbench({ locale, initialSnapshot, autoFetch, viewportMode = 'auto' }: SitePagesLiveWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const baseId = useId()
  const searchInputId = `${baseId}-page-search`
  const filterFormHeadingId = `${baseId}-filter-heading`

  const shouldAutoFetch = autoFetch ?? initialSnapshot === undefined
  const initialNormalized = useMemo<NormalizedPagesWorkspaceSnapshot | null>(
    () => (initialSnapshot !== undefined ? normalizePagesWorkspacePayload(initialSnapshot, locale) : null),
    [initialSnapshot, locale],
  )

  const [pagesPhase, setPagesPhase] = useState<'loading' | 'ready' | 'error' | 'unconnected'>(
    initialNormalized ? 'ready' : shouldAutoFetch ? 'loading' : 'unconnected',
  )
  const [snapshot, setSnapshot] = useState<NormalizedPagesWorkspaceSnapshot>(() => initialNormalized ?? normalizePagesWorkspacePayload({ pages: [] }, locale))
  const [forbidden403, setForbidden403] = useState(false)

  // 搜索与状态筛选
  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'draft'>('all')
  const [searchQuery, setSearchQuery] = useState('')

  // 站点统计与买家同意横幅联动卡独立状态
  const [analyticsPhase, setAnalyticsPhase] = useState<'loading' | 'ready' | 'error' | 'unconnected'>(shouldAutoFetch ? 'loading' : 'unconnected')
  const [analyticsSnapshot, setAnalyticsSnapshot] = useState<NormalizedAnalyticsConsentSnapshot | null>(null)

  // 原生 <dialog> 页面设置状态
  const [editingPageId, setEditingPageId] = useState<string | null>(null)
  const [savingMeta, setSavingMeta] = useState(false)
  const [metaFeedback, setMetaFeedback] = useState<MetaDialogServerFeedback>({ kind: 'none' })
  const [savedBannerMessage, setSavedBannerMessage] = useState<string | null>(null)

  const pagesReqSeqRef = useRef(0)
  const analyticsReqSeqRef = useRef(0)

  useEffect(() => {
    if (initialSnapshot !== undefined) {
      const normalized = normalizePagesWorkspacePayload(initialSnapshot, locale)
      setSnapshot(normalized)
      setForbidden403(false)
      setPagesPhase('ready')
      if (!shouldAutoFetch) {
        setAnalyticsPhase('unconnected')
      }
    }
  }, [initialSnapshot, locale, shouldAutoFetch])

  const fetchAnalyticsSettings = useCallback(async (targetSiteId: string | null) => {
    if (!targetSiteId || typeof fetch !== 'function') {
      setAnalyticsSnapshot(null)
      setAnalyticsPhase('unconnected')
      return
    }
    const seq = ++analyticsReqSeqRef.current
    setAnalyticsPhase('loading')
    try {
      const res = await fetch(SITE_PAGES_LIVE_ENDPOINTS.siteAnalyticsSettings(targetSiteId), {
        method: 'GET',
        cache: 'no-store',
        headers: { accept: 'application/json' },
      })
      if (seq !== analyticsReqSeqRef.current) return
      if (res.status === 404 || res.status === 501) {
        setAnalyticsSnapshot(null)
        setAnalyticsPhase('unconnected')
        return
      }
      if (!res.ok) {
        setAnalyticsPhase('error')
        return
      }
      const payload = await safeReadJson(res)
      if (seq !== analyticsReqSeqRef.current) return
      const parsed = normalizeAnalyticsSettingsPayload(payload)
      if (!parsed) {
        setAnalyticsPhase('unconnected')
        return
      }
      setAnalyticsSnapshot(parsed)
      setAnalyticsPhase('ready')
    } catch {
      if (seq !== analyticsReqSeqRef.current) return
      setAnalyticsPhase('error')
    }
  }, [])

  const fetchPagesInventory = useCallback(
    async (opts?: { readonly silent?: boolean; readonly reloadAnalytics?: boolean }) => {
      if (typeof fetch !== 'function') {
        setPagesPhase('unconnected')
        setAnalyticsPhase('unconnected')
        return
      }
      const seq = ++pagesReqSeqRef.current
      if (!opts?.silent) {
        setPagesPhase('loading')
      }
      try {
        const res = await fetch(SITE_PAGES_LIVE_ENDPOINTS.pagesList, {
          method: 'GET',
          cache: 'no-store',
          headers: { accept: 'application/json' },
        })
        if (seq !== pagesReqSeqRef.current) return
        const payload = await safeReadJson(res)
        if (seq !== pagesReqSeqRef.current) return

        if (res.status === 404 || res.status === 501) {
          setPagesPhase('unconnected')
          setAnalyticsPhase('unconnected')
          return
        }
        if (res.status === 403) {
          setForbidden403(true)
          const normalized403 = normalizePagesWorkspacePayload(payload ?? { pages: [] }, locale)
          setSnapshot(normalized403)
          setPagesPhase('ready')
          if (opts?.reloadAnalytics !== false) {
            void fetchAnalyticsSettings(normalized403.overview.siteId)
          }
          return
        }
        if (!res.ok) {
          if (!opts?.silent) {
            setPagesPhase('error')
          }
          return
        }

        const normalized = normalizePagesWorkspacePayload(payload, locale)
        setSnapshot(normalized)
        setPagesPhase('ready')
        if (opts?.reloadAnalytics !== false) {
          void fetchAnalyticsSettings(normalized.overview.siteId)
        }
      } catch {
        if (seq !== pagesReqSeqRef.current) return
        if (!opts?.silent) {
          setPagesPhase('error')
        }
      }
    },
    [fetchAnalyticsSettings, locale],
  )

  useEffect(() => {
    if (shouldAutoFetch) {
      void fetchPagesInventory({ reloadAnalytics: true })
    }
  }, [shouldAutoFetch, fetchPagesInventory])

  const effectiveAccess = useMemo(
    () =>
      evaluatePagesActorAccess({
        actorRole: snapshot.access.actorRole,
        canEditPages: snapshot.access.canEditPageMeta,
        forbidden403,
      }),
    [snapshot.access.actorRole, snapshot.access.canEditPageMeta, forbidden403],
  )

  const visiblePages = useMemo(() => filterSitePages(snapshot.pages, { status: statusFilter, query: searchQuery }), [snapshot.pages, statusFilter, searchQuery])

  const editingPage = useMemo(() => (editingPageId ? (snapshot.pages.find((p) => p.id === editingPageId) ?? null) : null), [editingPageId, snapshot.pages])

  const openEditDialogForPage = (pageId: string) => {
    if (!effectiveAccess.canEditPageMeta) return
    setSavedBannerMessage(null)
    setMetaFeedback({ kind: 'none' })
    setEditingPageId(pageId)
  }

  const handleSavePageMeta = async (cleaned: NormalizedPageMeta) => {
    if (!editingPage || !effectiveAccess.canEditPageMeta || typeof fetch !== 'function') return
    setSavingMeta(true)
    setMetaFeedback({ kind: 'none' })
    try {
      const res = await fetch(SITE_PAGES_LIVE_ENDPOINTS.pageMeta(editingPage.id), {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          expectedVersion: editingPage.version,
          title: cleaned.title,
          description: cleaned.description,
          ogImageRef: cleaned.ogImageRef,
          noindex: cleaned.noindex,
        }),
      })

      if (res.status === 403) {
        setForbidden403(true)
        setEditingPageId(null)
        setMetaFeedback({ kind: 'none' })
        return
      }
      if (res.status === 409) {
        setMetaFeedback({ kind: 'conflict-409' })
        return
      }
      if (!res.ok) {
        setMetaFeedback({ kind: 'error-retryable' })
        return
      }

      setEditingPageId(null)
      setMetaFeedback({ kind: 'none' })
      setSavedBannerMessage(formatTemplate(copy.inventory.savedBanner, { title: cleaned.title }))
      await fetchPagesInventory({ silent: true, reloadAnalytics: false })
    } catch {
      setMetaFeedback({ kind: 'error-retryable' })
    } finally {
      setSavingMeta(false)
    }
  }

  const handleReloadLatestForConflict = async () => {
    await fetchPagesInventory({ silent: true, reloadAnalytics: false })
    setMetaFeedback({ kind: 'none' })
  }

  const formatLocaleLabel = (code: string): string => {
    const dict = copy.inventory.localeNames as Readonly<Record<string, string>>
    return dict[code] ?? code.toUpperCase()
  }

  const formatIndustryLabel = (key: string | null): string => {
    if (!key) return copy.theme.industries.general
    const dict = copy.theme.industries as Readonly<Record<string, string>>
    return dict[key] ?? key
  }

  const showDesktopTable = viewportMode === 'desktop' || viewportMode === 'auto'
  const showMobileCards = viewportMode === 'mobile' || viewportMode === 'auto'

  const { overview } = snapshot

  return (
    <div data-workbench-state={pagesPhase} data-viewport-mode={viewportMode} className="min-w-0 space-y-6">
      {effectiveAccess.isReadOnly ? (
        <aside
          data-readonly-notice="true"
          className="flex items-start gap-3 rounded-[var(--radius-card)] border border-info/30 bg-info-soft p-4 text-sm text-ink"
        >
          <span aria-hidden="true" className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-surface text-info">
            <Icon name="clock" size={14} />
          </span>
          <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
            <p className="font-semibold text-info">{copy.states.readOnlyTitle}</p>
            <p className="text-ink-muted">{copy.states.readOnlyDescription}</p>
          </div>
        </aside>
      ) : null}

      {savedBannerMessage ? (
        <div
          role="status"
          data-meta-saved-receipt="true"
          className="flex items-center gap-2.5 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft px-4 py-3 text-sm font-medium text-ok"
        >
          <Icon name="check" size={16} />
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{savedBannerMessage}</span>
        </div>
      ) : null}

      {/* 1. 站点运行与交付维护总览栏（未接入项诚实展示「待接入」，绝不伪造为 0） */}
      <section
        data-site-overview-bar="true"
        aria-labelledby={`${baseId}-overview-heading`}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1">
          <h2 id={`${baseId}-overview-heading`} className="type-h2 text-ink">
            {copy.overview.sectionTitle}
          </h2>
          <p className="type-body text-ink-muted">{copy.overview.sectionSubtitle}</p>
        </div>

        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {/* 当前线上版本 */}
          <article
            data-overview-metric="live-version"
            data-metric-state={overview.liveVersion.state}
            className="flex min-w-0 flex-col justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
          >
            <div className="min-w-0 space-y-1">
              <p className="text-xs font-medium text-ink-muted">{copy.overview.liveVersionLabel}</p>
              <p data-metric-value="true" className="text-base font-semibold text-ink [overflow-wrap:anywhere]">
                {overview.liveVersion.state === 'unconnected'
                  ? copy.overview.unconnectedBadge
                  : overview.liveVersion.value === 'unpublished'
                    ? copy.overview.liveVersionUnpublished
                    : formatTemplate(copy.overview.liveVersionPrefix, { version: overview.liveVersion.value })}
              </p>
            </div>
            <Link href="/site/releases" className="ui-interactive inline-flex min-h-11 items-center gap-1 text-xs font-medium text-brand hover:underline">
              <span>{copy.overview.liveVersionAction}</span>
              <Icon name="chevronRight" size={14} />
            </Link>
          </article>

          {/* 待发布草稿页数 */}
          <article
            data-overview-metric="pending-drafts"
            data-metric-state={overview.pendingDraftPages.state}
            className="flex min-w-0 flex-col justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
          >
            <div className="min-w-0 space-y-1">
              <p className="text-xs font-medium text-ink-muted">{copy.overview.pendingDraftsLabel}</p>
              <p data-metric-value="true" className="text-base font-semibold text-ink [overflow-wrap:anywhere]">
                {overview.pendingDraftPages.state === 'unconnected'
                  ? copy.overview.unconnectedBadge
                  : overview.pendingDraftPages.value === 0
                    ? copy.overview.pendingDraftsZero
                    : formatTemplate(copy.overview.pendingDraftsUnit, { count: overview.pendingDraftPages.value })}
              </p>
            </div>
            <p className="flex min-h-6 items-center text-xs text-ink-muted">
              {overview.pendingDraftPages.state === 'unconnected'
                ? copy.overview.unconnectedHint
                : formatTemplate(copy.inventory.countSummary, { count: snapshot.pages.length })}
            </p>
          </article>

          {/* 主域名连接状态 */}
          <article
            data-overview-metric="primary-domain"
            data-metric-state={overview.primaryDomain.state}
            className="flex min-w-0 flex-col justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
          >
            <div className="min-w-0 space-y-1">
              <p className="text-xs font-medium text-ink-muted">{copy.overview.primaryDomainLabel}</p>
              <p data-metric-value="true" className="text-base font-semibold text-ink [overflow-wrap:anywhere]">
                {overview.primaryDomain.state === 'unconnected'
                  ? copy.overview.unconnectedBadge
                  : overview.primaryDomain.value.status === 'active'
                    ? copy.overview.domainActive
                    : overview.primaryDomain.value.status === 'pending'
                      ? copy.overview.domainPending
                      : overview.primaryDomain.value.status === 'failed'
                        ? copy.overview.domainFailed
                        : copy.overview.domainUnbound}
              </p>
              {overview.primaryDomain.state === 'connected' && overview.primaryDomain.value.hostname ? (
                <p className="truncate font-mono text-xs text-ink-muted">{overview.primaryDomain.value.hostname}</p>
              ) : null}
            </div>
            <Link href="/site/domains" className="ui-interactive inline-flex min-h-11 items-center gap-1 text-xs font-medium text-brand hover:underline">
              <span>{copy.overview.domainAction}</span>
              <Icon name="chevronRight" size={14} />
            </Link>
          </article>

          {/* 最近质检状态 */}
          <article
            data-overview-metric="latest-qa"
            data-metric-state={overview.latestQa.state}
            className="flex min-w-0 flex-col justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
          >
            <div className="min-w-0 space-y-1">
              <p className="text-xs font-medium text-ink-muted">{copy.overview.latestQaLabel}</p>
              <p data-metric-value="true" className="text-base font-semibold text-ink [overflow-wrap:anywhere]">
                {overview.latestQa.state === 'unconnected'
                  ? copy.overview.unconnectedBadge
                  : overview.latestQa.value === 'passed'
                    ? copy.overview.qaPassed
                    : overview.latestQa.value === 'blocked'
                      ? copy.overview.qaBlocked
                      : overview.latestQa.value === 'pending'
                        ? copy.overview.qaPending
                        : copy.overview.qaNone}
              </p>
            </div>
            <Link href="/site/releases" className="ui-interactive inline-flex min-h-11 items-center gap-1 text-xs font-medium text-brand hover:underline">
              <span>{copy.overview.qaAction}</span>
              <Icon name="chevronRight" size={14} />
            </Link>
          </article>
        </div>
      </section>

      {/* 2. 当前启用主题名称与配色摘要卡 */}
      <section
        data-theme-summary-card="true"
        data-theme-state={overview.theme.state}
        aria-labelledby={`${baseId}-theme-heading`}
        className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] lg:flex-row lg:items-center"
      >
        <div className="min-w-0 flex-1 space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">
              {overview.theme.state === 'connected' ? copy.theme.activeBadge : copy.overview.unconnectedBadge}
            </span>
            {overview.theme.state === 'connected' ? (
              <span className="inline-flex items-center rounded-full border border-line bg-canvas px-2.5 py-0.5 text-xs text-ink-muted">
                {formatIndustryLabel(overview.theme.industryKey)}
              </span>
            ) : null}
          </div>

          <div className="min-w-0 space-y-1">
            <h2 id={`${baseId}-theme-heading`} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {overview.theme.state === 'connected' && overview.theme.themeName ? overview.theme.themeName : copy.theme.unconnectedName}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">
              {overview.theme.state === 'connected' ? copy.theme.modes[overview.theme.modeKey] : copy.theme.unconnectedSummary}
            </p>
          </div>

          {/* Tokens v2 语义色板摘要（零硬编码十六进制色值） */}
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <span className="sr-only">{copy.theme.swatchLegend}</span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-canvas px-2.5 py-1 text-xs text-ink-muted">
              <span aria-hidden="true" className="size-3.5 rounded-full border border-line-strong bg-canvas" />
              {copy.theme.swatchCanvas}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-canvas px-2.5 py-1 text-xs text-ink-muted">
              <span aria-hidden="true" className="size-3.5 rounded-full border border-line-strong bg-surface-muted" />
              {copy.theme.swatchSurface}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-canvas px-2.5 py-1 text-xs text-ink-muted">
              <span aria-hidden="true" className="size-3.5 rounded-full bg-brand" />
              {copy.theme.swatchBrand}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-canvas px-2.5 py-1 text-xs text-ink-muted">
              <span aria-hidden="true" className="size-3.5 rounded-full bg-sidebar" />
              {copy.theme.swatchAccent}
            </span>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2.5">
          <Button asChild variant="outline" className="ui-press-outline min-h-11">
            <Link href={overview.theme.switchThemeHref} data-theme-action="switch-theme" className="min-h-11">
              {copy.theme.switchTheme}
            </Link>
          </Button>
          <Button asChild variant="default" className="ui-press-primary min-h-11">
            <Link href={overview.theme.editorStyleHref} data-theme-action="open-editor-style" className="min-h-11">
              {copy.theme.openEditorStyle}
            </Link>
          </Button>
        </div>
      </section>

      {snapshot.livePages ? (
        <section
          data-live-addresses="true"
          aria-labelledby={`${baseId}-live-heading`}
          className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <h2 id={`${baseId}-live-heading`} className="type-h2 text-ink">
            {copy.liveAddresses.title}
          </h2>
          {snapshot.livePages.length === 0 ? (
            <p className="type-body text-ink-muted">
              {copy.liveAddresses.none}{' '}
              <Link href="/site/releases" className="font-medium text-brand underline">
                {copy.liveAddresses.publish}
              </Link>
            </p>
          ) : (
            <ul className="grid min-w-0 gap-x-4 sm:grid-cols-2">
              {snapshot.livePages.map((page) => (
                <li key={page.path} className="min-w-0">
                  <a
                    href={page.url}
                    target="_blank"
                    rel="noopener"
                    className="ui-interactive inline-flex min-h-11 max-w-full items-center font-mono text-xs text-brand underline [overflow-wrap:anywhere]"
                  >
                    {page.url}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {/* 3. 真实站点页面清单（零写死 6 静态槽位） */}
      <section
        data-pages-inventory="true"
        data-pages-state={pagesPhase}
        aria-labelledby={`${baseId}-inventory-heading`}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id={`${baseId}-inventory-heading`} className="type-h2 text-ink">
                {copy.inventory.sectionTitle}
              </h2>
              {pagesPhase === 'ready' ? (
                <span className="rounded-full border border-line bg-canvas px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                  {formatTemplate(copy.inventory.countSummary, { count: snapshot.pages.length })}
                </span>
              ) : null}
            </div>
            <p className="type-body text-ink-muted">{copy.inventory.sectionSubtitle}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={pagesPhase === 'loading'}
            data-pages-action="refresh-list"
            onClick={() => {
              void fetchPagesInventory({ reloadAnalytics: false })
            }}
            className="ui-press-outline min-h-11"
          >
            {copy.inventory.refreshButton}
          </Button>
        </div>

        {pagesPhase === 'loading' ? (
          <div data-pages-loading="true" aria-busy="true" className="space-y-3">
            <SkeletonLine className="h-11 w-full motion-reduce:animate-none" />
            <SkeletonTable rows={3} columns={5} label={copy.states.loadingDescription} className="min-w-0 motion-reduce:animate-none" />
          </div>
        ) : null}

        {pagesPhase === 'error' ? (
          <div
            role="alert"
            data-pages-error="true"
            className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4 text-sm text-ink"
          >
            <div className="flex items-start gap-2.5">
              <span aria-hidden="true" className="mt-0.5 shrink-0 text-danger">
                <Icon name="alertTriangle" size={18} />
              </span>
              <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                <p className="font-semibold text-danger">{copy.states.errorTitle}</p>
                <p className="text-ink-muted">{copy.states.errorDescription}</p>
              </div>
            </div>
            <Button
              type="button"
              variant="default"
              data-pages-action="retry-load"
              onClick={() => {
                void fetchPagesInventory({ reloadAnalytics: true })
              }}
              className="ui-press-primary min-h-11"
            >
              {copy.states.retryLoad}
            </Button>
          </div>
        ) : null}

        {pagesPhase === 'unconnected' ? (
          <div data-pages-unconnected="true" className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-5 text-sm text-ink">
            <p className="font-semibold text-ink">{copy.states.unconnectedTitle}</p>
            <p className="text-ink-muted">{copy.states.unconnectedDescription}</p>
            <Button
              type="button"
              variant="outline"
              data-pages-action="retry-load"
              onClick={() => {
                void fetchPagesInventory({ reloadAnalytics: true })
              }}
              className="ui-press-outline min-h-11"
            >
              {copy.states.retryLoad}
            </Button>
          </div>
        ) : null}

        {pagesPhase === 'ready' && snapshot.pages.length === 0 ? (
          <div
            data-pages-empty="true"
            className="flex flex-col items-start justify-between gap-4 rounded-[var(--radius-control)] border border-dashed border-line-strong bg-canvas p-6 sm:flex-row sm:items-center"
          >
            <div className="min-w-0 space-y-1">
              <h3 className="type-h3 text-ink">{copy.inventory.emptyTitle}</h3>
              <p className="type-body text-ink-muted">{copy.inventory.emptyDescription}</p>
            </div>
            <Button asChild variant="default" className="ui-press-primary min-h-11 shrink-0">
              <Link href={SITE_PAGES_LIVE_ENDPOINTS.editorCreatePageDeepLink} data-empty-action="create-page" className="min-h-11">
                {copy.inventory.createPageAction}
              </Link>
            </Button>
          </div>
        ) : null}

        {pagesPhase === 'ready' && snapshot.pages.length > 0 ? (
          <div className="min-w-0 space-y-4">
            <search className="min-w-0">
              <form
                method="GET"
                action="/site/pages/live"
                aria-labelledby={filterFormHeadingId}
                onSubmit={(e) => e.preventDefault()}
                className="flex min-w-0 flex-col gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 lg:flex-row lg:items-end lg:justify-between"
              >
                <span id={filterFormHeadingId} className="sr-only">
                  {copy.inventory.searchLabel}
                </span>
                <div className="min-w-0 flex-1 space-y-1">
                  <label htmlFor={searchInputId} className="block text-xs font-medium text-ink-muted">
                    {copy.inventory.searchLabel}
                  </label>
                  <input
                    id={searchInputId}
                    name="q"
                    type="search"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    aria-invalid="false"
                    value={searchQuery}
                    placeholder={copy.inventory.searchPlaceholder}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-base text-ink placeholder:text-ink-subtle"
                  />
                </div>

                <fieldset className="min-w-0 space-y-1">
                  <legend className="text-xs font-medium text-ink-muted">{copy.inventory.statusFilterLegend}</legend>
                  <div className="flex flex-wrap items-center gap-2">
                    {(
                      [
                        { value: 'all', label: copy.inventory.filterAll },
                        { value: 'published', label: copy.inventory.filterPublished },
                        { value: 'draft', label: copy.inventory.filterDraft },
                      ] as const
                    ).map((option) => {
                      const radioId = `${baseId}-status-${option.value}`
                      const active = statusFilter === option.value
                      return (
                        <div
                          key={option.value}
                          className={cn(
                            'inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border px-3 py-1.5 text-xs font-medium',
                            active ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-muted',
                          )}
                        >
                          <input
                            id={radioId}
                            type="radio"
                            name="pageStatusFilter"
                            value={option.value}
                            checked={active}
                            aria-invalid="false"
                            onChange={() => setStatusFilter(option.value)}
                            className="size-4 shrink-0"
                          />
                          <label htmlFor={radioId} className="cursor-pointer select-none">
                            {option.label}
                          </label>
                        </div>
                      )
                    })}
                  </div>
                </fieldset>
              </form>
            </search>

            {visiblePages.length === 0 ? (
              <div
                data-pages-filter-empty="true"
                className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-5"
              >
                <div className="min-w-0 space-y-1">
                  <p className="font-semibold text-ink">{copy.inventory.filterEmptyTitle}</p>
                  <p className="text-sm text-ink-muted">{copy.inventory.filterEmptyDescription}</p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setSearchQuery('')
                    setStatusFilter('all')
                  }}
                  className="ui-press-outline min-h-11"
                >
                  {copy.inventory.resetFilter}
                </Button>
              </div>
            ) : (
              <>
                {/* 1440 桌面表格视图 */}
                {showDesktopTable ? (
                  <div
                    className={cn(
                      'min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line',
                      viewportMode === 'auto' ? 'hidden md:block' : 'block',
                    )}
                  >
                    <table data-pages-table="desktop" className="w-full border-collapse text-left text-sm">
                      <caption className="sr-only">{copy.inventory.tableCaption}</caption>
                      <thead>
                        <tr className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                          <th scope="col" className="px-4 py-3">
                            {copy.inventory.cols.page}
                          </th>
                          <th scope="col" className="px-4 py-3">
                            {copy.inventory.cols.route}
                          </th>
                          <th scope="col" className="px-4 py-3">
                            {copy.inventory.cols.locales}
                          </th>
                          <th scope="col" className="px-4 py-3">
                            {copy.inventory.cols.status}
                          </th>
                          <th scope="col" className="px-4 py-3">
                            {copy.inventory.cols.updatedAt}
                          </th>
                          <th scope="col" className="px-4 py-3 text-right">
                            {copy.inventory.cols.actions}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {visiblePages.map((page) => (
                          <tr key={page.shortRef} data-page-row={page.shortRef} className="align-middle hover:bg-surface-hover">
                            <th scope="row" className="max-w-xs px-4 py-3.5 font-medium text-ink">
                              <div className="min-w-0 space-y-1">
                                <p className="font-semibold text-ink [overflow-wrap:anywhere]">{page.title}</p>
                                <div className="flex flex-wrap items-center gap-1.5 text-xs font-normal text-ink-muted">
                                  <span className="font-mono">{page.shortRef}</span>
                                  {page.meta.noindex ? (
                                    <span
                                      data-noindex-badge="true"
                                      className="inline-flex items-center rounded-full border border-warn/30 bg-warn-soft px-2 py-0.5 text-xs font-medium text-warn"
                                    >
                                      {copy.inventory.noindexBadge}
                                    </span>
                                  ) : null}
                                </div>
                              </div>
                            </th>
                            <td className="px-4 py-3.5 font-mono text-xs text-ink [overflow-wrap:anywhere]">{page.route}</td>
                            <td className="px-4 py-3.5">
                              {page.locales.length === 0 ? (
                                <span className="text-xs text-ink-muted">{copy.inventory.noLocales}</span>
                              ) : (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {page.locales.map((badge) => (
                                    <span
                                      key={badge.locale}
                                      data-locale-badge={badge.locale}
                                      data-locale-status={badge.status}
                                      title={copy.inventory.localeStatus[badge.status]}
                                      className={cn(
                                        'inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium',
                                        localeBadgeClass(badge.status),
                                      )}
                                    >
                                      {formatLocaleLabel(badge.locale)}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3.5">
                              <span
                                data-publish-status={page.publishStatus}
                                className={cn(
                                  'inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium',
                                  publishStatusBadgeClass(page.publishStatus),
                                )}
                              >
                                {copy.inventory.publishStatus[page.publishStatus]}
                              </span>
                            </td>
                            <td className="px-4 py-3.5 font-mono text-xs text-ink-muted">{page.updatedAtUtc ?? copy.inventory.updatedFallback}</td>
                            <td className="px-4 py-3.5">
                              <div className="flex flex-wrap items-center justify-end gap-2">
                                {effectiveAccess.canEditPageMeta ? (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    data-page-action="edit-meta"
                                    onClick={() => openEditDialogForPage(page.id)}
                                    className="ui-press-outline min-h-11"
                                  >
                                    {copy.inventory.editMetaAction}
                                  </Button>
                                ) : null}
                                <Button asChild variant="default" className="ui-press-primary min-h-11">
                                  <Link href={page.editorHref} data-page-action="open-editor" className="min-h-11">
                                    {copy.inventory.openEditorAction}
                                  </Link>
                                </Button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}

                {/* 390 移动卡片视图（零横向溢出） */}
                {showMobileCards ? (
                  <div data-pages-cards="mobile" className={cn('grid min-w-0 grid-cols-1 gap-3', viewportMode === 'auto' ? 'md:hidden' : 'grid')}>
                    {visiblePages.map((page) => (
                      <article
                        key={page.shortRef}
                        data-page-card={page.shortRef}
                        className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1 space-y-1">
                            <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{page.title}</h3>
                            <p className="font-mono text-xs text-ink-muted [overflow-wrap:anywhere]">
                              {page.route} · {page.shortRef}
                            </p>
                          </div>
                          <span
                            data-publish-status={page.publishStatus}
                            className={cn(
                              'inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-xs font-medium',
                              publishStatusBadgeClass(page.publishStatus),
                            )}
                          >
                            {copy.inventory.publishStatus[page.publishStatus]}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {page.locales.length === 0 ? (
                            <span className="text-xs text-ink-muted">{copy.inventory.noLocales}</span>
                          ) : (
                            page.locales.map((badge) => (
                              <span
                                key={badge.locale}
                                data-locale-badge={badge.locale}
                                className={cn('inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium', localeBadgeClass(badge.status))}
                              >
                                {formatLocaleLabel(badge.locale)}
                              </span>
                            ))
                          )}
                          {page.meta.noindex ? (
                            <span
                              data-noindex-badge="true"
                              className="inline-flex items-center rounded-full border border-warn/30 bg-warn-soft px-2 py-0.5 text-xs font-medium text-warn"
                            >
                              {copy.inventory.noindexBadge}
                            </span>
                          ) : null}
                        </div>

                        <p className="font-mono text-xs text-ink-muted">
                          {copy.inventory.cols.updatedAt}: {page.updatedAtUtc ?? copy.inventory.updatedFallback}
                        </p>

                        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
                          {effectiveAccess.canEditPageMeta ? (
                            <Button
                              type="button"
                              variant="outline"
                              data-page-action="edit-meta"
                              onClick={() => openEditDialogForPage(page.id)}
                              className="ui-press-outline min-h-11 flex-1"
                            >
                              {copy.inventory.editMetaAction}
                            </Button>
                          ) : null}
                          <Button asChild variant="default" className="ui-press-primary min-h-11 flex-1">
                            <Link href={page.editorHref} data-page-action="open-editor" className="min-h-11">
                              {copy.inventory.openEditorAction}
                            </Link>
                          </Button>
                        </div>
                      </article>
                    ))}
                  </div>
                ) : null}
              </>
            )}
          </div>
        ) : null}
      </section>

      {/* 4. 站点统计与买家隐私同意横幅联动状态卡（只读） */}
      <section
        data-analytics-consent-card="true"
        data-analytics-state={analyticsPhase}
        aria-labelledby={`${baseId}-analytics-heading`}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id={`${baseId}-analytics-heading`} className="type-h2 text-ink">
                {copy.analytics.sectionTitle}
              </h2>
              <span className="inline-flex items-center rounded-full border border-line bg-canvas px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                {copy.analytics.readOnlyBadge}
              </span>
            </div>
            <p className="type-body text-ink-muted">{copy.analytics.sectionSubtitle}</p>
          </div>
        </div>

        {analyticsPhase === 'loading' ? (
          <div aria-busy="true" className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <SkeletonCard lines={2} label={copy.analytics.loadingText} className="min-w-0 motion-reduce:animate-none" />
            <SkeletonCard lines={2} label={copy.analytics.loadingText} className="min-w-0 motion-reduce:animate-none" />
            <SkeletonCard lines={2} label={copy.analytics.loadingText} className="min-w-0 motion-reduce:animate-none" />
          </div>
        ) : null}

        {analyticsPhase === 'unconnected' ? (
          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink-muted [overflow-wrap:anywhere]">
            <p>{copy.analytics.unconnectedText}</p>
            <p className="mt-1.5 text-xs text-ink">{copy.analytics.consentRuleStatement}</p>
          </div>
        ) : null}

        {analyticsPhase === 'error' ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4 text-sm text-ink"
          >
            <p className="min-w-0 flex-1 text-danger [overflow-wrap:anywhere]">{copy.analytics.errorText}</p>
            <Button
              type="button"
              variant="outline"
              data-analytics-action="retry"
              onClick={() => {
                void fetchAnalyticsSettings(overview.siteId)
              }}
              className="ui-press-outline min-h-11"
            >
              {copy.analytics.retryAction}
            </Button>
          </div>
        ) : null}

        {analyticsPhase === 'ready' && analyticsSnapshot ? (
          <div className="space-y-3">
            <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-3">
              <article data-analytics-field="first-party" className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                <p className="text-xs font-medium text-ink-muted">{copy.analytics.firstPartyLabel}</p>
                <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">
                  {analyticsSnapshot.firstPartyStatus === 'enabled' ? copy.analytics.firstPartyEnabled : copy.analytics.firstPartyDisabled}
                </p>
              </article>

              <article data-analytics-field="third-party-id" className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                <p className="text-xs font-medium text-ink-muted">{copy.analytics.thirdPartyLabel}</p>
                <p className="font-mono text-sm font-semibold text-ink [overflow-wrap:anywhere]">
                  {analyticsSnapshot.thirdPartyConfigured && analyticsSnapshot.thirdPartyMaskedId
                    ? `${analyticsSnapshot.thirdPartyProvider ? `${analyticsSnapshot.thirdPartyProvider} · ` : ''}${analyticsSnapshot.thirdPartyMaskedId}`
                    : copy.analytics.thirdPartyNotConfigured}
                </p>
              </article>

              <article data-analytics-field="consent-linkage" className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                <p className="text-xs font-medium text-ink-muted">{copy.analytics.consentLinkageLabel}</p>
                <p className="text-sm font-semibold text-ok [overflow-wrap:anywhere]">
                  {analyticsSnapshot.consentBannerStatus === 'enforced' ? copy.analytics.consentEnforced : copy.analytics.consentStandby}
                </p>
              </article>
            </div>

            <p
              data-consent-rule-statement="true"
              className="rounded-[var(--radius-control)] border border-info/25 bg-info-soft px-4 py-3 text-xs font-medium text-ink [overflow-wrap:anywhere]"
            >
              {copy.analytics.consentRuleStatement}
            </p>
          </div>
        ) : null}
      </section>

      {/* 5. 原生 <dialog> 页面搜索与分享 Meta 设置模态框（仅具备写权限时挂载） */}
      {effectiveAccess.canEditPageMeta ? (
        <PageMetaEditDialog
          open={editingPage !== null}
          page={editingPage}
          copy={copy}
          busy={savingMeta}
          serverFeedback={metaFeedback}
          viewportMode={viewportMode}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) {
              setEditingPageId(null)
              setMetaFeedback({ kind: 'none' })
            }
          }}
          onSaveMeta={handleSavePageMeta}
          onReloadLatest={handleReloadLatestForConflict}
        />
      ) : null}
    </div>
  )
}
