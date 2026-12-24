'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Image from 'next/image'
import Link from 'next/link'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  buildPageThumbnailSvgDataUri,
  buildTemplatePreviewBreadcrumb,
  filterTemplateSuites,
  findTemplateSuiteById,
  formatCopyTemplate,
  INDUSTRY_EIGHT_PAGE_MATRIX,
  INQUIRY_ACCENT_PRESET_KEYS,
  type InquiryAccentPresetKey,
  type NormalizedTemplateSiteSnapshot,
  normalizeTemplateSiteSnapshot,
  TEMPLATE_CENTER_ENDPOINTS,
  TEMPLATE_CENTER_INDUSTRY_KEYS,
  type TemplateIndustryFilter,
  type TemplateSuiteSpec,
  type TemplateToneFilter,
} from './template-center-model'
import { TemplateSwitchDialog } from './template-switch-dialog'

const hasStoredAccent = (snapshot: unknown) => Boolean((snapshot as { inquiryAccentPreset?: unknown } | null | undefined)?.inquiryAccentPreset)

export interface TemplateCenterWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialSiteSnapshot?: unknown
  readonly autoFetch?: boolean
}

const ACCENT_DOT_CLASS: Readonly<Record<InquiryAccentPresetKey, string>> = Object.freeze({
  indigo: 'bg-brand',
  ocean: 'bg-info',
  emerald: 'bg-ok',
  amber: 'bg-warn',
})

const TONE_FILTER_OPTIONS: readonly TemplateToneFilter[] = Object.freeze(['all', 'light', 'dark'])

export function TemplateCenterWorkbench({ locale, initialSiteSnapshot, autoFetch }: TemplateCenterWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const baseId = useId()
  const filterHeadingId = `${baseId}-filters`
  const suitesHeadingId = `${baseId}-suites`
  const matrixHeadingId = `${baseId}-matrix`
  const previewHeadingId = `${baseId}-preview`

  const shouldAutoFetch = autoFetch ?? initialSiteSnapshot === undefined
  const initialNormalized = useMemo<NormalizedTemplateSiteSnapshot>(() => normalizeTemplateSiteSnapshot(initialSiteSnapshot), [initialSiteSnapshot])

  const [siteState, setSiteState] = useState<NormalizedTemplateSiteSnapshot>(initialNormalized)
  const [forbidden403, setForbidden403] = useState(false)

  // 行业 × 明暗双维即时筛选状态
  const [selectedIndustry, setSelectedIndustry] = useState<TemplateIndustryFilter>('all')
  const [selectedTone, setSelectedTone] = useState<TemplateToneFilter>('all')

  // 八页套件详情预览态（保留进入前的筛选条件）
  const [previewSuiteId, setPreviewSuiteId] = useState<string | null>(null)

  // 询盘强调配色保存状态
  const [savingAccent, setSavingAccent] = useState(false)
  const [accentSavedNotice, setAccentSavedNotice] = useState(false)
  const [failedAccentPreset, setFailedAccentPreset] = useState<InquiryAccentPresetKey | null>(null)
  // 没存过配色时模型回落到 indigo，但它并未生效：不显示为已选，点它要照常保存。
  const [accentStored, setAccentStored] = useState(() => hasStoredAccent(initialSiteSnapshot))

  // 换用其他模板原生 <dialog> 二次确认与草稿回执状态
  const [pendingSwitchSuiteId, setPendingSwitchSuiteId] = useState<string | null>(null)
  const [savingSwitch, setSavingSwitch] = useState(false)
  const [switchError, setSwitchError] = useState<string | null>(null)
  const [draftSavedSuiteId, setDraftSavedSuiteId] = useState<string | null>(null)

  // 同步互斥锁：拦截同一事件循环内的快速重复连点
  const writeMutexRef = useRef(false)

  useEffect(() => {
    setSiteState(normalizeTemplateSiteSnapshot(initialSiteSnapshot))
    setAccentStored(hasStoredAccent(initialSiteSnapshot))
    setForbidden403(false)
  }, [initialSiteSnapshot])

  useEffect(() => {
    if (!shouldAutoFetch || typeof fetch !== 'function') return
    let cancelled = false

    const loadCurrentTheme = async () => {
      try {
        const res = await fetch(TEMPLATE_CENTER_ENDPOINTS.currentSiteTheme, {
          method: 'GET',
          cache: 'no-store',
          headers: { accept: 'application/json' },
        })
        if (cancelled) return
        if (res.status === 403) {
          setForbidden403(true)
          return
        }
        if (!res.ok) return
        const payload = (await res.json().catch(() => null)) as unknown
        if (cancelled || !payload) return
        setSiteState(normalizeTemplateSiteSnapshot(payload))
        setAccentStored(hasStoredAccent(payload))
      } catch {
        // 无在线主题接口时保持可浏览态
      }
    }

    void loadCurrentTheme()
    return () => {
      cancelled = true
    }
  }, [shouldAutoFetch])

  const effectiveReadOnly = siteState.isReadOnly || forbidden403

  const filteredSuites = useMemo(() => filterTemplateSuites({ industry: selectedIndustry, tone: selectedTone }), [selectedIndustry, selectedTone])

  const previewSuite = useMemo(() => findTemplateSuiteById(previewSuiteId) ?? null, [previewSuiteId])
  const pendingSwitchSuite = useMemo(() => findTemplateSuiteById(pendingSwitchSuiteId) ?? null, [pendingSwitchSuiteId])
  const draftSavedSuite = useMemo(() => findTemplateSuiteById(draftSavedSuiteId) ?? null, [draftSavedSuiteId])
  const activeSuite = useMemo(() => findTemplateSuiteById(siteState.activeThemeId) ?? null, [siteState.activeThemeId])

  const getSuiteDisplay = useCallback(
    (suite: TemplateSuiteSpec) => {
      const meta = copy.suites[suite.suiteId as keyof typeof copy.suites]
      return {
        name: meta?.name ?? suite.suiteId,
        tagline: meta?.tagline ?? '',
        industryLabel: copy.industries[suite.industry],
        toneLabel: copy.filters.tones[suite.tone],
      }
    },
    [copy],
  )

  const handleResetFilters = useCallback(() => {
    setSelectedIndustry('all')
    setSelectedTone('all')
  }, [])

  const handleSelectAccentPreset = useCallback(
    async (nextPreset: InquiryAccentPresetKey) => {
      if (effectiveReadOnly || writeMutexRef.current) return
      if (accentStored && nextPreset === siteState.inquiryAccentPreset && failedAccentPreset === null) return
      if (!siteState.siteId || typeof fetch !== 'function') {
        setSiteState((prev) => ({ ...prev, inquiryAccentPreset: nextPreset }))
        setAccentSavedNotice(true)
        setFailedAccentPreset(null)
        return
      }

      writeMutexRef.current = true
      setSavingAccent(true)
      setAccentSavedNotice(false)
      setFailedAccentPreset(null)

      try {
        const res = await fetch(TEMPLATE_CENTER_ENDPOINTS.saveSiteTheme(siteState.siteId), {
          method: 'PUT',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({
            themeId: siteState.activeThemeId,
            mode: 'accent_only',
            inquiryAccentPreset: nextPreset,
            applyScope: 'draft_only',
            rearrangeBlocks: false,
            publish: false,
            baseUpdatedAt: siteState.updatedAt,
          }),
        })

        if (res.status === 403) {
          setForbidden403(true)
          return
        }
        if (!res.ok) {
          setFailedAccentPreset(nextPreset)
          return
        }

        const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
        const nextUpdatedAt = typeof body?.updatedAt === 'string' ? body.updatedAt : siteState.updatedAt
        setSiteState((prev) => ({
          ...prev,
          inquiryAccentPreset: nextPreset,
          updatedAt: nextUpdatedAt,
        }))
        setAccentStored(true)
        setAccentSavedNotice(true)
      } catch {
        setFailedAccentPreset(nextPreset)
      } finally {
        writeMutexRef.current = false
        setSavingAccent(false)
      }
    },
    [accentStored, effectiveReadOnly, failedAccentPreset, siteState.activeThemeId, siteState.inquiryAccentPreset, siteState.siteId, siteState.updatedAt],
  )

  const handleRequestSwitchTemplate = useCallback(
    (targetSuiteId: string) => {
      if (effectiveReadOnly || writeMutexRef.current) return
      const target = findTemplateSuiteById(targetSuiteId)
      if (!target || target.themeId === siteState.activeThemeId) return
      setSwitchError(null)
      setPendingSwitchSuiteId(target.suiteId)
    },
    [effectiveReadOnly, siteState.activeThemeId],
  )

  const handleCancelSwitchDialog = useCallback(() => {
    if (writeMutexRef.current) return
    setPendingSwitchSuiteId(null)
    setSwitchError(null)
  }, [])

  const handleConfirmSwitchTemplate = useCallback(async () => {
    if (effectiveReadOnly || writeMutexRef.current || !pendingSwitchSuite) return
    if (!siteState.siteId || typeof fetch !== 'function') {
      setSiteState((prev) => ({ ...prev, activeThemeId: pendingSwitchSuite.themeId }))
      setDraftSavedSuiteId(pendingSwitchSuite.suiteId)
      setPendingSwitchSuiteId(null)
      setSwitchError(null)
      return
    }

    writeMutexRef.current = true
    setSavingSwitch(true)
    setSwitchError(null)

    try {
      const res = await fetch(TEMPLATE_CENTER_ENDPOINTS.saveSiteTheme(siteState.siteId), {
        method: 'PUT',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          themeId: pendingSwitchSuite.themeId,
          templateSlug: pendingSwitchSuite.suiteId,
          mode: 'switch_template',
          inquiryAccentPreset: siteState.inquiryAccentPreset,
          applyScope: 'draft_only',
          rearrangeBlocks: true,
          publish: false,
          baseUpdatedAt: siteState.updatedAt,
        }),
      })

      if (res.status === 403) {
        setForbidden403(true)
        setPendingSwitchSuiteId(null)
        setSwitchError(null)
        return
      }
      if (!res.ok) {
        setSwitchError(copy.dialog.saveError)
        return
      }

      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
      const nextUpdatedAt = typeof body?.updatedAt === 'string' ? body.updatedAt : siteState.updatedAt
      setSiteState((prev) => ({
        ...prev,
        activeThemeId: pendingSwitchSuite.themeId,
        updatedAt: nextUpdatedAt,
      }))
      setDraftSavedSuiteId(pendingSwitchSuite.suiteId)
      setAccentSavedNotice(false)
      setPendingSwitchSuiteId(null)
      setSwitchError(null)
    } catch {
      setSwitchError(copy.dialog.saveError)
    } finally {
      writeMutexRef.current = false
      setSavingSwitch(false)
    }
  }, [copy.dialog.saveError, effectiveReadOnly, pendingSwitchSuite, siteState.inquiryAccentPreset, siteState.siteId, siteState.updatedAt])

  const renderAccentPresetControls = () => (
    <div data-template-accent-group="true" className="min-w-0 space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
      <div className="min-w-0 space-y-0.5">
        <p className="text-xs font-semibold text-ink">{copy.currentSite.accentHeading}</p>
        <p className="text-xs leading-relaxed text-ink-muted">{copy.currentSite.accentHint}</p>
      </div>
      <div className="grid min-w-0 grid-cols-2 gap-2">
        {INQUIRY_ACCENT_PRESET_KEYS.map((preset) => {
          const selected = (failedAccentPreset ?? (accentStored ? siteState.inquiryAccentPreset : null)) === preset
          return (
            <button
              key={preset}
              type="button"
              data-accent-preset={preset}
              aria-pressed={selected}
              disabled={effectiveReadOnly || savingAccent}
              onClick={() => void handleSelectAccentPreset(preset)}
              className={cn(
                'ui-interactive inline-flex min-h-11 min-w-0 items-center gap-2 rounded-[var(--radius-control)] border px-3 py-2 text-left text-xs font-medium disabled:pointer-events-none disabled:opacity-45',
                selected ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink hover:bg-surface-hover',
              )}
            >
              <span aria-hidden="true" className={cn('size-3 shrink-0 rounded-full', ACCENT_DOT_CLASS[preset])} />
              <span className="min-w-0 truncate">{copy.accents[preset]}</span>
            </button>
          )
        })}
      </div>

      {failedAccentPreset ? (
        <div
          role="alert"
          data-accent-error="true"
          className="space-y-2 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 text-xs text-danger"
        >
          <p>{copy.currentSite.accentSaveError}</p>
          <Button
            type="button"
            variant="outline"
            data-template-action="retry-accent"
            disabled={effectiveReadOnly || savingAccent}
            onClick={() => void handleSelectAccentPreset(failedAccentPreset)}
            className="min-h-11 w-full"
          >
            {copy.currentSite.retryAccent}
          </Button>
        </div>
      ) : null}
    </div>
  )

  const breadcrumbText = buildTemplatePreviewBreadcrumb({
    industry: selectedIndustry,
    tone: selectedTone,
    locale,
  })

  return (
    <div className="min-w-0 space-y-6">
      {/* 只读角色权限提示 */}
      {effectiveReadOnly ? (
        <section
          data-template-readonly="true"
          className="flex items-start gap-3 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 shadow-[var(--shadow-card)]"
        >
          <span aria-hidden="true" className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-surface text-warn">
            <Icon name="alertTriangle" size={16} />
          </span>
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="text-sm font-semibold text-warn">{copy.states.readOnlyTitle}</h2>
            <p className="text-sm leading-relaxed text-ink">{copy.states.readOnlyDescription}</p>
          </div>
        </section>
      ) : null}

      {/* 换用模板成功写入站点草稿回执（明确提示需发布后对外生效） */}
      {draftSavedSuite ? (
        <section
          role="status"
          data-template-receipt="draft-saved"
          className="flex flex-col gap-4 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-5 shadow-[var(--shadow-card)] sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex min-w-0 items-start gap-3">
            <span aria-hidden="true" className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-surface text-ok">
              <Icon name="check" size={16} />
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="text-sm font-semibold text-ok">{copy.receipt.draftSavedTitle}</h2>
              <p className="text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">
                {formatCopyTemplate(copy.receipt.draftSavedBody, {
                  suiteName: getSuiteDisplay(draftSavedSuite).name,
                })}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href={TEMPLATE_CENTER_ENDPOINTS.editorHref} className="min-h-11">
                {copy.receipt.openEditor}
              </Link>
            </Button>
            <Button asChild variant="default" className="ui-press-primary min-h-11">
              <Link href={TEMPLATE_CENTER_ENDPOINTS.releasesHref} className="min-h-11">
                {copy.receipt.openReleases}
              </Link>
            </Button>
          </div>
        </section>
      ) : null}

      {/* 当前模板询盘强调配色更新回执 */}
      {accentSavedNotice ? (
        <div
          role="status"
          data-template-receipt="accent-saved"
          className="flex items-center gap-2.5 rounded-[var(--radius-card)] border border-brand/30 bg-brand-soft px-4 py-3 text-sm text-ink"
        >
          <Icon name="check" size={16} className="shrink-0 text-brand" />
          <p className="min-w-0 flex-1">{copy.currentSite.accentSavedReceipt}</p>
        </div>
      ) : null}

      {/* 当前草稿站点摘要条（所有 ID 均已脱敏为短引用） */}
      {activeSuite ? (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <span className="inline-flex rounded-full bg-brand-soft px-2.5 py-1 text-xs font-medium text-brand">{copy.currentSite.badge}</span>
            <span className="text-sm font-semibold text-ink">{getSuiteDisplay(activeSuite).name}</span>
            <span className="text-xs text-ink-muted">
              {getSuiteDisplay(activeSuite).industryLabel} · {getSuiteDisplay(activeSuite).toneLabel}
            </span>
            {siteState.siteShortRef ? (
              <span className="rounded-full border border-line bg-canvas px-2.5 py-0.5 font-mono text-xs text-ink-muted">
                {copy.currentSite.siteRefLabel}: {siteState.siteShortRef}
              </span>
            ) : (
              <span className="text-xs text-ink-muted">{copy.states.unconnectedNote}</span>
            )}
          </div>
        </section>
      ) : null}

      {/* 分支视图 A：单套模板八页完整详情预览态 */}
      {previewSuite ? (
        <section
          aria-labelledby={previewHeadingId}
          data-template-section="preview-detail"
          data-preview-suite={previewSuite.suiteId}
          className="min-w-0 space-y-5"
        >
          <nav aria-label={copy.preview.breadcrumbAriaLabel} className="flex flex-wrap items-center justify-between gap-3">
            <Button
              type="button"
              variant="outline"
              data-template-action="back-to-results"
              onClick={() => setPreviewSuiteId(null)}
              className="ui-press-outline min-h-11"
            >
              {breadcrumbText}
            </Button>

            {previewSuite.themeId === siteState.activeThemeId ? (
              <span
                data-template-active-badge="true"
                className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-brand/30 bg-brand-soft px-3.5 text-xs font-semibold text-brand"
              >
                {copy.currentSite.activeCardBadge}
              </span>
            ) : (
              <Button
                type="button"
                variant="default"
                data-template-action="request-switch"
                data-template-id={previewSuite.suiteId}
                disabled={effectiveReadOnly || savingSwitch}
                onClick={() => handleRequestSwitchTemplate(previewSuite.suiteId)}
                className="ui-press-primary min-h-11"
              >
                {copy.card.useTemplate}
              </Button>
            )}
          </nav>

          <header className="min-w-0 space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">
                {getSuiteDisplay(previewSuite).industryLabel}
              </span>
              <span className="inline-flex rounded-full border border-line bg-canvas px-2.5 py-0.5 text-xs text-ink-muted">
                {getSuiteDisplay(previewSuite).toneLabel}
              </span>
              <span className="inline-flex rounded-full border border-line bg-canvas px-2.5 py-0.5 text-xs text-ink-muted">{copy.card.eightPagesBadge}</span>
            </div>
            <h2 id={previewHeadingId} className="type-h2 text-ink">
              {getSuiteDisplay(previewSuite).name} · {copy.preview.headingSuffix}
            </h2>
            <p className="type-body text-ink-muted">{copy.preview.description}</p>
            {previewSuite.themeId === siteState.activeThemeId ? <div className="pt-2">{renderAccentPresetControls()}</div> : null}
          </header>

          {/* 八页结构缩略卡片：桌面 1440 四列（lg:grid-cols-4）、移动 390 单列（grid-cols-1 + min-w-0） */}
          <div data-preview-grid="eight-pages" className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {previewSuite.pages.map((page, index) => {
              const pageCopy = copy.pages[page.kind]
              const suiteDisplay = getSuiteDisplay(previewSuite)
              const activeAccent = previewSuite.themeId === siteState.activeThemeId ? siteState.inquiryAccentPreset : 'indigo'
              const thumbnailAlt = formatCopyTemplate(copy.preview.thumbnailAlt, {
                suiteName: suiteDisplay.name,
                pageTitle: pageCopy.title,
                route: page.route,
                count: page.blockCount,
              })

              return (
                <article
                  key={page.kind}
                  data-preview-page={page.kind}
                  className="flex min-w-0 flex-col justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
                >
                  <div className="min-w-0 space-y-3">
                    <div className="overflow-hidden rounded-[var(--radius-control)] border border-line bg-canvas">
                      <Image
                        unoptimized
                        data-preview-thumbnail={page.kind}
                        src={buildPageThumbnailSvgDataUri({
                          tone: previewSuite.tone,
                          accentPreset: activeAccent,
                          pageKind: page.kind,
                        })}
                        alt={thumbnailAlt}
                        width={320}
                        height={192}
                        className="block h-auto w-full object-cover"
                      />
                    </div>

                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="font-mono text-xs text-ink-muted">0{index + 1}</span>
                        <span className="rounded-full border border-line bg-canvas px-2 py-0.5 text-xs text-ink-muted">
                          {formatCopyTemplate(copy.preview.blockCountLabel, { count: page.blockCount })}
                        </span>
                      </div>
                      <h3 className="type-h3 text-ink">{pageCopy.title}</h3>
                      <p className="text-xs leading-relaxed text-ink-muted">{pageCopy.summary}</p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5 text-xs">
                    <span className="truncate font-mono text-ink-muted">
                      {copy.preview.routeLabel}: {page.route}
                    </span>
                    {page.hasInquiryEntry ? (
                      <span className="inline-flex rounded-full bg-info-soft px-2 py-0.5 font-medium text-info">{copy.preview.inquiryReadyBadge}</span>
                    ) : null}
                  </div>
                </article>
              )
            })}
          </div>
        </section>
      ) : (
        /* 分支视图 B：十行业 × 明暗双维筛选网格 + 10 行业 × 8 页完整套件索引矩阵 */
        <>
          <section
            aria-labelledby={filterHeadingId}
            className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id={filterHeadingId} className="type-h2 text-ink">
                {copy.filters.heading}
              </h2>
              <p data-template-match-count="" data-count={String(filteredSuites.length)} className="text-sm font-medium text-ink-muted">
                {formatCopyTemplate(copy.filters.matchSummary, { count: filteredSuites.length })}
              </p>
            </div>

            {/* 维度 1：十个外贸行业筛选 */}
            <div className="min-w-0 space-y-2">
              <p className="text-xs font-semibold text-ink-muted">{copy.filters.industryGroupLabel}</p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-filter-industry="all"
                  aria-pressed={selectedIndustry === 'all'}
                  onClick={() => setSelectedIndustry('all')}
                  className={cn(
                    'ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-3.5 text-xs font-medium',
                    selectedIndustry === 'all' ? 'border-brand bg-brand text-on-brand' : 'border-line bg-canvas text-ink hover:bg-surface-hover',
                  )}
                >
                  {copy.filters.allIndustries}
                </button>
                {TEMPLATE_CENTER_INDUSTRY_KEYS.map((industryKey) => {
                  const active = selectedIndustry === industryKey
                  return (
                    <button
                      key={industryKey}
                      type="button"
                      data-filter-industry={industryKey}
                      aria-pressed={active}
                      onClick={() => setSelectedIndustry(industryKey)}
                      className={cn(
                        'ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-3.5 text-xs font-medium',
                        active ? 'border-brand bg-brand text-on-brand' : 'border-line bg-canvas text-ink hover:bg-surface-hover',
                      )}
                    >
                      {copy.industries[industryKey]}
                    </button>
                  )
                })}
              </div>
            </div>

            {/* 维度 2：明暗风格筛选（不限 / 浅色 / 深色） */}
            <div className="min-w-0 space-y-2">
              <p className="text-xs font-semibold text-ink-muted">{copy.filters.toneGroupLabel}</p>
              <div className="flex flex-wrap items-center gap-2">
                {TONE_FILTER_OPTIONS.map((toneOpt) => {
                  const active = selectedTone === toneOpt
                  return (
                    <button
                      key={toneOpt}
                      type="button"
                      data-filter-tone={toneOpt}
                      aria-pressed={active}
                      onClick={() => setSelectedTone(toneOpt)}
                      className={cn(
                        'ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-4 text-xs font-medium',
                        active ? 'border-brand bg-brand text-on-brand' : 'border-line bg-canvas text-ink hover:bg-surface-hover',
                      )}
                    >
                      {copy.filters.tones[toneOpt]}
                    </button>
                  )
                })}
              </div>
            </div>
          </section>

          {/* 模板卡片网格或 0 匹配空态 */}
          <section aria-labelledby={suitesHeadingId} className="min-w-0 space-y-4">
            <h2 id={suitesHeadingId} className="sr-only">
              {copy.pageTitle}
            </h2>

            {filteredSuites.length === 0 ? (
              <div
                data-template-empty="true"
                className="flex flex-col items-center justify-center gap-4 rounded-[var(--radius-card)] border border-dashed border-line-strong bg-surface p-10 text-center shadow-[var(--shadow-card)]"
              >
                <div className="max-w-md space-y-1.5">
                  <h3 className="type-h3 text-ink">{copy.filters.emptyTitle}</h3>
                  <p className="text-sm leading-relaxed text-ink-muted">{copy.filters.emptyDescription}</p>
                </div>
                <Button type="button" variant="outline" data-template-action="reset-filters" onClick={handleResetFilters} className="ui-press-outline min-h-11">
                  {copy.filters.resetFilters}
                </Button>
              </div>
            ) : (
              <div data-template-grid="suites" className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {filteredSuites.map((suite) => {
                  const isActive = suite.themeId === siteState.activeThemeId
                  const display = getSuiteDisplay(suite)
                  const coverAlt = formatCopyTemplate(copy.card.coverAlt, {
                    suiteName: display.name,
                    industry: display.industryLabel,
                    tone: display.toneLabel,
                  })

                  return (
                    <article
                      key={suite.suiteId}
                      data-template-card={suite.suiteId}
                      data-template-industry={suite.industry}
                      data-template-tone={suite.tone}
                      data-template-active={isActive ? 'true' : 'false'}
                      className={cn(
                        'flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-card)] border bg-surface p-4 shadow-[var(--shadow-card)]',
                        isActive ? 'border-brand ring-2 ring-brand/20' : 'border-line',
                      )}
                    >
                      <div className="min-w-0 space-y-3">
                        <div className="overflow-hidden rounded-[var(--radius-control)] border border-line bg-canvas">
                          <Image
                            unoptimized
                            src={buildPageThumbnailSvgDataUri({
                              tone: suite.tone,
                              accentPreset: isActive ? siteState.inquiryAccentPreset : 'indigo',
                              pageKind: 'home',
                            })}
                            alt={coverAlt}
                            width={320}
                            height={192}
                            className="block h-auto w-full object-cover"
                          />
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex max-w-full truncate rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">
                            {display.industryLabel}
                          </span>
                          <span className="inline-flex max-w-full truncate rounded-full border border-line bg-canvas px-2.5 py-0.5 text-xs text-ink-muted">
                            {display.toneLabel}
                          </span>
                          {isActive ? (
                            <span
                              data-template-active-badge="true"
                              className="inline-flex max-w-full truncate rounded-full bg-ok-soft px-2.5 py-0.5 text-xs font-semibold text-ok"
                            >
                              {copy.currentSite.activeCardBadge}
                            </span>
                          ) : null}
                        </div>

                        <div className="min-w-0 space-y-1">
                          <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{display.name}</h3>
                          <p className="text-xs leading-relaxed text-ink-muted">{display.tagline}</p>
                        </div>

                        <p className="text-xs font-medium text-ink-muted">
                          {copy.card.eightPagesBadge} · {formatCopyTemplate(copy.card.blocksTotal, { count: suite.totalBlocks })}
                        </p>

                        {isActive ? renderAccentPresetControls() : null}
                      </div>

                      <div className="flex min-w-0 flex-col gap-2 border-t border-line pt-3">
                        <Button
                          type="button"
                          variant="outline"
                          data-template-action="open-preview"
                          data-template-id={suite.suiteId}
                          onClick={() => setPreviewSuiteId(suite.suiteId)}
                          className="ui-press-outline min-h-11 w-full"
                        >
                          {copy.card.previewSuite}
                        </Button>

                        {!isActive ? (
                          <Button
                            type="button"
                            variant="default"
                            data-template-action="request-switch"
                            data-template-id={suite.suiteId}
                            disabled={effectiveReadOnly || savingSwitch}
                            onClick={() => handleRequestSwitchTemplate(suite.suiteId)}
                            className="ui-press-primary min-h-11 w-full"
                          >
                            {copy.card.useTemplate}
                          </Button>
                        ) : null}
                      </div>
                    </article>
                  )
                })}
              </div>
            )}
          </section>

          {/* 完整站套件 10 行业 × 8 页结构索引矩阵（桌面四列 lg:grid-cols-4、移动单列零横向溢出） */}
          <section
            aria-labelledby={matrixHeadingId}
            data-template-section="suite-matrix"
            className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="min-w-0 space-y-1">
              <h2 id={matrixHeadingId} className="type-h2 text-ink">
                {copy.matrix.heading}
              </h2>
              <p className="type-body text-ink-muted">{copy.matrix.subtitle}</p>
            </div>

            <div className="min-w-0 space-y-4">
              {INDUSTRY_EIGHT_PAGE_MATRIX.map((row) => (
                <article
                  key={row.industry}
                  data-matrix-industry={row.industry}
                  className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <h3 className="type-h3 text-ink">{copy.industries[row.industry]}</h3>
                      <span className="rounded-full border border-line bg-surface px-2.5 py-0.5 text-xs text-ink-muted">
                        {copy.filters.tones[row.defaultTone]}
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      data-template-action="matrix-preview"
                      data-template-id={row.defaultSuiteId}
                      onClick={() => setPreviewSuiteId(row.defaultSuiteId)}
                      className="ui-press-outline min-h-11"
                    >
                      {copy.matrix.openIndustryPreview}
                    </Button>
                  </div>

                  <div data-matrix-grid="pages" className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                    {row.pages.map((page, pageIdx) => (
                      <div
                        key={page.kind}
                        data-matrix-cell={`${row.industry}:${page.kind}`}
                        className="flex min-w-0 items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2.5 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium text-ink">
                            0{pageIdx + 1} · {copy.pages[page.kind].title}
                          </p>
                          <p className="truncate font-mono text-ink-muted">{page.route}</p>
                        </div>
                        <span className="shrink-0 rounded-full bg-surface-muted px-2 py-0.5 text-ink-muted">
                          {formatCopyTemplate(copy.matrix.blocksUnit, { count: page.blockCount })}
                        </span>
                      </div>
                    ))}
                  </div>
                </article>
              ))}
            </div>
          </section>
        </>
      )}

      {/* 原生 <dialog> 换用其他模板二次确认框 */}
      <TemplateSwitchDialog
        open={pendingSwitchSuite !== null}
        targetSuite={pendingSwitchSuite}
        copy={copy}
        busy={savingSwitch}
        errorMessage={switchError}
        onCancel={handleCancelSwitchDialog}
        onConfirm={() => void handleConfirmSwitchTemplate()}
      />
    </div>
  )
}
