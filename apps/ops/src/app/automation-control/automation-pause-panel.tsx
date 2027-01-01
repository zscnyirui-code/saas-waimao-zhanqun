'use client'

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { AutomationConfirmDialog } from './automation-confirm-dialog'
import {
  AUTOMATION_INDUSTRY_CODES,
  AUTOMATION_PAUSE_ENDPOINT,
  AUTOMATION_SCOPES,
  type AutomationControlMessages,
  type AutomationControlSnapshot,
  type AutomationFilterParams,
  type AutomationPauseReceipt,
  type AutomationScope,
  type AutomationValidationErrorCode,
  type ExecutePauseResult,
  filterTenantsForDisplay,
  generateAutomationIdempotencyKey,
  type PauseSubmitField,
  partitionTenantsForScope,
  validateAndExecuteAutomationPause,
} from './automation-control-model'

export interface AutomationPausePanelProps {
  readonly copy: AutomationControlMessages
  readonly snapshot: AutomationControlSnapshot
  readonly filters: AutomationFilterParams
  readonly canWrite: boolean
  readonly currentStaffId: string
  readonly currentStaffRole: string
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowProvider?: () => number
  readonly onSnapshotChange: (next: AutomationControlSnapshot) => void
  readonly onAnnounce: (message: string) => void
  /** Set on the live page: every write is followed by a fresh read of the database. */
  readonly reloadAfterWrite?: () => Promise<void>
}

export function AutomationPausePanel({
  copy,
  snapshot,
  filters,
  canWrite,
  currentStaffId,
  currentStaffRole,
  viewportMode = 'auto',
  nowProvider,
  onSnapshotChange,
  onAnnounce,
  reloadAfterWrite,
}: AutomationPausePanelProps) {
  const sectionHeadingId = useId()
  const formHeadingId = useId()
  const targetSelectId = useId()
  const reasonTextareaId = useId()
  const idempotencyInputId = useId()
  const pauseErrorId = useId()

  const [pauseScope, setPauseScope] = useState<AutomationScope>('PLATFORM')
  const [pauseTargetKey, setPauseTargetKey] = useState<string>('')
  const [pauseReason, setPauseReason] = useState<string>('')
  const [pauseIdempotencyKey, setPauseIdempotencyKey] = useState<string>(() =>
    generateAutomationIdempotencyKey('pause', nowProvider ? nowProvider() : 1_700_000_000_000, 'init'),
  )
  const [pauseError, setPauseError] = useState<{
    readonly errorCode: AutomationValidationErrorCode
    readonly field: PauseSubmitField
  } | null>(null)
  const [confirmOpen, setConfirmOpen] = useState<boolean>(false)
  const [pendingPauseCheck, setPendingPauseCheck] = useState<Extract<ExecutePauseResult, { readonly ok: true }> | null>(null)
  const [submittingPause, setSubmittingPause] = useState<boolean>(false)
  const [latestReceipt, setLatestReceipt] = useState<AutomationPauseReceipt | null>(null)

  const scopeValueRef = useRef<AutomationScope>('PLATFORM')
  const targetValueRef = useRef<string>('')
  const reasonValueRef = useRef<string>('')
  const idemValueRef = useRef<string>(pauseIdempotencyKey)

  const targetSelectRef = useRef<HTMLSelectElement>(null)
  const reasonTextareaRef = useRef<HTMLTextAreaElement>(null)
  const idemInputRef = useRef<HTMLInputElement>(null)

  // On the live page a key stands for one command: a new one per visit and whenever scope, target or reason changes
  const isLive = Boolean(reloadAfterWrite)
  // biome-ignore lint/correctness/useExhaustiveDependencies: the extra dependencies are what rotates the key
  useEffect(() => {
    if (!isLive) return
    const key = `idem-pause-${crypto.randomUUID().replaceAll('-', '')}`
    idemValueRef.current = key
    setPauseIdempotencyKey(key)
  }, [isLive, pauseScope, pauseTargetKey, pauseReason])

  const filteredTenants = filterTenantsForDisplay(snapshot.tenants, filters)
  const previewPartition = partitionTenantsForScope(snapshot, pauseScope, pauseTargetKey)
  const previewRemainingSlots = previewPartition.matchedTenants.reduce((sum, t) => sum + t.remainingActiveSlots, 0)
  const previewExcludedCancelled = previewPartition.matchedTenants.reduce((sum, t) => sum + t.cancelledByMerchantSlots, 0)

  const showDesktopTable = viewportMode !== 'mobile'
  const showMobileCards = viewportMode !== 'desktop'
  const desktopContainerClass = viewportMode === 'desktop' ? 'block' : 'hidden md:block'
  const mobileContainerClass = viewportMode === 'mobile' ? 'block' : 'md:hidden'

  function resolveScopeTargetDisplay(scope: AutomationScope, targetIdentifier: string): string {
    if (scope === 'PLATFORM') return copy.scopes.PLATFORM
    if (scope === 'INDUSTRY') {
      const indKey = targetIdentifier as keyof typeof copy.industries
      return copy.industries[indKey] ? `${copy.scopes.INDUSTRY} · ${copy.industries[indKey]}` : targetIdentifier
    }
    const matched = snapshot.tenants.find((t) => t.shortRef === targetIdentifier || t.safeKey === targetIdentifier)
    return matched ? `${matched.shortRef} · ${matched.tenantName}` : targetIdentifier
  }

  function handleRegenerateIdempotencyKey() {
    const nowMs = nowProvider ? nowProvider() : Date.now()
    const nextKey = generateAutomationIdempotencyKey('pause', nowMs, `${scopeValueRef.current}:${Math.random()}`)
    idemValueRef.current = nextKey
    setPauseIdempotencyKey(nextKey)
    if (pauseError?.field === 'idempotencyKey') setPauseError(null)
  }

  function handlePausePreValidate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submittingPause) return

    const nowMs = nowProvider ? nowProvider() : Date.now()
    const liveScope = scopeValueRef.current
    const liveTarget = liveScope === 'PLATFORM' ? '' : (targetSelectRef.current?.value ?? targetValueRef.current)
    const liveReason = reasonTextareaRef.current?.value ?? reasonValueRef.current
    const liveIdem = idemInputRef.current?.value ?? idemValueRef.current

    const check = validateAndExecuteAutomationPause({
      snapshot,
      actorStaffId: currentStaffId,
      actorRole: currentStaffRole,
      scope: liveScope,
      targetKey: liveTarget,
      reason: liveReason,
      idempotencyKey: liveIdem,
      nowMs,
    })

    if (!check.ok) {
      setPauseError({ errorCode: check.errorCode, field: check.field })
      if (check.field === 'target') targetSelectRef.current?.focus()
      else if (check.field === 'reason') reasonTextareaRef.current?.focus()
      else if (check.field === 'idempotencyKey') idemInputRef.current?.focus()
      return
    }

    setPauseError(null)
    setPendingPauseCheck(check)
    setConfirmOpen(true)
  }

  async function handleConfirmPauseSubmit() {
    if (!pendingPauseCheck || submittingPause) return
    setSubmittingPause(true)
    try {
      let serverRefs: Partial<AutomationPauseReceipt> = {}
      if (typeof fetch === 'function') {
        const resp = await fetch(AUTOMATION_PAUSE_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(pendingPauseCheck.requestPayload),
        })
        if (!resp.ok) {
          setConfirmOpen(false)
          setPauseError({ errorCode: 'WRITE_REQUEST_FAILED', field: 'role' })
          return
        }
        if (reloadAfterWrite) serverRefs = (await resp.json()) as Partial<AutomationPauseReceipt>
      }

      const nowMs = nowProvider ? nowProvider() : Date.now()
      const nextKey = reloadAfterWrite
        ? `idem-pause-${crypto.randomUUID().replaceAll('-', '')}`
        : generateAutomationIdempotencyKey('pause', nowMs + 1, pendingPauseCheck.receipt.actionRef)
      idemValueRef.current = nextKey
      setPauseIdempotencyKey(nextKey)
      setLatestReceipt({ ...pendingPauseCheck.receipt, ...serverRefs })
      await (reloadAfterWrite ? reloadAfterWrite() : onSnapshotChange(pendingPauseCheck.nextSnapshot))
      setConfirmOpen(false)
      setPendingPauseCheck(null)
      onAnnounce(copy.liveAnnouncer.pauseExecuted)
    } catch {
      setConfirmOpen(false)
      setPauseError({ errorCode: 'WRITE_REQUEST_FAILED', field: 'role' })
    } finally {
      setSubmittingPause(false)
    }
  }

  return (
    <section
      data-automation-pause-panel=""
      aria-labelledby={sectionHeadingId}
      className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="min-w-0 space-y-1">
        <h2 id={sectionHeadingId} className="type-h2 text-ink">
          {copy.pause.sectionTitle}
        </h2>
        <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.pause.sectionSubtitle}</p>
      </div>

      {filteredTenants.length === 0 ? (
        <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3 text-xs text-ink-muted">{copy.pause.rosterEmptyHint}</p>
      ) : null}

      {showDesktopTable && filteredTenants.length > 0 ? (
        <div className={`${desktopContainerClass} min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line`}>
          <table className="w-full min-w-0 border-collapse text-left text-xs">
            <caption className="sr-only">{copy.pause.rosterTableCaption}</caption>
            <thead className="border-b border-line bg-surface-muted text-ink-muted">
              <tr>
                <th scope="col" className="px-3 py-2.5 font-medium">
                  {copy.pause.cols.tenant}
                </th>
                <th scope="col" className="px-3 py-2.5 font-medium">
                  {copy.pause.cols.industry}
                </th>
                <th scope="col" className="px-3 py-2.5 font-medium">
                  {copy.pause.cols.status}
                </th>
                <th scope="col" className="px-3 py-2.5 font-medium">
                  {copy.pause.cols.eligibility}
                </th>
                <th scope="col" className="px-3 py-2.5 text-right font-medium">
                  {copy.pause.cols.originalSlots}
                </th>
                <th scope="col" className="px-3 py-2.5 text-right font-medium">
                  {copy.pause.cols.cancelledSlots}
                </th>
                <th scope="col" className="px-3 py-2.5 text-right font-medium">
                  {copy.pause.cols.remainingSlots}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {filteredTenants.map((tenant) => (
                <tr key={tenant.safeKey} data-pause-roster-row={tenant.safeKey} className="bg-surface">
                  <td className="px-3 py-3 align-top">
                    <div className="font-mono text-xs font-medium text-ink">{tenant.shortRef}</div>
                    <div className="text-xs text-ink [overflow-wrap:anywhere]">{tenant.tenantName}</div>
                    <div className="font-mono text-xs text-ink-muted [overflow-wrap:anywhere]">{tenant.primaryDomain}</div>
                  </td>
                  <td className="px-3 py-3 align-top text-ink">{copy.industries[tenant.industryCode ?? 'unknown']}</td>
                  <td className="px-3 py-3 align-top">
                    <span
                      className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                        tenant.automationPaused ? 'bg-warn-soft text-warn' : 'bg-ok-soft text-ok'
                      }`}
                    >
                      {tenant.automationPaused ? copy.automationStatuses.PAUSED : copy.automationStatuses.ACTIVE}
                    </span>
                  </td>
                  <td className="px-3 py-3 align-top">
                    <span
                      className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                        tenant.eligibility === 'ELIGIBLE' ? 'bg-ok-soft text-ok' : 'bg-danger-soft text-danger'
                      }`}
                    >
                      {copy.eligibilityBadges[tenant.eligibility]}
                    </span>
                    {tenant.blockReasonCode ? (
                      <div className="mt-1 text-xs text-danger [overflow-wrap:anywhere]">{copy.blockReasons[tenant.blockReasonCode]}</div>
                    ) : null}
                  </td>
                  <td className="px-3 py-3 text-right align-top font-mono text-ink-muted tabular-nums">{tenant.originalReceiptSlots}</td>
                  <td className="px-3 py-3 text-right align-top font-mono text-ink-muted tabular-nums">{tenant.cancelledByMerchantSlots}</td>
                  <td className="px-3 py-3 text-right align-top font-mono font-semibold text-ink tabular-nums">{tenant.remainingActiveSlots}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {showMobileCards && filteredTenants.length > 0 ? (
        <div className={`${mobileContainerClass} min-w-0 space-y-3`}>
          {filteredTenants.map((tenant) => (
            <article
              key={tenant.safeKey}
              data-mobile-card={tenant.safeKey}
              className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-ink">{tenant.shortRef}</span>
                <span
                  className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                    tenant.automationPaused ? 'bg-warn-soft text-warn' : 'bg-ok-soft text-ok'
                  }`}
                >
                  {tenant.automationPaused ? copy.automationStatuses.PAUSED : copy.automationStatuses.ACTIVE}
                </span>
              </div>
              <div className="text-sm font-medium text-ink [overflow-wrap:anywhere]">{tenant.tenantName}</div>
              <div className="text-xs text-ink-muted">{copy.industries[tenant.industryCode ?? 'unknown']}</div>
              <div className="grid grid-cols-2 gap-2 pt-1 text-xs">
                <div className="rounded-[var(--radius-control)] border border-line bg-surface px-2.5 py-1.5">
                  <span className="block text-ink-muted">{copy.pause.cols.remainingSlots}</span>
                  <span className="font-mono text-sm font-semibold text-ink tabular-nums">{tenant.remainingActiveSlots}</span>
                </div>
                <div className="rounded-[var(--radius-control)] border border-line bg-surface px-2.5 py-1.5">
                  <span className="block text-ink-muted">{copy.pause.cols.cancelledSlots}</span>
                  <span className="font-mono text-sm text-ink-muted tabular-nums">{tenant.cancelledByMerchantSlots}</span>
                </div>
              </div>
            </article>
          ))}
        </div>
      ) : null}

      {latestReceipt ? (
        <section
          data-automation-pause-receipt={latestReceipt.actionRef}
          aria-label={copy.pause.receiptTitle}
          className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-warn bg-warn-soft p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="type-h3 font-semibold text-warn">{copy.pause.receiptTitle}</h3>
            <span className="font-mono text-xs font-semibold text-ink">{latestReceipt.actionRef}</span>
          </div>
          <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
            <div>
              <dt className="text-ink-muted">{copy.pause.receiptActionRefLabel}</dt>
              <dd className="font-mono font-medium text-ink">{latestReceipt.actionRef}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.pause.receiptAuditRefLabel}</dt>
              <dd className="font-mono font-medium text-ink">{latestReceipt.auditRef}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.pause.receiptScopeLabel}</dt>
              <dd className="font-medium text-ink [overflow-wrap:anywhere]">
                {resolveScopeTargetDisplay(latestReceipt.scope, latestReceipt.targetIdentifier)}
              </dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.pause.receiptAffectedTenantsLabel}</dt>
              <dd className="font-mono font-medium text-ink tabular-nums">{latestReceipt.affectedTenantCount}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.pause.receiptPausedSlotsLabel}</dt>
              <dd className="font-mono font-semibold text-ink tabular-nums">{latestReceipt.pausedRemainingSlots}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.pause.receiptTimestampLabel}</dt>
              <dd className="font-mono text-ink">{latestReceipt.pausedAtUtc8}</dd>
            </div>
          </dl>
          <p className="rounded-[var(--radius-control)] border border-warn bg-surface px-3 py-2 text-xs font-semibold text-warn [overflow-wrap:anywhere]">
            {copy.pause.receiptMandatoryReviewNotice}
          </p>
        </section>
      ) : null}

      {canWrite ? (
        <form
          method="POST"
          action={AUTOMATION_PAUSE_ENDPOINT}
          data-automation-pause-form=""
          aria-labelledby={formHeadingId}
          onSubmit={handlePausePreValidate}
          className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4"
        >
          <h3 id={formHeadingId} className="type-h3 text-ink">
            {copy.pause.formTitle}
          </h3>

          {pauseError ? (
            <div
              id={pauseErrorId}
              role="alert"
              data-pause-error={pauseError.errorCode}
              className="rounded-[var(--radius-control)] border border-danger bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger [overflow-wrap:anywhere]"
            >
              {copy.errors[pauseError.errorCode]}
            </div>
          ) : null}

          <fieldset className="min-w-0 space-y-2">
            <legend className="text-xs font-medium text-ink">{copy.pause.scopeLegend}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {AUTOMATION_SCOPES.map((sc) => (
                <label
                  key={sc}
                  className={`ui-interactive flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border px-3 py-2 text-xs font-medium ${
                    pauseScope === sc ? 'border-brand bg-brand-soft text-ink' : 'border-line bg-surface text-ink hover:bg-surface-hover'
                  }`}
                >
                  <input
                    type="radio"
                    name="pauseScope"
                    value={sc}
                    checked={pauseScope === sc}
                    onChange={() => {
                      scopeValueRef.current = sc
                      targetValueRef.current = ''
                      setPauseScope(sc)
                      setPauseTargetKey('')
                      setPauseError(null)
                    }}
                    className="accent-brand"
                  />
                  <span>{copy.scopes[sc]}</span>
                </label>
              ))}
            </div>
          </fieldset>

          {pauseScope === 'INDUSTRY' ? (
            <div className="min-w-0 space-y-1">
              <label htmlFor={targetSelectId} className="block text-xs font-medium text-ink">
                {copy.pause.industryTargetLabel}
              </label>
              <select
                id={targetSelectId}
                ref={targetSelectRef}
                name="pauseTargetKey"
                value={pauseTargetKey}
                aria-invalid={pauseError?.field === 'target' ? 'true' : 'false'}
                aria-describedby={pauseError?.field === 'target' ? pauseErrorId : undefined}
                onChange={(e) => {
                  targetValueRef.current = e.target.value
                  setPauseTargetKey(e.target.value)
                  if (pauseError?.field === 'target') setPauseError(null)
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              >
                <option value="">{copy.pause.industryTargetPlaceholder}</option>
                {AUTOMATION_INDUSTRY_CODES.map((ind) => (
                  <option key={ind} value={ind}>
                    {copy.industries[ind]}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          {pauseScope === 'TENANT' ? (
            <div className="min-w-0 space-y-1">
              <label htmlFor={targetSelectId} className="block text-xs font-medium text-ink">
                {copy.pause.tenantTargetLabel}
              </label>
              <select
                id={targetSelectId}
                ref={targetSelectRef}
                name="pauseTargetKey"
                value={pauseTargetKey}
                aria-invalid={pauseError?.field === 'target' ? 'true' : 'false'}
                aria-describedby={pauseError?.field === 'target' ? pauseErrorId : undefined}
                onChange={(e) => {
                  targetValueRef.current = e.target.value
                  setPauseTargetKey(e.target.value)
                  if (pauseError?.field === 'target') setPauseError(null)
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              >
                <option value="">{copy.pause.tenantTargetPlaceholder}</option>
                {snapshot.tenants.map((t) => (
                  <option key={t.safeKey} value={t.safeKey}>
                    {t.shortRef} · {t.tenantName}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-surface p-3 text-xs sm:grid-cols-3">
            <div>
              <span className="block text-ink-muted">{copy.pause.impactTenantsLabel}</span>
              <span className="font-mono text-sm font-semibold text-ink tabular-nums">{previewPartition.matchedTenants.length}</span>
            </div>
            <div>
              <span className="block text-ink-muted">{copy.pause.impactRemainingSlotsLabel}</span>
              <span className="font-mono text-sm font-semibold text-ink tabular-nums">{previewRemainingSlots}</span>
            </div>
            <div>
              <span className="block text-ink-muted">{copy.pause.impactExcludedCancelledLabel}</span>
              <span className="font-mono text-sm text-ink-muted tabular-nums">{previewExcludedCancelled}</span>
            </div>
          </div>

          <div className="min-w-0 space-y-1">
            <label htmlFor={reasonTextareaId} className="block text-xs font-medium text-ink">
              {copy.pause.reasonLabel}
            </label>
            <textarea
              id={reasonTextareaId}
              ref={reasonTextareaRef}
              name="pauseReason"
              rows={3}
              value={pauseReason}
              placeholder={copy.pause.reasonPlaceholder}
              aria-invalid={pauseError?.field === 'reason' ? 'true' : 'false'}
              aria-describedby={pauseError?.field === 'reason' ? pauseErrorId : undefined}
              onChange={(e) => {
                reasonValueRef.current = e.target.value
                setPauseReason(e.target.value)
                if (pauseError?.field === 'reason') setPauseError(null)
              }}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto]">
            <div className="min-w-0 space-y-1">
              <label htmlFor={idempotencyInputId} className="block text-xs font-medium text-ink">
                {copy.pause.idempotencyKeyLabel}
              </label>
              <input
                id={idempotencyInputId}
                ref={idemInputRef}
                type="text"
                name="pauseIdempotencyKey"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={pauseIdempotencyKey}
                aria-invalid={pauseError?.field === 'idempotencyKey' ? 'true' : 'false'}
                aria-describedby={pauseError?.field === 'idempotencyKey' ? pauseErrorId : undefined}
                onChange={(e) => {
                  idemValueRef.current = e.target.value
                  setPauseIdempotencyKey(e.target.value)
                  if (pauseError?.field === 'idempotencyKey') setPauseError(null)
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 font-mono text-xs text-ink"
              />
            </div>
            <div className="flex items-end">
              <button
                type="button"
                onClick={handleRegenerateIdempotencyKey}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
              >
                {copy.pause.regenerateKeyButton}
              </button>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submittingPause}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-danger px-5 py-2 text-sm font-medium text-on-brand hover:opacity-95 disabled:opacity-50"
            >
              {copy.pause.submitPauseButton}
            </button>
          </div>
        </form>
      ) : null}

      <AutomationConfirmDialog
        id="automation-pause-confirm-dialog"
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={copy.pause.confirmDialogTitle}
        description={copy.pause.confirmDialogDescription}
        closeLabel={copy.pause.dialogCloseLabel}
        preventDismiss={submittingPause}
        viewportMode={viewportMode}
      >
        {pendingPauseCheck ? (
          <div className="min-w-0 space-y-4">
            <dl className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-ink-muted">{copy.pause.receiptScopeLabel}</dt>
                <dd className="font-medium text-ink">
                  {resolveScopeTargetDisplay(pendingPauseCheck.requestPayload.scope, pendingPauseCheck.requestPayload.targetIdentifier)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-ink-muted">{copy.pause.receiptPausedSlotsLabel}</dt>
                <dd className="font-mono font-semibold text-ink tabular-nums">{pendingPauseCheck.requestPayload.pausedRemainingSlots}</dd>
              </div>
              <div className="space-y-1 pt-1">
                <dt className="text-ink-muted">{copy.pause.reasonLabel}</dt>
                <dd className="text-ink [overflow-wrap:anywhere]">{pendingPauseCheck.requestPayload.reason}</dd>
              </div>
            </dl>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                data-dialog-confirm="pause"
                disabled={submittingPause}
                onClick={() => {
                  void handleConfirmPauseSubmit()
                }}
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-danger px-4 py-2 text-sm font-medium text-on-brand hover:opacity-95 disabled:opacity-50"
              >
                {copy.pause.confirmPauseAction}
              </button>
            </div>
          </div>
        ) : null}
      </AutomationConfirmDialog>
    </section>
  )
}
