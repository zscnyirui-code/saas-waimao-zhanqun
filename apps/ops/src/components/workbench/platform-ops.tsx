'use client'

import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { AutomationKillSwitchRolloutPanel } from '@/components/platform-governance/automation-killswitch-rollout-panel'
import { ModelGatewayAdmissionPanel } from '@/components/platform-governance/model-gateway-admission-panel'
import type { FeatureFlagRolloutState } from '@/components/platform-governance/platform-governance-model'
import { KpiCard, type OpsWorkbenchCopy, PolicyNotice, ResponsiveTable, StatusBadge } from './primitives'

const OSS_COMPONENTS = ['Logto', 'LiteLLM', 'Lago', 'Novu', 'Chatwoot', 'Umami', 'Langfuse', 'Hyperswitch', 'Trigger.dev'] as const

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function focusFirstDrawerControl(dialog: HTMLDialogElement): void {
  if (dialog.contains(document.activeElement)) return
  const preferred = dialog.querySelector<HTMLElement>('[data-safe-cancel], [autofocus]') ?? dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)
  preferred?.focus()
}

function isPointerOutsideDrawer(event: { clientX: number; clientY: number }, dialog: HTMLDialogElement): boolean {
  const rect = dialog.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return false
  return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom
}

function PlatformOpsDrawerDialog({
  open,
  onClose,
  drawerId,
  title,
  subtitle,
  closeLabel,
  lightDismiss = false,
  children,
}: {
  open: boolean
  onClose: () => void
  drawerId: string
  title: string
  subtitle: string
  closeLabel: string
  lightDismiss?: boolean
  children: ReactNode
}) {
  const titleId = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)
  const pressedOutsideRef = useRef(false)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open) {
      if (!wasOpenRef.current) {
        openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      }
      wasOpenRef.current = true
      if (!dialog.hasAttribute('open')) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
      focusFirstDrawerControl(dialog)
    } else {
      pressedOutsideRef.current = false
      if (dialog.hasAttribute('open')) {
        if (typeof dialog.close === 'function') {
          dialog.close()
        } else {
          dialog.removeAttribute('open')
        }
      }
      if (wasOpenRef.current) {
        wasOpenRef.current = false
        const opener = openerRef.current
        openerRef.current = null
        if (opener && document.contains(opener) && document.activeElement !== opener) {
          opener.focus()
        }
      }
    }
  }, [open])

  return (
    <dialog
      ref={dialogRef}
      data-ops-drawer={drawerId}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onPointerDown={(event) => {
        if (!lightDismiss || !open || !dialogRef.current) return
        pressedOutsideRef.current = isPointerOutsideDrawer(event, dialogRef.current)
      }}
      onPointerUp={(event) => {
        if (!lightDismiss || !open || !dialogRef.current) return
        const shouldClose = pressedOutsideRef.current && isPointerOutsideDrawer(event, dialogRef.current)
        pressedOutsideRef.current = false
        if (shouldClose) onClose()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.preventDefault()
          onClose()
        }
      }}
      className="ops-drawer fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-dvh w-full max-w-md border-l border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)]"
    >
      <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0">
          <h2 id={titleId} className="text-base font-semibold text-ink">
            {title}
          </h2>
          <p className="mt-1 text-xs text-ink-muted">{subtitle}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="ui-interactive ui-press-outline inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
        >
          {closeLabel}
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
    </dialog>
  )
}

function inferWorkbenchLocale(wb: OpsWorkbenchCopy, explicitLocale?: string): 'zh-CN' | 'en' {
  if (explicitLocale === 'en') return 'en'
  if (explicitLocale === 'zh-CN') return 'zh-CN'
  return wb.common.pendingBadge === 'Pending connection' ? 'en' : 'zh-CN'
}

export function ModelGatewayWorkbench({
  wb,
  locale,
  isTelemetryConnected = false,
  observedAttackPassRatePct = null,
}: {
  wb: OpsWorkbenchCopy
  locale?: string
  isTelemetryConnected?: boolean
  observedAttackPassRatePct?: number | null
}) {
  const mg = wb.modelGateway
  const resolvedLocale = inferWorkbenchLocale(wb, locale)
  const [activeTab, setActiveTab] = useState<'routes' | 'onboarding' | 'featureCost'>('routes')
  const [dataLevel, setDataLevel] = useState('all')
  const [status, setStatus] = useState('all')
  const [drawerOpen, setDrawerOpen] = useState(false)

  const dataLevelId = useId()
  const statusId = useId()

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <KpiCard label={mg.kpis.callsToday.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={mg.kpis.callsToday.hint} />
        <KpiCard label={mg.kpis.costToday.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={mg.kpis.costToday.hint} />
        <KpiCard label={mg.kpis.attackRegression.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={mg.kpis.attackRegression.hint} />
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
              className={`ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-3.5 text-sm font-medium ${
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
          className="ui-interactive ui-press-outline inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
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
                  className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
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
                  className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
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
                <StatusBadge tone="pending">{wb.common.pendingBadge}</StatusBadge>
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

      <ModelGatewayAdmissionPanel locale={resolvedLocale} isTelemetryConnected={isTelemetryConnected} observedAttackPassRatePct={observedAttackPassRatePct} />

      <PlatformOpsDrawerDialog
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
      </PlatformOpsDrawerDialog>
    </div>
  )
}

export function MeteringWorkbench({ wb }: { wb: OpsWorkbenchCopy }) {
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
        <KpiCard label={mt.kpis.varianceRate.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={mt.kpis.varianceRate.hint} />
        <KpiCard label={mt.kpis.thirdPartyAdvance.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={mt.kpis.thirdPartyAdvance.hint} />
        <KpiCard label={mt.kpis.walletRecovered.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={mt.kpis.walletRecovered.hint} />
        <KpiCard label={mt.kpis.dailyAnomaly.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={mt.kpis.dailyAnomaly.hint} />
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
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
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
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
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
              className="ui-interactive ui-press-outline inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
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

      <PlatformOpsDrawerDialog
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
      </PlatformOpsDrawerDialog>
    </div>
  )
}

export function ComplianceWorkbench({ wb }: { wb: OpsWorkbenchCopy }) {
  const cp = wb.compliance
  const [jurisdiction, setJurisdiction] = useState('all')
  const [stage, setStage] = useState('all')
  const [drawerOpen, setDrawerOpen] = useState(false)

  const jurId = useId()
  const stageId = useId()

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <KpiCard label={cp.kpis.activeBreaches.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={cp.kpis.activeBreaches.hint} />
        <KpiCard label={cp.kpis.lastDrill.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={cp.kpis.lastDrill.hint} />
        <KpiCard label={cp.kpis.openDsar.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={cp.kpis.openDsar.hint} />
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
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
          >
            {cp.subprocessorButton}
          </button>
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {Object.entries(cp.jurisdictions).map(([key, item]) => (
            <article key={key} className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-ink">{item.name}</h3>
                <StatusBadge tone="pending">{wb.common.pendingBadge}</StatusBadge>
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
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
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
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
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
        emptyMessage={cp.emptyRow}
      />

      <PlatformOpsDrawerDialog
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
      </PlatformOpsDrawerDialog>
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
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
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
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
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
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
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
              className="ui-interactive ui-press-primary inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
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

      <PlatformOpsDrawerDialog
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
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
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
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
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
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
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
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {wb.common.cancel}
            </button>
            <button
              type="submit"
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {kb.drawer.submitButton}
            </button>
          </div>
        </form>
      </PlatformOpsDrawerDialog>
    </div>
  )
}

export function ObservabilityWorkbench({ wb }: { wb: OpsWorkbenchCopy }) {
  const ob = wb.observability
  const [tier, setTier] = useState('all')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const tierId = useId()

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label={ob.kpis.probeSuccess.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={ob.kpis.probeSuccess.hint} />
        <KpiCard label={ob.kpis.pitrStatus.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={ob.kpis.pitrStatus.hint} />
        <KpiCard label={ob.kpis.lastRecovery.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={ob.kpis.lastRecovery.hint} />
        <KpiCard label={ob.kpis.activeP0.label} value={wb.common.emptyDash} badge={wb.common.pendingBadge} hint={ob.kpis.activeP0.hint} />
      </div>

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0 max-w-xs flex-1">
            <label htmlFor={tierId} className="block text-xs font-medium text-ink-muted">
              {ob.tierLabel}
            </label>
            <select
              id={tierId}
              value={tier}
              onChange={(e) => setTier(e.target.value)}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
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
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft px-3.5 text-xs font-medium text-danger"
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

      <PlatformOpsDrawerDialog
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        drawerId="social-kill-switch"
        title={ob.drawer.title}
        subtitle={ob.drawer.subtitle}
        closeLabel={wb.common.close}
        lightDismiss
      >
        <p className="text-sm leading-6 text-ink">{ob.drawer.body}</p>
      </PlatformOpsDrawerDialog>
    </div>
  )
}

export function FeatureFlagsWorkbench({
  wb,
  locale,
  isLiveTelemetryConnected = false,
  initialRolloutFlag,
}: {
  wb: OpsWorkbenchCopy
  locale?: string
  isLiveTelemetryConnected?: boolean
  initialRolloutFlag?: FeatureFlagRolloutState
}) {
  const ff = wb.featureFlags
  const resolvedLocale = inferWorkbenchLocale(wb, locale)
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
              className={`ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-3.5 text-sm font-medium ${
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
          className="ui-interactive ui-press-outline inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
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
                className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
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
                className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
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
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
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

      <AutomationKillSwitchRolloutPanel locale={resolvedLocale} isLiveTelemetryConnected={isLiveTelemetryConnected} initialRolloutFlag={initialRolloutFlag} />

      <PlatformOpsDrawerDialog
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
      </PlatformOpsDrawerDialog>
    </div>
  )
}

export function StaffWorkbench({ wb }: { wb: OpsWorkbenchCopy }) {
  const st = wb.staff
  const [role, setRole] = useState('all')
  const [mfa, setMfa] = useState('all')
  const [query, setQuery] = useState('')
  const [drawerOpen, setDrawerOpen] = useState(false)

  const roleId = useId()
  const mfaId = useId()
  const searchId = useId()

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
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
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
              {Object.entries(st.roleOptions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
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
        <div className="mt-3 flex items-center justify-end">
          <StatusBadge tone="pending">{wb.common.pendingBadge}</StatusBadge>
        </div>
      </section>

      <ResponsiveTable
        caption={st.tableCaption}
        columns={[st.cols.staff, st.cols.roleScope, st.cols.mfa, st.cols.dualReview, st.cols.tempAccess]}
        emptyMessage={st.emptyRow}
      />

      <PlatformOpsDrawerDialog
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        drawerId="staff-role-policy"
        title={st.drawer.title}
        subtitle={st.drawer.subtitle}
        closeLabel={wb.common.close}
        lightDismiss
      >
        <p className="text-sm leading-6 text-ink">{st.drawer.body}</p>
      </PlatformOpsDrawerDialog>
    </div>
  )
}
