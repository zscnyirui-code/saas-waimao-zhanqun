'use client'

import { type FormEvent, useId, useRef, useState } from 'react'
import { ReviewGate } from '@/components/review-gate/review-gate'
import type { ReviewGateRecord } from '@/components/review-gate/review-gate-model'
import { StatusBadge } from '@/components/workbench/primitives'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  AUTOMATION_CHANNELS,
  AUTOMATION_OPERATIONS,
  AUTOMATION_SCOPES,
  type AutomationChannel,
  type AutomationOperation,
  type AutomationScope,
  type AutomationSwitchRecord,
  type AutomationSwitchValidationError,
  type AutomationTenantResumeCandidate,
  createInitialRolloutState,
  evaluateAutomationResumeEligibility,
  evaluateErrorBudgetGuard,
  type FeatureFlagRolloutState,
  finalizeAutomationSwitchViaReviewGate,
  getNextRolloutStage,
  isValidAutomationReason,
  promoteRolloutStage,
  ROLLOUT_STAGE_PERCENTAGES,
  ROLLOUT_STAGES,
  type RolloutErrorCode,
  type RolloutTransitionReceipt,
  revokeAutomationSwitchViaReviewGate,
  rollbackRolloutToZero,
  submitAutomationSwitchAction,
} from './platform-governance-model'

export interface AutomationKillSwitchRolloutPanelProps {
  readonly locale?: string
  readonly currentStaffId?: string
  readonly currentStaffDisplayName?: string
  readonly expectedTotpCode?: string
  readonly isLiveTelemetryConnected?: boolean
  readonly initialSwitchRecords?: readonly AutomationSwitchRecord[]
  readonly initialResumeCandidates?: readonly AutomationTenantResumeCandidate[]
  readonly initialRolloutFlag?: FeatureFlagRolloutState
  readonly nowProvider?: () => number
  readonly onSwitchFinalized?: (record: AutomationSwitchRecord) => void
  readonly onRolloutChanged?: (state: FeatureFlagRolloutState, receipt: RolloutTransitionReceipt) => void
}

const DEFAULT_STAFF_ID = 'ops-duty-staff-primary'

export function AutomationKillSwitchRolloutPanel({
  locale = 'zh-CN',
  currentStaffId = DEFAULT_STAFF_ID,
  currentStaffDisplayName,
  expectedTotpCode,
  isLiveTelemetryConnected = false,
  initialSwitchRecords,
  initialResumeCandidates,
  initialRolloutFlag,
  nowProvider,
  onSwitchFinalized,
  onRolloutChanged,
}: AutomationKillSwitchRolloutPanelProps) {
  const isEn = locale === 'en'
  const copy = isEn ? enMessages : zhMessages
  const ks = copy.killSwitch
  const ro = copy.rollout
  const getNowMs = () => (nowProvider ? nowProvider() : Date.now())

  // 1. 平台自动化紧急总开关状态
  const [operation, setOperation] = useState<AutomationOperation>('PAUSE')
  const [scope, setScope] = useState<AutomationScope>('PLATFORM_ALL')
  const [scopeTarget, setScopeTarget] = useState<string>('')
  const [selectedChannels, setSelectedChannels] = useState<readonly AutomationChannel[]>(() => [...AUTOMATION_CHANNELS])
  const [reviewMode, setReviewMode] = useState<'SECOND_PERSON' | 'DELAYED'>('SECOND_PERSON')
  const [reason, setReason] = useState<string>('')
  const [formError, setFormError] = useState<AutomationSwitchValidationError | null>(null)
  const [switchRecords, setSwitchRecords] = useState<readonly AutomationSwitchRecord[]>(() => initialSwitchRecords ?? [])

  // 2. 功能开关渐进灰度控制器状态
  const [rolloutState, setRolloutState] = useState<FeatureFlagRolloutState>(() =>
    initialRolloutFlag
      ? initialRolloutFlag
      : createInitialRolloutState({
          observedErrorRatePct: null,
          nowMs: getNowMs(),
        }),
  )
  const [rolloutReason, setRolloutReason] = useState<string>('')
  const [rolloutError, setRolloutError] = useState<RolloutErrorCode | null>(null)
  const [rolloutReceipts, setRolloutReceipts] = useState<readonly RolloutTransitionReceipt[]>([])

  const operationId = useId()
  const scopeId = useId()
  const scopeTargetId = useId()
  const reviewModeId = useId()
  const reasonId = useId()
  const formErrorId = useId()
  const rolloutReasonId = useId()
  const rolloutErrorId = useId()

  const scopeTargetRef = useRef<HTMLInputElement>(null)
  const reasonRef = useRef<HTMLTextAreaElement>(null)
  const rolloutReasonRef = useRef<HTMLTextAreaElement>(null)

  const eligibility = evaluateAutomationResumeEligibility(initialResumeCandidates ?? [])
  const externalGateRecords: ReviewGateRecord[] = switchRecords.flatMap((rec) => (rec.reviewGateRecord ? [rec.reviewGateRecord] : []))
  const hasAwaitingGlobalGate = switchRecords.some((rec) => rec.status === 'AWAITING_REVIEW_GATE')

  const toggleChannel = (channel: AutomationChannel) => {
    setSelectedChannels((prev) => (prev.includes(channel) ? prev.filter((item) => item !== channel) : [...prev, channel]))
    if (formError === 'channels_required') {
      setFormError(null)
    }
  }

  const handleSwitchSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const res = submitAutomationSwitchAction({
      operation,
      scope,
      scopeTarget,
      channels: selectedChannels,
      reason,
      initiatorStaffId: currentStaffId,
      initiatorDisplay: currentStaffDisplayName,
      reviewMode: scope === 'PLATFORM_ALL' ? reviewMode : undefined,
      resumeCandidates: initialResumeCandidates,
      nowMs: getNowMs(),
    })

    if (!res.ok) {
      setFormError(res.errorCode)
      if (res.errorCode === 'scope_target_required') {
        scopeTargetRef.current?.focus()
      } else if (res.errorCode === 'reason_too_short') {
        reasonRef.current?.focus()
      }
      return
    }

    setFormError(null)
    setReason('')
    setSwitchRecords((prev) => [res.record, ...prev])
    if (res.record.status === 'ACTIVE') {
      onSwitchFinalized?.(res.record)
    }
  }

  const handleGateApproved = (approvedGateRecord: ReviewGateRecord): ReviewGateRecord | undefined => {
    const target = switchRecords.find((item) => item.reviewGateRecord?.id === approvedGateRecord.id)
    if (!target) return approvedGateRecord

    const finalized = finalizeAutomationSwitchViaReviewGate(target, approvedGateRecord, {
      reviewerDisplay: approvedGateRecord.reviewerDisplayName ?? currentStaffDisplayName,
      resumeCandidates: initialResumeCandidates,
    })
    if (!finalized.ok) return approvedGateRecord

    setSwitchRecords((prev) => prev.map((item) => (item.id === finalized.record.id ? finalized.record : item)))
    onSwitchFinalized?.(finalized.record)
    return approvedGateRecord
  }

  const handleGateRevoked = (revokedGateRecord: ReviewGateRecord): ReviewGateRecord | undefined => {
    const target = switchRecords.find((item) => item.reviewGateRecord?.id === revokedGateRecord.id)
    if (!target) return revokedGateRecord

    const revoked = revokeAutomationSwitchViaReviewGate(target, revokedGateRecord)
    if (!revoked.ok) return revokedGateRecord

    setSwitchRecords((prev) => prev.map((item) => (item.id === revoked.record.id ? revoked.record : item)))
    return revokedGateRecord
  }

  const handlePromoteStage = () => {
    const res = promoteRolloutStage(rolloutState, {
      reason: rolloutReason,
      nowMs: getNowMs(),
    })
    if (!res.ok) {
      setRolloutError(res.errorCode)
      if (res.errorCode === 'reason_too_short') {
        rolloutReasonRef.current?.focus()
      }
      return
    }
    setRolloutError(null)
    setRolloutState(res.state)
    setRolloutReceipts((prev) => [res.receipt, ...prev])
    onRolloutChanged?.(res.state, res.receipt)
  }

  const handleRollbackToZero = () => {
    const res = rollbackRolloutToZero(rolloutState, {
      reason: rolloutReason,
      nowMs: getNowMs(),
    })
    if (!res.ok) {
      setRolloutError(res.errorCode)
      if (res.errorCode === 'reason_too_short') {
        rolloutReasonRef.current?.focus()
      }
      return
    }
    setRolloutError(null)
    setRolloutState(res.state)
    setRolloutReceipts((prev) => [res.receipt, ...prev])
    onRolloutChanged?.(res.state, res.receipt)
  }

  const errorGuard = evaluateErrorBudgetGuard(rolloutState.observedErrorRatePct, rolloutState.errorBudgetThresholdPct)
  const nextStage = getNextRolloutStage(rolloutState.stage)
  const finalizedReceipts = switchRecords.flatMap((rec) => (rec.receipt ? [rec.receipt] : []))

  return (
    <div data-automation-killswitch-rollout-panel="" className="space-y-5">
      {/* 模块一：平台自动化紧急总开关与恢复闸门 */}
      <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold text-ink">{ks.title}</h2>
            <p className="mt-1 text-xs leading-5 text-ink-muted">{ks.subtitle}</p>
          </div>
          <span data-automation-telemetry-badge="">
            <StatusBadge tone={isLiveTelemetryConnected ? 'ok' : 'pending'}>
              {isLiveTelemetryConnected ? ks.telemetryConnected : ks.telemetryPending}
            </StatusBadge>
          </span>
        </div>

        <form data-automation-killswitch-form="" onSubmit={handleSwitchSubmit} noValidate className="space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="min-w-0">
              <label htmlFor={operationId} className="block text-xs font-medium text-ink-muted">
                {ks.operationLabel}
              </label>
              <select
                id={operationId}
                name="automationOperation"
                value={operation}
                onChange={(event) => {
                  const val = event.target.value
                  if ((AUTOMATION_OPERATIONS as readonly string[]).includes(val)) {
                    setOperation(val as AutomationOperation)
                    setFormError(null)
                  }
                }}
                className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                {AUTOMATION_OPERATIONS.map((op) => (
                  <option key={op} value={op}>
                    {ks.operations[op]}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0">
              <label htmlFor={scopeId} className="block text-xs font-medium text-ink-muted">
                {ks.scopeLabel}
              </label>
              <select
                id={scopeId}
                name="automationScope"
                value={scope}
                onChange={(event) => {
                  const val = event.target.value
                  if ((AUTOMATION_SCOPES as readonly string[]).includes(val)) {
                    setScope(val as AutomationScope)
                    setFormError(null)
                  }
                }}
                className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                {AUTOMATION_SCOPES.map((sc) => (
                  <option key={sc} value={sc}>
                    {ks.scopes[sc]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {scope !== 'PLATFORM_ALL' ? (
            <div>
              <label htmlFor={scopeTargetId} className="block text-xs font-medium text-ink-muted">
                {ks.scopeTargetLabel}
              </label>
              <input
                ref={scopeTargetRef}
                id={scopeTargetId}
                name="automationScopeTarget"
                type="text"
                value={scopeTarget}
                aria-invalid={formError === 'scope_target_required' ? 'true' : 'false'}
                aria-describedby={formError === 'scope_target_required' ? formErrorId : undefined}
                onChange={(event) => {
                  setScopeTarget(event.target.value)
                  if (formError === 'scope_target_required') setFormError(null)
                }}
                placeholder={ks.scopeTargetPlaceholder}
                className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
              />
            </div>
          ) : (
            <div>
              <label htmlFor={reviewModeId} className="block text-xs font-medium text-ink-muted">
                {ks.reviewModeLabel}
              </label>
              <select
                id={reviewModeId}
                name="automationReviewMode"
                value={reviewMode}
                onChange={(event) => {
                  const val = event.target.value
                  if (val === 'SECOND_PERSON' || val === 'DELAYED') {
                    setReviewMode(val)
                  }
                }}
                className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                <option value="SECOND_PERSON">{ks.reviewModes.SECOND_PERSON}</option>
                <option value="DELAYED">{ks.reviewModes.DELAYED}</option>
              </select>
            </div>
          )}

          <fieldset className="space-y-2 border-0 p-0">
            <legend className="text-xs font-medium text-ink-muted">{ks.channelsLegend}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {AUTOMATION_CHANNELS.map((ch) => {
                const checked = selectedChannels.includes(ch)
                return (
                  <label
                    key={ch}
                    className={`ui-interactive flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border px-3 py-2 text-xs font-medium ${
                      checked ? 'border-brand bg-brand-soft text-ink' : 'border-line bg-canvas text-ink-muted hover:bg-surface-hover'
                    }`}
                  >
                    <input type="checkbox" name="automationChannel" value={ch} checked={checked} onChange={() => toggleChannel(ch)} />
                    <span>{ks.channels[ch]}</span>
                  </label>
                )
              })}
            </div>
          </fieldset>

          {(initialResumeCandidates && initialResumeCandidates.length > 0) || operation === 'RESUME' ? (
            <div
              data-automation-resume-eligibility=""
              className="space-y-2 rounded-[var(--radius-control)] border border-info/20 bg-info-soft p-3.5 text-xs text-ink"
            >
              <p className="font-semibold text-ink">{ks.resumeEligibilityTitle}</p>
              {initialResumeCandidates && initialResumeCandidates.length > 0 ? (
                <div className="flex flex-wrap gap-4 text-xs">
                  <span>
                    {ks.resumeEligibleSummary}: <strong>{eligibility.eligibleTenants.length}</strong>
                  </span>
                  <span>
                    {ks.resumeBlockedSummary}: <strong>{eligibility.blockedTenants.length}</strong>
                  </span>
                </div>
              ) : null}
              <p className="leading-5 text-ink-muted">{ks.resumeCanceledNotice}</p>
            </div>
          ) : null}

          <div>
            <label htmlFor={reasonId} className="block text-xs font-medium text-ink-muted">
              {ks.reasonLabel}
            </label>
            <textarea
              ref={reasonRef}
              id={reasonId}
              name="automationReason"
              rows={3}
              required
              value={reason}
              aria-invalid={formError === 'reason_too_short' ? 'true' : 'false'}
              aria-describedby={formError ? formErrorId : undefined}
              onChange={(event) => {
                setReason(event.target.value)
                if (formError === 'reason_too_short' && isValidAutomationReason(event.target.value)) {
                  setFormError(null)
                }
              }}
              placeholder={ks.reasonPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>

          {formError ? (
            <p
              id={formErrorId}
              data-automation-form-error=""
              role="alert"
              className="rounded-[var(--radius-control)] border border-danger/25 bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger"
            >
              {ks.errors[formError]}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end">
            <button
              type="submit"
              data-automation-submit=""
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {scope === 'PLATFORM_ALL' ? ks.submitGlobal : ks.submitScoped}
            </button>
          </div>
        </form>

        {hasAwaitingGlobalGate ? (
          <p
            data-automation-awaiting-gate=""
            role="status"
            className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft px-3.5 py-2.5 text-xs font-medium text-ink"
          >
            {ks.awaitingGateBanner}
          </p>
        ) : null}

        {scope === 'PLATFORM_ALL' || externalGateRecords.length > 0 ? (
          <ReviewGate
            locale={isEn ? 'en' : 'zh-CN'}
            tenantId="platform-automation-global"
            currentStaffId={currentStaffId}
            currentStaffDisplayName={currentStaffDisplayName}
            defaultActionType="SITE_FREEZE"
            externalRecords={externalGateRecords}
            isLiveConnected={isLiveTelemetryConnected}
            expectedTotpCode={expectedTotpCode}
            nowProvider={nowProvider}
            onRecordApproved={handleGateApproved}
            onRecordRevoked={handleGateRevoked}
          />
        ) : null}

        {finalizedReceipts.map((receipt) => (
          <article
            key={receipt.receiptRef}
            data-automation-audit-receipt={receipt.receiptRef}
            className="space-y-2.5 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft p-4"
          >
            <h3 className="text-xs font-semibold text-ink">{ks.receiptHeading}</h3>
            <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <dt className="text-ink-muted">{ks.receiptFields.auditRef}</dt>
                <dd className="mt-0.5 font-mono font-medium text-ink">{receipt.auditRef}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{ks.receiptFields.operation}</dt>
                <dd className="mt-0.5 font-medium text-ink">{ks.operations[receipt.operation]}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{ks.receiptFields.scope}</dt>
                <dd className="mt-0.5 font-medium text-ink">
                  {receipt.scope === 'PLATFORM_ALL' ? ks.scopes.PLATFORM_ALL : `${ks.scopes[receipt.scope]} (${receipt.scopeTargetDisplay})`}
                </dd>
              </div>
              <div>
                <dt className="text-ink-muted">{ks.receiptFields.channels}</dt>
                <dd className="mt-0.5 font-medium text-ink">{receipt.channels.map((ch) => ks.channels[ch]).join(' / ')}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{ks.receiptFields.effectiveAt}</dt>
                <dd className="mt-0.5 font-medium text-ink">{receipt.effectiveAtUtc8}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{ks.receiptFields.reviewer}</dt>
                <dd className="mt-0.5 font-medium text-ink">{receipt.reviewerDisplay}</dd>
              </div>
            </dl>
            <p className="border-t border-ok/20 pt-2 text-xs text-ink">
              <span className="font-medium text-ink-muted">{ks.receiptFields.scheduleGuard}: </span>
              {ks.scheduleGuardConfirmed}
            </p>
          </article>
        ))}
      </section>

      {/* 模块二：功能开关渐进灰度与错误预算控制器 */}
      <section
        data-canary-rollout-controller=""
        data-rollout-current-stage={rolloutState.stage}
        data-rollout-percentage={String(rolloutState.percentage)}
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold text-ink">{ro.title}</h2>
            <p className="mt-1 text-xs leading-5 text-ink-muted">{ro.subtitle}</p>
          </div>
          <span data-rollout-error-budget-status="">
            <StatusBadge tone={errorGuard.reasonCode === 'ok' ? 'ok' : errorGuard.reasonCode === 'error_budget_exceeded' ? 'danger' : 'pending'}>
              {errorGuard.reasonCode === 'ok'
                ? ro.errorBudgetWithin
                : errorGuard.reasonCode === 'error_budget_exceeded'
                  ? ro.errorBudgetBreached
                  : ro.errorBudgetTelemetryPending}
            </StatusBadge>
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3">
            <p className="text-xs text-ink-muted">{ro.flagLabel}</p>
            <p className="mt-1 font-mono text-sm font-semibold text-ink">{rolloutState.flagKey}</p>
          </div>
          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3">
            <p className="text-xs text-ink-muted">{ro.currentStageLabel}</p>
            <p className="mt-1 text-sm font-semibold text-ink">{ro.stages[rolloutState.stage]}</p>
          </div>
          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3">
            <p className="text-xs text-ink-muted">{ro.errorBudgetLabel}</p>
            <p className="mt-1 font-mono text-sm font-semibold text-ink">
              {rolloutState.observedErrorRatePct !== null
                ? `${rolloutState.observedErrorRatePct}% / <= ${rolloutState.errorBudgetThresholdPct}%`
                : `— / <= ${rolloutState.errorBudgetThresholdPct}%`}
            </p>
          </div>
        </div>

        <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {ROLLOUT_STAGES.map((stageItem) => {
            const active = rolloutState.stage === stageItem
            return (
              <li
                key={stageItem}
                className={`rounded-[var(--radius-control)] border px-3 py-2.5 text-xs font-medium ${
                  active ? 'border-brand bg-brand-soft text-ink' : 'border-line bg-canvas text-ink-muted'
                }`}
              >
                <span className="block font-mono text-sm font-semibold">{ROLLOUT_STAGE_PERCENTAGES[stageItem]}%</span>
                <span className="mt-0.5 block">{ro.stages[stageItem]}</span>
              </li>
            )
          })}
        </ol>

        <div>
          <label htmlFor={rolloutReasonId} className="block text-xs font-medium text-ink-muted">
            {ro.reasonLabel}
          </label>
          <textarea
            ref={rolloutReasonRef}
            id={rolloutReasonId}
            name="rolloutReason"
            rows={2}
            value={rolloutReason}
            aria-invalid={rolloutError === 'reason_too_short' ? 'true' : 'false'}
            aria-describedby={rolloutError ? rolloutErrorId : undefined}
            onChange={(event) => {
              setRolloutReason(event.target.value)
              if (rolloutError === 'reason_too_short' && isValidAutomationReason(event.target.value)) {
                setRolloutError(null)
              }
            }}
            placeholder={ro.reasonPlaceholder}
            className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
          />
        </div>

        {rolloutError ? (
          <p
            id={rolloutErrorId}
            data-rollout-error=""
            role="alert"
            className="rounded-[var(--radius-control)] border border-danger/25 bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger"
          >
            {ro.errors[rolloutError]}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-2.5">
          <button
            type="button"
            data-rollout-rollback=""
            disabled={rolloutState.stage === 'STAGE_0_OFF'}
            onClick={handleRollbackToZero}
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-danger/35 bg-surface px-4 text-sm font-medium text-danger hover:bg-danger-soft disabled:opacity-50"
          >
            {ro.rollbackButton}
          </button>
          <button
            type="button"
            data-rollout-promote=""
            disabled={nextStage === null}
            onClick={handlePromoteStage}
            className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-50"
          >
            {nextStage ? `${ro.promoteButton} (${ro.stages[nextStage]})` : ro.promoteAtMaxButton}
          </button>
        </div>

        {rolloutReceipts.map((rec) => (
          <article
            key={rec.auditRef}
            data-rollout-receipt={rec.auditRef}
            className="space-y-1.5 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft p-3.5 text-xs text-ink"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold text-ink">{ro.receiptHeading}</h3>
              <span className="font-mono text-ink-muted">{rec.auditRef}</span>
            </div>
            <p className="font-medium text-ink">
              {rec.transitionKind === 'INSTANT_ROLLBACK' ? ro.transitionRollback : ro.transitionPromote} · {ro.stages[rec.previousStage]} →{' '}
              {ro.stages[rec.nextStage]} · {rec.effectiveAtUtc8}
            </p>
            <p className="text-ink-muted">{rec.reason}</p>
          </article>
        ))}
      </section>
    </div>
  )
}
