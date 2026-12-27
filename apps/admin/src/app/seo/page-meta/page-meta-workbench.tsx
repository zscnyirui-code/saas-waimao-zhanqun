'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  buildDefaultPageMetaWorkspace,
  buildSerpPreview,
  createInitialPageInventory,
  createInitialSiteSeoSettings,
  DEFAULT_CONFIRMED_FACTS,
  extractRedactedReceiptRef,
  filterPagesByMissingAndQuery,
  findNextMissingMetaTarget,
  inspectPageMissingMeta,
  type LocalizedPageSeoDraft,
  type PageMetaWorkspaceContext,
  type PageSeoRecord,
  redactRawUuid,
  SEO_DESCRIPTION_RECOMMENDED_MAX,
  SEO_LOCALES,
  SEO_TITLE_RECOMMENDED_MAX,
  type SeoEditLocale,
  type SiteSeoLocaleTemplate,
  type SiteSeoSettingsDraft,
  validatePageMetaDraft,
} from './page-meta-model'
import { SerpPreviewPanel } from './serp-preview-panel'
import { type SiteSeoSaveReceipt, SiteSeoTemplateCard } from './site-seo-template-card'

type PageSaveReceipt =
  | { readonly kind: 'persisted'; readonly receiptRef: string | null }
  | { readonly kind: 'degraded'; readonly status: number }
  | { readonly kind: 'error'; readonly status: string }

export interface PageMetaWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialWorkspace?: PageMetaWorkspaceContext
  readonly initialPages?: readonly PageSeoRecord[]
  readonly initialSiteSeo?: SiteSeoSettingsDraft
  readonly confirmedFacts?: readonly string[]
  /** Stored pages: the site's own languages, and the canonical address is always the page route */
  readonly siteLocales?: readonly SeoEditLocale[]
}

function sanitizeInitialPages(records: readonly PageSeoRecord[]): readonly PageSeoRecord[] {
  return records.map((page) => ({
    ...page,
    displayRef: redactRawUuid(page.displayRef || page.id, 'PAGE'),
  }))
}

function sanitizeWorkspace(ws: PageMetaWorkspaceContext): PageMetaWorkspaceContext {
  return {
    ...ws,
    workspaceRef: redactRawUuid(ws.workspaceRef, 'WSP'),
    operatorRef: redactRawUuid(ws.operatorRef, 'OPR'),
    siteDisplayRef: redactRawUuid(ws.siteDisplayRef, 'SITE'),
  }
}

export function PageMetaWorkbench({
  locale,
  initialWorkspace,
  initialPages,
  initialSiteSeo,
  confirmedFacts = DEFAULT_CONFIRMED_FACTS,
  siteLocales,
}: PageMetaWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages

  const workspace = useMemo(() => sanitizeWorkspace(initialWorkspace ?? buildDefaultPageMetaWorkspace()), [initialWorkspace])
  const baselinePages = useMemo(() => sanitizeInitialPages(initialPages ?? createInitialPageInventory()), [initialPages])
  const baselineSiteSeo = useMemo(() => initialSiteSeo ?? createInitialSiteSeoSettings(), [initialSiteSeo])

  const [pages, setPages] = useState<readonly PageSeoRecord[]>(baselinePages)
  const [siteSeo, setSiteSeo] = useState<SiteSeoSettingsDraft>(baselineSiteSeo)
  const [selectedPageId, setSelectedPageId] = useState<string>(baselinePages[0]?.id ?? '')
  const [editLocale, setEditLocale] = useState<SeoEditLocale>(siteLocales?.[0] ?? 'en')

  const [onlyMissing, setOnlyMissing] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')

  const [titleError, setTitleError] = useState<string | null>(null)
  const [descError, setDescError] = useState<string | null>(null)
  const [canonicalError, setCanonicalError] = useState<string | null>(null)
  const [claimAlerts, setClaimAlerts] = useState<readonly string[]>([])

  const [savingPage, setSavingPage] = useState(false)
  const [pageReceipt, setPageReceipt] = useState<PageSaveReceipt | null>(null)
  const [siteReceipt, setSiteReceipt] = useState<SiteSeoSaveReceipt | null>(null)
  const [pendingFocus, setPendingFocus] = useState<'title' | 'description' | null>(null)

  const titleInputRef = useRef<HTMLInputElement | null>(null)
  const descTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const canonicalInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!pendingFocus) return
    if (pendingFocus === 'title') {
      titleInputRef.current?.focus()
    } else {
      descTextareaRef.current?.focus()
    }
    setPendingFocus(null)
  }, [pendingFocus])

  const selectedPage = useMemo(() => pages.find((page) => page.id === selectedPageId) ?? pages[0], [pages, selectedPageId])

  const currentLocaleDraft: LocalizedPageSeoDraft = selectedPage?.locales[editLocale] ?? {
    title: '',
    description: '',
  }
  const currentSiteTemplate: SiteSeoLocaleTemplate = siteSeo.locales[editLocale]

  const missingCountInLocale = useMemo(() => pages.filter((page) => inspectPageMissingMeta(page, editLocale).isMissingAny).length, [pages, editLocale])
  const completeCountInLocale = pages.length - missingCountInLocale

  const filteredPages = useMemo(
    () =>
      filterPagesByMissingAndQuery(pages, {
        locale: editLocale,
        onlyMissing,
        query: searchQuery,
        pageLabels: copy.inventory.pageNames,
      }),
    [pages, editLocale, onlyMissing, searchQuery, copy.inventory.pageNames],
  )

  const serpSnapshot = useMemo(
    () =>
      buildSerpPreview({
        pageTitle: currentLocaleDraft.title,
        pageDescription: currentLocaleDraft.description,
        canonicalPath: selectedPage?.canonicalPath ?? '/',
        noindex: selectedPage?.noindex ?? false,
        editLocale,
        siteDomain: workspace.siteDomain,
        defaultLocale: workspace.siteDefaultLocale,
        siteName: workspace.siteNames[editLocale],
        titleTemplate: currentSiteTemplate.titleTemplate,
        defaultDescription: currentSiteTemplate.defaultDescription,
      }),
    [
      currentLocaleDraft.title,
      currentLocaleDraft.description,
      selectedPage?.canonicalPath,
      selectedPage?.noindex,
      editLocale,
      workspace.siteDomain,
      workspace.siteDefaultLocale,
      workspace.siteNames,
      currentSiteTemplate.titleTemplate,
      currentSiteTemplate.defaultDescription,
    ],
  )

  function clearPageFeedback() {
    setTitleError(null)
    setDescError(null)
    setCanonicalError(null)
    setClaimAlerts([])
    setPageReceipt(null)
  }

  function resolveTitleError(code: 'REQUIRED' | 'TOO_LONG' | null): string | null {
    if (code === 'REQUIRED') return copy.editor.errors.titleRequired
    if (code === 'TOO_LONG') return copy.editor.errors.titleTooLong
    return null
  }

  function resolveDescError(code: 'TOO_LONG' | null): string | null {
    if (code === 'TOO_LONG') return copy.editor.errors.descTooLong
    return null
  }

  function resolveCanonicalError(code: 'INVALID_PATH' | null): string | null {
    if (code === 'INVALID_PATH') return copy.editor.errors.canonicalInvalid
    return null
  }

  function updateSelectedLocaleMeta(patch: Partial<LocalizedPageSeoDraft>) {
    if (!selectedPage) return
    setPageReceipt(null)
    setPages((prev) =>
      prev.map((page) => {
        if (page.id !== selectedPage.id) return page
        const existing = page.locales[editLocale] ?? { title: '', description: '' }
        return {
          ...page,
          locales: {
            ...page.locales,
            [editLocale]: { ...existing, ...patch },
          },
        }
      }),
    )
  }

  function updateSelectedPageShared(patch: Partial<Pick<PageSeoRecord, 'canonicalPath' | 'noindex'>>) {
    if (!selectedPage) return
    setPageReceipt(null)
    setPages((prev) => prev.map((page) => (page.id === selectedPage.id ? { ...page, ...patch } : page)))
  }

  function updateSiteTemplateForLocale(patch: Partial<SiteSeoLocaleTemplate>) {
    setSiteReceipt(null)
    setSiteSeo((prev) => ({
      ...prev,
      locales: {
        ...prev.locales,
        [editLocale]: {
          ...prev.locales[editLocale],
          ...patch,
        },
      },
    }))
  }

  function handleLocateMissingMeta() {
    if (!selectedPage) return
    const target = findNextMissingMetaTarget(pages, selectedPage.id, editLocale, siteLocales)
    if (!target) return
    if (searchQuery.trim().length > 0) {
      setSearchQuery('')
    }
    if (target.locale !== editLocale) {
      setEditLocale(target.locale)
      setSiteReceipt(null)
    }
    setSelectedPageId(target.pageId)
    clearPageFeedback()
    setPendingFocus(target.focusField)
    if (target.focusField === 'title') {
      titleInputRef.current?.focus()
    } else {
      descTextareaRef.current?.focus()
    }
  }

  function handleResetCurrentPageDraft() {
    if (!selectedPage) return
    const initial = baselinePages.find((page) => page.id === selectedPage.id)
    if (!initial) return
    setPages((prev) =>
      prev.map((page) => {
        if (page.id !== selectedPage.id) return page
        return {
          ...page,
          canonicalPath: initial.canonicalPath,
          noindex: initial.noindex,
          locales: {
            ...page.locales,
            [editLocale]: initial.locales[editLocale],
          },
        }
      }),
    )
    clearPageFeedback()
  }

  async function submitPageMeta() {
    if (!selectedPage) return
    const check = validatePageMetaDraft({
      title: currentLocaleDraft.title,
      description: currentLocaleDraft.description,
      canonicalPath: selectedPage.canonicalPath,
      confirmedFacts,
    })

    const nextTitleErr = resolveTitleError(check.titleErrorCode)
    const nextDescErr = resolveDescError(check.descriptionErrorCode)
    const nextCanonicalErr = resolveCanonicalError(check.canonicalErrorCode)

    setTitleError(nextTitleErr)
    setDescError(nextDescErr)
    setCanonicalError(nextCanonicalErr)
    setClaimAlerts(check.unverifiedClaims)

    if (!check.valid) {
      setPageReceipt(null)
      if (nextTitleErr) {
        titleInputRef.current?.focus()
      } else if (nextDescErr) {
        descTextareaRef.current?.focus()
      } else if (nextCanonicalErr) {
        canonicalInputRef.current?.focus()
      } else if (check.unverifiedClaims.length > 0) {
        titleInputRef.current?.focus()
      }
      return
    }

    setSavingPage(true)
    setPageReceipt(null)
    try {
      const response = await fetch(`/api/pages/${encodeURIComponent(selectedPage.id)}/meta`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          locale: editLocale,
          title: currentLocaleDraft.title.trim(),
          description: currentLocaleDraft.description.trim(),
          canonicalPath: selectedPage.canonicalPath.trim(),
          noindex: selectedPage.noindex,
        }),
      })

      if (response.status === 404 || response.status === 501) {
        setPageReceipt({ kind: 'degraded', status: response.status })
        return
      }

      if (!response.ok) {
        setPageReceipt({ kind: 'error', status: String(response.status) })
        return
      }

      let payload: unknown = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      setPageReceipt({
        kind: 'persisted',
        receiptRef: extractRedactedReceiptRef(payload, 'PREV'),
      })
    } catch {
      setPageReceipt({ kind: 'error', status: 'NETWORK_ERR' })
    } finally {
      setSavingPage(false)
    }
  }

  function handlePageFormSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void submitPageMeta()
  }

  const pageNameMap: Readonly<Record<string, string>> = copy.inventory.pageNames

  return (
    <div className="min-w-0 space-y-6">
      {/* 顶部指标概览、编辑语种切换与一键定位缺失 Meta */}
      <section className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-ink">{copy.localeSwitcher.label}</span>
            {/* biome-ignore lint/a11y/useSemanticElements: 编辑语种为即时视图切换按钮组而非表单字段集 */}
            <div role="group" aria-label={copy.localeSwitcher.label} className="flex flex-wrap items-center gap-1.5">
              {(siteLocales ?? SEO_LOCALES).map((locKey) => (
                <button
                  key={locKey}
                  type="button"
                  aria-pressed={editLocale === locKey}
                  onClick={() => {
                    if (editLocale === locKey) return
                    setEditLocale(locKey)
                    clearPageFeedback()
                    setSiteReceipt(null)
                  }}
                  className="ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-ink-muted hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand-soft aria-pressed:text-brand"
                >
                  {copy.localeSwitcher.options[locKey]}
                </button>
              ))}
            </div>
          </div>

          <Button type="button" variant="outline" data-seo-action="locate-missing-meta" className="min-h-11" onClick={handleLocateMissingMeta}>
            {copy.summary.locateAction}
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <p className="text-xs text-ink-muted">{copy.summary.workspaceLabel}</p>
            <p className="mt-1 font-mono text-sm font-semibold text-ink [overflow-wrap:anywhere]">{workspace.workspaceRef}</p>
          </div>
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <p className="text-xs text-ink-muted">{copy.summary.totalPages}</p>
            <p className="mt-1 text-lg font-semibold tabular-nums text-ink">{pages.length}</p>
          </div>
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <p className="text-xs text-ink-muted">{copy.summary.completePages}</p>
            <p className="mt-1 text-lg font-semibold tabular-nums text-ok">{completeCountInLocale}</p>
          </div>
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <p className="text-xs text-ink-muted">{copy.summary.missingPages}</p>
            <p className={`mt-1 text-lg font-semibold tabular-nums ${missingCountInLocale > 0 ? 'text-warn' : 'text-ok'}`}>{missingCountInLocale}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
          <span className="font-medium text-ink">{copy.summary.confirmedFactsLabel}:</span>
          {confirmedFacts.map((fact) => (
            <span key={fact} className="inline-flex rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-0.5 font-medium text-ok">
              {fact}
            </span>
          ))}
          {missingCountInLocale === 0 ? <span className="text-ok">{copy.summary.allCompleteNotice}</span> : null}
        </div>
      </section>

      {/* 三栏主工作区：左侧页面清单与缺失筛选 | 中间逐页 Meta 表单 | 右侧实时 SERP 搜索摘要预览 */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <aside className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] lg:col-span-4">
          <h2 className="type-h3 text-ink">{copy.inventory.heading}</h2>

          <search className="space-y-3">
            <div className="space-y-1.5">
              <label htmlFor="seo-page-search" className="block text-xs font-medium text-ink">
                {copy.inventory.searchLabel}
              </label>
              <input
                id="seo-page-search"
                name="pageQuery"
                data-seo-field="page-search"
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={copy.inventory.searchPlaceholder}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid="false"
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
              />
            </div>

            {/* biome-ignore lint/a11y/useSemanticElements: 列表过滤切换按钮组 */}
            <div role="group" aria-label={copy.inventory.filterGroupLabel} className="flex flex-wrap gap-2">
              <button
                type="button"
                data-seo-filter="all"
                aria-pressed={!onlyMissing}
                onClick={() => setOnlyMissing(false)}
                className="ui-interactive min-h-11 flex-1 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-ink-muted hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand-soft aria-pressed:text-brand"
              >
                {copy.inventory.filterAll} ({pages.length})
              </button>
              <button
                type="button"
                data-seo-filter="missing"
                aria-pressed={onlyMissing}
                onClick={() => setOnlyMissing(true)}
                className="ui-interactive min-h-11 flex-1 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-ink-muted hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand-soft aria-pressed:text-brand"
              >
                {copy.inventory.filterMissing} ({missingCountInLocale})
              </button>
            </div>
          </search>

          {filteredPages.length === 0 ? (
            <div className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-center">
              <p className="text-xs text-ink-muted">{copy.inventory.emptyFiltered}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-11"
                onClick={() => {
                  setOnlyMissing(false)
                  setSearchQuery('')
                }}
              >
                {copy.inventory.clearFilterAction}
              </Button>
            </div>
          ) : (
            <ul className="space-y-2">
              {filteredPages.map((page) => {
                const isSelected = selectedPage?.id === page.id
                const missing = inspectPageMissingMeta(page, editLocale)
                const statusLabel =
                  missing.missingTitle && missing.missingDescription
                    ? copy.inventory.statusMissingBoth
                    : missing.missingTitle
                      ? copy.inventory.statusMissingTitle
                      : missing.missingDescription
                        ? copy.inventory.statusMissingDesc
                        : copy.inventory.statusComplete

                return (
                  <li key={page.id}>
                    <button
                      type="button"
                      data-seo-page-item={page.slotKey}
                      aria-pressed={isSelected}
                      onClick={() => {
                        setSelectedPageId(page.id)
                        clearPageFeedback()
                      }}
                      className="ui-interactive flex min-h-11 w-full flex-col items-start gap-1.5 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2.5 text-left hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand-soft"
                    >
                      <div className="flex w-full flex-wrap items-center justify-between gap-1.5">
                        <span className="text-sm font-medium text-ink [overflow-wrap:anywhere]">{pageNameMap[page.slotKey] ?? page.slotKey}</span>
                        <span
                          className={`inline-flex rounded-[var(--radius-pill)] px-2 py-0.5 text-xs font-medium ${
                            missing.isMissingAny ? 'bg-warn-soft text-warn' : 'bg-ok-soft text-ok'
                          }`}
                        >
                          {statusLabel}
                        </span>
                      </div>
                      <div className="flex w-full flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                        <span className="font-mono [overflow-wrap:anywhere]">{page.route}</span>
                        {page.isTemplatePage ? (
                          <span className="inline-flex rounded-[var(--radius-pill)] bg-info-soft px-2 py-0.5 text-xs font-medium text-info">
                            {copy.inventory.templateBadge}
                          </span>
                        ) : null}
                        {page.noindex ? (
                          <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 text-xs font-medium text-ink-muted">
                            {copy.inventory.noindexBadge}
                          </span>
                        ) : null}
                      </div>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </aside>

        {selectedPage ? (
          <div className="min-w-0 lg:col-span-4">
            <form
              data-seo-form="page-meta-editor"
              aria-labelledby="page-meta-editor-heading"
              method="POST"
              action="#"
              noValidate
              onSubmit={handlePageFormSubmit}
              className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
            >
              <div className="space-y-1.5 border-b border-line pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 id="page-meta-editor-heading" className="type-h3 text-ink">
                    {copy.editor.heading}
                  </h2>
                  <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 font-mono text-xs text-ink-muted">
                    {copy.editor.pageRefLabel}: {selectedPage.displayRef}
                  </span>
                </div>
                <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                  {copy.editor.routeLabel}: <span className="font-mono text-ink">{selectedPage.route}</span>
                </p>
              </div>

              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="seo-meta-title" className="text-sm font-medium text-ink">
                    {copy.editor.titleLabel}
                  </label>
                  <span
                    data-seo-counter="title"
                    className={`text-xs tabular-nums ${
                      currentLocaleDraft.title.trim().length > SEO_TITLE_RECOMMENDED_MAX ? 'font-medium text-warn' : 'text-ink-muted'
                    }`}
                  >
                    {currentLocaleDraft.title.length} / {SEO_TITLE_RECOMMENDED_MAX}
                  </span>
                </div>
                <p id="seo-meta-title-hint" className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                  {copy.editor.titleHint}
                </p>
                <input
                  ref={titleInputRef}
                  id="seo-meta-title"
                  name="title"
                  data-seo-field="title"
                  type="text"
                  required
                  placeholder={copy.editor.titlePlaceholder}
                  value={currentLocaleDraft.title}
                  onChange={(event) => {
                    const nextTitle = event.target.value
                    updateSelectedLocaleMeta({ title: nextTitle })
                    if (titleError || claimAlerts.length > 0) {
                      const recheck = validatePageMetaDraft({
                        title: nextTitle,
                        description: currentLocaleDraft.description,
                        canonicalPath: selectedPage.canonicalPath,
                        confirmedFacts,
                      })
                      if (!recheck.titleErrorCode) setTitleError(null)
                      if (recheck.unverifiedClaims.length === 0) setClaimAlerts([])
                    }
                  }}
                  onBlur={() => {
                    const check = validatePageMetaDraft({
                      title: currentLocaleDraft.title,
                      description: currentLocaleDraft.description,
                      canonicalPath: selectedPage.canonicalPath,
                      confirmedFacts,
                    })
                    setTitleError(resolveTitleError(check.titleErrorCode))
                  }}
                  aria-invalid={titleError ? 'true' : 'false'}
                  aria-describedby={titleError ? 'seo-meta-title-hint seo-meta-title-error' : 'seo-meta-title-hint'}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink aria-invalid:border-danger"
                />
                {currentLocaleDraft.title.trim().length > SEO_TITLE_RECOMMENDED_MAX && !titleError ? (
                  <p className="text-xs text-warn">{copy.editor.titleTruncateWarn}</p>
                ) : null}
                {titleError ? (
                  <p id="seo-meta-title-error" data-seo-error="title" role="alert" className="text-xs text-danger">
                    {titleError}
                  </p>
                ) : null}
              </div>

              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="seo-meta-description" className="text-sm font-medium text-ink">
                    {copy.editor.descLabel}
                  </label>
                  <span
                    data-seo-counter="description"
                    className={`text-xs tabular-nums ${
                      currentLocaleDraft.description.trim().length > SEO_DESCRIPTION_RECOMMENDED_MAX ? 'font-medium text-warn' : 'text-ink-muted'
                    }`}
                  >
                    {currentLocaleDraft.description.length} / {SEO_DESCRIPTION_RECOMMENDED_MAX}
                  </span>
                </div>
                <p id="seo-meta-description-hint" className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                  {copy.editor.descHint}
                </p>
                <textarea
                  ref={descTextareaRef}
                  id="seo-meta-description"
                  name="description"
                  data-seo-field="description"
                  placeholder={copy.editor.descPlaceholder}
                  value={currentLocaleDraft.description}
                  onChange={(event) => {
                    const nextDesc = event.target.value
                    updateSelectedLocaleMeta({ description: nextDesc })
                    if (descError || claimAlerts.length > 0) {
                      const recheck = validatePageMetaDraft({
                        title: currentLocaleDraft.title,
                        description: nextDesc,
                        canonicalPath: selectedPage.canonicalPath,
                        confirmedFacts,
                      })
                      if (!recheck.descriptionErrorCode) setDescError(null)
                      if (recheck.unverifiedClaims.length === 0) setClaimAlerts([])
                    }
                  }}
                  onBlur={() => {
                    const check = validatePageMetaDraft({
                      title: currentLocaleDraft.title,
                      description: currentLocaleDraft.description,
                      canonicalPath: selectedPage.canonicalPath,
                      confirmedFacts,
                    })
                    setDescError(resolveDescError(check.descriptionErrorCode))
                  }}
                  aria-invalid={descError ? 'true' : 'false'}
                  aria-describedby={descError ? 'seo-meta-description-hint seo-meta-description-error' : 'seo-meta-description-hint'}
                  className="ui-interactive min-h-24 w-full resize-y rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink aria-invalid:border-danger"
                />
                {currentLocaleDraft.description.trim().length > SEO_DESCRIPTION_RECOMMENDED_MAX && !descError ? (
                  <p className="text-xs text-warn">{copy.editor.descTruncateWarn}</p>
                ) : null}
                {descError ? (
                  <p id="seo-meta-description-error" data-seo-error="description" role="alert" className="text-xs text-danger">
                    {descError}
                  </p>
                ) : null}
              </div>

              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="seo-meta-canonical" className="text-sm font-medium text-ink">
                    {copy.editor.canonicalLabel}
                  </label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    data-seo-action="reset-canonical"
                    className="min-h-11"
                    onClick={() => {
                      updateSelectedPageShared({ canonicalPath: selectedPage.route })
                      setCanonicalError(null)
                    }}
                  >
                    {copy.editor.resetCanonicalAction}
                  </Button>
                </div>
                <p id="seo-meta-canonical-hint" className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                  {copy.editor.canonicalHint}
                </p>
                <input
                  ref={canonicalInputRef}
                  id="seo-meta-canonical"
                  name="canonicalPath"
                  readOnly={siteLocales !== undefined}
                  data-seo-field="canonicalPath"
                  type="text"
                  required
                  value={selectedPage.canonicalPath}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  onChange={(event) => {
                    const nextCanonical = event.target.value
                    updateSelectedPageShared({ canonicalPath: nextCanonical })
                    if (canonicalError) {
                      const recheck = validatePageMetaDraft({
                        title: currentLocaleDraft.title,
                        description: currentLocaleDraft.description,
                        canonicalPath: nextCanonical,
                        confirmedFacts,
                      })
                      if (!recheck.canonicalErrorCode) setCanonicalError(null)
                    }
                  }}
                  onBlur={() => {
                    const check = validatePageMetaDraft({
                      title: currentLocaleDraft.title,
                      description: currentLocaleDraft.description,
                      canonicalPath: selectedPage.canonicalPath,
                      confirmedFacts,
                    })
                    setCanonicalError(resolveCanonicalError(check.canonicalErrorCode))
                  }}
                  aria-invalid={canonicalError ? 'true' : 'false'}
                  aria-describedby={canonicalError ? 'seo-meta-canonical-hint seo-meta-canonical-error' : 'seo-meta-canonical-hint'}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 font-mono text-sm text-ink aria-invalid:border-danger"
                />
                {canonicalError ? (
                  <p id="seo-meta-canonical-error" data-seo-error="canonicalPath" role="alert" className="text-xs text-danger">
                    {canonicalError}
                  </p>
                ) : null}
              </div>

              <div className="border-t border-line pt-3">
                <label htmlFor="seo-meta-noindex" className="inline-flex min-h-11 min-w-0 cursor-pointer items-center gap-3 py-1.5">
                  <button
                    id="seo-meta-noindex"
                    type="button"
                    role="switch"
                    data-seo-field="noindex"
                    aria-checked={selectedPage.noindex ? 'true' : 'false'}
                    aria-describedby="seo-meta-noindex-desc"
                    onClick={() => updateSelectedPageShared({ noindex: !selectedPage.noindex })}
                    className={`ui-interactive inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-[var(--radius-pill)] border p-0.5 motion-reduce:transition-none ${
                      selectedPage.noindex ? 'border-brand bg-brand' : 'border-line-strong bg-surface-muted'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`pointer-events-none block size-4 rounded-full bg-surface shadow-[var(--shadow-card)] transition-transform duration-150 ease-out motion-reduce:transition-none ${
                        selectedPage.noindex ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                  <span className="min-w-0 flex-1 space-y-0.5">
                    <span className="type-body block text-ink [overflow-wrap:anywhere]">{copy.editor.noindexLabel}</span>
                    <span id="seo-meta-noindex-desc" className="type-caption block text-ink-muted [overflow-wrap:anywhere]">
                      {copy.editor.noindexDesc}
                    </span>
                  </span>
                </label>
              </div>

              {claimAlerts.length > 0 ? (
                <div
                  data-seo-error="claim-guard"
                  role="alert"
                  className="space-y-1 rounded-[var(--radius-control)] border border-danger bg-danger-soft p-3 text-xs text-danger"
                >
                  <p className="font-medium">{copy.editor.errors.claimGuardTitle}</p>
                  <p className="[overflow-wrap:anywhere]">
                    {copy.editor.errors.claimGuardPrefix}
                    {claimAlerts.join(', ')}
                  </p>
                </div>
              ) : null}

              {pageReceipt?.kind === 'persisted' ? (
                <div
                  data-seo-receipt="page-persisted"
                  role="status"
                  className="space-y-1 rounded-[var(--radius-control)] border border-ok bg-ok-soft p-3.5 text-xs text-ok"
                >
                  <p className="font-medium">{copy.editor.receipts.persistedTitle}</p>
                  <p className="text-ink [overflow-wrap:anywhere]">{copy.editor.receipts.persistedBody}</p>
                  {pageReceipt.receiptRef ? (
                    <p className="font-mono text-ink-muted">
                      {copy.editor.receipts.revisionLabel}
                      {pageReceipt.receiptRef}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {pageReceipt?.kind === 'degraded' ? (
                <div
                  data-seo-receipt="page-degraded"
                  role="status"
                  className="space-y-1 rounded-[var(--radius-control)] border border-warn bg-warn-soft p-3.5 text-xs text-warn"
                >
                  <p className="font-medium">{copy.editor.receipts.degradedTitle}</p>
                  <p className="text-ink [overflow-wrap:anywhere]">{copy.editor.receipts.degradedBody.replace('{status}', String(pageReceipt.status))}</p>
                </div>
              ) : null}

              {pageReceipt?.kind === 'error' ? (
                <div
                  data-seo-receipt="page-error"
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger bg-danger-soft p-3.5 text-xs text-danger"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="font-medium">{copy.editor.receipts.errorTitle}</p>
                    <p className="text-ink [overflow-wrap:anywhere]">{copy.editor.receipts.errorBody.replace('{status}', pageReceipt.status)}</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-seo-action="retry-page-meta"
                    disabled={savingPage}
                    className="min-h-11"
                    onClick={() => void submitPageMeta()}
                  >
                    {copy.editor.retryAction}
                  </Button>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button type="submit" data-seo-action="save-page-meta" disabled={savingPage} aria-busy={savingPage ? 'true' : undefined} className="min-h-11">
                  {savingPage ? copy.editor.savingAction : copy.editor.saveAction}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  data-seo-action="reset-page-meta"
                  disabled={savingPage}
                  className="min-h-11"
                  onClick={handleResetCurrentPageDraft}
                >
                  {copy.editor.resetAction}
                </Button>
              </div>
            </form>
          </div>
        ) : null}

        <div className="min-w-0 lg:col-span-4">
          <SerpPreviewPanel copy={copy.serp} siteDomain={workspace.siteDomain} snapshot={serpSnapshot} />
        </div>
      </div>

      {/* 站点级标题与默认描述模板管理 */}
      <SiteSeoTemplateCard
        copy={copy.siteTemplate}
        editLocale={editLocale}
        localeBadgeLabel={copy.localeSwitcher.options[editLocale]}
        siteApiId={workspace.siteApiId}
        siteDisplayRef={workspace.siteDisplayRef}
        value={currentSiteTemplate}
        confirmedFacts={confirmedFacts}
        receipt={siteReceipt}
        onChange={updateSiteTemplateForLocale}
        onReceiptChange={setSiteReceipt}
      />
    </div>
  )
}
