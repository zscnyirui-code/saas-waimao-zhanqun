'use client'

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { ReviewGate } from '../review-gate/review-gate'
import type { ReviewGateRecord } from '../review-gate/review-gate-model'
import { type BadgeTone, PolicyNotice, StatusBadge } from '../workbench/primitives'
import {
  ENFORCEMENT_LEVELS,
  ENFORCEMENT_POLICY_CODES,
  type EnforcementActionRecord,
  type EnforcementErrorCode,
  type EnforcementLevel,
  type EnforcementStatus,
  finalizeEnforcementViaReviewGate,
  getEnforcementLevelMeta,
  isEnforcementLevel,
  isValidMerchantNotice,
  isValidPolicyCode,
  revokeEnforcementViaReviewGate,
  submitEnforcementDecision,
} from './enforcement-kyb-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export interface AbuseEnforcementPanelProps {
  readonly locale: string
  readonly currentStaffId: string
  readonly currentStaffDisplayName?: string
  readonly defaultTenantTarget?: string
  readonly defaultTenantDisplayName?: string | null
  readonly linkedReportId?: string | null
  readonly isLiveConnected?: boolean
  readonly expectedTotpCode?: string
  readonly initialRecords?: readonly EnforcementActionRecord[]
  readonly nowProvider?: () => number
  readonly onEnforcementCommitted?: (record: EnforcementActionRecord) => Promise<void> | void
}

const STATUS_TONE: Record<EnforcementStatus, BadgeTone> = {
  AWAITING_REVIEW_GATE: 'warn',
  EFFECTIVE: 'ok',
  REVOKED: 'neutral',
}

const CJK_RE = /[\u4e00-\u9fff]/

export function AbuseEnforcementPanel({
  locale,
  currentStaffId,
  currentStaffDisplayName,
  defaultTenantTarget = '',
  defaultTenantDisplayName = null,
  linkedReportId = null,
  isLiveConnected = false,
  expectedTotpCode,
  initialRecords,
  nowProvider,
  onEnforcementCommitted,
}: AbuseEnforcementPanelProps) {
  const isEn = locale === 'en'
  const copy = isEn ? enMessages.enforcement : zhMessages.enforcement
  const getNowMs = () => (nowProvider ? nowProvider() : Date.now())

  const [records, setRecords] = useState<readonly EnforcementActionRecord[]>(() => initialRecords ?? [])
  const [tenantTarget, setTenantTarget] = useState<string>(defaultTenantTarget)
  const [pageTarget, setPageTarget] = useState<string>('')
  const [selectedLevel, setSelectedLevel] = useState<EnforcementLevel>('L1_WARNING')
  const [policyCode, setPolicyCode] = useState<string>('')
  const [merchantNotice, setMerchantNotice] = useState<string>('')

  const [tenantError, setTenantError] = useState<EnforcementErrorCode | null>(null)
  const [policyError, setPolicyError] = useState<EnforcementErrorCode | null>(null)
  const [noticeError, setNoticeError] = useState<EnforcementErrorCode | null>(null)
  const [bannerError, setBannerError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState<boolean>(false)

  useEffect(() => {
    if (defaultTenantTarget && defaultTenantTarget.trim() !== '') {
      setTenantTarget(defaultTenantTarget)
      setTenantError(null)
    }
  }, [defaultTenantTarget])

  const sectionHeadingId = useId()
  const formHeadingId = useId()
  const tenantInputId = useId()
  const tenantHintId = useId()
  const tenantErrorId = useId()
  const pageTargetId = useId()
  const policySelectId = useId()
  const policyErrorId = useId()
  const noticeTextareaId = useId()
  const noticeHintId = useId()
  const noticeErrorId = useId()

  const tenantInputRef = useRef<HTMLInputElement>(null)
  const policySelectRef = useRef<HTMLSelectElement>(null)
  const noticeTextareaRef = useRef<HTMLTextAreaElement>(null)

  const selectedMeta = getEnforcementLevelMeta(selectedLevel)
  const trimmedNoticeLength = merchantNotice.trim().length

  const formatStaffLabel = (label: string | null): string => {
    if (!label) return copy.receipt.directExecutionReviewer
    if (isEn && CJK_RE.test(label)) return 'Verified Staff Reviewer'
    return label
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBannerError(null)

    if (tenantTarget.trim() === '') {
      setTenantError('tenant_target_required')
      tenantInputRef.current?.focus()
      return
    }
    setTenantError(null)

    if (!isValidPolicyCode(policyCode)) {
      setPolicyError('policy_code_required')
      policySelectRef.current?.focus()
      return
    }
    setPolicyError(null)

    if (!isValidMerchantNotice(merchantNotice)) {
      const code: EnforcementErrorCode = merchantNotice.trim().length < 10 ? 'merchant_notice_too_short' : 'merchant_notice_too_long'
      setNoticeError(code)
      noticeTextareaRef.current?.focus()
      return
    }
    setNoticeError(null)

    const result = submitEnforcementDecision({
      tenantTarget,
      tenantDisplayName: defaultTenantDisplayName,
      reportId: linkedReportId,
      pageTarget,
      level: selectedLevel,
      policyCode,
      merchantNotice,
      initiatorStaffId: currentStaffId,
      initiatorDisplayName: currentStaffDisplayName ?? null,
      locale,
      nowMs: getNowMs(),
    })

    if (!result.ok) {
      setBannerError(copy.errors[result.errorCode])
      return
    }

    setSubmitting(true)
    try {
      setRecords((prev) => [result.record, ...prev])
      setMerchantNotice('')
      if (result.record.status === 'EFFECTIVE' && onEnforcementCommitted) {
        await onEnforcementCommitted(result.record)
      }
    } finally {
      setSubmitting(false)
    }
  }

  const handleReviewGateApproved = async (approvedGateRecord: ReviewGateRecord): Promise<ReviewGateRecord | undefined> => {
    let committedRecord: EnforcementActionRecord | null = null
    setRecords((prev) =>
      prev.map((rec) => {
        if (rec.reviewGateRecord?.id !== approvedGateRecord.id) return rec
        const finalized = finalizeEnforcementViaReviewGate(rec, approvedGateRecord, {
          locale,
          nowMs: getNowMs(),
        })
        if (finalized.ok) {
          committedRecord = finalized.record
          return finalized.record
        }
        return rec
      }),
    )
    if (committedRecord && onEnforcementCommitted) {
      await onEnforcementCommitted(committedRecord)
    }
    return approvedGateRecord
  }

  const handleReviewGateRevoked = async (revokedGateRecord: ReviewGateRecord): Promise<ReviewGateRecord | undefined> => {
    setRecords((prev) =>
      prev.map((rec) => {
        if (rec.reviewGateRecord?.id !== revokedGateRecord.id) return rec
        const revoked = revokeEnforcementViaReviewGate(rec, revokedGateRecord)
        return revoked.ok ? revoked.record : rec
      }),
    )
    return revokedGateRecord
  }

  const gateRecords: ReviewGateRecord[] = records.flatMap((rec) => (rec.reviewGateRecord ? [rec.reviewGateRecord] : []))
  const hasAwaitingReviewGate = records.some((rec) => rec.status === 'AWAITING_REVIEW_GATE')
  const showReviewGate = selectedMeta.requiresReviewGate || gateRecords.length > 0
  const activeGateTenantId = tenantTarget.trim() || records[0]?.tenantTarget || 'pending-tenant'

  return (
    <section
      data-abuse-enforcement-panel=""
      aria-labelledby={sectionHeadingId}
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 id={sectionHeadingId} className="text-base font-semibold text-ink">
            {copy.title}
          </h2>
          <p className="mt-1 text-xs leading-5 text-ink-muted">{copy.subtitle}</p>
        </div>
        <StatusBadge tone={isLiveConnected ? 'ok' : 'pending'}>{isLiveConnected ? copy.liveBadge : copy.pendingBadge}</StatusBadge>
      </div>

      {hasAwaitingReviewGate ? (
        <div data-enforcement-awaiting-gate="" role="status" aria-live="polite">
          <PolicyNotice tone="warn">{copy.awaitingGateBanner}</PolicyNotice>
        </div>
      ) : null}

      <form
        data-enforcement-form=""
        aria-labelledby={formHeadingId}
        onSubmit={handleSubmit}
        noValidate
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-canvas p-4"
      >
        <h3 id={formHeadingId} className="text-sm font-semibold text-ink">
          {copy.form.heading}
        </h3>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="min-w-0">
            <label htmlFor={tenantInputId} className="block text-xs font-medium text-ink-muted">
              {copy.form.tenantLabel}
            </label>
            <p id={tenantHintId} className="mt-0.5 text-xs text-ink-muted">
              {copy.form.tenantHint}
            </p>
            <input
              ref={tenantInputRef}
              id={tenantInputId}
              name="tenantTarget"
              type="text"
              required
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={tenantError ? 'true' : 'false'}
              aria-describedby={tenantError ? `${tenantHintId} ${tenantErrorId}` : tenantHintId}
              value={tenantTarget}
              onChange={(event) => {
                setTenantTarget(event.target.value)
                if (tenantError && event.target.value.trim() !== '') {
                  setTenantError(null)
                }
              }}
              placeholder={copy.form.tenantPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
            {tenantError ? (
              <p id={tenantErrorId} role="alert" className="mt-1 text-xs text-danger">
                {copy.errors[tenantError]}
              </p>
            ) : null}
          </div>

          <div className="min-w-0">
            <label htmlFor={pageTargetId} className="block text-xs font-medium text-ink-muted">
              {copy.form.pageTargetLabel}
            </label>
            <input
              id={pageTargetId}
              name="pageTarget"
              type="text"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={pageTarget}
              onChange={(event) => setPageTarget(event.target.value)}
              placeholder={copy.form.pageTargetPlaceholder}
              className="ui-interactive mt-6 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-xs font-medium text-ink-muted">{copy.form.levelLegend}</legend>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {ENFORCEMENT_LEVELS.map((level) => {
              const checked = selectedLevel === level
              const meta = getEnforcementLevelMeta(level)
              const levelCopy = copy.form.levels[level]
              const highlightStyle = checked
                ? meta.requiresReviewGate
                  ? 'border-danger bg-danger-soft text-ink'
                  : 'border-brand bg-brand-soft text-ink'
                : 'border-line bg-surface text-ink hover:bg-surface-hover'

              return (
                <label
                  key={level}
                  className={`ui-interactive flex min-h-11 cursor-pointer items-start gap-2.5 rounded-[var(--radius-control)] border p-3 text-xs ${highlightStyle}`}
                >
                  <input
                    type="radio"
                    name="enforcementLevel"
                    value={level}
                    checked={checked}
                    onChange={() => {
                      if (isEnforcementLevel(level)) {
                        setSelectedLevel(level)
                      }
                    }}
                    className="mt-0.5"
                  />
                  <span className="min-w-0 space-y-0.5">
                    <span className="block font-semibold text-ink">{levelCopy.title}</span>
                    <span className="block leading-5 text-ink-muted">{levelCopy.desc}</span>
                  </span>
                </label>
              )
            })}
          </div>
        </fieldset>

        <div className="min-w-0">
          <label htmlFor={policySelectId} className="block text-xs font-medium text-ink-muted">
            {copy.form.policyCodeLabel}
          </label>
          <select
            ref={policySelectRef}
            id={policySelectId}
            name="policyCode"
            required
            aria-invalid={policyError ? 'true' : 'false'}
            aria-describedby={policyError ? policyErrorId : undefined}
            value={policyCode}
            onChange={(event) => {
              setPolicyCode(event.target.value)
              if (policyError && isValidPolicyCode(event.target.value)) {
                setPolicyError(null)
              }
            }}
            className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
          >
            <option value="">{copy.form.policyCodePlaceholder}</option>
            {ENFORCEMENT_POLICY_CODES.map((code) => (
              <option key={code} value={code}>
                {`${code} — ${copy.form.policyCodes[code]}`}
              </option>
            ))}
          </select>
          {policyError ? (
            <p id={policyErrorId} role="alert" className="mt-1 text-xs text-danger">
              {copy.errors[policyError]}
            </p>
          ) : null}
        </div>

        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <label htmlFor={noticeTextareaId} className="block text-xs font-medium text-ink-muted">
              {copy.form.noticeLabel}
            </label>
            <span aria-live="off" className="text-xs text-ink-muted">
              {copy.form.charCountTemplate.replace('{count}', String(trimmedNoticeLength))}
            </span>
          </div>
          <p id={noticeHintId} className="mt-0.5 text-xs text-ink-muted">
            {copy.form.noticeHint}
          </p>
          <textarea
            ref={noticeTextareaRef}
            id={noticeTextareaId}
            name="merchantNotice"
            rows={3}
            required
            aria-invalid={noticeError ? 'true' : 'false'}
            aria-describedby={noticeError ? `${noticeHintId} ${noticeErrorId}` : noticeHintId}
            value={merchantNotice}
            onChange={(event) => {
              setMerchantNotice(event.target.value)
              if (noticeError && isValidMerchantNotice(event.target.value)) {
                setNoticeError(null)
              }
            }}
            placeholder={copy.form.noticePlaceholder}
            className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
          />
          {noticeError ? (
            <p id={noticeErrorId} role="alert" className="mt-1 text-xs text-danger">
              {copy.errors[noticeError]}
            </p>
          ) : null}
        </div>

        {bannerError ? (
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
            {bannerError}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="submit"
            disabled={submitting}
            data-enforcement-action="submit"
            className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-50"
          >
            {selectedMeta.requiresReviewGate ? copy.form.submitToReviewGate : copy.form.submitImmediate}
          </button>
        </div>
      </form>

      {showReviewGate ? (
        <ReviewGate
          locale={locale}
          tenantId={activeGateTenantId}
          currentStaffId={currentStaffId}
          currentStaffDisplayName={currentStaffDisplayName}
          defaultActionType={selectedLevel === 'L3_SUSPEND' ? 'SITE_FREEZE' : 'TENANT_FREEZE'}
          externalRecords={gateRecords}
          isLiveConnected={isLiveConnected}
          expectedTotpCode={expectedTotpCode}
          nowProvider={nowProvider}
          onRecordApproved={handleReviewGateApproved}
          onRecordRevoked={handleReviewGateRevoked}
        />
      ) : null}

      <div className="space-y-3">
        <h3 className="text-xs font-semibold text-ink">{copy.history.heading}</h3>

        {records.length === 0 ? (
          <p className="rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-3 text-xs text-ink-muted">{copy.history.empty}</p>
        ) : (
          records.map((record) => (
            <div key={record.id} data-enforcement-record={record.id} className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-ink">{copy.form.levels[record.level].title}</p>
                  <p className="mt-0.5 text-xs text-ink-muted">{`${record.tenantTarget} · ${copy.form.policyCodes[record.policyCode]}`}</p>
                </div>
                <StatusBadge tone={STATUS_TONE[record.status]}>{copy.history.statuses[record.status]}</StatusBadge>
              </div>

              {record.receipt ? (
                <article
                  data-enforcement-receipt={record.id}
                  className="space-y-3 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft p-4 text-xs text-ink"
                >
                  <h4 className="font-semibold text-ink">{copy.receipt.heading}</h4>
                  <dl className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                    <div>
                      <dt className="text-ink-muted">{copy.receipt.receiptRefLabel}</dt>
                      <dd data-enforcement-receipt-field="receiptRef" className="mt-0.5 font-mono font-medium text-ink">
                        {record.receipt.receiptRef}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-ink-muted">{copy.receipt.auditRefLabel}</dt>
                      <dd data-enforcement-receipt-field="auditRef" className="mt-0.5 font-mono font-medium text-ink">
                        {record.receipt.auditRef}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-ink-muted">{copy.receipt.levelLabel}</dt>
                      <dd data-enforcement-receipt-field="level" className="mt-0.5 font-medium text-ink">
                        {copy.form.levels[record.receipt.level].title}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-ink-muted">{copy.receipt.policyLabel}</dt>
                      <dd data-enforcement-receipt-field="policyCode" className="mt-0.5 font-medium text-ink">
                        {copy.form.policyCodes[record.receipt.policyCode]}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-ink-muted">{copy.receipt.decidedAtLabel}</dt>
                      <dd data-enforcement-receipt-field="decidedAtUtc8" className="mt-0.5 font-medium text-ink">
                        {record.receipt.decidedAtUtc8}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-ink-muted">{copy.receipt.effectiveAtLabel}</dt>
                      <dd data-enforcement-receipt-field="effectiveAtUtc8" className="mt-0.5 font-medium text-ink">
                        {record.receipt.effectiveAtUtc8}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-ink-muted">{copy.receipt.reviewerLabel}</dt>
                      <dd data-enforcement-receipt-field="reviewer" className="mt-0.5 font-medium text-ink">
                        {formatStaffLabel(record.receipt.reviewerDisplay)}
                      </dd>
                    </div>
                    <div className="sm:col-span-2">
                      <dt className="text-ink-muted">{copy.receipt.appealDeadlineLabel}</dt>
                      <dd data-enforcement-receipt-field="appealDeadlineUtc8" className="mt-0.5 font-medium text-ink">
                        {record.receipt.appealDeadlineUtc8}
                      </dd>
                    </div>
                  </dl>

                  <p className="text-xs text-ink-muted">{copy.receipt.appealRuleNote}</p>

                  <div className="rounded-[var(--radius-control)] border border-line bg-surface p-3">
                    <p className="font-medium text-ink-muted">{copy.receipt.merchantCopyLabel}</p>
                    <p data-enforcement-receipt-field="merchantFacingNotice" className="mt-1 leading-5 text-ink [overflow-wrap:anywhere]">
                      {record.receipt.merchantFacingNotice}
                    </p>
                  </div>
                </article>
              ) : null}
            </div>
          ))
        )}
      </div>
    </section>
  )
}
