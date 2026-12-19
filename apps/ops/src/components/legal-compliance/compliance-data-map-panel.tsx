'use client'

import { type KeyboardEvent, useId, useRef, useState } from 'react'
import { type BadgeTone, KpiCard, StatusBadge } from '../workbench/primitives'
import {
  buildComplianceAuditSnapshot,
  COMPLIANCE_REGISTRY_TABS,
  type ComplianceRegistryDataset,
  type ComplianceRegistryTab,
  createDefaultComplianceRegistry,
  evaluateRegistryReviewHealth,
  evaluateSubprocessorNoticeWindow,
  filterComplianceRegistryTab,
  formatLegalUtc8DateTime,
  type RegistryReviewHealth,
  type SubprocessorRegistryEntry,
  scrubRawUuids,
} from './legal-compliance-model'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'

export interface ComplianceDataMapRegistryPanelProps {
  readonly locale: string
  readonly initialDataset?: ComplianceRegistryDataset
  readonly initialTab?: ComplianceRegistryTab
  readonly nowProvider?: () => number
}

const REVIEW_HEALTH_TONE: Record<RegistryReviewHealth, BadgeTone> = {
  CURRENT: 'ok',
  DUE_SOON: 'warn',
  OVERDUE: 'danger',
}

export function ComplianceDataMapRegistryPanel({ locale, initialDataset, initialTab = 'MAP', nowProvider }: ComplianceDataMapRegistryPanelProps) {
  const isEn = locale === 'en'
  const copy = isEn ? enCopy : zhCopy
  const getNowMs = () => (nowProvider ? nowProvider() : Date.now())

  const [dataset] = useState<ComplianceRegistryDataset>(() => initialDataset ?? createDefaultComplianceRegistry())
  const [activeTab, setActiveTab] = useState<ComplianceRegistryTab>(initialTab)
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [overdueOnly, setOverdueOnly] = useState<boolean>(false)
  const [snapshotFormat, setSnapshotFormat] = useState<'JSON' | 'CSV'>('JSON')
  const [subholdFeedback, setSubholdFeedback] = useState<{
    readonly code: 'SUBHOLD_UNDER_30_DAYS' | 'READY'
    readonly days: number
  } | null>(null)

  const headingId = useId()
  const searchInputId = useId()
  const tabBaseId = useId()
  const mapCaptionId = useId()
  const jurCaptionId = useId()
  const subCaptionId = useId()
  const policyCaptionId = useId()
  const contactCaptionId = useId()
  const snapshotHeadingId = useId()

  const tabButtonRefs = useRef<Array<HTMLButtonElement | null>>([])

  const nowMs = getNowMs()

  const mapFiltered = filterComplianceRegistryTab(dataset, 'MAP', { locale, query: searchQuery, overdueOnly, nowMs })
  const jurFiltered = filterComplianceRegistryTab(dataset, 'JUR', { locale, query: searchQuery, overdueOnly, nowMs })
  const subFiltered = filterComplianceRegistryTab(dataset, 'SUB', { locale, query: searchQuery, overdueOnly, nowMs })
  const policyFiltered = filterComplianceRegistryTab(dataset, 'POLICY', { locale, query: searchQuery, overdueOnly, nowMs })
  const contactFiltered = filterComplianceRegistryTab(dataset, 'CONTACT', { locale, query: searchQuery, overdueOnly, nowMs })

  const overdueByTab: Record<ComplianceRegistryTab, number> = {
    MAP: mapFiltered.overdueInTab,
    JUR: jurFiltered.overdueInTab,
    SUB: subFiltered.overdueInTab,
    POLICY: policyFiltered.overdueInTab,
    CONTACT: contactFiltered.overdueInTab,
  }

  const snapshot = buildComplianceAuditSnapshot({
    dataset,
    format: snapshotFormat,
    locale,
    nowMs,
  })

  const tabId = (tab: ComplianceRegistryTab) => `${tabBaseId}-tab-${tab}`
  const panelId = (tab: ComplianceRegistryTab) => `${tabBaseId}-panel-${tab}`

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    const count = COMPLIANCE_REGISTRY_TABS.length
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % count
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex + count - 1) % count
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = count - 1
    }

    if (nextIndex !== null) {
      event.preventDefault()
      const nextTab = COMPLIANCE_REGISTRY_TABS[nextIndex]
      if (nextTab) {
        setActiveTab(nextTab)
        tabButtonRefs.current[nextIndex]?.focus()
      }
    }
  }

  const handleSubprocessorNoticeCheck = (entry: SubprocessorRegistryEntry) => {
    const check = evaluateSubprocessorNoticeWindow(entry.plannedChangeEffectiveAt, nowMs)
    if (!check.canDispatchNotice) {
      setSubholdFeedback({
        code: 'SUBHOLD_UNDER_30_DAYS',
        days: Math.max(0, check.remainingLeadDays ?? 0),
      })
    } else {
      setSubholdFeedback({
        code: 'READY',
        days: check.remainingLeadDays ?? 30,
      })
    }
  }

  const renderReviewBadge = (reviewDueAt: string) => {
    const rev = evaluateRegistryReviewHealth(reviewDueAt, nowMs)
    return (
      <div className="space-y-1">
        <span data-review-health={rev.health} className="inline-flex">
          <StatusBadge tone={REVIEW_HEALTH_TONE[rev.health]}>{copy.registry.reviewHealth[rev.health]}</StatusBadge>
        </span>
        <p className="font-mono text-xs text-ink-muted">{rev.reviewDueUtc8}</p>
      </div>
    )
  }

  return (
    <section
      aria-labelledby={headingId}
      data-compliance-registry-panel=""
      className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="border-b border-line pb-4">
        <h2 id={headingId} className="type-h2 text-ink">
          {copy.registry.heading}
        </h2>
        <p className="mt-1 text-sm text-ink-muted">{copy.registry.lead}</p>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          label={copy.registry.kpi.totalLabel}
          value={String(snapshot.totalEntries)}
          badge={copy.registry.kpi.totalBadge}
          hint={copy.registry.kpi.totalHint}
        />
        <KpiCard
          label={copy.registry.kpi.overdueLabel}
          value={String(snapshot.overdueCount)}
          badge={copy.registry.kpi.overdueBadge}
          hint={copy.registry.kpi.overdueHint}
        />
        <KpiCard
          label={copy.registry.kpi.jurisdictionsLabel}
          value={snapshot.jurisdictions.join(' · ')}
          badge={copy.registry.kpi.jurisdictionsBadge}
          hint={copy.registry.kpi.jurisdictionsHint}
        />
        <KpiCard
          label={copy.registry.kpi.dpaVersionLabel}
          value={snapshot.activePolicyVersions.DPA}
          badge={copy.registry.kpi.dpaVersionBadge}
          hint={copy.registry.kpi.dpaVersionHint}
        />
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex-1">
          <label htmlFor={searchInputId} className="block text-xs font-medium text-ink-muted">
            {copy.registry.controls.searchLabel}
          </label>
          <input
            id={searchInputId}
            name="registrySearch"
            type="search"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder={copy.registry.controls.searchPlaceholder}
            className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
          />
        </div>

        <button
          type="button"
          data-registry-overdue-toggle=""
          aria-pressed={overdueOnly ? 'true' : 'false'}
          onClick={() => setOverdueOnly((prev) => !prev)}
          className={`ui-interactive inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-[var(--radius-control)] border px-4 text-xs font-medium ${
            overdueOnly ? 'border-danger bg-danger-soft text-danger' : 'ui-press-outline border-line-strong bg-surface text-ink hover:bg-surface-hover'
          }`}
        >
          <span>{copy.registry.controls.overdueOnlyCta}</span>
          <StatusBadge tone={snapshot.overdueCount > 0 ? 'danger' : 'ok'}>{snapshot.overdueCount}</StatusBadge>
        </button>
      </div>

      <div>
        <div role="tablist" aria-label={copy.registry.controls.tablistLabel} className="flex overflow-x-auto border-b border-line">
          {COMPLIANCE_REGISTRY_TABS.map((tab, idx) => {
            const isSelected = activeTab === tab
            const tabOverdue = overdueByTab[tab]
            return (
              <button
                key={tab}
                ref={(el) => {
                  tabButtonRefs.current[idx] = el
                }}
                id={tabId(tab)}
                type="button"
                role="tab"
                data-registry-tab={tab}
                aria-selected={isSelected ? 'true' : 'false'}
                tabIndex={isSelected ? 0 : -1}
                onClick={() => setActiveTab(tab)}
                onKeyDown={(event) => handleTabKeyDown(event, idx)}
                className={`ui-interactive inline-flex min-h-11 shrink-0 items-center gap-2 border-b-2 px-4 text-xs font-medium whitespace-nowrap ${
                  isSelected ? 'border-brand text-brand' : 'border-transparent text-ink-muted hover:border-line-strong hover:text-ink'
                }`}
              >
                <span>{copy.registry.tabs[tab]}</span>
                {tabOverdue > 0 ? <StatusBadge tone="danger">{`${tabOverdue} ${copy.registry.controls.overdueBadgeSuffix}`}</StatusBadge> : null}
              </button>
            )
          })}
        </div>

        {/* MAP tabpanel */}
        <div role="tabpanel" id={panelId('MAP')} data-registry-tabpanel="MAP" aria-labelledby={tabId('MAP')} hidden={activeTab !== 'MAP'}>
          <div className="pt-4">
            <section
              aria-labelledby={mapCaptionId}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: MWG responsive-table requires keyboard-scrollable container
              tabIndex={0}
              className="w-full overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface"
            >
              <table className="w-full min-w-[720px] border-collapse text-left text-sm">
                <caption id={mapCaptionId} className="border-b border-line bg-surface-muted/60 px-4 py-2.5 text-left text-xs font-medium text-ink-muted">
                  {copy.registry.tables.mapCaption}
                </caption>
                <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                  <tr>
                    <th scope="col" className="px-4 py-2.5 whitespace-nowrap">
                      {copy.registry.tables.mapCols.code}
                    </th>
                    <th scope="col" className="px-4 py-2.5">
                      {copy.registry.tables.mapCols.category}
                    </th>
                    <th scope="col" className="px-4 py-2.5">
                      {copy.registry.tables.mapCols.legalBasis}
                    </th>
                    <th scope="col" className="px-4 py-2.5">
                      {copy.registry.tables.mapCols.residency}
                    </th>
                    <th scope="col" className="px-4 py-2.5">
                      {copy.registry.tables.mapCols.retention}
                    </th>
                    <th scope="col" className="px-4 py-2.5 whitespace-nowrap">
                      {copy.registry.tables.mapCols.review}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {mapFiltered.items.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-6 text-center text-sm text-ink-muted">
                        {copy.registry.tables.emptyFiltered}
                      </td>
                    </tr>
                  ) : (
                    mapFiltered.items.map((row) => (
                      <tr key={row.code} className="hover:bg-surface-hover">
                        <td className="px-4 py-3 font-mono text-xs font-semibold text-ink whitespace-nowrap">{scrubRawUuids(row.code)}</td>
                        <td className="px-4 py-3 text-xs text-ink">
                          <p className="font-semibold text-ink">{scrubRawUuids(isEn ? row.categoryEn : row.categoryZh)}</p>
                          <p className="mt-0.5 text-ink-muted">{scrubRawUuids(isEn ? row.purposeEn : row.purposeZh)}</p>
                        </td>
                        <td className="px-4 py-3 text-xs text-ink">{scrubRawUuids(isEn ? row.legalBasisEn : row.legalBasisZh)}</td>
                        <td className="px-4 py-3 text-xs text-ink">
                          <p className="font-medium text-ink">{scrubRawUuids(isEn ? row.residencyRegionEn : row.residencyRegionZh)}</p>
                          <p className="mt-0.5 text-ink-muted">{scrubRawUuids(isEn ? row.recipientsEn : row.recipientsZh)}</p>
                        </td>
                        <td className="px-4 py-3 text-xs text-ink">{scrubRawUuids(isEn ? row.retentionPeriodEn : row.retentionPeriodZh)}</td>
                        <td className="px-4 py-3 text-xs whitespace-nowrap">{renderReviewBadge(row.reviewDueAt)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </section>
          </div>
        </div>

        {/* JUR tabpanel */}
        <div role="tabpanel" id={panelId('JUR')} data-registry-tabpanel="JUR" aria-labelledby={tabId('JUR')} hidden={activeTab !== 'JUR'}>
          <div className="pt-4">
            <section
              aria-labelledby={jurCaptionId}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: MWG responsive-table requires keyboard-scrollable container
              tabIndex={0}
              className="w-full overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface"
            >
              <table className="w-full min-w-[720px] border-collapse text-left text-sm">
                <caption id={jurCaptionId} className="border-b border-line bg-surface-muted/60 px-4 py-2.5 text-left text-xs font-medium text-ink-muted">
                  {copy.registry.tables.jurCaption}
                </caption>
                <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                  <tr>
                    <th scope="col" className="px-4 py-2.5 whitespace-nowrap">
                      {copy.registry.tables.jurCols.code}
                    </th>
                    <th scope="col" className="px-4 py-2.5">
                      {copy.registry.tables.jurCols.framework}
                    </th>
                    <th scope="col" className="px-4 py-2.5">
                      {copy.registry.tables.jurCols.transfer}
                    </th>
                    <th scope="col" className="px-4 py-2.5">
                      {copy.registry.tables.jurCols.residency}
                    </th>
                    <th scope="col" className="px-4 py-2.5 whitespace-nowrap">
                      {copy.registry.tables.jurCols.breachSla}
                    </th>
                    <th scope="col" className="px-4 py-2.5 whitespace-nowrap">
                      {copy.registry.tables.jurCols.review}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {jurFiltered.items.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-6 text-center text-sm text-ink-muted">
                        {copy.registry.tables.emptyFiltered}
                      </td>
                    </tr>
                  ) : (
                    jurFiltered.items.map((row) => (
                      <tr key={row.jurisdictionCode} data-jurisdiction-code={row.jurisdictionCode} className="hover:bg-surface-hover">
                        <td className="px-4 py-3 text-xs whitespace-nowrap">
                          <span className="font-mono font-bold text-ink">{row.jurisdictionCode}</span>
                          <p className="mt-0.5 text-ink-muted">{scrubRawUuids(isEn ? row.nameEn : row.nameZh)}</p>
                        </td>
                        <td className="px-4 py-3 text-xs text-ink">{scrubRawUuids(isEn ? row.frameworkEn : row.frameworkZh)}</td>
                        <td className="px-4 py-3 text-xs text-ink">{scrubRawUuids(isEn ? row.transferMechanismEn : row.transferMechanismZh)}</td>
                        <td className="px-4 py-3 text-xs text-ink">{scrubRawUuids(isEn ? row.residencyPolicyEn : row.residencyPolicyZh)}</td>
                        <td className="px-4 py-3 font-mono text-xs text-ink whitespace-nowrap">
                          {copy.registry.hoursUnit.replace('{hours}', String(row.breachNoticeHours))}
                        </td>
                        <td className="px-4 py-3 text-xs whitespace-nowrap">{renderReviewBadge(row.reviewDueAt)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </section>
          </div>
        </div>

        {/* SUB tabpanel */}
        <div role="tabpanel" id={panelId('SUB')} data-registry-tabpanel="SUB" aria-labelledby={tabId('SUB')} hidden={activeTab !== 'SUB'}>
          <div className="space-y-3 pt-4">
            {subholdFeedback ? (
              subholdFeedback.code === 'SUBHOLD_UNDER_30_DAYS' ? (
                <p
                  role="alert"
                  data-subhold-alert="SUBHOLD_UNDER_30_DAYS"
                  className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-xs font-medium text-danger"
                >
                  {copy.registry.subprocessor.subholdAlert.replace('{days}', String(subholdFeedback.days))}
                </p>
              ) : (
                <p role="status" className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-4 py-3 text-xs font-medium text-ink">
                  {copy.registry.subprocessor.noticeReadyStatus}
                </p>
              )
            ) : null}

            <section
              aria-labelledby={subCaptionId}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: MWG responsive-table requires keyboard-scrollable container
              tabIndex={0}
              className="w-full overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface"
            >
              <table className="w-full min-w-[720px] border-collapse text-left text-sm">
                <caption id={subCaptionId} className="border-b border-line bg-surface-muted/60 px-4 py-2.5 text-left text-xs font-medium text-ink-muted">
                  {copy.registry.tables.subCaption}
                </caption>
                <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                  <tr>
                    <th scope="col" className="px-4 py-2.5">
                      {copy.registry.tables.subCols.vendor}
                    </th>
                    <th scope="col" className="px-4 py-2.5">
                      {copy.registry.tables.subCols.scope}
                    </th>
                    <th scope="col" className="px-4 py-2.5 whitespace-nowrap">
                      {copy.registry.tables.subCols.dpaStatus}
                    </th>
                    <th scope="col" className="px-4 py-2.5">
                      {copy.registry.tables.subCols.noticeGuard}
                    </th>
                    <th scope="col" className="px-4 py-2.5 whitespace-nowrap">
                      {copy.registry.tables.subCols.review}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {subFiltered.items.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-sm text-ink-muted">
                        {copy.registry.tables.emptyFiltered}
                      </td>
                    </tr>
                  ) : (
                    subFiltered.items.map((row) => {
                      const noticeCheck = evaluateSubprocessorNoticeWindow(row.plannedChangeEffectiveAt, nowMs)
                      return (
                        <tr key={row.code} className="hover:bg-surface-hover">
                          <td className="px-4 py-3 text-xs text-ink">
                            <p className="font-semibold text-ink">{scrubRawUuids(row.vendorName)}</p>
                            <p className="mt-0.5 font-mono text-ink-muted">{scrubRawUuids(row.code)}</p>
                          </td>
                          <td className="px-4 py-3 text-xs text-ink">
                            <p>{scrubRawUuids(isEn ? row.serviceScopeEn : row.serviceScopeZh)}</p>
                            <p className="mt-0.5 text-ink-muted">{scrubRawUuids(isEn ? row.processingRegionEn : row.processingRegionZh)}</p>
                          </td>
                          <td className="px-4 py-3 text-xs whitespace-nowrap">
                            <StatusBadge tone={row.dpaStatus === 'ACTIVE' ? 'ok' : row.dpaStatus === 'RENEWAL_REQUIRED' ? 'danger' : 'warn'}>
                              {copy.registry.subprocessor.dpaStatuses[row.dpaStatus]}
                            </StatusBadge>
                            <p className="mt-1 font-mono text-ink-muted">{formatLegalUtc8DateTime(row.dpaRenewalAt)}</p>
                          </td>
                          <td className="px-4 py-3 text-xs">
                            <div className="space-y-2">
                              {noticeCheck.holdCode === 'SUBHOLD_UNDER_30_DAYS' ? (
                                <span data-subhold-badge="SUBHOLD_UNDER_30_DAYS" className="inline-flex">
                                  <StatusBadge tone="warn">{copy.registry.subprocessor.subholdBadge}</StatusBadge>
                                </span>
                              ) : row.plannedChangeEffectiveAt ? (
                                <StatusBadge tone="ok">{copy.registry.subprocessor.readyNoticeBadge}</StatusBadge>
                              ) : (
                                <StatusBadge tone="neutral">{copy.registry.subprocessor.noPendingChange}</StatusBadge>
                              )}
                              <div>
                                <button
                                  type="button"
                                  data-subprocessor-notice-check={noticeCheck.canDispatchNotice ? 'ready' : 'blocked'}
                                  onClick={() => handleSubprocessorNoticeCheck(row)}
                                  className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                                >
                                  {copy.registry.subprocessor.checkNoticeCta}
                                </button>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-xs whitespace-nowrap">{renderReviewBadge(row.reviewDueAt)}</td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>
            </section>
          </div>
        </div>

        {/* POLICY tabpanel */}
        <div role="tabpanel" id={panelId('POLICY')} data-registry-tabpanel="POLICY" aria-labelledby={tabId('POLICY')} hidden={activeTab !== 'POLICY'}>
          <div className="pt-4">
            <section
              aria-labelledby={policyCaptionId}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: MWG responsive-table requires keyboard-scrollable container
              tabIndex={0}
              className="w-full overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface"
            >
              <table className="w-full min-w-[680px] border-collapse text-left text-sm">
                <caption id={policyCaptionId} className="border-b border-line bg-surface-muted/60 px-4 py-2.5 text-left text-xs font-medium text-ink-muted">
                  {copy.registry.tables.policyCaption}
                </caption>
                <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                  <tr>
                    <th scope="col" className="px-4 py-2.5 whitespace-nowrap">
                      {copy.registry.tables.policyCols.code}
                    </th>
                    <th scope="col" className="px-4 py-2.5">
                      {copy.registry.tables.policyCols.title}
                    </th>
                    <th scope="col" className="px-4 py-2.5 whitespace-nowrap">
                      {copy.registry.tables.policyCols.version}
                    </th>
                    <th scope="col" className="px-4 py-2.5 whitespace-nowrap">
                      {copy.registry.tables.policyCols.effectiveAt}
                    </th>
                    <th scope="col" className="px-4 py-2.5 whitespace-nowrap">
                      {copy.registry.tables.policyCols.reconsent}
                    </th>
                    <th scope="col" className="px-4 py-2.5 whitespace-nowrap">
                      {copy.registry.tables.policyCols.review}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {policyFiltered.items.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-6 text-center text-sm text-ink-muted">
                        {copy.registry.tables.emptyFiltered}
                      </td>
                    </tr>
                  ) : (
                    policyFiltered.items.map((row) => (
                      <tr key={row.code} className="hover:bg-surface-hover">
                        <td className="px-4 py-3 font-mono text-xs font-semibold text-ink whitespace-nowrap">{scrubRawUuids(row.code)}</td>
                        <td className="px-4 py-3 text-xs text-ink">
                          <p className="font-semibold text-ink">{scrubRawUuids(isEn ? row.titleEn : row.titleZh)}</p>
                          <p className="mt-0.5 font-mono text-ink-muted">{row.documentKind}</p>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs font-semibold text-ink whitespace-nowrap">{scrubRawUuids(row.activeVersion)}</td>
                        <td className="px-4 py-3 font-mono text-xs text-ink whitespace-nowrap">{formatLegalUtc8DateTime(row.effectiveAt)}</td>
                        <td className="px-4 py-3 text-xs whitespace-nowrap">
                          <StatusBadge tone={row.requiresMerchantReconsent ? 'info' : 'neutral'}>
                            {row.requiresMerchantReconsent ? copy.registry.policy.reconsentRequired : copy.registry.policy.reconsentNotRequired}
                          </StatusBadge>
                        </td>
                        <td className="px-4 py-3 text-xs whitespace-nowrap">{renderReviewBadge(row.reviewDueAt)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </section>
          </div>
        </div>

        {/* CONTACT tabpanel */}
        <div role="tabpanel" id={panelId('CONTACT')} data-registry-tabpanel="CONTACT" aria-labelledby={tabId('CONTACT')} hidden={activeTab !== 'CONTACT'}>
          <div className="pt-4">
            <section
              aria-labelledby={contactCaptionId}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: MWG responsive-table requires keyboard-scrollable container
              tabIndex={0}
              className="w-full overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface"
            >
              <table className="w-full min-w-[680px] border-collapse text-left text-sm">
                <caption id={contactCaptionId} className="border-b border-line bg-surface-muted/60 px-4 py-2.5 text-left text-xs font-medium text-ink-muted">
                  {copy.registry.tables.contactCaption}
                </caption>
                <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                  <tr>
                    <th scope="col" className="px-4 py-2.5">
                      {copy.registry.tables.contactCols.role}
                    </th>
                    <th scope="col" className="px-4 py-2.5">
                      {copy.registry.tables.contactCols.endpoint}
                    </th>
                    <th scope="col" className="px-4 py-2.5 whitespace-nowrap">
                      {copy.registry.tables.contactCols.sla}
                    </th>
                    <th scope="col" className="px-4 py-2.5 whitespace-nowrap">
                      {copy.registry.tables.contactCols.verifiedAt}
                    </th>
                    <th scope="col" className="px-4 py-2.5 whitespace-nowrap">
                      {copy.registry.tables.contactCols.review}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {contactFiltered.items.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-sm text-ink-muted">
                        {copy.registry.tables.emptyFiltered}
                      </td>
                    </tr>
                  ) : (
                    contactFiltered.items.map((row) => (
                      <tr key={row.code} className="hover:bg-surface-hover">
                        <td className="px-4 py-3 text-xs text-ink">
                          <p className="font-semibold text-ink">{scrubRawUuids(isEn ? row.channelTitleEn : row.channelTitleZh)}</p>
                          <p className="mt-0.5 font-mono text-ink-muted">{row.roleKind}</p>
                        </td>
                        <td className="px-4 py-3 text-xs text-ink">
                          <p className="font-mono font-medium text-ink">{scrubRawUuids(row.publicEndpoint)}</p>
                          <p className="mt-0.5 font-mono text-ink-muted">{scrubRawUuids(row.keyFingerprint)}</p>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-ink whitespace-nowrap">
                          {copy.registry.hoursUnit.replace('{hours}', String(row.responseSlaHours))}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-ink whitespace-nowrap">{formatLegalUtc8DateTime(row.lastVerifiedAt)}</td>
                        <td className="px-4 py-3 text-xs whitespace-nowrap">{renderReviewBadge(row.reviewDueAt)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </section>
          </div>
        </div>
      </div>

      <section
        aria-labelledby={snapshotHeadingId}
        data-compliance-audit-snapshot=""
        className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 id={snapshotHeadingId} className="text-sm font-semibold text-ink">
              {copy.registry.snapshot.title}
            </h3>
            <p className="mt-0.5 text-xs text-ink-muted">{copy.registry.snapshot.lead}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(['JSON', 'CSV'] as const).map((fmt) => {
              const active = snapshotFormat === fmt
              return (
                <button
                  key={fmt}
                  type="button"
                  data-snapshot-format={fmt}
                  aria-pressed={active ? 'true' : 'false'}
                  onClick={() => setSnapshotFormat(fmt)}
                  className={`ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border px-3.5 text-xs font-medium ${
                    active ? 'border-brand bg-brand text-on-brand' : 'ui-press-outline border-line-strong bg-surface text-ink hover:bg-surface-hover'
                  }`}
                >
                  {fmt === 'JSON' ? copy.registry.snapshot.formatJson : copy.registry.snapshot.formatCsv}
                </button>
              )
            })}
          </div>
        </div>

        <dl className="flex flex-wrap items-center gap-4 text-xs text-ink-muted">
          <div className="flex items-center gap-1.5">
            <dt>{copy.registry.snapshot.refLabel}:</dt>
            <dd className="font-mono font-semibold text-ink">{snapshot.snapshotRef}</dd>
          </div>
          <div className="flex items-center gap-1.5">
            <dt>{copy.registry.snapshot.generatedAtLabel}:</dt>
            <dd className="font-mono font-medium text-ink">{snapshot.generatedAtUtc8}</dd>
          </div>
          <div>
            <dd className="font-medium text-ink">
              {copy.registry.snapshot.summaryStatsFormat
                .replace('{total}', String(snapshot.totalEntries))
                .replace('{overdue}', String(snapshot.overdueCount))
                .replace('{dueSoon}', String(snapshot.dueSoonCount))}
            </dd>
          </div>
        </dl>

        <pre
          // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard scrollable audit snapshot preview region
          tabIndex={0}
          className="max-h-60 overflow-auto rounded-[var(--radius-control)] border border-line bg-surface p-3.5 font-mono text-xs leading-5 text-ink"
        >
          {snapshot.payload}
        </pre>
      </section>
    </section>
  )
}
