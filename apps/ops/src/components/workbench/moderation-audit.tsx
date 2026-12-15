'use client'

import { useId, useState } from 'react'
import { KpiCard, OpsDrawerDialog, type OpsWorkbenchCopy, PolicyNotice, ResponsiveTable, StatusBadge } from './primitives'

export function TrustSafetyWorkbench({ wb }: { wb: OpsWorkbenchCopy }) {
  const ts = wb.trustSafety
  const [category, setCategory] = useState('all')
  const [priority, setPriority] = useState('all')
  const [query, setQuery] = useState('')
  const [actionHint, setActionHint] = useState('')

  const catId = useId()
  const prioId = useId()
  const searchId = useId()

  const hasFilter = category !== 'all' || priority !== 'all' || query.trim() !== ''

  return (
    <div className="space-y-5">
      <PolicyNotice tone="info">{ts.banner}</PolicyNotice>

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="min-w-0">
            <label htmlFor={catId} className="block text-xs font-medium text-ink-muted">
              {ts.categoryLabel}
            </label>
            <select
              id={catId}
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(ts.categoryOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0">
            <label htmlFor={prioId} className="block text-xs font-medium text-ink-muted">
              {ts.priorityLabel}
            </label>
            <select
              id={prioId}
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(ts.priorityOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0">
            <label htmlFor={searchId} className="block text-xs font-medium text-ink-muted">
              {ts.searchLabel}
            </label>
            <input
              id={searchId}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={ts.searchPlaceholder}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
          <span>{hasFilter ? wb.common.filterActiveHint : ts.emptyRow}</span>
          <div className="flex items-center gap-2">
            {hasFilter ? (
              <button
                type="button"
                onClick={() => {
                  setCategory('all')
                  setPriority('all')
                  setQuery('')
                }}
                className="ui-interactive inline-flex min-h-8 items-center rounded-[var(--radius-control)] border border-line px-2.5 text-xs text-ink hover:bg-surface-hover"
              >
                {wb.common.resetFilters}
              </button>
            ) : null}
            <StatusBadge tone="pending">{wb.common.pendingBadge}</StatusBadge>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.5fr_1fr]">
        <div className="min-w-0">
          <ResponsiveTable
            caption={ts.tableCaption}
            columns={[ts.cols.caseId, ts.cols.category, ts.cols.priority, ts.cols.target, ts.cols.status]}
            emptyMessage={ts.emptyRow}
          />
        </div>

        <aside className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <h2 className="text-sm font-semibold text-ink">{ts.guideTitle}</h2>
          <p className="text-sm leading-6 text-ink-muted">{ts.guideBody}</p>
          <div className="flex flex-wrap gap-2">
            <StatusBadge tone="info">{ts.badges.pendingReview}</StatusBadge>
            <StatusBadge tone="warn">{ts.badges.supplementHeld}</StatusBadge>
            <StatusBadge tone="danger">{ts.badges.legalEscalated}</StatusBadge>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {(
              [
                ['takedown', ts.actions.takedown],
                ['supplement', ts.actions.requestSupplement],
                ['dismiss', ts.actions.dismiss],
                ['escalate', ts.actions.escalate],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-disabled="true"
                onClick={() => setActionHint(ts.actions.disabledHint)}
                className="inline-flex min-h-10 cursor-not-allowed items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface-muted px-3 text-xs font-medium text-ink-muted"
              >
                {label}
              </button>
            ))}
          </div>
          <p role="status" aria-live="polite" className="text-xs text-ink-muted">
            {actionHint || ts.actions.disabledHint}
          </p>
        </aside>
      </div>
    </div>
  )
}

export function KybWorkbench({ wb }: { wb: OpsWorkbenchCopy }) {
  const kyb = wb.kyb
  const [queueFilter, setQueueFilter] = useState('all')
  const [screeningFilter, setScreeningFilter] = useState('all')
  const [checklistOpen, setChecklistOpen] = useState(false)

  const queueId = useId()
  const screeningId = useId()

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <KpiCard label={kyb.kpis.pendingKyb.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={kyb.kpis.pendingKyb.hint} />
        <KpiCard label={kyb.kpis.highRiskPayout.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={kyb.kpis.highRiskPayout.hint} />
        <KpiCard label={kyb.kpis.supplementHeld.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={kyb.kpis.supplementHeld.hint} />
      </div>

      <section className="rounded-[var(--radius-card)] border border-warn/25 bg-warn-soft p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-2">
            <h2 className="text-sm font-semibold text-ink">{kyb.holdCardTitle}</h2>
            <p className="text-sm leading-6 text-ink-muted">{kyb.holdCardBody}</p>
            <div className="flex flex-wrap gap-2">
              <StatusBadge tone="warn">{kyb.holdBadges.waitingDocs}</StatusBadge>
              <StatusBadge tone="danger">{kyb.holdBadges.unapproved}</StatusBadge>
              <StatusBadge tone="info">{kyb.holdBadges.linkHeld}</StatusBadge>
            </div>
          </div>
          <button
            type="button"
            data-ops-drawer-trigger="kyb-checklist"
            onClick={() => setChecklistOpen(true)}
            className="ui-interactive ui-press-outline inline-flex min-h-10 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
          >
            {kyb.checklistButton}
          </button>
        </div>
      </section>

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="min-w-0">
            <label htmlFor={queueId} className="block text-xs font-medium text-ink-muted">
              {kyb.queueLabel}
            </label>
            <select
              id={queueId}
              value={queueFilter}
              onChange={(e) => setQueueFilter(e.target.value)}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(kyb.queueOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0">
            <label htmlFor={screeningId} className="block text-xs font-medium text-ink-muted">
              {kyb.screeningLabel}
            </label>
            <select
              id={screeningId}
              value={screeningFilter}
              onChange={(e) => setScreeningFilter(e.target.value)}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(kyb.screeningOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      <ResponsiveTable
        caption={kyb.tableCaption}
        columns={[kyb.cols.ticket, kyb.cols.entity, kyb.cols.trigger, kyb.cols.screening, kyb.cols.sla, kyb.cols.status]}
        emptyMessage={kyb.emptyRow}
      />

      <OpsDrawerDialog
        open={checklistOpen}
        onClose={() => setChecklistOpen(false)}
        drawerId="kyb-checklist"
        title={kyb.drawer.title}
        subtitle={kyb.drawer.subtitle}
        closeLabel={wb.common.close}
        lightDismiss
      >
        <ol className="list-decimal space-y-3 pl-5 text-sm leading-6 text-ink">
          <li>{kyb.drawer.items.item1}</li>
          <li>{kyb.drawer.items.item2}</li>
          <li>{kyb.drawer.items.item3}</li>
          <li>{kyb.drawer.items.item4}</li>
        </ol>
      </OpsDrawerDialog>
    </div>
  )
}

export function AuditWorkbench({ wb }: { wb: OpsWorkbenchCopy }) {
  const au = wb.audit
  const [timeRange, setTimeRange] = useState('24h')
  const [actor, setActor] = useState('')
  const [eventType, setEventType] = useState('all')
  const [requestId, setRequestId] = useState('')
  const [exportNotice, setExportNotice] = useState('')
  const [scopeOpen, setScopeOpen] = useState(false)

  const timeId = useId()
  const actorId = useId()
  const eventTypeId = useId()
  const reqId = useId()

  const hasFilter = timeRange !== '24h' || actor.trim() !== '' || eventType !== 'all' || requestId.trim() !== ''

  return (
    <div className="space-y-5">
      <PolicyNotice tone="warn">{au.dualEventBanner}</PolicyNotice>

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0">
            <label htmlFor={timeId} className="block text-xs font-medium text-ink-muted">
              {au.timeLabel}
            </label>
            <select
              id={timeId}
              value={timeRange}
              onChange={(e) => setTimeRange(e.target.value)}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(au.timeOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0">
            <label htmlFor={actorId} className="block text-xs font-medium text-ink-muted">
              {au.actorLabel}
            </label>
            <input
              id={actorId}
              type="text"
              value={actor}
              onChange={(e) => setActor(e.target.value)}
              placeholder={au.actorPlaceholder}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>

          <div className="min-w-0">
            <label htmlFor={eventTypeId} className="block text-xs font-medium text-ink-muted">
              {au.eventTypeLabel}
            </label>
            <select
              id={eventTypeId}
              value={eventType}
              onChange={(e) => setEventType(e.target.value)}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {Object.entries(au.eventTypeOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0">
            <label htmlFor={reqId} className="block text-xs font-medium text-ink-muted">
              {au.requestIdLabel}
            </label>
            <input
              id={reqId}
              type="search"
              value={requestId}
              onChange={(e) => setRequestId(e.target.value)}
              placeholder={au.requestIdPlaceholder}
              className="ui-interactive mt-1 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-ops-action="export-audit"
              aria-disabled="true"
              onClick={() => setExportNotice(au.exportEmptyNotice)}
              className="inline-flex min-h-10 cursor-not-allowed items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 text-sm font-medium text-ink-muted"
            >
              {au.exportButton}
            </button>
            <button
              type="button"
              data-ops-drawer-trigger="audit-export-scope"
              onClick={() => setScopeOpen(true)}
              className="ui-interactive ui-press-outline inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
            >
              {au.exportScopeButton}
            </button>
            {hasFilter ? (
              <button
                type="button"
                onClick={() => {
                  setTimeRange('24h')
                  setActor('')
                  setEventType('all')
                  setRequestId('')
                }}
                className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] px-3 text-xs font-medium text-brand hover:text-brand-strong"
              >
                {wb.common.resetFilters}
              </button>
            ) : null}
          </div>
          <StatusBadge tone="pending">{wb.common.pendingBadge}</StatusBadge>
        </div>

        <p data-ops-audit-status="" role="status" aria-live="polite" className="mt-2.5 text-xs text-ink-muted">
          {exportNotice || au.exportEmptyNotice}
        </p>
      </section>

      <ResponsiveTable
        caption={au.tableCaption}
        columns={[au.cols.time, au.cols.actor, au.cols.tenant, au.cols.eventType, au.cols.summary, au.cols.requestId]}
        emptyMessage={au.emptyRow}
      />

      <OpsDrawerDialog
        open={scopeOpen}
        onClose={() => setScopeOpen(false)}
        drawerId="audit-export-scope"
        title={au.drawer.title}
        subtitle={au.drawer.subtitle}
        closeLabel={wb.common.close}
        lightDismiss
      >
        <dl className="space-y-4 text-sm">
          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <dt className="text-xs font-medium text-ink-muted">{au.drawer.fieldsLabel}</dt>
            <dd className="mt-1 text-ink">{au.drawer.fieldsValue}</dd>
          </div>
          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <dt className="text-xs font-medium text-ink-muted">{au.drawer.scopeLabel}</dt>
            <dd className="mt-1 text-ink">{au.drawer.scopeValue}</dd>
          </div>
        </dl>
      </OpsDrawerDialog>
    </div>
  )
}
