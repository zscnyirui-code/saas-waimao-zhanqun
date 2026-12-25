'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { LocaleCoverageSection, type SubPanelPhase } from './locale-coverage-section'
import {
  buildCompareVersionsUrl,
  buildLocaleCoverageUrl,
  buildSavedVersionsUrl,
  formatPageRefCode,
  isValidPageUuid,
  type MaintenanceFaultKind,
  mapHttpStatusToFaultKind,
  mergeSavedVersionPages,
  type PageLocaleCoverageItemView,
  type PageVersionCompareView,
  parseLocaleCoveragePayload,
  parseSavedVersionsPayload,
  parseSiteDomainsOverview,
  parseSiteReleasesOverview,
  parseVersionComparePayload,
  type SavedVersionItemView,
  type SiteDomainsOverviewView,
  type SiteReleasesOverviewView,
} from './maintenance-console-model'
import { MaintenanceOverviewSection, type OverviewCardPhase } from './maintenance-overview-section'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import { SavedVersionsCompareSection } from './saved-versions-compare-section'

export interface SiteMaintenanceWorkbenchProps {
  readonly locale: EnabledAdminLocale
  /** The workspace's pages: picked by name instead of typing an identifier */
  readonly pages?: readonly { readonly id: string; readonly label: string }[]
}

export function SiteMaintenanceWorkbench({ locale, pages = [] }: SiteMaintenanceWorkbenchProps) {
  const copy = locale === 'en' ? en : zhCN

  const pageInputId = useId()
  const pageHintId = useId()
  const pageErrorId = useId()
  const pageInputRef = useRef<HTMLInputElement & HTMLSelectElement>(null)

  // 仅在内存 ref 中保存已通过校验的原始 36 位页面 UUID，绝不写入任何 JSX 属性、key 或文本节点
  const activePageIdRef = useRef<string | null>(null)
  const releasesReqSeq = useRef(0)
  const domainsReqSeq = useRef(0)
  const coverageReqSeq = useRef(0)
  const versionsReqSeq = useRef(0)
  const compareReqSeq = useRef(0)

  const [releasesPhase, setReleasesPhase] = useState<OverviewCardPhase>('loading')
  const [releasesData, setReleasesData] = useState<SiteReleasesOverviewView | null>(null)
  const [releasesFault, setReleasesFault] = useState<MaintenanceFaultKind | null>(null)

  const [domainsPhase, setDomainsPhase] = useState<OverviewCardPhase>('loading')
  const [domainsData, setDomainsData] = useState<SiteDomainsOverviewView | null>(null)
  const [domainsFault, setDomainsFault] = useState<MaintenanceFaultKind | null>(null)

  const [validationError, setValidationError] = useState(false)
  const [activePageRefCode, setActivePageRefCode] = useState<string | null>(null)

  const [coveragePhase, setCoveragePhase] = useState<SubPanelPhase>('idle')
  const [coverageItems, setCoverageItems] = useState<readonly PageLocaleCoverageItemView[]>([])
  const [coverageFault, setCoverageFault] = useState<MaintenanceFaultKind | null>(null)

  const [versionsPhase, setVersionsPhase] = useState<SubPanelPhase>('idle')
  const [currentDraftVersion, setCurrentDraftVersion] = useState<number | null>(null)
  const [versions, setVersions] = useState<readonly SavedVersionItemView[]>([])
  const [nextBefore, setNextBefore] = useState<number | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [olderFault, setOlderFault] = useState<MaintenanceFaultKind | null>(null)
  const [versionsFault, setVersionsFault] = useState<MaintenanceFaultKind | null>(null)

  const [selectedFrom, setSelectedFrom] = useState<number | null>(null)
  const [selectedTo, setSelectedTo] = useState<number | null>(null)
  const [comparePhase, setComparePhase] = useState<SubPanelPhase>('idle')
  const [compareData, setCompareData] = useState<PageVersionCompareView | null>(null)
  const [compareFault, setCompareFault] = useState<MaintenanceFaultKind | null>(null)

  const loadReleasesOverview = useCallback(async () => {
    const seq = ++releasesReqSeq.current
    setReleasesPhase('loading')
    setReleasesFault(null)
    try {
      const response = await fetch('/api/site/releases', { cache: 'no-store' })
      if (seq !== releasesReqSeq.current) return
      if (!response.ok) {
        setReleasesData(null)
        setReleasesFault(mapHttpStatusToFaultKind(response.status))
        setReleasesPhase('error')
        return
      }
      const parsed = parseSiteReleasesOverview(await response.json())
      if (seq !== releasesReqSeq.current) return
      if (!parsed) {
        setReleasesData(null)
        setReleasesFault('unavailable')
        setReleasesPhase('error')
        return
      }
      setReleasesData(parsed)
      setReleasesPhase('ready')
    } catch {
      if (seq !== releasesReqSeq.current) return
      setReleasesData(null)
      setReleasesFault('unavailable')
      setReleasesPhase('error')
    }
  }, [])

  const loadDomainsOverview = useCallback(async () => {
    const seq = ++domainsReqSeq.current
    setDomainsPhase('loading')
    setDomainsFault(null)
    try {
      const response = await fetch('/api/site/domains', { cache: 'no-store' })
      if (seq !== domainsReqSeq.current) return
      if (!response.ok) {
        setDomainsData(null)
        setDomainsFault(mapHttpStatusToFaultKind(response.status))
        setDomainsPhase('error')
        return
      }
      const parsed = parseSiteDomainsOverview(await response.json())
      if (seq !== domainsReqSeq.current) return
      if (!parsed) {
        setDomainsData(null)
        setDomainsFault('unavailable')
        setDomainsPhase('error')
        return
      }
      setDomainsData(parsed)
      setDomainsPhase('ready')
    } catch {
      if (seq !== domainsReqSeq.current) return
      setDomainsData(null)
      setDomainsFault('unavailable')
      setDomainsPhase('error')
    }
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: locale 切换时主动重新拉取最新维护快照
  useEffect(() => {
    void loadReleasesOverview()
    void loadDomainsOverview()
    return () => {
      releasesReqSeq.current += 1
      domainsReqSeq.current += 1
      coverageReqSeq.current += 1
      versionsReqSeq.current += 1
      compareReqSeq.current += 1
    }
  }, [locale, loadDomainsOverview, loadReleasesOverview])

  const loadLocaleCoverage = useCallback(async (pageId: string) => {
    const url = buildLocaleCoverageUrl(pageId)
    if (!url) return
    const seq = ++coverageReqSeq.current
    setCoveragePhase('loading')
    setCoverageItems([])
    setCoverageFault(null)
    try {
      const response = await fetch(url, { cache: 'no-store' })
      if (seq !== coverageReqSeq.current) return
      if (!response.ok) {
        setCoverageItems([])
        setCoverageFault(mapHttpStatusToFaultKind(response.status))
        setCoveragePhase('error')
        return
      }
      const parsed = parseLocaleCoveragePayload(await response.json())
      if (seq !== coverageReqSeq.current) return
      if (!parsed) {
        setCoverageItems([])
        setCoverageFault('unavailable')
        setCoveragePhase('error')
        return
      }
      setCoverageItems(parsed)
      setCoveragePhase('ready')
    } catch {
      if (seq !== coverageReqSeq.current) return
      setCoverageItems([])
      setCoverageFault('unavailable')
      setCoveragePhase('error')
    }
  }, [])

  const loadInitialSavedVersions = useCallback(async (pageId: string) => {
    const url = buildSavedVersionsUrl(pageId, null)
    if (!url) return
    const seq = ++versionsReqSeq.current
    compareReqSeq.current += 1
    setVersionsPhase('loading')
    setCurrentDraftVersion(null)
    setVersions([])
    setNextBefore(null)
    setLoadingOlder(false)
    setOlderFault(null)
    setVersionsFault(null)
    setSelectedFrom(null)
    setSelectedTo(null)
    setComparePhase('idle')
    setCompareData(null)
    setCompareFault(null)

    try {
      const response = await fetch(url, { cache: 'no-store' })
      if (seq !== versionsReqSeq.current) return
      if (!response.ok) {
        setVersionsFault(mapHttpStatusToFaultKind(response.status))
        setVersionsPhase('error')
        return
      }
      const parsed = parseSavedVersionsPayload(await response.json(), null)
      if (seq !== versionsReqSeq.current) return
      if (!parsed) {
        setVersionsFault('unavailable')
        setVersionsPhase('error')
        return
      }
      setCurrentDraftVersion(parsed.currentDraftVersion)
      setVersions(parsed.versions)
      setNextBefore(parsed.nextBefore)
      const firstVer = parsed.versions[0]?.version ?? null
      const secondVer = parsed.versions[1]?.version ?? firstVer
      setSelectedTo(firstVer)
      setSelectedFrom(secondVer)
      setVersionsPhase('ready')
    } catch {
      if (seq !== versionsReqSeq.current) return
      setVersionsFault('unavailable')
      setVersionsPhase('error')
    }
  }, [])

  const loadOlderSavedVersions = useCallback(async () => {
    const pageId = activePageIdRef.current
    if (!pageId || nextBefore === null || loadingOlder) return
    const url = buildSavedVersionsUrl(pageId, nextBefore)
    if (!url) return
    const seq = ++versionsReqSeq.current
    const cursor = nextBefore
    setLoadingOlder(true)
    setOlderFault(null)
    try {
      const response = await fetch(url, { cache: 'no-store' })
      if (seq !== versionsReqSeq.current) return
      if (!response.ok) {
        setOlderFault(mapHttpStatusToFaultKind(response.status))
        setLoadingOlder(false)
        return
      }
      const parsed = parseSavedVersionsPayload(await response.json(), cursor)
      if (seq !== versionsReqSeq.current) return
      if (!parsed) {
        setOlderFault('unavailable')
        setLoadingOlder(false)
        return
      }
      setCurrentDraftVersion(parsed.currentDraftVersion)
      setVersions((prev) => mergeSavedVersionPages(prev, parsed.versions))
      setNextBefore(parsed.nextBefore)
      setLoadingOlder(false)
    } catch {
      if (seq !== versionsReqSeq.current) return
      setOlderFault('unavailable')
      setLoadingOlder(false)
    }
  }, [loadingOlder, nextBefore])

  const executeCompareVersions = useCallback(async () => {
    const pageId = activePageIdRef.current
    if (!pageId || selectedFrom === null || selectedTo === null) return
    const url = buildCompareVersionsUrl(pageId, selectedFrom, selectedTo)
    if (!url) {
      setCompareData(null)
      setCompareFault('invalid_input')
      setComparePhase('error')
      return
    }
    const seq = ++compareReqSeq.current
    setComparePhase('loading')
    setCompareFault(null)
    try {
      const response = await fetch(url, { cache: 'no-store' })
      if (seq !== compareReqSeq.current) return
      if (!response.ok) {
        setCompareData(null)
        setCompareFault(mapHttpStatusToFaultKind(response.status))
        setComparePhase('error')
        return
      }
      const parsed = parseVersionComparePayload(await response.json())
      if (seq !== compareReqSeq.current) return
      if (!parsed) {
        setCompareData(null)
        setCompareFault('unavailable')
        setComparePhase('error')
        return
      }
      setCompareData(parsed)
      setComparePhase('ready')
    } catch {
      if (seq !== compareReqSeq.current) return
      setCompareData(null)
      setCompareFault('unavailable')
      setComparePhase('error')
    }
  }, [selectedFrom, selectedTo])

  function handlePageInspectSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const rawValue = pageInputRef.current?.value ?? ''
    // the picker's values are list positions, so no page identifier reaches the DOM
    const trimmed = pages.length > 0 ? (pages[Number(rawValue)]?.id ?? '') : rawValue.trim()
    if (!isValidPageUuid(trimmed)) {
      setValidationError(true)
      pageInputRef.current?.focus()
      return
    }

    // 校验通过后立即清空输入框可见文本，确保 DOM innerHTML 零原始 36 位 UUID 残留
    if (pageInputRef.current && pages.length === 0) {
      pageInputRef.current.value = ''
    }
    setValidationError(false)
    activePageIdRef.current = trimmed
    setActivePageRefCode(formatPageRefCode(trimmed))

    void loadLocaleCoverage(trimmed)
    void loadInitialSavedVersions(trimmed)
  }

  return (
    <div className="space-y-6">
      <MaintenanceOverviewSection
        copy={copy}
        releasesPhase={releasesPhase}
        releasesData={releasesData}
        releasesFault={releasesFault}
        domainsPhase={domainsPhase}
        domainsData={domainsData}
        domainsFault={domainsFault}
        onRefreshAll={() => {
          void loadReleasesOverview()
          void loadDomainsOverview()
        }}
        onRetryReleases={() => void loadReleasesOverview()}
        onRetryDomains={() => void loadDomainsOverview()}
      />

      {/* 页面目标输入与 UUID 校验栏 */}
      <section
        data-maintenance-section="page-target"
        aria-labelledby="page-inspector-heading"
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id="page-inspector-heading" className="type-h2 text-ink">
              {copy.pageInspector.heading}
            </h2>
            <p className="type-body text-ink-muted">{pages.length > 0 ? copy.pageInspector.pickDescription : copy.pageInspector.description}</p>
          </div>
          {activePageRefCode ? (
            <div className="inline-flex items-center gap-2 rounded-full border border-line bg-canvas px-3 py-1.5 text-xs">
              <span className="text-ink-muted">{copy.pageInspector.activePageLabel}:</span>
              <span data-maintenance-active-page className="font-mono font-semibold text-brand">
                {activePageRefCode}
              </span>
            </div>
          ) : null}
        </div>

        <form data-maintenance-form="inspect-page" aria-labelledby="page-inspector-heading" noValidate onSubmit={handlePageInspectSubmit} className="space-y-2">
          <div className="space-y-1">
            <label htmlFor={pageInputId} className="block text-sm font-medium text-ink">
              {pages.length > 0 ? copy.pageInspector.pickLabel : copy.pageInspector.inputLabel}
            </label>
            <p id={pageHintId} className="text-xs text-ink-muted">
              {pages.length > 0 ? copy.pageInspector.pickHint : copy.pageInspector.inputHint}
            </p>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
            {pages.length > 0 ? (
              <select
                ref={pageInputRef}
                id={pageInputId}
                name="pageId"
                data-maintenance-input="page-id"
                aria-describedby={pageHintId}
                className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
              >
                {pages.map((page, index) => (
                  <option key={page.label} value={index}>
                    {page.label}
                  </option>
                ))}
              </select>
            ) : (
              <input
                ref={pageInputRef}
                id={pageInputId}
                name="pageId"
                type="text"
                defaultValue=""
                data-maintenance-input="page-id"
                placeholder={copy.pageInspector.inputPlaceholder}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={validationError ? 'true' : undefined}
                aria-describedby={validationError ? `${pageHintId} ${pageErrorId}` : pageHintId}
                onInput={() => {
                  if (validationError) setValidationError(false)
                }}
                className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 font-mono text-sm text-ink placeholder:font-sans placeholder:text-ink-subtle aria-[invalid=true]:border-danger"
              />
            )}
            <Button type="submit" data-maintenance-action="inspect-page" className="ui-press-primary min-h-11">
              {copy.pageInspector.inspectAction}
            </Button>
          </div>

          {validationError ? (
            <p id={pageErrorId} role="alert" className="text-xs font-medium text-danger">
              {copy.pageInspector.validationError}
            </p>
          ) : null}
        </form>
      </section>

      <LocaleCoverageSection
        copy={copy}
        phase={coveragePhase}
        items={coverageItems}
        fault={coverageFault}
        onRetry={() => {
          const id = activePageIdRef.current
          if (id) void loadLocaleCoverage(id)
        }}
      />

      <SavedVersionsCompareSection
        copy={copy}
        phase={versionsPhase}
        currentDraftVersion={currentDraftVersion}
        versions={versions}
        nextBefore={nextBefore}
        loadingOlder={loadingOlder}
        olderFault={olderFault}
        fault={versionsFault}
        selectedFrom={selectedFrom}
        selectedTo={selectedTo}
        comparePhase={comparePhase}
        compareData={compareData}
        compareFault={compareFault}
        onSelectFrom={(v) => setSelectedFrom(v)}
        onSelectTo={(v) => setSelectedTo(v)}
        onRefreshVersions={() => {
          const id = activePageIdRef.current
          if (id) void loadInitialSavedVersions(id)
        }}
        onRetryVersions={() => {
          const id = activePageIdRef.current
          if (id) void loadInitialSavedVersions(id)
        }}
        onLoadOlder={() => void loadOlderSavedVersions()}
        onCompareSubmit={() => void executeCompareVersions()}
        onRetryCompare={() => void executeCompareVersions()}
      />
    </div>
  )
}
