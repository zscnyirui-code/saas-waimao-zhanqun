'use client'

import { type FormEvent, useId, useRef, useState } from 'react'
import { KpiCard, OpsDrawerDialog, type OpsWorkbenchCopy, PolicyNotice, ResponsiveTable, StatusBadge } from './primitives'

type OverviewQueueId = 'kyb' | 'trust-safety' | 'billing-dispute' | 'high-risk-payout' | 'compliance-dsar'

const OVERVIEW_QUEUE_ORDER: readonly OverviewQueueId[] = ['kyb', 'trust-safety', 'billing-dispute', 'high-risk-payout', 'compliance-dsar']

export function OverviewWorkbench({ wb }: { wb: OpsWorkbenchCopy }) {
  const [activeQueue, setActiveQueue] = useState<OverviewQueueId>('kyb')
  const ov = wb.overview
  const currentQueue = ov.queues[activeQueue]

  return (
    <div className="space-y-6">
      <section aria-labelledby="ops-overview-kpis">
        <h2 id="ops-overview-kpis" className="text-sm font-semibold text-ink">
          {ov.kpiSectionTitle}
        </h2>
        <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard label={ov.kpis.activeTenants.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={ov.kpis.activeTenants.hint} />
          <KpiCard label={ov.kpis.inquiriesToday.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={ov.kpis.inquiriesToday.hint} />
          <KpiCard label={ov.kpis.modelCostToday.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={ov.kpis.modelCostToday.hint} />
          <KpiCard label={ov.kpis.siteAvailability.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={ov.kpis.siteAvailability.hint} />
        </div>
      </section>

      <section aria-labelledby="ops-overview-queues" className="space-y-4">
        <div>
          <h2 id="ops-overview-queues" className="text-base font-semibold text-ink">
            {ov.queuesTitle}
          </h2>
          <p className="mt-1 text-sm text-ink-muted">{ov.queuesSubtitle}</p>
        </div>

        <fieldset className="grid grid-cols-1 gap-3 border-0 p-0 sm:grid-cols-2 lg:grid-cols-5">
          <legend className="sr-only">{ov.queuesTitle}</legend>
          {OVERVIEW_QUEUE_ORDER.map((queueId) => {
            const q = ov.queues[queueId]
            const isSelected = activeQueue === queueId
            return (
              <button
                key={queueId}
                type="button"
                data-ops-queue-tab={queueId}
                aria-pressed={isSelected}
                onClick={() => setActiveQueue(queueId)}
                className={`ui-interactive flex min-w-0 flex-col items-start gap-2 rounded-[var(--radius-card)] border p-3.5 text-left shadow-[var(--shadow-card)] ${
                  isSelected ? 'border-brand bg-brand-soft/60 text-ink' : 'border-line bg-surface text-ink hover:bg-surface-hover'
                }`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium text-ink">{q.label}</span>
                  <StatusBadge tone={isSelected ? 'info' : 'pending'}>{wb.common.pendingBadge}</StatusBadge>
                </div>
                <span className="type-metric text-ink">{wb.common.emptyDash}</span>
                <span className="text-xs text-ink-muted">{q.sla}</span>
              </button>
            )
          })}
        </fieldset>

        <div
          data-ops-active-queue={activeQueue}
          className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-ink">{currentQueue.label}</h3>
                <StatusBadge tone="info">{currentQueue.sla}</StatusBadge>
              </div>
              <p className="mt-1 text-sm text-ink-muted">{currentQueue.policy}</p>
            </div>
            <a
              href={currentQueue.href}
              className="ui-interactive inline-flex min-h-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
            >
              {wb.common.openModule}
            </a>
          </div>

          <ResponsiveTable
            caption={`${ov.queueTableCaption} · ${currentQueue.label}`}
            columns={[ov.queueCols.ticket, ov.queueCols.subject, ov.queueCols.oldest, ov.queueCols.sla, ov.queueCols.owner]}
            emptyMessage={ov.queueEmptyRow}
          />
        </div>
      </section>

      <section aria-labelledby="ops-overview-alerts" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="ops-overview-alerts" className="text-base font-semibold text-ink">
              {ov.alertsTitle}
            </h2>
            <p className="mt-1 text-sm text-ink-muted">{ov.alertsSubtitle}</p>
          </div>
          <a
            href="/observability"
            className="ui-interactive inline-flex min-h-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
          >
            {ov.alertsLink}
          </a>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] bg-surface-muted px-3.5 py-2.5 text-xs text-ink-muted">
          <span>{ov.sreStatusLabel}</span>
          <StatusBadge tone="pending">{wb.common.pendingBadge}</StatusBadge>
        </div>

        <ul className="mt-4 grid grid-cols-1 gap-2.5 md:grid-cols-2">
          {Object.entries(ov.p0Rules).map(([key, ruleText]) => (
            <li
              key={key}
              className="flex items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5 text-sm text-ink"
            >
              <span className="min-w-0 flex-1">{ruleText}</span>
              <StatusBadge tone="pending">{wb.common.pendingBadge}</StatusBadge>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

export interface TenantDirectoryItem {
  tenantId: string
  name: string
  billing: string
  trustTier: string
  domain: string
  wallet: string
  inquiries30d: string
  status: string
}

export function TenantsWorkbench({ wb, tenants }: { wb: OpsWorkbenchCopy; tenants?: readonly TenantDirectoryItem[] }) {
  const tn = wb.tenants
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('all')
  const [trust, setTrust] = useState('all')
  const [drawerOpen, setDrawerOpen] = useState(false)

  const [targetRef, setTargetRef] = useState('')
  const [scope, setScope] = useState('kyb-summary')
  const [duration, setDuration] = useState('30m')
  const [reason, setReason] = useState('')
  const [reasonError, setReasonError] = useState(false)
  const [submitMessage, setSubmitMessage] = useState('')

  const searchId = useId()
  const statusId = useId()
  const trustId = useId()
  const targetInputId = useId()
  const scopeInputId = useId()
  const durationInputId = useId()
  const reasonInputId = useId()
  const reasonErrorId = useId()
  const reasonRef = useRef<HTMLTextAreaElement>(null)

  const hasFilter = query.trim() !== '' || status !== 'all' || trust !== 'all'
  const drilldownTarget = query.trim() !== '' ? query.trim() : 'tenant-lookup'
  const tableRows = tenants?.map((item) => ({
    id: item.tenantId,
    cells: [
      <a
        key={`link-${item.tenantId}`}
        href={`/tenants/${encodeURIComponent(item.tenantId)}`}
        className="font-medium text-brand underline-offset-2 hover:underline"
      >
        {item.name}
      </a>,
      item.billing,
      item.trustTier,
      item.domain,
      item.wallet,
      item.inquiries30d,
      item.status,
    ],
  }))

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (reason.trim() === '') {
      setReasonError(true)
      setSubmitMessage('')
      reasonRef.current?.focus()
      return
    }
    setReasonError(false)
    setSubmitMessage(wb.common.pendingSubmitNotice)
  }

  return (
    <div className="space-y-5">
      <PolicyNotice tone="info">{tn.privacyBanner}</PolicyNotice>

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0">
            <label htmlFor={searchId} className="block text-xs font-medium text-ink-muted">
              {tn.searchLabel}
            </label>
            <input
              id={searchId}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tn.searchPlaceholder}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>

          <div className="min-w-0">
            <label htmlFor={statusId} className="block text-xs font-medium text-ink-muted">
              {tn.statusLabel}
            </label>
            <select
              id={statusId}
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(tn.statusOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0">
            <label htmlFor={trustId} className="block text-xs font-medium text-ink-muted">
              {tn.trustLabel}
            </label>
            <select
              id={trustId}
              value={trust}
              onChange={(e) => setTrust(e.target.value)}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(tn.trustOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <button
              type="button"
              data-ops-drawer-trigger="jit-readonly"
              onClick={() => {
                setReasonError(false)
                setSubmitMessage('')
                setDrawerOpen(true)
              }}
              className="ui-interactive ui-press-primary inline-flex min-h-10 flex-1 items-center justify-center rounded-[var(--radius-control)] bg-brand px-3.5 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {tn.requestJitButton}
            </button>
            {hasFilter ? (
              <button
                type="button"
                onClick={() => {
                  setQuery('')
                  setStatus('all')
                  setTrust('all')
                }}
                className="ui-interactive ui-press-outline inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
              >
                {wb.common.resetFilters}
              </button>
            ) : null}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
          <span>{hasFilter ? wb.common.filterActiveHint : tn.emptyRow}</span>
          <div className="flex flex-wrap items-center gap-2">
            <a
              data-ops-tenant-drilldown=""
              href={`/tenants/${encodeURIComponent(drilldownTarget)}`}
              title={tn.openDetailHint}
              className="ui-interactive inline-flex min-h-8 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-2.5 text-xs font-medium text-ink hover:bg-surface-hover"
            >
              {tn.openDetailButton}
            </a>
            <StatusBadge tone="pending">{wb.common.pendingBadge}</StatusBadge>
          </div>
        </div>
      </section>

      <ResponsiveTable
        caption={tn.tableCaption}
        columns={[tn.cols.tenant, tn.cols.billing, tn.cols.trustTier, tn.cols.domain, tn.cols.wallet, tn.cols.inquiries30d, tn.cols.status]}
        emptyMessage={tn.emptyRow}
        rows={tableRows}
      />

      <OpsDrawerDialog
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        drawerId="jit-readonly"
        title={tn.drawer.title}
        subtitle={tn.drawer.subtitle}
        closeLabel={wb.common.close}
      >
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <PolicyNotice tone="warn">{tn.drawer.auditNotice}</PolicyNotice>

          <div>
            <label htmlFor={targetInputId} className="block text-xs font-medium text-ink-muted">
              {tn.drawer.targetLabel}
            </label>
            <input
              id={targetInputId}
              name="targetRef"
              type="text"
              value={targetRef}
              onChange={(e) => setTargetRef(e.target.value)}
              placeholder={tn.drawer.targetPlaceholder}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>

          <div>
            <label htmlFor={scopeInputId} className="block text-xs font-medium text-ink-muted">
              {tn.drawer.scopeLabel}
            </label>
            <select
              id={scopeInputId}
              name="scope"
              value={scope}
              onChange={(e) => setScope(e.target.value)}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(tn.drawer.scopeOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={durationInputId} className="block text-xs font-medium text-ink-muted">
              {tn.drawer.durationLabel}
            </label>
            <select
              id={durationInputId}
              name="duration"
              value={duration}
              onChange={(e) => setDuration(e.target.value)}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(tn.drawer.durationOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={reasonInputId} className="block text-xs font-medium text-ink-muted">
              {tn.drawer.reasonLabel}
            </label>
            <textarea
              ref={reasonRef}
              id={reasonInputId}
              name="reason"
              rows={3}
              required
              aria-invalid={reasonError ? 'true' : 'false'}
              aria-describedby={reasonError ? reasonErrorId : undefined}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value)
                if (reasonError && e.target.value.trim() !== '') setReasonError(false)
              }}
              placeholder={tn.drawer.reasonPlaceholder}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
            {reasonError ? (
              <p id={reasonErrorId} role="alert" className="mt-1 text-xs text-danger">
                {tn.drawer.reasonError}
              </p>
            ) : null}
          </div>

          {submitMessage ? (
            <p role="status" aria-live="polite" className="rounded-[var(--radius-control)] bg-info-soft px-3 py-2 text-xs text-info">
              {submitMessage}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="ui-interactive ui-press-outline inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {wb.common.cancel}
            </button>
            <button
              type="submit"
              className="ui-interactive ui-press-primary inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {tn.drawer.submitButton}
            </button>
          </div>
        </form>
      </OpsDrawerDialog>
    </div>
  )
}
