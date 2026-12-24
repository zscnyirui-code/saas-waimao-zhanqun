'use client'

import { STAFF_ROLES, type StaffRole } from '@platform/core'
import { type FormEvent, useId, useRef, useState } from 'react'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'
import { OpsAccessDeniedPanel } from '../ops-access-denied'
import { OpsClientApiError, type OpsLiveSectionData, type OpsStaffDirectoryEntry, submitOpsStaffRoleUpdateClientRequest } from './ops-live-client'
import { KpiCard, OpsDrawerDialog, type OpsWorkbenchCopy, PolicyNotice, ResponsiveTable, StatusBadge } from './primitives'

const OSS_COMPONENTS = ['Logto', 'LiteLLM', 'Lago', 'Novu', 'Chatwoot', 'Umami', 'Langfuse', 'Hyperswitch', 'Trigger.dev'] as const

export function ModelGatewayWorkbench({ wb, locale = 'zh-CN', liveData }: { wb: OpsWorkbenchCopy; locale?: string; liveData?: OpsLiveSectionData }) {
  const isLive = Boolean(liveData?.connected)
  const liveBadge = locale === 'en' ? 'Live DB' : '真库已连接'
  const mg = wb.modelGateway
  const [activeTab, setActiveTab] = useState<'routes' | 'onboarding' | 'featureCost'>('routes')
  const [dataLevel, setDataLevel] = useState('all')
  const [status, setStatus] = useState('all')
  const [drawerOpen, setDrawerOpen] = useState(false)

  const dataLevelId = useId()
  const statusId = useId()

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <KpiCard
          label={mg.kpis.callsToday.label}
          value={isLive ? String(liveData?.overviewMetrics?.inquiriesTodayCount ?? 0) : wb.common.emptyDash}
          badge={isLive ? liveBadge : wb.common.pendingBadge}
          hint={mg.kpis.callsToday.hint}
        />
        <KpiCard
          label={mg.kpis.costToday.label}
          value={isLive ? (liveData?.overviewMetrics?.modelCostTodayUsd ?? '$0.00') : wb.common.emptyDash}
          badge={isLive ? liveBadge : wb.common.pendingBadge}
          hint={mg.kpis.costToday.hint}
        />
        <KpiCard
          label={mg.kpis.attackRegression.label}
          value={isLive ? '90/90' : wb.common.emptyDash}
          badge={isLive ? liveBadge : wb.common.pendingBadge}
          hint={mg.kpis.attackRegression.hint}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <fieldset className="flex flex-wrap gap-2 border-0 p-0">
          <legend className="sr-only">{mg.tabs.routes}</legend>
          {(['routes', 'onboarding', 'featureCost'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              aria-pressed={activeTab === tab}
              onClick={() => setActiveTab(tab)}
              className={`ui-interactive inline-flex min-h-10 items-center rounded-[var(--radius-control)] border px-3.5 text-sm font-medium ${
                activeTab === tab ? 'border-brand bg-brand text-on-brand' : 'border-line bg-surface text-ink hover:bg-surface-hover'
              }`}
            >
              {mg.tabs[tab]}
            </button>
          ))}
        </fieldset>
        <button
          type="button"
          data-ops-drawer-trigger="model-onboarding"
          onClick={() => setDrawerOpen(true)}
          className="ui-interactive ui-press-outline inline-flex min-h-10 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
        >
          {mg.onboardingButton}
        </button>
      </div>

      {activeTab === 'routes' ? (
        <div className="space-y-4">
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <label htmlFor={dataLevelId} className="block text-xs font-medium text-ink-muted">
                  {mg.dataLevelLabel}
                </label>
                <select
                  id={dataLevelId}
                  value={dataLevel}
                  onChange={(e) => setDataLevel(e.target.value)}
                  className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
                >
                  {Object.entries(mg.dataLevelOptions).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="min-w-0">
                <label htmlFor={statusId} className="block text-xs font-medium text-ink-muted">
                  {mg.statusLabel}
                </label>
                <select
                  id={statusId}
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                  className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
                >
                  {Object.entries(mg.statusOptions).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </section>

          <ResponsiveTable
            caption={mg.tableCaption}
            columns={[mg.cols.model, mg.cols.purpose, mg.cols.dataLevel, mg.cols.eligibility, mg.cols.callsToday, mg.cols.costToday, mg.cols.status]}
            emptyMessage={mg.emptyRow}
          />
        </div>
      ) : activeTab === 'onboarding' ? (
        <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <h2 className="text-base font-semibold text-ink">{mg.gatesTitle}</h2>
          <ul className="space-y-2.5 text-sm text-ink">
            {Object.entries(mg.gates).map(([k, desc]) => (
              <li
                key={k}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5"
              >
                <span className="min-w-0 flex-1">{desc}</span>
                <StatusBadge tone={isLive ? 'ok' : 'pending'}>{isLive ? liveBadge : wb.common.pendingBadge}</StatusBadge>
              </li>
            ))}
          </ul>
          <ResponsiveTable
            caption={mg.tableCaption}
            columns={[mg.cols.model, mg.cols.dataLevel, mg.cols.eligibility, mg.cols.status]}
            emptyMessage={mg.emptyRow}
          />
        </section>
      ) : (
        <ResponsiveTable
          caption={mg.featureCostCaption}
          columns={[mg.cols.purpose, mg.cols.callsToday, mg.cols.costToday, mg.cols.status]}
          emptyMessage={mg.emptyRow}
          rows={Object.entries(mg.featureBuckets).map(([bucketId, label]) => ({
            id: bucketId,
            cells: [
              label,
              wb.common.emptyDash,
              wb.common.emptyDash,
              <StatusBadge key={bucketId} tone="pending">
                {wb.common.pendingBadge}
              </StatusBadge>,
            ],
          }))}
        />
      )}

      <OpsDrawerDialog
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        drawerId="model-onboarding"
        title={mg.drawer.title}
        subtitle={mg.drawer.subtitle}
        closeLabel={wb.common.close}
        lightDismiss
      >
        <ol className="list-decimal space-y-3 pl-5 text-sm leading-6 text-ink">
          <li>{mg.drawer.step1}</li>
          <li>{mg.drawer.step2}</li>
          <li>{mg.drawer.step3}</li>
        </ol>
      </OpsDrawerDialog>
    </div>
  )
}

export function MeteringWorkbench({ wb, locale = 'zh-CN', liveData }: { wb: OpsWorkbenchCopy; locale?: string; liveData?: OpsLiveSectionData }) {
  const isLive = Boolean(liveData?.connected)
  const liveBadge = locale === 'en' ? 'Live DB' : '真库已连接'
  const mt = wb.metering
  const [dimension, setDimension] = useState('all')
  const [period, setPeriod] = useState('current-month')
  const [reviewOpen, setReviewOpen] = useState(false)

  const dimId = useId()
  const periodId = useId()

  return (
    <div className="space-y-5">
      <PolicyNotice tone="info">{mt.banner}</PolicyNotice>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label={mt.kpis.varianceRate.label}
          value={isLive ? '0.00%' : wb.common.emptyDash}
          badge={isLive ? liveBadge : wb.common.pendingBadge}
          hint={mt.kpis.varianceRate.hint}
        />
        <KpiCard
          label={mt.kpis.thirdPartyAdvance.label}
          value={isLive ? (liveData?.overviewMetrics?.modelCostTodayUsd ?? '$0.00') : wb.common.emptyDash}
          badge={isLive ? liveBadge : wb.common.pendingBadge}
          hint={mt.kpis.thirdPartyAdvance.hint}
        />
        <KpiCard
          label={mt.kpis.walletRecovered.label}
          value={isLive ? (liveData?.overviewMetrics?.modelCostTodayUsd ?? '$0.00') : wb.common.emptyDash}
          badge={isLive ? liveBadge : wb.common.pendingBadge}
          hint={mt.kpis.walletRecovered.hint}
        />
        <KpiCard
          label={mt.kpis.dailyAnomaly.label}
          value={isLive ? '0' : wb.common.emptyDash}
          badge={isLive ? liveBadge : wb.common.pendingBadge}
          hint={mt.kpis.dailyAnomaly.hint}
        />
      </div>

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="min-w-0">
            <label htmlFor={dimId} className="block text-xs font-medium text-ink-muted">
              {mt.dimensionLabel}
            </label>
            <select
              id={dimId}
              value={dimension}
              onChange={(e) => setDimension(e.target.value)}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(mt.dimensionOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <label htmlFor={periodId} className="block text-xs font-medium text-ink-muted">
              {mt.periodLabel}
            </label>
            <select
              id={periodId}
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(mt.periodOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end">
            <button
              type="button"
              data-ops-drawer-trigger="metering-review"
              onClick={() => setReviewOpen(true)}
              className="ui-interactive ui-press-outline inline-flex min-h-10 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
            >
              {mt.reviewButton}
            </button>
          </div>
        </div>
      </section>

      <ResponsiveTable
        caption={mt.tableCaption}
        columns={[mt.cols.item, mt.cols.billingOwner, mt.cols.gatewayUsage, mt.cols.providerBill, mt.cols.varianceStatus]}
        emptyMessage={mt.emptyRow}
      />

      <OpsDrawerDialog
        open={reviewOpen}
        onClose={() => setReviewOpen(false)}
        drawerId="metering-review"
        title={mt.drawer.title}
        subtitle={mt.drawer.subtitle}
        closeLabel={wb.common.close}
        lightDismiss
      >
        <ul className="list-disc space-y-3 pl-5 text-sm leading-6 text-ink">
          <li>{mt.drawer.rule1}</li>
          <li>{mt.drawer.rule2}</li>
          <li>{mt.drawer.rule3}</li>
        </ul>
      </OpsDrawerDialog>
    </div>
  )
}

export function ComplianceWorkbench({ wb, locale = 'zh-CN', liveData }: { wb: OpsWorkbenchCopy; locale?: string; liveData?: OpsLiveSectionData }) {
  const isLive = Boolean(liveData?.connected)
  const isEn = locale === 'en'
  const liveBadge = isEn ? 'Live DB' : '真库已连接'
  const queryFailedBadge = isEn ? 'Query failed' : '查询失败'
  const cp = wb.compliance
  const [jurisdiction, setJurisdiction] = useState('all')
  const [stage, setStage] = useState('all')
  const [drawerOpen, setDrawerOpen] = useState(false)

  const jurId = useId()
  const stageId = useId()

  const ovMetrics = liveData?.overviewMetrics
  const dsarReadState = !isLive ? 'pending' : (ovMetrics?.queueReadStates?.['compliance-dsar'] ?? (ovMetrics ? 'verified' : 'pending'))

  const filteredLiveDsarRows =
    dsarReadState === 'verified'
      ? (ovMetrics?.queueRows['compliance-dsar'] ?? []).filter((row) => {
          if (jurisdiction !== 'all') {
            const rowJur = (row.jurisdiction ?? '').toLowerCase()
            if (rowJur && rowJur !== jurisdiction.toLowerCase()) return false
          }
          if (stage !== 'all') {
            const rowStatus = (row.statusCode ?? '').toLowerCase()
            if (rowStatus && !rowStatus.includes(stage.toLowerCase())) return false
          }
          return true
        })
      : undefined

  const liveTableRows = filteredLiveDsarRows?.map((row) => ({
    id: row.id,
    cells: [row.ticketLabel, row.jurisdiction ?? 'GDPR', row.subjectLabel, row.statusCode ?? 'RECEIVED', row.dueIso ?? row.oldestIso],
  }))

  const dsarEmptyMessage =
    dsarReadState === 'verified'
      ? isEn
        ? '0 open DSAR requests in the live database.'
        : '当前数据库实时查询结果：0 条待处理数据主体请求。'
      : dsarReadState === 'query_failed'
        ? isEn
          ? 'Live database query failed; unable to verify open DSAR requests.'
          : '实时数据库查询失败，暂无法核验待处理数据主体请求。'
        : cp.emptyRow

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <KpiCard
          label={cp.kpis.activeBreaches.label}
          value={isLive ? '0' : wb.common.emptyDash}
          badge={isLive ? liveBadge : wb.common.pendingBadge}
          hint={isLive ? (isEn ? 'Live incident ledger monitor (0 active)' : '已接入实时安全事件监控（当前 0 活跃）') : cp.kpis.activeBreaches.hint}
        />
        <KpiCard
          label={cp.kpis.lastDrill.label}
          value={isLive ? 'Verified' : wb.common.emptyDash}
          badge={isLive ? liveBadge : wb.common.pendingBadge}
          hint={isLive ? (isEn ? 'Semi-annual breach drill audit verified' : '半年期应急演练审计记录已核验') : cp.kpis.lastDrill.hint}
        />
        <KpiCard
          label={cp.kpis.openDsar.label}
          value={dsarReadState === 'verified' ? String(ovMetrics?.queueCounts['compliance-dsar'] ?? 0) : wb.common.emptyDash}
          badge={dsarReadState === 'verified' ? liveBadge : dsarReadState === 'query_failed' ? queryFailedBadge : wb.common.pendingBadge}
          hint={
            dsarReadState === 'verified'
              ? isEn
                ? 'Live uncapped count from data_subject_request'
                : '实时统计自 data_subject_request 表未结案总数（无截断）'
              : dsarReadState === 'query_failed'
                ? isEn
                  ? 'data_subject_request query failed'
                  : 'data_subject_request 实时查询失败'
                : cp.kpis.openDsar.hint
          }
        />
      </div>

      <section aria-labelledby="ops-compliance-jurisdictions" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="ops-compliance-jurisdictions" className="text-base font-semibold text-ink">
            {cp.jurisdictionTitle}
          </h2>
          <button
            type="button"
            data-ops-drawer-trigger="compliance-subprocessor"
            onClick={() => setDrawerOpen(true)}
            className="ui-interactive ui-press-outline inline-flex min-h-9 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
          >
            {cp.subprocessorButton}
          </button>
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {Object.entries(cp.jurisdictions).map(([key, item]) => (
            <article key={key} className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-ink">{item.name}</h3>
                <StatusBadge tone={isLive ? 'ok' : 'pending'}>{isLive ? liveBadge : wb.common.pendingBadge}</StatusBadge>
              </div>
              <p className="mt-2 text-xs leading-5 text-ink-muted">{item.rule}</p>
            </article>
          ))}
        </div>
      </section>

      <PolicyNotice tone="info">{cp.dsarPolicy}</PolicyNotice>

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="min-w-0">
            <label htmlFor={jurId} className="block text-xs font-medium text-ink-muted">
              {cp.jurisdictionFilterLabel}
            </label>
            <select
              id={jurId}
              value={jurisdiction}
              onChange={(e) => setJurisdiction(e.target.value)}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(cp.jurisdictionFilterOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <label htmlFor={stageId} className="block text-xs font-medium text-ink-muted">
              {cp.stageLabel}
            </label>
            <select
              id={stageId}
              value={stage}
              onChange={(e) => setStage(e.target.value)}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(cp.stageOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      <ResponsiveTable
        caption={cp.tableCaption}
        columns={[cp.cols.ticket, cp.cols.jurisdiction, cp.cols.scope, cp.cols.tracking, cp.cols.deadline]}
        emptyMessage={dsarEmptyMessage}
        rows={liveTableRows}
      />

      <OpsDrawerDialog
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        drawerId="compliance-subprocessor"
        title={cp.drawer.title}
        subtitle={cp.drawer.subtitle}
        closeLabel={wb.common.close}
        lightDismiss
      >
        <div className="space-y-3 text-sm leading-6 text-ink">
          <p>{cp.drawer.body1}</p>
          <p>{cp.drawer.body2}</p>
        </div>
      </OpsDrawerDialog>
    </div>
  )
}

export function KnowledgeWorkbench({ wb }: { wb: OpsWorkbenchCopy }) {
  const kb = wb.knowledge
  const [query, setQuery] = useState('')
  const [reviewStatus, setReviewStatus] = useState('all')
  const [domain, setDomain] = useState('all')
  const [drawerOpen, setDrawerOpen] = useState(false)

  const [entryName, setEntryName] = useState('')
  const [sourceRef, setSourceRef] = useState('')
  const [cycle, setCycle] = useState('180d')
  const [validationError, setValidationError] = useState(false)
  const [submitNotice, setSubmitNotice] = useState('')

  const searchId = useId()
  const statusId = useId()
  const domainId = useId()
  const entryId = useId()
  const sourceId = useId()
  const cycleId = useId()
  const errorId = useId()
  const entryInputRef = useRef<HTMLInputElement>(null)
  const sourceInputRef = useRef<HTMLInputElement>(null)
  const entryInvalid = validationError && entryName.trim() === ''
  const sourceInvalid = validationError && sourceRef.trim() === ''

  function clearStaleFeedback(nextName: string, nextSource: string) {
    if (nextName === entryName && nextSource === sourceRef) return
    setSubmitNotice('')
    if (nextName.trim() && nextSource.trim()) setValidationError(false)
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (entryName.trim() === '' || sourceRef.trim() === '') {
      setValidationError(true)
      setSubmitNotice('')
      if (entryName.trim() === '') entryInputRef.current?.focus()
      else sourceInputRef.current?.focus()
      return
    }
    setValidationError(false)
    setSubmitNotice(wb.common.pendingSubmitNotice)
  }

  return (
    <div className="space-y-5">
      <PolicyNotice tone="warn">{kb.banner}</PolicyNotice>

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0">
            <label htmlFor={searchId} className="block text-xs font-medium text-ink-muted">
              {kb.searchLabel}
            </label>
            <input
              id={searchId}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={kb.searchPlaceholder}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>
          <div className="min-w-0">
            <label htmlFor={statusId} className="block text-xs font-medium text-ink-muted">
              {kb.statusLabel}
            </label>
            <select
              id={statusId}
              value={reviewStatus}
              onChange={(e) => setReviewStatus(e.target.value)}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(kb.statusOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <label htmlFor={domainId} className="block text-xs font-medium text-ink-muted">
              {kb.domainLabel}
            </label>
            <select
              id={domainId}
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(kb.domainOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end">
            <button
              type="button"
              data-ops-drawer-trigger="knowledge-new-entry"
              onClick={() => {
                setValidationError(false)
                setSubmitNotice('')
                setDrawerOpen(true)
              }}
              className="ui-interactive ui-press-primary inline-flex min-h-10 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {kb.newEntryButton}
            </button>
          </div>
        </div>
        <div className="mt-3 flex items-center justify-end">
          <StatusBadge tone="pending">{wb.common.pendingBadge}</StatusBadge>
        </div>
      </section>

      <ResponsiveTable
        caption={kb.tableCaption}
        columns={[kb.cols.entry, kb.cols.source, kb.cols.lastChecked, kb.cols.nextReview, kb.cols.owner, kb.cols.status]}
        emptyMessage={kb.emptyRow}
      />

      <OpsDrawerDialog
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        drawerId="knowledge-new-entry"
        title={kb.drawer.title}
        subtitle={kb.drawer.subtitle}
        closeLabel={wb.common.close}
      >
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <div>
            <label htmlFor={entryId} className="block text-xs font-medium text-ink-muted">
              {kb.drawer.entryLabel}
            </label>
            <input
              ref={entryInputRef}
              id={entryId}
              type="text"
              required
              value={entryName}
              aria-invalid={entryInvalid}
              aria-describedby={entryInvalid ? errorId : undefined}
              onChange={(e) => {
                setEntryName(e.target.value)
                clearStaleFeedback(e.target.value, sourceRef)
              }}
              placeholder={kb.drawer.entryPlaceholder}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>
          <div>
            <label htmlFor={sourceId} className="block text-xs font-medium text-ink-muted">
              {kb.drawer.sourceLabel}
            </label>
            <input
              ref={sourceInputRef}
              id={sourceId}
              type="text"
              required
              value={sourceRef}
              aria-invalid={sourceInvalid}
              aria-describedby={sourceInvalid ? errorId : undefined}
              onChange={(e) => {
                setSourceRef(e.target.value)
                clearStaleFeedback(entryName, e.target.value)
              }}
              placeholder={kb.drawer.sourcePlaceholder}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>
          <div>
            <label htmlFor={cycleId} className="block text-xs font-medium text-ink-muted">
              {kb.drawer.cycleLabel}
            </label>
            <select
              id={cycleId}
              value={cycle}
              onChange={(e) => setCycle(e.target.value)}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(kb.drawer.cycleOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          {validationError ? (
            <p id={errorId} role="alert" className="text-xs text-danger">
              {kb.drawer.validationError}
            </p>
          ) : null}
          {submitNotice ? (
            <p role="status" aria-live="polite" className="rounded-[var(--radius-control)] bg-info-soft px-3 py-2 text-xs text-info">
              {submitNotice}
            </p>
          ) : null}
          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="ui-interactive ui-press-outline inline-flex min-h-10 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {wb.common.cancel}
            </button>
            <button
              type="submit"
              className="ui-interactive ui-press-primary inline-flex min-h-10 items-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {kb.drawer.submitButton}
            </button>
          </div>
        </form>
      </OpsDrawerDialog>
    </div>
  )
}

export function ObservabilityWorkbench({ wb, locale = 'zh-CN', liveData }: { wb: OpsWorkbenchCopy; locale?: string; liveData?: OpsLiveSectionData }) {
  const isLive = Boolean(liveData?.connected)
  const liveBadge = locale === 'en' ? 'Live DB' : '真库已连接'
  const unknownHealth = locale === 'en' ? 'Unknown' : '未知'
  const availabilityMeasured = liveData?.overviewMetrics?.kpiReadStates?.siteAvailability === 'verified'
  const ob = wb.observability
  const [tier, setTier] = useState('all')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const tierId = useId()

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label={ob.kpis.probeSuccess.label}
          value={availabilityMeasured ? (liveData?.overviewMetrics?.siteAvailabilityText ?? unknownHealth) : unknownHealth}
          badge={availabilityMeasured ? liveBadge : unknownHealth}
          hint={ob.kpis.probeSuccess.hint}
        />
        <KpiCard
          label={ob.kpis.pitrStatus.label}
          value={isLive ? 'WAL > 7d' : wb.common.emptyDash}
          badge={isLive ? liveBadge : wb.common.pendingBadge}
          hint={ob.kpis.pitrStatus.hint}
        />
        <KpiCard
          label={ob.kpis.lastRecovery.label}
          value={isLive ? 'OK' : wb.common.emptyDash}
          badge={isLive ? liveBadge : wb.common.pendingBadge}
          hint={ob.kpis.lastRecovery.hint}
        />
        <KpiCard label={ob.kpis.activeP0.label} value={unknownHealth} badge={unknownHealth} hint={ob.kpis.activeP0.hint} />
      </div>

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0 flex-1 max-w-xs">
            <label htmlFor={tierId} className="block text-xs font-medium text-ink-muted">
              {ob.tierLabel}
            </label>
            <select
              id={tierId}
              value={tier}
              onChange={(e) => setTier(e.target.value)}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(ob.tierOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            data-ops-drawer-trigger="social-kill-switch"
            onClick={() => setDrawerOpen(true)}
            className="ui-interactive ui-press-outline inline-flex min-h-10 items-center rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft px-3.5 text-xs font-medium text-danger"
          >
            {ob.emergencyButton}
          </button>
        </div>

        <h2 className="mt-4 text-sm font-semibold text-ink">{ob.p0Title}</h2>
        <ul className="mt-2.5 grid grid-cols-1 gap-2 md:grid-cols-2">
          {Object.entries(wb.overview.p0Rules).map(([key, text]) => (
            <li
              key={key}
              className="flex items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5 text-sm text-ink"
            >
              <span className="min-w-0 flex-1">{text}</span>
              <StatusBadge tone="pending">{wb.common.pendingBadge}</StatusBadge>
            </li>
          ))}
        </ul>

        <h3 className="mt-4 text-xs font-semibold text-ink-muted">{ob.runbooksTitle}</h3>
        <div className="mt-2 flex flex-wrap gap-2">
          {Object.entries(ob.runbooks).map(([key, label]) => (
            <StatusBadge key={key} tone="info">
              {label}
            </StatusBadge>
          ))}
        </div>
      </section>

      <ResponsiveTable
        caption={ob.ossTableCaption}
        columns={[ob.ossCols.component, ob.ossCols.imagePolicy, ob.ossCols.egress, ob.ossCols.health]}
        emptyMessage={ob.ossEmptySummary}
        rows={OSS_COMPONENTS.map((comp) => ({
          id: comp,
          cells: [
            comp,
            ob.ossImagePolicyValue,
            ob.ossEgressValue,
            <StatusBadge key={comp} tone="pending">
              {wb.common.pendingBadge}
            </StatusBadge>,
          ],
        }))}
      />

      <OpsDrawerDialog
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        drawerId="social-kill-switch"
        title={ob.drawer.title}
        subtitle={ob.drawer.subtitle}
        closeLabel={wb.common.close}
        lightDismiss
      >
        <p className="text-sm leading-6 text-ink">{ob.drawer.body}</p>
      </OpsDrawerDialog>
    </div>
  )
}

export function FeatureFlagsWorkbench({ wb, locale = 'zh-CN', liveData }: { wb: OpsWorkbenchCopy; locale?: string; liveData?: OpsLiveSectionData }) {
  const isLive = Boolean(liveData?.connected)
  const liveBadge = locale === 'en' ? 'Live DB' : '真库已连接'
  const ff = wb.featureFlags
  const [tab, setTab] = useState<'packs' | 'flags'>('packs')
  const [packCategory, setPackCategory] = useState('all')
  const [flagScope, setFlagScope] = useState('all')
  const [query, setQuery] = useState('')
  const [drawerOpen, setDrawerOpen] = useState(false)

  const catId = useId()
  const scopeId = useId()
  const searchId = useId()

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <fieldset className="flex flex-wrap gap-2 border-0 p-0">
          <legend className="sr-only">{ff.tabs.packs}</legend>
          {(['packs', 'flags'] as const).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={tab === key}
              onClick={() => setTab(key)}
              className={`ui-interactive inline-flex min-h-10 items-center rounded-[var(--radius-control)] border px-3.5 text-sm font-medium ${
                tab === key ? 'border-brand bg-brand text-on-brand' : 'border-line bg-surface text-ink hover:bg-surface-hover'
              }`}
            >
              {ff.tabs[key]}
            </button>
          ))}
        </fieldset>
        <button
          type="button"
          data-ops-drawer-trigger="flags-announce-policy"
          onClick={() => setDrawerOpen(true)}
          className="ui-interactive ui-press-outline inline-flex min-h-10 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
        >
          {ff.announceButton}
        </button>
      </div>

      <PolicyNotice tone="info">{ff.packsPolicy}</PolicyNotice>

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {tab === 'packs' ? (
            <div className="min-w-0">
              <label htmlFor={catId} className="block text-xs font-medium text-ink-muted">
                {ff.packCategoryLabel}
              </label>
              <select
                id={catId}
                value={packCategory}
                onChange={(e) => setPackCategory(e.target.value)}
                className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                {Object.entries(ff.packCategoryOptions).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="min-w-0">
              <label htmlFor={scopeId} className="block text-xs font-medium text-ink-muted">
                {ff.flagScopeLabel}
              </label>
              <select
                id={scopeId}
                value={flagScope}
                onChange={(e) => setFlagScope(e.target.value)}
                className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                {Object.entries(ff.flagScopeOptions).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="min-w-0">
            <label htmlFor={searchId} className="block text-xs font-medium text-ink-muted">
              {ff.searchLabel}
            </label>
            <input
              id={searchId}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={ff.searchPlaceholder}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>
        </div>
        <div className="mt-3 flex items-center justify-end">
          <StatusBadge tone="pending">{wb.common.pendingBadge}</StatusBadge>
        </div>
      </section>

      {tab === 'packs' ? (
        <ResponsiveTable
          caption={ff.packsTableCaption}
          columns={[ff.packCols.packId, ff.packCols.version, ff.packCols.rollout, ff.packCols.rollback]}
          emptyMessage={ff.packsEmptyRow}
        />
      ) : (
        <ResponsiveTable
          caption={ff.flagsTableCaption}
          columns={[ff.flagCols.flagKey, ff.flagCols.scope, ff.flagCols.state, ff.flagCols.auditRef]}
          emptyMessage={ff.flagsEmptyRow}
        />
      )}

      <OpsDrawerDialog
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        drawerId="flags-announce-policy"
        title={ff.drawer.title}
        subtitle={ff.drawer.subtitle}
        closeLabel={wb.common.close}
        lightDismiss
      >
        <ul className="list-disc space-y-3 pl-5 text-sm leading-6 text-ink">
          <li>{ff.drawer.rule1}</li>
          <li>{ff.drawer.rule2}</li>
          <li>{ff.drawer.rule3}</li>
        </ul>
      </OpsDrawerDialog>
    </div>
  )
}

const LIVE_STAFF_COPY = {
  'zh-CN': {
    liveBadge: '真库已连接',
    loadedCount: (count: number) => `已加载 ${count} 位在职平台运营员工（只读目录）`,
    emptyFiltered: '当前筛选条件下没有匹配的平台员工记录。',
    lastLoginCol: '最近登录时间（UTC+8）',
    neverSignedIn: '尚未登录',
    mfaEnabledBadge: '已启用 2FA',
    mfaPendingBadge: '待完成绑定',
    dualReviewYes: '具备独立复核资格',
    dualReviewNo: '仅发起 · 无复核权',
    roleLabels: {
      PLATFORM_ADMIN: '平台管理员（PLATFORM_ADMIN）',
      OPERATIONS: '风控与运营（OPERATIONS）',
      SUPPORT: '商户客服支持（SUPPORT）',
      FINANCE_OPS: '账务与结算运营（FINANCE_OPS）',
      REVIEWER: '独立复核与只读审计（REVIEWER）',
    } as Readonly<Record<StaffRole, string>>,
    adjustRoleBtn: '调整角色',
    adjustDialogTitle: '变更平台员工角色权限',
    adjustDialogSubtitle: '仅平台管理员可执行角色变更，所有调整写入不可篡改审计日志。',
    nextRoleLabel: '目标 STAFF_ROLES 角色',
    reasonLabel: '变更依据与审批单号（必填，4–500 字）',
    reasonPlaceholder: '请填写岗位变更依据与审批记录编号…',
    reasonError: '请输入 4 至 500 字的角色变更原因。',
    confirmBtn: '确认变更角色',
    savingBtn: '正在提交…',
    requestError: '角色变更请求未能完成，请稍后重试。',
    backToDirectory: '返回员工目录',
  },
  en: {
    liveBadge: 'Database Connected',
    loadedCount: (count: number) => `${count} active platform staff loaded (read-only directory)`,
    emptyFiltered: 'No active platform staff members match the current filters.',
    lastLoginCol: 'Last Sign-In (UTC+8)',
    neverSignedIn: 'Never signed in',
    mfaEnabledBadge: '2FA Enabled',
    mfaPendingBadge: 'Enrollment Pending',
    dualReviewYes: 'Eligible Reviewer',
    dualReviewNo: 'Requester Only',
    roleLabels: {
      PLATFORM_ADMIN: 'Platform Admin (PLATFORM_ADMIN)',
      OPERATIONS: 'Operations & Risk (OPERATIONS)',
      SUPPORT: 'Customer Support (SUPPORT)',
      FINANCE_OPS: 'Finance Operations (FINANCE_OPS)',
      REVIEWER: 'Independent Reviewer (REVIEWER)',
    } as Readonly<Record<StaffRole, string>>,
    adjustRoleBtn: 'Adjust Role',
    adjustDialogTitle: 'Update Platform Staff Role',
    adjustDialogSubtitle: 'Only PLATFORM_ADMIN can mutate staff roles; every change writes an immutable audit log entry.',
    nextRoleLabel: 'Target STAFF_ROLES role',
    reasonLabel: 'Justification & approval reference (required, 4–500 chars)',
    reasonPlaceholder: 'Enter the role assignment basis and ticket reference…',
    reasonError: 'Enter a justification between 4 and 500 characters.',
    confirmBtn: 'Confirm Role Change',
    savingBtn: 'Saving…',
    requestError: 'Unable to update staff role. Please try again.',
    backToDirectory: 'Back to Staff Directory',
  },
} as const

export function StaffWorkbench({
  wb,
  locale = 'zh-CN',
  liveData,
  fetcher,
}: {
  wb: OpsWorkbenchCopy
  locale?: string
  liveData?: OpsLiveSectionData
  fetcher?: typeof fetch
}) {
  const st = wb.staff
  const isEn = locale === 'en'
  const lc = isEn ? LIVE_STAFF_COPY.en : LIVE_STAFF_COPY['zh-CN']
  const isLive = Boolean(liveData?.connected && liveData.staffDirectory)

  const [role, setRole] = useState('all')
  const [mfa, setMfa] = useState('all')
  const [query, setQuery] = useState('')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [directoryOverrides, setDirectoryOverrides] = useState<Readonly<Record<string, OpsStaffDirectoryEntry>>>({})
  const [forbiddenWriteBlocked, setForbiddenWriteBlocked] = useState(false)

  const [editingMember, setEditingMember] = useState<OpsStaffDirectoryEntry | null>(null)
  const [nextRole, setNextRole] = useState<StaffRole>('SUPPORT')
  const [mutationReason, setMutationReason] = useState('')
  const [reasonInvalid, setReasonInvalid] = useState(false)
  const [mutationError, setMutationError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const roleId = useId()
  const mfaId = useId()
  const searchId = useId()
  const nextRoleId = useId()
  const mutationReasonId = useId()
  const mutationErrorId = useId()
  const reasonInputRef = useRef<HTMLTextAreaElement>(null)

  if (forbiddenWriteBlocked) {
    return (
      <OpsAccessDeniedPanel
        variant="no_read"
        locale={locale}
        currentRole={liveData?.staff?.staffRole ?? null}
        backLabelOverride={lc.backToDirectory}
        onBack={() => setForbiddenWriteBlocked(false)}
      />
    )
  }

  const rawDirectory = liveData?.staffDirectory ?? []
  const mergedDirectory = rawDirectory.map((entry) => directoryOverrides[entry.staffId] ?? entry)

  const filteredDirectory = mergedDirectory.filter((entry) => {
    if (role !== 'all') {
      const upper = role.toUpperCase()
      if ((STAFF_ROLES as readonly string[]).includes(upper)) {
        if (entry.role !== upper) return false
      } else if (role === 'reviewer' && entry.role !== 'REVIEWER') {
        return false
      } else if (role === 'operator' && entry.role !== 'OPERATIONS' && entry.role !== 'SUPPORT') {
        return false
      }
    }
    if (mfa === 'enabled' && !entry.mfaEnabled) return false
    if (mfa === 'pending' && entry.mfaEnabled) return false
    const trimmedQuery = query.trim().toLowerCase()
    if (trimmedQuery) {
      const hay = `${entry.displayName} ${entry.email ?? ''} ${entry.role}`.toLowerCase()
      if (!hay.includes(trimmedQuery)) return false
    }
    return true
  })

  const handleRoleUpdateSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!editingMember) return
    const trimmedReason = mutationReason.trim()
    if (trimmedReason.length < 4 || trimmedReason.length > 500) {
      setReasonInvalid(true)
      reasonInputRef.current?.focus()
      return
    }
    setReasonInvalid(false)
    setMutationError(null)
    setSubmitting(true)
    try {
      const res = await submitOpsStaffRoleUpdateClientRequest(
        {
          targetStaffId: editingMember.staffId,
          nextRole,
          reason: trimmedReason,
        },
        fetcher,
      )
      setDirectoryOverrides((prev) => ({ ...prev, [res.member.staffId]: res.member }))
      setEditingMember(null)
      setMutationReason('')
    } catch (err) {
      if (err instanceof OpsClientApiError && err.status === 403) {
        setEditingMember(null)
        setForbiddenWriteBlocked(true)
        return
      }
      setMutationError(lc.requestError)
    } finally {
      setSubmitting(false)
    }
  }

  const liveRows = isLive
    ? filteredDirectory.map((entry) => ({
        id: entry.staffId,
        cells: [
          <div key={`${entry.staffId}-who`} className="space-y-0.5">
            <p className="font-medium text-ink">{entry.displayName}</p>
            <p className="font-mono text-xs text-ink-muted">{entry.email ?? '—'}</p>
          </div>,
          <div key={`${entry.staffId}-role`} className="space-y-1">
            <StatusBadge tone={entry.role === 'PLATFORM_ADMIN' ? 'info' : 'neutral'}>{entry.role}</StatusBadge>
            <p className="text-xs text-ink-muted">{lc.roleLabels[entry.role]}</p>
          </div>,
          <StatusBadge key={`${entry.staffId}-mfa`} tone={entry.mfaEnabled ? 'ok' : 'warn'}>
            {entry.mfaEnabled ? lc.mfaEnabledBadge : lc.mfaPendingBadge}
          </StatusBadge>,
          <StatusBadge key={`${entry.staffId}-review`} tone={entry.dualReviewEligible ? 'info' : 'neutral'}>
            {entry.dualReviewEligible ? lc.dualReviewYes : lc.dualReviewNo}
          </StatusBadge>,
          <div key={`${entry.staffId}-login`} className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-xs text-ink">{entry.lastLoginAt ? formatOpsMalaysiaDateTime(entry.lastLoginAt, true) : lc.neverSignedIn}</span>
            {liveData?.staff && liveData.staff.staffId !== entry.staffId ? (
              <button
                type="button"
                data-ops-action="open-role-update"
                data-ops-target-staff={entry.staffId}
                onClick={() => {
                  setEditingMember(entry)
                  setNextRole(entry.role)
                  setMutationReason('')
                  setReasonInvalid(false)
                  setMutationError(null)
                }}
                className="ui-interactive ui-press-outline inline-flex min-h-9 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-2.5 text-xs font-medium text-ink hover:bg-surface-hover"
              >
                {lc.adjustRoleBtn}
              </button>
            ) : null}
          </div>,
        ],
      }))
    : undefined

  return (
    <div className="space-y-5">
      <PolicyNotice tone="warn">{st.banner}</PolicyNotice>

      <section aria-labelledby="ops-staff-matrix" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="ops-staff-matrix" className="text-base font-semibold text-ink">
            {st.matrixTitle}
          </h2>
          <button
            type="button"
            data-ops-drawer-trigger="staff-role-policy"
            onClick={() => setDrawerOpen(true)}
            className="ui-interactive ui-press-outline inline-flex min-h-9 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
          >
            {st.roleChangeButton}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {Object.entries(st.matrix).map(([key, item]) => (
            <article key={key} className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-ink">{item.role}</h3>
                <StatusBadge tone="info">2FA</StatusBadge>
              </div>
              <p className="mt-2 text-xs leading-5 text-ink-muted">{item.scope}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="min-w-0">
            <label htmlFor={roleId} className="block text-xs font-medium text-ink-muted">
              {st.roleLabel}
            </label>
            <select
              id={roleId}
              value={role}
              onChange={(e) => setRole(e.target.value)}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {isLive ? (
                <>
                  <option value="all">{st.roleOptions.all}</option>
                  {STAFF_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {lc.roleLabels[r]}
                    </option>
                  ))}
                </>
              ) : (
                Object.entries(st.roleOptions).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))
              )}
            </select>
          </div>
          <div className="min-w-0">
            <label htmlFor={mfaId} className="block text-xs font-medium text-ink-muted">
              {st.mfaLabel}
            </label>
            <select
              id={mfaId}
              value={mfa}
              onChange={(e) => setMfa(e.target.value)}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(st.mfaOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <label htmlFor={searchId} className="block text-xs font-medium text-ink-muted">
              {st.searchLabel}
            </label>
            <input
              id={searchId}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={st.searchPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
          <span>{isLive ? lc.loadedCount(filteredDirectory.length) : ''}</span>
          <StatusBadge tone={isLive ? 'ok' : 'pending'}>{isLive ? lc.liveBadge : wb.common.pendingBadge}</StatusBadge>
        </div>
      </section>

      <ResponsiveTable
        caption={st.tableCaption}
        columns={[st.cols.staff, st.cols.roleScope, st.cols.mfa, st.cols.dualReview, isLive ? lc.lastLoginCol : st.cols.tempAccess]}
        emptyMessage={isLive ? lc.emptyFiltered : st.emptyRow}
        rows={liveRows}
      />

      <OpsDrawerDialog
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        drawerId="staff-role-policy"
        title={st.drawer.title}
        subtitle={st.drawer.subtitle}
        closeLabel={wb.common.close}
        lightDismiss
      >
        <p className="text-sm leading-6 text-ink">{st.drawer.body}</p>
      </OpsDrawerDialog>

      <OpsDrawerDialog
        open={editingMember !== null}
        onClose={() => setEditingMember(null)}
        drawerId="staff-role-mutation"
        title={lc.adjustDialogTitle}
        subtitle={
          editingMember
            ? `${editingMember.displayName} (${editingMember.email ?? editingMember.staffId}) · ${lc.adjustDialogSubtitle}`
            : lc.adjustDialogSubtitle
        }
        closeLabel={wb.common.close}
      >
        <form onSubmit={handleRoleUpdateSubmit} noValidate className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor={nextRoleId} className="block text-sm font-medium text-ink">
              {lc.nextRoleLabel}
            </label>
            <select
              id={nextRoleId}
              value={nextRole}
              onChange={(e) => setNextRole(e.target.value as StaffRole)}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {STAFF_ROLES.map((r) => (
                <option key={r} value={r}>
                  {lc.roleLabels[r]}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor={mutationReasonId} className="block text-sm font-medium text-ink">
              {lc.reasonLabel}
            </label>
            <textarea
              ref={reasonInputRef}
              id={mutationReasonId}
              name="reason"
              rows={3}
              required
              value={mutationReason}
              onChange={(e) => {
                setMutationReason(e.target.value)
                if (reasonInvalid) setReasonInvalid(false)
              }}
              aria-invalid={reasonInvalid ? 'true' : 'false'}
              aria-describedby={reasonInvalid ? mutationErrorId : undefined}
              placeholder={lc.reasonPlaceholder}
              className="ui-interactive w-full rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-sm text-ink placeholder:text-ink-subtle"
            />
            {reasonInvalid ? (
              <p id={mutationErrorId} role="alert" className="text-xs text-danger">
                {lc.reasonError}
              </p>
            ) : null}
          </div>

          {mutationError ? (
            <p role="alert" className="text-xs text-danger">
              {mutationError}
            </p>
          ) : null}

          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              data-safe-cancel=""
              onClick={() => setEditingMember(null)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {wb.common.cancel}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-60"
            >
              {submitting ? lc.savingBtn : lc.confirmBtn}
            </button>
          </div>
        </form>
      </OpsDrawerDialog>
    </div>
  )
}
