'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  canEditSeoMeta,
  compilePublishedHtmlTitle,
  compilePublishedTitleTag,
  extractRedactedReceiptRef,
  isPageLocaleComplete,
  type LocalizedMetaDraft,
  META_PERSIST_ENDPOINTS,
  META_PERSIST_LOCALES,
  type MerchantSeoPageItem,
  type MerchantSiteSeoConfig,
  type MetaPersistActorRole,
  type MetaPersistInventorySnapshot,
  type MetaPersistLoadStatus,
  type MetaPersistLocale,
  type MetaPersistWorkspaceSummary,
  redactRawUuid,
  resolveInventorySnapshotFromHttp,
  SEO_DESCRIPTION_MAX_CHARS,
  SEO_TITLE_MAX_CHARS,
  SEO_TITLE_TEMPLATE_MAX_CHARS,
  validatePageLocaleMetaDraft,
  validateSiteTitleTemplateDraft,
} from './meta-persist-model'
import { FACTS_WORKBENCH_ROUTE, type UnverifiedSeoClaimHit } from './seo-claim-guard'

type WriteReceipt =
  | { readonly kind: 'saved'; readonly receiptRef: string | null }
  | { readonly kind: 'degraded'; readonly status: number }
  | { readonly kind: 'error'; readonly status: string; readonly reason?: string }

export interface MetaPersistWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly workspaceSummary: MetaPersistWorkspaceSummary
  readonly initialSnapshot?: MetaPersistInventorySnapshot | null
  readonly autoFetch?: boolean
}

export function MetaPersistWorkbench({ locale, workspaceSummary, initialSnapshot = null, autoFetch = true }: MetaPersistWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages

  const [loadingInventory, setLoadingInventory] = useState<boolean>(() => Boolean(autoFetch && !initialSnapshot))
  const [loadStatus, setLoadStatus] = useState<MetaPersistLoadStatus>(() => initialSnapshot?.status ?? 'ready')
  const [lastHttpStatus, setLastHttpStatus] = useState<number>(() => initialSnapshot?.httpStatus ?? 200)
  const [actorRole, setActorRole] = useState<MetaPersistActorRole>(() => initialSnapshot?.actorRole ?? workspaceSummary.actorRole)

  const [site, setSite] = useState<MerchantSiteSeoConfig | null>(() => initialSnapshot?.site ?? null)
  const [pages, setPages] = useState<readonly MerchantSeoPageItem[]>(() => initialSnapshot?.pages ?? [])
  const [savedBaselinePages, setSavedBaselinePages] = useState<readonly MerchantSeoPageItem[]>(() => initialSnapshot?.pages ?? [])
  const [confirmedFacts, setConfirmedFacts] = useState<readonly string[]>(() => initialSnapshot?.confirmedFacts ?? [])

  const [selectedPageId, setSelectedPageId] = useState<string>(() => initialSnapshot?.pages[0]?.pageId ?? '')
  const [editLocale, setEditLocale] = useState<MetaPersistLocale>('en')
  const [searchQuery, setSearchQuery] = useState('')
  const [onlyIncomplete, setOnlyIncomplete] = useState(false)

  const [titleError, setTitleError] = useState<string | null>(null)
  const [descriptionError, setDescriptionError] = useState<string | null>(null)
  const [claimHits, setClaimHits] = useState<readonly UnverifiedSeoClaimHit[]>([])
  const [savingPage, setSavingPage] = useState(false)
  const [pageReceipt, setPageReceipt] = useState<WriteReceipt | null>(null)

  const [siteTemplateError, setSiteTemplateError] = useState<string | null>(null)
  const [siteClaimHits, setSiteClaimHits] = useState<readonly UnverifiedSeoClaimHit[]>([])
  const [savingSite, setSavingSite] = useState(false)
  const [siteReceipt, setSiteReceipt] = useState<WriteReceipt | null>(null)

  const savingPageRef = useRef(false)
  const savingSiteRef = useRef(false)
  const loadingInventoryRef = useRef(false)
  const titleInputRef = useRef<HTMLInputElement | null>(null)
  const descriptionInputRef = useRef<HTMLTextAreaElement | null>(null)
  const siteTemplateInputRef = useRef<HTMLInputElement | null>(null)

  const isReadOnly = !canEditSeoMeta(actorRole) || loadStatus === 'forbidden'

  const applySnapshot = useCallback((snapshot: MetaPersistInventorySnapshot) => {
    setLoadStatus(snapshot.status)
    setLastHttpStatus(snapshot.httpStatus)
    setActorRole(snapshot.actorRole)
    setSite(snapshot.site)
    setPages(snapshot.pages)
    setSavedBaselinePages(snapshot.pages)
    setConfirmedFacts(snapshot.confirmedFacts)
    setSelectedPageId((prevId) => {
      if (prevId && snapshot.pages.some((item) => item.pageId === prevId)) {
        return prevId
      }
      return snapshot.pages[0]?.pageId ?? ''
    })
  }, [])

  const fetchInventory = useCallback(async () => {
    if (loadingInventoryRef.current) return
    loadingInventoryRef.current = true
    setLoadingInventory(true)
    try {
      const response = await fetch(META_PERSIST_ENDPOINTS.inventory, {
        method: 'GET',
        headers: { accept: 'application/json' },
      })
      let payload: unknown = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      const snapshot = resolveInventorySnapshotFromHttp(response.status, payload, workspaceSummary.actorRole)
      applySnapshot(snapshot)
    } catch {
      setLoadStatus('load_error')
      setLastHttpStatus(0)
    } finally {
      loadingInventoryRef.current = false
      setLoadingInventory(false)
    }
  }, [applySnapshot, workspaceSummary.actorRole])

  useEffect(() => {
    if (!autoFetch || initialSnapshot) return
    void fetchInventory()
  }, [autoFetch, initialSnapshot, fetchInventory])

  const selectedPage = useMemo(() => pages.find((item) => item.pageId === selectedPageId) ?? pages[0] ?? null, [pages, selectedPageId])

  const activeDraft: LocalizedMetaDraft = selectedPage?.locales[editLocale] ?? { title: '', description: '' }
  const activeSiteTemplate = site?.titleTemplates[editLocale] ?? '{{pageTitle}} | {{siteName}}'
  const activeSiteName = site?.siteNames[editLocale] ?? ''

  const templatePageCount = useMemo(() => pages.filter((item) => item.isProductTemplate).length, [pages])
  const incompleteCount = useMemo(() => pages.filter((item) => !isPageLocaleComplete(item, editLocale)).length, [pages, editLocale])

  const filteredPages = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    return pages.filter((page) => {
      if (onlyIncomplete && isPageLocaleComplete(page, editLocale)) return false
      if (!query) return true
      return page.pageName.toLowerCase().includes(query) || page.slugPath.toLowerCase().includes(query) || page.displayRef.toLowerCase().includes(query)
    })
  }, [pages, editLocale, onlyIncomplete, searchQuery])

  const compiledTitle = useMemo(
    () =>
      compilePublishedHtmlTitle({
        pageTitle: activeDraft.title,
        siteName: activeSiteName,
        titleTemplate: activeSiteTemplate,
      }),
    [activeDraft.title, activeSiteName, activeSiteTemplate],
  )

  const compiledTitleTag = useMemo(
    () =>
      compilePublishedTitleTag({
        pageTitle: activeDraft.title,
        siteName: activeSiteName,
        titleTemplate: activeSiteTemplate,
      }),
    [activeDraft.title, activeSiteName, activeSiteTemplate],
  )

  function clearPageValidationFeedback() {
    setTitleError(null)
    setDescriptionError(null)
    setClaimHits([])
    setPageReceipt(null)
  }

  function resolveTitleErrorText(code: 'REQUIRED' | 'TOO_LONG' | null): string | null {
    if (code === 'REQUIRED') return copy.editor.errors.titleRequired
    if (code === 'TOO_LONG') return copy.editor.errors.titleTooLong
    return null
  }

  function resolveDescriptionErrorText(code: 'TOO_LONG' | null): string | null {
    if (code === 'TOO_LONG') return copy.editor.errors.descriptionTooLong
    return null
  }

  function resolveSiteTemplateErrorText(code: 'REQUIRED' | 'TOO_LONG' | 'MISSING_PAGE_TOKEN' | null): string | null {
    if (code === 'REQUIRED') return copy.siteTemplate.errors.required
    if (code === 'TOO_LONG') return copy.siteTemplate.errors.tooLong
    if (code === 'MISSING_PAGE_TOKEN') return copy.siteTemplate.errors.missingPagePlaceholder
    return null
  }

  function updatePageLocaleDraft(patch: Partial<LocalizedMetaDraft>) {
    if (!selectedPage || isReadOnly) return
    setPageReceipt(null)
    setPages((prev) =>
      prev.map((item) => {
        if (item.pageId !== selectedPage.pageId) return item
        return {
          ...item,
          locales: {
            ...item.locales,
            [editLocale]: {
              ...item.locales[editLocale],
              ...patch,
            },
          },
        }
      }),
    )
  }

  function handleTitleInputChange(nextTitle: string) {
    updatePageLocaleDraft({ title: nextTitle })
    if (nextTitle.length > SEO_TITLE_MAX_CHARS) {
      setTitleError(copy.editor.errors.titleTooLong)
    } else if (titleError) {
      setTitleError(nextTitle.trim().length === 0 ? copy.editor.errors.titleRequired : null)
    }
    if (claimHits.length > 0) {
      const recheck = validatePageLocaleMetaDraft({
        title: nextTitle,
        description: activeDraft.description,
        confirmedFacts,
      })
      setClaimHits(recheck.unverifiedClaims)
    }
  }

  function handleDescriptionInputChange(nextDescription: string) {
    updatePageLocaleDraft({ description: nextDescription })
    if (nextDescription.length > SEO_DESCRIPTION_MAX_CHARS) {
      setDescriptionError(copy.editor.errors.descriptionTooLong)
    } else if (descriptionError) {
      setDescriptionError(null)
    }
    if (claimHits.length > 0) {
      const recheck = validatePageLocaleMetaDraft({
        title: activeDraft.title,
        description: nextDescription,
        confirmedFacts,
      })
      setClaimHits(recheck.unverifiedClaims)
    }
  }

  function toggleSelectedPageNoindex() {
    if (!selectedPage || isReadOnly) return
    setPageReceipt(null)
    setPages((prev) => prev.map((item) => (item.pageId === selectedPage.pageId ? { ...item, noindex: !item.noindex } : item)))
  }

  function restoreSelectedPageBaseline() {
    if (!selectedPage || isReadOnly) return
    const baseline = savedBaselinePages.find((item) => item.pageId === selectedPage.pageId)
    if (!baseline) return
    setPages((prev) => prev.map((item) => (item.pageId === selectedPage.pageId ? baseline : item)))
    clearPageValidationFeedback()
  }

  function handleSiteTemplateChange(nextTemplate: string) {
    if (!site || isReadOnly) return
    setSiteReceipt(null)
    setSite({
      ...site,
      titleTemplates: {
        ...site.titleTemplates,
        [editLocale]: nextTemplate,
      },
    })
    if (nextTemplate.length > SEO_TITLE_TEMPLATE_MAX_CHARS) {
      setSiteTemplateError(copy.siteTemplate.errors.tooLong)
    } else if (siteTemplateError) {
      const recheck = validateSiteTitleTemplateDraft({ titleTemplate: nextTemplate, confirmedFacts })
      setSiteTemplateError(resolveSiteTemplateErrorText(recheck.templateError))
    }
    if (siteClaimHits.length > 0) {
      const recheck = validateSiteTitleTemplateDraft({ titleTemplate: nextTemplate, confirmedFacts })
      setSiteClaimHits(recheck.unverifiedClaims)
    }
  }

  function appendSiteTemplatePlaceholder(placeholder: '{{pageTitle}}' | '{{siteName}}') {
    if (!site || isReadOnly) return
    const current = site.titleTemplates[editLocale]
    if (current.includes(placeholder)) return
    const nextValue = current.trim().length > 0 ? `${current.trim()} | ${placeholder}` : placeholder
    handleSiteTemplateChange(nextValue)
    siteTemplateInputRef.current?.focus()
  }

  async function submitSiteTemplate() {
    if (!site || isReadOnly || savingSiteRef.current) return

    const validation = validateSiteTitleTemplateDraft({
      titleTemplate: activeSiteTemplate,
      confirmedFacts,
    })
    const errText = resolveSiteTemplateErrorText(validation.templateError)
    setSiteTemplateError(errText)
    setSiteClaimHits(validation.unverifiedClaims)

    if (!validation.valid) {
      setSiteReceipt(null)
      siteTemplateInputRef.current?.focus()
      return
    }

    savingSiteRef.current = true
    setSavingSite(true)
    setSiteReceipt(null)
    const trimmedTemplate = activeSiteTemplate.trim()

    try {
      const response = await fetch(META_PERSIST_ENDPOINTS.siteSeoSettings(site.siteId), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          locale: editLocale,
          titleTemplate: trimmedTemplate,
        }),
      })

      if (response.status === 403) {
        setActorRole('viewer')
        return
      }

      if (response.status === 404 || response.status === 501 || response.status === 503) {
        setSiteReceipt({ kind: 'degraded', status: response.status })
        return
      }

      if (!response.ok) {
        setSiteReceipt({ kind: 'error', status: String(response.status) })
        return
      }

      let payload: unknown = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }

      setSite((prev) =>
        prev
          ? {
              ...prev,
              titleTemplates: {
                ...prev.titleTemplates,
                [editLocale]: trimmedTemplate,
              },
            }
          : prev,
      )
      setSiteReceipt({
        kind: 'saved',
        receiptRef: extractRedactedReceiptRef(payload, 'SREV'),
      })
    } catch {
      setSiteReceipt({ kind: 'error', status: 'NETWORK_ERROR' })
    } finally {
      savingSiteRef.current = false
      setSavingSite(false)
    }
  }

  async function submitPageMeta() {
    if (!selectedPage || isReadOnly || savingPageRef.current) return

    const validation = validatePageLocaleMetaDraft({
      title: activeDraft.title,
      description: activeDraft.description,
      confirmedFacts,
    })

    const nextTitleErr = resolveTitleErrorText(validation.titleError)
    const nextDescErr = resolveDescriptionErrorText(validation.descriptionError)

    setTitleError(nextTitleErr)
    setDescriptionError(nextDescErr)
    setClaimHits(validation.unverifiedClaims)

    if (!validation.valid) {
      setPageReceipt(null)
      if (nextTitleErr) {
        titleInputRef.current?.focus()
      } else if (nextDescErr) {
        descriptionInputRef.current?.focus()
      } else {
        titleInputRef.current?.focus()
      }
      return
    }

    savingPageRef.current = true
    setSavingPage(true)
    setPageReceipt(null)

    const trimmedTitle = activeDraft.title.trim()
    const trimmedDescription = activeDraft.description.trim()
    const targetPageId = selectedPage.pageId
    const targetNoindex = selectedPage.noindex

    try {
      const response = await fetch(META_PERSIST_ENDPOINTS.pageMeta(targetPageId), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          locale: editLocale,
          title: trimmedTitle,
          description: trimmedDescription,
          noindex: targetNoindex,
        }),
      })

      if (response.status === 403) {
        setActorRole('viewer')
        return
      }

      if (response.status === 404 || response.status === 501 || response.status === 503) {
        setPageReceipt({ kind: 'degraded', status: response.status })
        return
      }

      if (!response.ok) {
        const failure = (await response.json().catch(() => null)) as { reason?: unknown } | null
        setPageReceipt({ kind: 'error', status: String(response.status), ...(typeof failure?.reason === 'string' ? { reason: failure.reason } : {}) })
        return
      }

      let payload: unknown = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }

      const applySavedPage = (list: readonly MerchantSeoPageItem[]) =>
        list.map((item) => {
          if (item.pageId !== targetPageId) return item
          return {
            ...item,
            noindex: targetNoindex,
            locales: {
              ...item.locales,
              [editLocale]: {
                title: trimmedTitle,
                description: trimmedDescription,
              },
            },
          }
        })

      setPages(applySavedPage)
      setSavedBaselinePages(applySavedPage)
      setPageReceipt({
        kind: 'saved',
        receiptRef: extractRedactedReceiptRef(payload, 'PREV'),
      })
    } catch {
      setPageReceipt({ kind: 'error', status: 'NETWORK_ERROR' })
    } finally {
      savingPageRef.current = false
      setSavingPage(false)
    }
  }

  return (
    <div data-meta-workbench="root" className="min-w-0 space-y-6">
      {/* 顶部语种切换、清单同步与已核实事实账本摘要 */}
      <section className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-ink">{copy.toolbar.localeGroupLabel}</span>
            {/* biome-ignore lint/a11y/useSemanticElements: 编辑语种为即时视图切换按钮组 */}
            <div role="group" aria-label={copy.toolbar.localeGroupLabel} className="flex flex-wrap items-center gap-1.5">
              {META_PERSIST_LOCALES.map((loc) => (
                <button
                  key={loc}
                  type="button"
                  data-meta-locale={loc}
                  aria-pressed={editLocale === loc}
                  onClick={() => {
                    if (editLocale === loc) return
                    setEditLocale(loc)
                    clearPageValidationFeedback()
                    setSiteTemplateError(null)
                    setSiteClaimHits([])
                    setSiteReceipt(null)
                  }}
                  className="ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-ink-muted hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand-soft aria-pressed:text-brand"
                >
                  {copy.toolbar.locales[loc]}
                </button>
              ))}
            </div>
          </div>

          <Button
            type="button"
            variant="outline"
            data-meta-action="refresh-inventory"
            disabled={loadingInventory}
            aria-busy={loadingInventory ? 'true' : 'false'}
            onClick={() => {
              void fetchInventory()
            }}
            className="ui-press-outline min-h-11"
          >
            {loadingInventory ? copy.toolbar.refreshingInventory : copy.toolbar.refreshInventory}
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <p className="text-xs text-ink-muted">{copy.toolbar.workspaceLabel}</p>
            <p className="mt-1 font-mono text-sm font-semibold text-ink [overflow-wrap:anywhere]">{redactRawUuid(workspaceSummary.workspaceRef, 'WSP')}</p>
          </div>
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <p className="text-xs text-ink-muted">{copy.toolbar.siteLabel}</p>
            <p className="mt-1 font-mono text-sm font-semibold text-ink [overflow-wrap:anywhere]">
              {site ? redactRawUuid(site.siteDisplayRef, 'SITE') : 'SITE-PENDING'}
            </p>
          </div>
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <p className="text-xs text-ink-muted">{copy.toolbar.totalPagesLabel}</p>
            <p className="mt-1 text-lg font-semibold tabular-nums text-ink">{pages.length}</p>
          </div>
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <p className="text-xs text-ink-muted">{copy.toolbar.templatePagesLabel}</p>
            <p className="mt-1 text-lg font-semibold tabular-nums text-info">{templatePageCount}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5 text-xs">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="font-medium text-ink">{copy.toolbar.confirmedFactsLabel}:</span>
            {confirmedFacts.length === 0 ? (
              <span className="text-ink-muted [overflow-wrap:anywhere]">{copy.toolbar.noConfirmedFacts}</span>
            ) : (
              confirmedFacts.map((fact) => (
                <span key={fact} className="inline-flex rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-0.5 font-medium text-ok [overflow-wrap:anywhere]">
                  {fact}
                </span>
              ))
            )}
          </div>
          <Link
            href={FACTS_WORKBENCH_ROUTE}
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-brand hover:bg-surface-hover"
          >
            {copy.toolbar.verifyFactsAction}
          </Link>
        </div>
      </section>

      {isReadOnly && loadStatus !== 'forbidden' ? (
        <section
          data-meta-state="readonly-notice"
          className="min-w-0 rounded-[var(--radius-card)] border border-warn bg-warn-soft p-4 text-sm text-ink shadow-[var(--shadow-card)]"
        >
          <h2 className="font-semibold text-warn">{copy.states.readonlyTitle}</h2>
          <p className="mt-1 text-xs text-ink-muted [overflow-wrap:anywhere]">{copy.states.readonlyBody}</p>
        </section>
      ) : null}

      {loadingInventory && pages.length === 0 ? (
        <section
          data-meta-state="loading"
          aria-busy="true"
          className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <p className="text-sm font-medium text-ink-muted">{copy.states.loadingTitle}</p>
          <div className="h-10 w-full animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
          <div className="h-32 w-full animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
        </section>
      ) : loadStatus === 'forbidden' ? (
        // A refused read says nothing about which pages the site has
        <section
          data-meta-state="forbidden"
          role="alert"
          className="min-w-0 space-y-2 rounded-[var(--radius-card)] border border-warn bg-warn-soft p-5 shadow-[var(--shadow-card)]"
        >
          <h2 className="type-h3 text-ink">{copy.states.forbiddenTitle}</h2>
          <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">{copy.states.forbiddenBody}</p>
        </section>
      ) : loadStatus === 'unconnected' ? (
        <section
          data-meta-state="unconnected"
          className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <h2 className="type-h3 text-ink">{copy.states.unconnectedTitle}</h2>
          <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">{copy.states.unconnectedBody.replace('{status}', String(lastHttpStatus))}</p>
        </section>
      ) : loadStatus === 'load_error' ? (
        <section
          data-meta-state="load-error"
          role="alert"
          className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-danger bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <h2 className="type-h3 text-danger">{copy.states.loadErrorTitle}</h2>
          <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">{copy.states.loadErrorBody}</p>
          <Button
            type="button"
            variant="default"
            data-meta-action="retry-load"
            onClick={() => {
              void fetchInventory()
            }}
            className="ui-press-primary min-h-11"
          >
            {copy.states.retryLoadAction}
          </Button>
        </section>
      ) : pages.length === 0 ? (
        <section
          data-meta-state="empty"
          className="min-w-0 space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <h2 className="type-h3 text-ink">{copy.states.emptyInventoryTitle}</h2>
          <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">{copy.states.emptyInventoryBody}</p>
        </section>
      ) : (
        <>
          {/* 站点级标题模板持久化卡片 */}
          <section className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5">
            <form
              method="POST"
              action="#"
              noValidate
              aria-labelledby="site-title-template-heading"
              onSubmit={(event) => {
                event.preventDefault()
                void submitSiteTemplate()
              }}
              className="min-w-0 space-y-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <h2 id="site-title-template-heading" className="type-h3 text-ink">
                    {copy.siteTemplate.heading}
                  </h2>
                  <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{copy.siteTemplate.subtitle}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isReadOnly}
                    onClick={() => appendSiteTemplatePlaceholder('{{pageTitle}}')}
                    className="min-h-11"
                  >
                    {copy.siteTemplate.insertPagePlaceholder}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isReadOnly}
                    onClick={() => appendSiteTemplatePlaceholder('{{siteName}}')}
                    className="min-h-11"
                  >
                    {copy.siteTemplate.insertSitePlaceholder}
                  </Button>
                </div>
              </div>

              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="meta-persist-site-template" className="text-sm font-medium text-ink">
                    {copy.siteTemplate.inputLabel}
                  </label>
                  <span
                    className={`text-xs tabular-nums ${
                      activeSiteTemplate.length > SEO_TITLE_TEMPLATE_MAX_CHARS ? 'font-medium text-danger' : 'text-ink-muted'
                    }`}
                  >
                    {activeSiteTemplate.length} / {SEO_TITLE_TEMPLATE_MAX_CHARS}
                  </span>
                </div>
                <p id="meta-persist-site-template-hint" className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                  {copy.siteTemplate.inputHint}
                </p>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
                  <input
                    ref={siteTemplateInputRef}
                    id="meta-persist-site-template"
                    name="siteTitleTemplate"
                    data-meta-field="site-title-template"
                    type="text"
                    disabled={isReadOnly}
                    value={activeSiteTemplate}
                    onChange={(event) => handleSiteTemplateChange(event.target.value)}
                    aria-invalid={siteTemplateError || siteClaimHits.length > 0 ? 'true' : 'false'}
                    aria-describedby={
                      siteTemplateError ? 'meta-persist-site-template-hint meta-persist-site-template-error' : 'meta-persist-site-template-hint'
                    }
                    className="ui-interactive min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line bg-surface px-3 font-mono text-sm text-ink aria-invalid:border-danger disabled:cursor-not-allowed disabled:bg-surface-muted"
                  />
                  <Button
                    type="submit"
                    variant="default"
                    data-meta-action="save-site-template"
                    disabled={isReadOnly || savingSite}
                    aria-busy={savingSite ? 'true' : 'false'}
                    className="ui-press-primary min-h-11 shrink-0"
                  >
                    {savingSite ? copy.siteTemplate.savingAction : copy.siteTemplate.saveAction}
                  </Button>
                </div>

                {siteTemplateError ? (
                  <p id="meta-persist-site-template-error" data-meta-error="site-title-template" role="alert" className="text-xs text-danger">
                    {siteTemplateError}
                  </p>
                ) : null}

                {siteClaimHits.length > 0 ? (
                  <div
                    data-meta-error="site-unverified-claims"
                    role="alert"
                    className="rounded-[var(--radius-control)] border border-danger bg-danger-soft p-3 text-xs text-ink"
                  >
                    <span>{copy.siteTemplate.errors.unverifiedClaims}</span>
                    <span className="ml-1 inline-flex flex-wrap gap-1.5">
                      {siteClaimHits.map((hit) => (
                        <mark key={hit.token} className="rounded-[var(--radius-pill)] bg-surface px-2 py-0.5 font-semibold text-danger">
                          {hit.token}
                        </mark>
                      ))}
                    </span>
                  </div>
                ) : null}
              </div>

              {siteReceipt?.kind === 'saved' ? (
                <div data-meta-receipt="site-saved" role="status" className="rounded-[var(--radius-control)] border border-ok bg-ok-soft p-3 text-xs text-ink">
                  <p className="font-semibold text-ok">{copy.siteTemplate.receipts.savedTitle}</p>
                  <p className="mt-1 text-ink-muted [overflow-wrap:anywhere]">{copy.siteTemplate.receipts.savedBody}</p>
                  {siteReceipt.receiptRef ? (
                    <p className="mt-1 font-mono text-ink-muted">
                      {copy.siteTemplate.receipts.receiptRefLabel}
                      {siteReceipt.receiptRef}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {siteReceipt?.kind === 'degraded' ? (
                <div
                  data-meta-receipt="site-degraded"
                  role="status"
                  className="rounded-[var(--radius-control)] border border-warn bg-warn-soft p-3 text-xs text-ink"
                >
                  <p className="font-semibold text-warn">{copy.siteTemplate.receipts.degradedTitle}</p>
                  <p className="mt-1 text-ink-muted [overflow-wrap:anywhere]">
                    {copy.siteTemplate.receipts.degradedBody.replace('{status}', String(siteReceipt.status))}
                  </p>
                </div>
              ) : null}

              {siteReceipt?.kind === 'error' ? (
                <div
                  data-meta-receipt="site-error"
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger bg-danger-soft p-3 text-xs text-ink"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="font-semibold text-danger">{copy.siteTemplate.receipts.errorTitle}</p>
                    <p className="text-ink-muted [overflow-wrap:anywhere]">{copy.siteTemplate.receipts.errorBody.replace('{status}', siteReceipt.status)}</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    data-meta-action="retry-site-save"
                    disabled={isReadOnly || savingSite}
                    onClick={() => {
                      void submitSiteTemplate()
                    }}
                    className="min-h-11"
                  >
                    {copy.siteTemplate.retryAction}
                  </Button>
                </div>
              ) : null}
            </form>
          </section>

          {/* 主分栏工作区：左侧动态页面清单 | 右侧逐页编辑器与发布 <title> 产物预览 */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <aside className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] lg:col-span-5">
              <h2 className="type-h3 text-ink">{copy.inventory.heading}</h2>

              <div className="min-w-0 space-y-3">
                <div className="min-w-0 space-y-1.5">
                  <label htmlFor="meta-persist-page-search" className="block text-xs font-medium text-ink">
                    {copy.inventory.searchLabel}
                  </label>
                  <input
                    id="meta-persist-page-search"
                    name="pageInventoryQuery"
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

                {/* biome-ignore lint/a11y/useSemanticElements: 清单完整度过滤切换按钮组 */}
                <div role="group" aria-label={copy.inventory.filterGroupLabel} className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    aria-pressed={!onlyIncomplete}
                    onClick={() => setOnlyIncomplete(false)}
                    className="ui-interactive min-h-11 flex-1 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-ink-muted hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand-soft aria-pressed:text-brand"
                  >
                    {copy.inventory.filterAll} ({pages.length})
                  </button>
                  <button
                    type="button"
                    aria-pressed={onlyIncomplete}
                    onClick={() => setOnlyIncomplete(true)}
                    className="ui-interactive min-h-11 flex-1 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-ink-muted hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand-soft aria-pressed:text-brand"
                  >
                    {copy.inventory.filterIncomplete} ({incompleteCount})
                  </button>
                </div>
              </div>

              {filteredPages.length === 0 ? (
                <div className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-center">
                  <p className="text-xs text-ink-muted">{copy.inventory.emptyFilterNotice}</p>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setOnlyIncomplete(false)
                      setSearchQuery('')
                    }}
                    className="min-h-11"
                  >
                    {copy.inventory.clearFilterAction}
                  </Button>
                </div>
              ) : (
                <ul className="min-w-0 space-y-2">
                  {filteredPages.map((page) => {
                    const isSelected = selectedPage?.pageId === page.pageId
                    const complete = isPageLocaleComplete(page, editLocale)
                    return (
                      <li key={`${page.displayRef}:${page.slugPath}`} className="min-w-0">
                        <button
                          type="button"
                          data-meta-page-route={page.slugPath}
                          data-meta-page-ref={page.displayRef}
                          aria-pressed={isSelected}
                          onClick={() => {
                            if (selectedPage?.pageId === page.pageId) return
                            setSelectedPageId(page.pageId)
                            clearPageValidationFeedback()
                          }}
                          className="ui-interactive flex min-h-11 w-full min-w-0 flex-col items-start gap-1.5 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2.5 text-left hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand-soft"
                        >
                          <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-1.5">
                            <span className="text-sm font-medium text-ink [overflow-wrap:anywhere]">{page.pageName}</span>
                            <span
                              className={`inline-flex rounded-[var(--radius-pill)] px-2 py-0.5 text-xs font-medium ${
                                complete ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn'
                              }`}
                            >
                              {complete ? copy.inventory.statusComplete : copy.inventory.statusIncomplete}
                            </span>
                          </div>
                          <div className="flex w-full min-w-0 flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                            <span className="font-mono [overflow-wrap:anywhere]">{page.slugPath}</span>
                            <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 text-xs text-ink-muted">
                              {copy.inventory.kindLabels[page.pageKind]}
                            </span>
                            {page.isProductTemplate ? (
                              <span className="inline-flex rounded-[var(--radius-pill)] bg-info-soft px-2 py-0.5 text-xs font-medium text-info">
                                {copy.inventory.productTemplateBadge}
                              </span>
                            ) : null}
                            {page.noindex ? (
                              <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-2 py-0.5 text-xs font-medium text-warn">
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
              <div className="min-w-0 space-y-5 lg:col-span-7">
                <form
                  method="POST"
                  action="#"
                  noValidate
                  aria-labelledby="page-meta-persist-heading"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void submitPageMeta()
                  }}
                  className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
                >
                  <div className="space-y-1.5 border-b border-line pb-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 id="page-meta-persist-heading" className="type-h3 text-ink [overflow-wrap:anywhere]">
                        {copy.editor.heading} · {selectedPage.pageName}
                      </h2>
                      <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 font-mono text-xs text-ink-muted">
                        {copy.editor.pageRefLabel}: {selectedPage.displayRef}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                      <span>
                        {copy.editor.routeLabel}: <strong className="font-mono text-ink [overflow-wrap:anywhere]">{selectedPage.slugPath}</strong>
                      </span>
                      {selectedPage.isProductTemplate ? (
                        <span className="inline-flex rounded-[var(--radius-pill)] bg-info-soft px-2 py-0.5 font-medium text-info">
                          {copy.inventory.productTemplateBadge}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {/* 页面标题字段 */}
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label htmlFor="meta-persist-page-title" className="text-sm font-medium text-ink">
                        {copy.editor.titleLabel}
                      </label>
                      <span
                        className={`text-xs tabular-nums ${activeDraft.title.length > SEO_TITLE_MAX_CHARS ? 'font-semibold text-danger' : 'text-ink-muted'}`}
                      >
                        {activeDraft.title.length} / {SEO_TITLE_MAX_CHARS}
                      </span>
                    </div>
                    <p id="meta-persist-page-title-hint" className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                      {copy.editor.titleHint}
                    </p>
                    <input
                      ref={titleInputRef}
                      id="meta-persist-page-title"
                      name="pageTitle"
                      data-meta-field="page-title"
                      type="text"
                      required
                      disabled={isReadOnly}
                      placeholder={copy.editor.titlePlaceholder}
                      value={activeDraft.title}
                      onChange={(event) => handleTitleInputChange(event.target.value)}
                      aria-invalid={titleError ? 'true' : 'false'}
                      aria-describedby={titleError ? 'meta-persist-page-title-hint meta-persist-page-title-error' : 'meta-persist-page-title-hint'}
                      className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink aria-invalid:border-danger disabled:cursor-not-allowed disabled:bg-surface-muted"
                    />
                    {titleError ? (
                      <p id="meta-persist-page-title-error" data-meta-error="page-title" role="alert" className="text-xs text-danger">
                        {titleError}
                      </p>
                    ) : null}
                  </div>

                  {/* 页面描述字段 */}
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label htmlFor="meta-persist-page-description" className="text-sm font-medium text-ink">
                        {copy.editor.descriptionLabel}
                      </label>
                      <span
                        className={`text-xs tabular-nums ${
                          activeDraft.description.length > SEO_DESCRIPTION_MAX_CHARS ? 'font-semibold text-danger' : 'text-ink-muted'
                        }`}
                      >
                        {activeDraft.description.length} / {SEO_DESCRIPTION_MAX_CHARS}
                      </span>
                    </div>
                    <p id="meta-persist-page-description-hint" className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                      {copy.editor.descriptionHint}
                    </p>
                    <textarea
                      ref={descriptionInputRef}
                      id="meta-persist-page-description"
                      name="pageDescription"
                      data-meta-field="page-description"
                      disabled={isReadOnly}
                      placeholder={copy.editor.descriptionPlaceholder}
                      value={activeDraft.description}
                      onChange={(event) => handleDescriptionInputChange(event.target.value)}
                      aria-invalid={descriptionError ? 'true' : 'false'}
                      aria-describedby={
                        descriptionError ? 'meta-persist-page-description-hint meta-persist-page-description-error' : 'meta-persist-page-description-hint'
                      }
                      className="ui-interactive min-h-24 w-full resize-y rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink aria-invalid:border-danger disabled:cursor-not-allowed disabled:bg-surface-muted"
                    />
                    {descriptionError ? (
                      <p id="meta-persist-page-description-error" data-meta-error="page-description" role="alert" className="text-xs text-danger">
                        {descriptionError}
                      </p>
                    ) : null}
                  </div>

                  {/* noindex 开关（满足 >=44px 触控面积） */}
                  <div className="border-t border-line pt-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <p id="meta-persist-noindex-label" className="text-sm font-medium text-ink">
                          {copy.editor.noindexLabel}
                        </p>
                        <p id="meta-persist-noindex-hint" className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                          {copy.editor.noindexHint}
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        data-meta-field="page-noindex"
                        disabled={isReadOnly}
                        aria-checked={selectedPage.noindex ? 'true' : 'false'}
                        aria-labelledby="meta-persist-noindex-label"
                        aria-describedby="meta-persist-noindex-hint"
                        onClick={toggleSelectedPageNoindex}
                        className="ui-interactive inline-flex min-h-11 shrink-0 items-center gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-xs font-medium text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <span
                          aria-hidden="true"
                          className={`inline-flex h-5 w-9 items-center rounded-[var(--radius-pill)] p-0.5 ${
                            selectedPage.noindex ? 'bg-brand' : 'bg-surface-muted'
                          }`}
                        >
                          <span
                            className={`size-4 rounded-[var(--radius-pill)] bg-surface shadow-xs transition-transform motion-reduce:transition-none ${
                              selectedPage.noindex ? 'translate-x-4' : 'translate-x-0'
                            }`}
                          />
                        </span>
                        <span>{selectedPage.noindex ? 'noindex' : 'index'}</span>
                      </button>
                    </div>
                  </div>

                  {/* 未核实认证标志或量化承诺数字硬拦截告警区 */}
                  {claimHits.length > 0 ? (
                    <div
                      data-meta-error="unverified-claims"
                      role="alert"
                      className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-danger bg-danger-soft p-4 text-xs text-ink"
                    >
                      <div className="space-y-1">
                        <p className="text-sm font-semibold text-danger">{copy.editor.errors.claimGuardTitle}</p>
                        <p className="text-ink-muted [overflow-wrap:anywhere]">{copy.editor.errors.claimGuardBody}</p>
                      </div>
                      <ul className="flex flex-wrap gap-2">
                        {claimHits.map((hit) => (
                          <li
                            key={`${hit.kind}:${hit.token}`}
                            className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-danger bg-surface px-2.5 py-1"
                          >
                            <mark className="bg-transparent font-semibold text-danger">{hit.token}</mark>
                            <span className="text-ink-muted">
                              ({hit.kind === 'certification' ? copy.editor.errors.claimKindCert : copy.editor.errors.claimKindQuant})
                            </span>
                          </li>
                        ))}
                      </ul>
                      <div>
                        <Link
                          href={FACTS_WORKBENCH_ROUTE}
                          className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-danger bg-surface px-3.5 text-xs font-semibold text-danger hover:bg-surface-hover"
                        >
                          {copy.editor.errors.goVerifyFacts}
                        </Link>
                      </div>
                    </div>
                  ) : null}

                  {/* 保存成功 / 降级 / 失败保稿重试回执 */}
                  {pageReceipt?.kind === 'saved' ? (
                    <div
                      data-meta-receipt="page-saved"
                      role="status"
                      className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-ok bg-ok-soft p-3.5 text-xs text-ink"
                    >
                      <p className="text-sm font-semibold text-ok">{copy.editor.receipts.savedTitle}</p>
                      <p className="text-ink-muted [overflow-wrap:anywhere]">{copy.editor.receipts.savedBody}</p>
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        {pageReceipt.receiptRef ? (
                          <span className="font-mono text-ink-muted">
                            {copy.editor.receipts.receiptRefLabel}
                            {pageReceipt.receiptRef}
                          </span>
                        ) : (
                          <span />
                        )}
                        <Link
                          href="/site/releases"
                          className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-ok bg-surface px-3 text-xs font-medium text-ok hover:bg-surface-hover"
                        >
                          {copy.editor.receipts.publishLinkLabel}
                        </Link>
                      </div>
                    </div>
                  ) : null}

                  {pageReceipt?.kind === 'degraded' ? (
                    <div
                      data-meta-receipt="page-degraded"
                      role="status"
                      className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-warn bg-warn-soft p-3.5 text-xs text-ink"
                    >
                      <p className="font-semibold text-warn">{copy.editor.receipts.degradedTitle}</p>
                      <p className="text-ink-muted [overflow-wrap:anywhere]">
                        {copy.editor.receipts.degradedBody.replace('{status}', String(pageReceipt.status))}
                      </p>
                    </div>
                  ) : null}

                  {pageReceipt?.kind === 'error' ? (
                    <div
                      data-meta-receipt="page-error"
                      role="alert"
                      className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger bg-danger-soft p-3.5 text-xs text-ink"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="font-semibold text-danger">{copy.editor.receipts.errorTitle}</p>
                        <p className="text-ink-muted [overflow-wrap:anywhere]">
                          {(copy.editor.receipts.rejected as Record<string, string>)[pageReceipt.reason ?? ''] ??
                            copy.editor.receipts.errorBody.replace('{status}', pageReceipt.status)}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        data-meta-action="retry-page-save"
                        disabled={isReadOnly || savingPage}
                        onClick={() => {
                          void submitPageMeta()
                        }}
                        className="min-h-11"
                      >
                        {copy.editor.retryAction}
                      </Button>
                    </div>
                  ) : null}

                  {/* 表单提交与还原按钮栏 */}
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
                    <Button type="button" variant="outline" disabled={isReadOnly || savingPage} onClick={restoreSelectedPageBaseline} className="min-h-11">
                      {copy.editor.resetAction}
                    </Button>
                    <Button
                      type="submit"
                      variant="default"
                      data-meta-action="save-page-meta"
                      disabled={isReadOnly || savingPage}
                      aria-busy={savingPage ? 'true' : 'false'}
                      className="ui-press-primary min-h-11"
                    >
                      {savingPage ? copy.editor.savingAction : copy.editor.saveAction}
                    </Button>
                  </div>
                </form>

                {/* 发布产物 HTML <title> 与搜索摘要预览卡片 */}
                <section
                  data-meta-preview="compiled-head"
                  className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
                >
                  <h2 className="type-h3 text-ink">{copy.preview.heading}</h2>

                  <div className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                    <p className="text-xs font-medium text-ink-muted">{copy.preview.snippetUrlLabel}</p>
                    <p className="font-mono text-xs text-ink-subtle [overflow-wrap:anywhere]">
                      https://{site?.siteDomain ?? 'merchant-site.example'}
                      {editLocale === site?.defaultLocale ? '' : `/${editLocale}`}
                      {selectedPage.slugPath === '/' && editLocale !== site?.defaultLocale ? '' : selectedPage.slugPath}
                    </p>
                    <p data-meta-preview="composed-title" className="text-base font-semibold text-brand [overflow-wrap:anywhere]">
                      {compiledTitle || copy.preview.emptyTitle}
                    </p>
                    <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">{activeDraft.description.trim() || copy.preview.emptyDescription}</p>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
                      <p className="text-xs text-ink-muted">{copy.preview.compiledTagLabel}</p>
                      <code data-meta-preview="title-tag" className="mt-1 block font-mono text-xs text-ink [overflow-wrap:anywhere]">
                        {compiledTitleTag}
                      </code>
                    </div>
                    <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
                      <p className="text-xs text-ink-muted">{copy.preview.robotsDirectiveLabel}</p>
                      <p className={`mt-1 text-xs font-semibold ${selectedPage.noindex ? 'text-warn' : 'text-ok'}`}>
                        {selectedPage.noindex ? copy.preview.robotsNoindex : copy.preview.robotsIndex}
                      </p>
                    </div>
                  </div>
                </section>
              </div>
            ) : null}
          </div>
        </>
      )}
    </div>
  )
}
