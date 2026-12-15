'use client'

import { type FormEvent, useId, useRef, useState } from 'react'
import { StatusBadge } from '@/components/workbench/primitives'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  activatePrimaryModelRoute,
  DATA_RESIDENCY_TIERS,
  type DataResidencyTier,
  evaluateModelEndpointAdmission,
  type ModelAdmissionBlockerCode,
  type ModelAdmissionReceipt,
  type ModelEndpointAdmissionDraft,
  PROMPT_ATTACK_PASS_RATE_THRESHOLD,
} from './platform-governance-model'

export interface ModelGatewayAdmissionPanelProps {
  readonly locale?: string
  readonly isTelemetryConnected?: boolean
  readonly observedAttackPassRatePct?: number | null
  readonly initialDraft?: Partial<ModelEndpointAdmissionDraft>
  readonly initialReceipts?: readonly ModelAdmissionReceipt[]
  readonly nowProvider?: () => number
  readonly onRouteActivated?: (receipt: ModelAdmissionReceipt) => void
}

type AttackGateUiStatus = 'UNCONNECTED' | 'BLOCKED' | 'PASSED'

const CHECKLIST_KEYS = ['residencyValid', 'dpaVerified', 'fallbackBound', 'costCapValid', 'telemetryReady', 'attackRegressionPassed'] as const

export function ModelGatewayAdmissionPanel({
  locale = 'zh-CN',
  isTelemetryConnected = false,
  observedAttackPassRatePct = null,
  initialDraft,
  initialReceipts,
  nowProvider,
  onRouteActivated,
}: ModelGatewayAdmissionPanelProps) {
  const isEn = locale === 'en'
  const gw = (isEn ? enMessages : zhMessages).gateway
  const getNowMs = () => (nowProvider ? nowProvider() : Date.now())

  const [endpointAlias, setEndpointAlias] = useState<string>(() => initialDraft?.endpointAlias ?? '')
  const [providerRegion, setProviderRegion] = useState<string>(() => initialDraft?.providerRegion ?? '')
  const [residencyTier, setResidencyTier] = useState<string>(() => initialDraft?.residencyTier ?? 'L2_BUSINESS')
  const [zdrDpaVerified, setZdrDpaVerified] = useState<boolean>(() => initialDraft?.zeroDataRetentionDpaVerified ?? false)
  const [fallbackRouteAlias, setFallbackRouteAlias] = useState<string>(() => initialDraft?.fallbackRouteAlias ?? '')
  const [dailyCostCapInput, setDailyCostCapInput] = useState<string>(() =>
    initialDraft?.dailyCostCapUsd !== undefined ? String(initialDraft.dailyCostCapUsd) : '',
  )
  const [operatorNote, setOperatorNote] = useState<string>(() => initialDraft?.operatorNote ?? '')
  const [activeError, setActiveError] = useState<ModelAdmissionBlockerCode | null>(null)
  const [receipts, setReceipts] = useState<readonly ModelAdmissionReceipt[]>(() => initialReceipts ?? [])

  const aliasId = useId()
  const regionId = useId()
  const residencyId = useId()
  const fallbackId = useId()
  const costCapId = useId()
  const noteId = useId()
  const errorId = useId()

  const aliasRef = useRef<HTMLInputElement>(null)
  const regionRef = useRef<HTMLInputElement>(null)
  const fallbackRef = useRef<HTMLInputElement>(null)
  const costCapRef = useRef<HTMLInputElement>(null)
  const noteRef = useRef<HTMLTextAreaElement>(null)

  const parsedDailyCostCap = dailyCostCapInput.trim() === '' ? Number.NaN : Number(dailyCostCapInput)
  const currentObservedScore = observedAttackPassRatePct

  const liveDraft: ModelEndpointAdmissionDraft = {
    endpointAlias,
    providerRegion,
    residencyTier,
    zeroDataRetentionDpaVerified: zdrDpaVerified,
    fallbackRouteAlias,
    dailyCostCapUsd: parsedDailyCostCap,
    telemetryConnected: isTelemetryConnected,
    attackRegressionPassRatePct: currentObservedScore, // secret-scan:allow 提示词回归通过率数值变量，非密钥
    operatorNote,
  }

  const evaluation = evaluateModelEndpointAdmission(liveDraft)
  const attackGateStatus: AttackGateUiStatus = !evaluation.checklist.telemetryReady
    ? 'UNCONNECTED'
    : evaluation.checklist.attackRegressionPassed
      ? 'PASSED'
      : 'BLOCKED'

  const handleActivateSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const result = activatePrimaryModelRoute(liveDraft, { nowMs: getNowMs() })
    if (!result.ok) {
      setActiveError(result.errorCode)
      if (result.errorCode === 'endpoint_alias_required') {
        aliasRef.current?.focus()
      } else if (result.errorCode === 'provider_region_required') {
        regionRef.current?.focus()
      } else if (result.errorCode === 'fallback_route_required' || result.errorCode === 'fallback_route_self_reference') {
        fallbackRef.current?.focus()
      } else if (result.errorCode === 'invalid_daily_cost_cap') {
        costCapRef.current?.focus()
      } else if (result.errorCode === 'operator_note_too_short') {
        noteRef.current?.focus()
      }
      return
    }

    setActiveError(null)
    setReceipts((prev) => [result.receipt, ...prev])
    onRouteActivated?.(result.receipt)
  }

  return (
    <section
      data-model-gateway-admission-panel=""
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-ink">{gw.title}</h2>
          <p className="mt-1 text-xs leading-5 text-ink-muted">{gw.subtitle}</p>
        </div>
        <span data-gateway-telemetry-badge="">
          <StatusBadge tone={isTelemetryConnected ? 'ok' : 'pending'}>{isTelemetryConnected ? gw.telemetryConnected : gw.telemetryPending}</StatusBadge>
        </span>
      </div>

      {/* 提示词攻击与越狱安全回归硬门禁摘要卡 */}
      <div
        data-gateway-attack-gate=""
        data-attack-gate-status={attackGateStatus}
        className={`rounded-[var(--radius-control)] border p-4 ${
          attackGateStatus === 'PASSED'
            ? 'border-ok/25 bg-ok-soft'
            : attackGateStatus === 'BLOCKED'
              ? 'border-danger/25 bg-danger-soft'
              : 'border-line bg-surface-muted'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold text-ink">{gw.attackGateTitle}</p>
          <StatusBadge tone={attackGateStatus === 'PASSED' ? 'ok' : attackGateStatus === 'BLOCKED' ? 'danger' : 'pending'}>
            {gw.attackStatuses[attackGateStatus]}
          </StatusBadge>
        </div>
        <div className="mt-2.5 grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
          <div>
            <span className="text-ink-muted">{gw.attackThresholdLabel}: </span>
            <strong className="font-mono text-ink">&gt;= {PROMPT_ATTACK_PASS_RATE_THRESHOLD}%</strong>
          </div>
          <div>
            <span className="text-ink-muted">{gw.attackObservedLabel}: </span>
            <strong className="font-mono text-ink">
              {evaluation.checklist.telemetryReady && observedAttackPassRatePct !== null ? `${observedAttackPassRatePct}%` : gw.attackUnconnectedValue}
            </strong>
          </div>
        </div>
      </div>

      <form data-gateway-admission-form="" onSubmit={handleActivateSubmit} noValidate className="space-y-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="min-w-0">
            <label htmlFor={aliasId} className="block text-xs font-medium text-ink-muted">
              {gw.endpointAliasLabel}
            </label>
            <input
              ref={aliasRef}
              id={aliasId}
              name="endpointAlias"
              type="text"
              value={endpointAlias}
              aria-invalid={activeError === 'endpoint_alias_required' ? 'true' : 'false'}
              onChange={(event) => {
                setEndpointAlias(event.target.value)
                if (activeError === 'endpoint_alias_required') setActiveError(null)
              }}
              placeholder={gw.endpointAliasPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>

          <div className="min-w-0">
            <label htmlFor={regionId} className="block text-xs font-medium text-ink-muted">
              {gw.providerRegionLabel}
            </label>
            <input
              ref={regionRef}
              id={regionId}
              name="providerRegion"
              type="text"
              value={providerRegion}
              aria-invalid={activeError === 'provider_region_required' ? 'true' : 'false'}
              onChange={(event) => {
                setProviderRegion(event.target.value)
                if (activeError === 'provider_region_required') setActiveError(null)
              }}
              placeholder={gw.providerRegionPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>

          <div className="min-w-0">
            <label htmlFor={residencyId} className="block text-xs font-medium text-ink-muted">
              {gw.residencyTierLabel}
            </label>
            <select
              id={residencyId}
              name="residencyTier"
              value={residencyTier}
              onChange={(event) => {
                setResidencyTier(event.target.value)
                if (activeError === 'invalid_residency_tier') setActiveError(null)
              }}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {DATA_RESIDENCY_TIERS.map((tier: DataResidencyTier) => (
                <option key={tier} value={tier}>
                  {gw.residencyTiers[tier]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="min-w-0">
            <label htmlFor={fallbackId} className="block text-xs font-medium text-ink-muted">
              {gw.fallbackRouteLabel}
            </label>
            <input
              ref={fallbackRef}
              id={fallbackId}
              name="fallbackRouteAlias"
              type="text"
              value={fallbackRouteAlias}
              aria-invalid={activeError === 'fallback_route_required' || activeError === 'fallback_route_self_reference' ? 'true' : 'false'}
              onChange={(event) => {
                setFallbackRouteAlias(event.target.value)
                if (activeError === 'fallback_route_required' || activeError === 'fallback_route_self_reference') {
                  setActiveError(null)
                }
              }}
              placeholder={gw.fallbackRoutePlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>

          <div className="min-w-0">
            <label htmlFor={costCapId} className="block text-xs font-medium text-ink-muted">
              {gw.dailyCostCapLabel}
            </label>
            <input
              ref={costCapRef}
              id={costCapId}
              name="dailyCostCapUsd"
              type="number"
              inputMode="decimal"
              min={1}
              max={50000}
              value={dailyCostCapInput}
              aria-invalid={activeError === 'invalid_daily_cost_cap' ? 'true' : 'false'}
              onChange={(event) => {
                setDailyCostCapInput(event.target.value)
                if (activeError === 'invalid_daily_cost_cap') setActiveError(null)
              }}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono text-sm text-ink"
            />
          </div>
        </div>

        <label
          className={`ui-interactive flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border px-3.5 py-2.5 text-xs font-medium ${
            zdrDpaVerified ? 'border-brand bg-brand-soft text-ink' : 'border-line bg-canvas text-ink-muted hover:bg-surface-hover'
          }`}
        >
          <input
            type="checkbox"
            name="zdrDpaVerified"
            checked={zdrDpaVerified}
            onChange={(event) => {
              setZdrDpaVerified(event.target.checked)
              if (activeError === 'dpa_unverified' && event.target.checked) setActiveError(null)
            }}
          />
          <span>{gw.dpaCheckboxLabel}</span>
        </label>

        <div>
          <label htmlFor={noteId} className="block text-xs font-medium text-ink-muted">
            {gw.operatorNoteLabel}
          </label>
          <textarea
            ref={noteRef}
            id={noteId}
            name="operatorNote"
            rows={2}
            value={operatorNote}
            aria-invalid={activeError === 'operator_note_too_short' ? 'true' : 'false'}
            aria-describedby={activeError ? errorId : undefined}
            onChange={(event) => {
              setOperatorNote(event.target.value)
              if (activeError === 'operator_note_too_short') setActiveError(null)
            }}
            placeholder={gw.operatorNotePlaceholder}
            className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
          />
        </div>

        <div data-gateway-admission-checklist="" className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
          <h3 className="text-xs font-semibold text-ink">{gw.checklistTitle}</h3>
          <ul className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
            {CHECKLIST_KEYS.map((key) => {
              const ready = evaluation.checklist[key]
              return (
                <li key={key} className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
                  <span className="min-w-0 flex-1 text-ink">{gw.checklistItems[key]}</span>
                  <StatusBadge tone={ready ? 'ok' : 'pending'}>{ready ? gw.checklistReady : gw.checklistPending}</StatusBadge>
                </li>
              )
            })}
          </ul>
        </div>

        {activeError ? (
          <p
            id={errorId}
            data-gateway-admission-error=""
            role="alert"
            className="rounded-[var(--radius-control)] border border-danger/25 bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger"
          >
            {gw.errors[activeError]}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-end">
          <button
            type="submit"
            data-gateway-activate-submit=""
            className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
          >
            {gw.activateButton}
          </button>
        </div>
      </form>

      {receipts.map((receipt) => (
        <article
          key={receipt.receiptRef}
          data-gateway-admission-receipt={receipt.receiptRef}
          className="space-y-2 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft p-4"
        >
          <h3 className="text-xs font-semibold text-ink">{gw.receiptHeading}</h3>
          <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <dt className="text-ink-muted">{gw.receiptFields.auditRef}</dt>
              <dd className="mt-0.5 font-mono font-medium text-ink">{receipt.auditRef}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{gw.receiptFields.endpoint}</dt>
              <dd className="mt-0.5 font-mono font-medium text-ink">
                {receipt.endpointAlias} ({receipt.providerRegion})
              </dd>
            </div>
            <div>
              <dt className="text-ink-muted">{gw.receiptFields.residency}</dt>
              <dd className="mt-0.5 font-medium text-ink">{gw.residencyTiers[receipt.residencyTier]}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{gw.receiptFields.fallback}</dt>
              <dd className="mt-0.5 font-mono font-medium text-ink">{receipt.fallbackRouteAlias}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{gw.receiptFields.costCap}</dt>
              <dd className="mt-0.5 font-mono font-medium text-ink">USD {receipt.dailyCostCapUsd}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{gw.receiptFields.regressionScore}</dt>
              <dd className="mt-0.5 font-mono font-medium text-ink">{receipt.attackRegressionPassRatePct}%</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{gw.receiptFields.activatedAt}</dt>
              <dd className="mt-0.5 font-medium text-ink">{receipt.activatedAtUtc8}</dd>
            </div>
          </dl>
        </article>
      ))}
    </section>
  )
}
