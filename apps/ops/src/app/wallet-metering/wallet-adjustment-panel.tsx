'use client'

import { WALLET_ADJUSTMENT_ROLES } from '@platform/core'
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { OneTimeCodeInput } from '@/components/one-time-code-input'
import { type OpsPostResult, postOpsJson } from '@/components/ops-post'
import { formatMicrosAmount } from '@/components/workbench/money'
import { WalletMeteringDialog } from './wallet-metering-dialog'
import {
  approveAndApplyWalletReview,
  createPendingWalletReview,
  currencyDecimals,
  formatIntegerBigInt,
  formatMinorCurrency,
  formatMinorToMajorInput,
  type PendingWalletReviewItem,
  parseMajorDecimalToMinorBigInt,
  toShortEntityRef,
  validateWalletAdjustmentDraft,
  WALLET_ADJUSTMENT_ACTIONS,
  WALLET_ADJUSTMENTS_ENDPOINT,
  type WalletAdjustmentActionType,
  type WalletExecutionReceipt,
  type WalletMeteringMessages,
  type WalletMeteringSnapshot,
  type WalletValidationErrorCode,
} from './wallet-metering-model'

export interface PrefillAdjustmentContext {
  readonly nonce: number
  readonly tenantSafeKey: string
  readonly amountMajor: string
  readonly suggestedReason: string
}

export interface WalletAdjustmentPanelProps {
  readonly copy: WalletMeteringMessages
  readonly snapshot: WalletMeteringSnapshot
  readonly canWrite: boolean
  readonly currentStaffId: string
  readonly currentStaffRole: string
  readonly expectedTotpCode?: string
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly prefillContext?: PrefillAdjustmentContext | null
  readonly nowProvider?: () => number
  readonly onSnapshotChange: (next: WalletMeteringSnapshot) => void
  readonly onAnnounce: (message: string) => void
  /** 给出时表示数据来自服务端：写入后重新读取，不在浏览器里改账。 */
  readonly onReload?: () => Promise<void>
}

interface DraftErrorState {
  readonly errorCode: WalletValidationErrorCode
  readonly field: 'tenant' | 'externalReferenceId' | 'originalEntry' | 'amount' | 'quotaCap' | 'reason' | 'role'
  readonly existingEntryRef?: string
  readonly maxReversibleDisplay?: string
}

const WRITE_ERROR_CODES: ReadonlySet<string> = new Set([
  'DUPLICATE_EXTERNAL_REFERENCE',
  'REVERSAL_EXCEEDS_REMAINING',
  'PARTIAL_REVERSAL_NOT_SUPPORTED',
  'INSUFFICIENT_BALANCE',
  'SELF_REVIEW_FORBIDDEN',
  'INVALID_TOTP_FORMAT',
  'TOTP_MISMATCH',
  'TOTP_LOCKED',
])

const CLOSE_BUTTON =
  'ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-xs font-medium text-ink'

const exactOr = (micros: bigint | undefined, minor: bigint, currency: Parameters<typeof formatMinorCurrency>[1]) =>
  micros === undefined ? formatMinorCurrency(minor, currency) : `${currency} ${formatMicrosAmount(micros)}`

function writeErrorCode(result: OpsPostResult): WalletValidationErrorCode {
  if (result.detailCode && WRITE_ERROR_CODES.has(result.detailCode)) return result.detailCode as WalletValidationErrorCode
  if (result.status === 409) return 'CONFLICT'
  if (result.status === 403) return 'FORBIDDEN_READONLY_ROLE'
  return 'WRITE_REQUEST_FAILED'
}

export function WalletAdjustmentPanel({
  copy,
  snapshot,
  canWrite,
  currentStaffId,
  currentStaffRole,
  expectedTotpCode,
  viewportMode = 'auto',
  prefillContext,
  nowProvider,
  onSnapshotChange,
  onAnnounce,
  onReload,
}: WalletAdjustmentPanelProps) {
  const serverBacked = onReload !== undefined
  // 同一份内容重试时沿用同一个幂等键。
  const submissionRef = useRef<{ signature: string; key: string } | null>(null)
  const [submittingDraft, setSubmittingDraft] = useState(false)
  const sectionHeadingId = useId()
  const formHeadingId = useId()
  const tenantSelectId = useId()
  const extRefId = useId()
  const origEntryId = useId()
  const amountId = useId()
  const quotaCapId = useId()
  const reasonId = useId()
  const formErrorId = useId()
  const totpInputId = useId()
  const reviewReasonId = useId()
  const totpErrorId = useId()

  const allowed: readonly WalletAdjustmentActionType[] = snapshot.adjustActions ?? WALLET_ADJUSTMENT_ACTIONS
  const [chosenAction, setActionType] = useState<WalletAdjustmentActionType>('MANUAL_CREDIT')
  // a role without manual credit starts on the first kind it has
  const actionType = allowed.includes(chosenAction) ? chosenAction : (allowed[0] ?? chosenAction)
  // the names of the roles that may decide a kind, from the list the server enforces
  const deciders = (kind: WalletAdjustmentActionType): string => {
    const names = WALLET_ADJUSTMENT_ROLES[kind].map((role) => (copy.wallet.roleNames as Record<string, string>)[role] ?? role)
    return [names.slice(0, -1).join(copy.wallet.listSeparator), names.at(-1)].filter(Boolean).join(copy.wallet.listOr)
  }
  const hasSecondPerson = (kind: WalletAdjustmentActionType): boolean =>
    snapshot.peerStaffRoles === undefined || WALLET_ADJUSTMENT_ROLES[kind].some((role) => snapshot.peerStaffRoles?.includes(role))
  const [tenantSafeKey, setTenantSafeKey] = useState<string>(() => snapshot.tenants[0]?.safeKey ?? '')
  const [externalReferenceId, setExternalReferenceId] = useState('')
  const [originalEntrySafeKey, setOriginalEntrySafeKey] = useState('')
  const [amountMajor, setAmountMajor] = useState('')
  const [quotaCapInput, setQuotaCapInput] = useState('')
  const [reason, setReason] = useState('')
  const [draftError, setDraftError] = useState<DraftErrorState | null>(null)

  const [activeReviewItem, setActiveReviewItem] = useState<PendingWalletReviewItem | null>(null)
  const [totpCode, setTotpCode] = useState('')
  const [reviewReason, setReviewReason] = useState('')
  const [totpError, setTotpError] = useState<{ errorCode: WalletValidationErrorCode; field: 'totp' | 'reviewReason' | 'role' } | null>(null)
  const [submittingTotp, setSubmittingTotp] = useState(false)
  const [closingId, setClosingId] = useState<string | null>(null)
  const [closeReason, setCloseReason] = useState('')
  const [closeError, setCloseError] = useState('')
  const [latestReceipt, setLatestReceipt] = useState<WalletExecutionReceipt | null>(null)

  const tenantSelectRef = useRef<HTMLSelectElement>(null)
  const extRefInputRef = useRef<HTMLInputElement>(null)
  const origSelectRef = useRef<HTMLSelectElement>(null)
  const amountInputRef = useRef<HTMLInputElement>(null)
  const quotaCapInputRef = useRef<HTMLInputElement>(null)
  const reasonInputRef = useRef<HTMLTextAreaElement>(null)
  const totpInputRef = useRef<HTMLInputElement>(null)
  const reviewReasonRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (!tenantSafeKey && snapshot.tenants[0]) {
      setTenantSafeKey(snapshot.tenants[0].safeKey)
    }
  }, [snapshot.tenants, tenantSafeKey])

  useEffect(() => {
    if (!prefillContext) return
    setActionType('MANUAL_CREDIT')
    setTenantSafeKey(prefillContext.tenantSafeKey)
    setAmountMajor(prefillContext.amountMajor)
    setReason(prefillContext.suggestedReason)
    setDraftError(null)
    amountInputRef.current?.focus()
  }, [prefillContext])

  const selectedTenant = snapshot.tenants.find((t) => t.safeKey === tenantSafeKey) ?? snapshot.tenants[0] ?? null
  const eligibleOriginalEntries = snapshot.ledgerEntries.filter(
    (entry) => selectedTenant && entry.tenantSafeKey === selectedTenant.safeKey && entry.entryType !== 'REVERSAL',
  )
  const minorPreview =
    actionType !== 'FREE_QUOTA_CAP_ADJUST' ? parseMajorDecimalToMinorBigInt(amountMajor, currencyDecimals(selectedTenant?.currency ?? 'USD')) : null
  const fullAmountOnly = serverBacked && actionType === 'REVERSAL'

  const showDesktopTable = viewportMode !== 'mobile'
  const showMobileCards = viewportMode !== 'desktop'
  const desktopContainerClass = viewportMode === 'desktop' ? 'block' : 'hidden md:block'
  const mobileContainerClass = viewportMode === 'mobile' ? 'block' : 'md:hidden'

  function renderDraftErrorMessage(err: DraftErrorState): string {
    const base = copy.wallet.errors[err.errorCode]
    if (err.errorCode === 'DUPLICATE_EXTERNAL_REFERENCE' && err.existingEntryRef) {
      return `${base} ${err.existingEntryRef}`
    }
    if (err.errorCode === 'REVERSAL_EXCEEDS_REMAINING' && err.maxReversibleDisplay) {
      return `${base} ${err.maxReversibleDisplay}`
    }
    return base
  }

  function handleDraftSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const validation = validateWalletAdjustmentDraft(
      {
        actorRole: currentStaffRole,
        actionType,
        tenantSafeKey: selectedTenant?.safeKey ?? tenantSafeKey,
        amountMajor,
        quotaCapInput,
        externalReferenceId,
        originalEntrySafeKey,
        reason,
      },
      snapshot,
    )

    if (!validation.ok) {
      setDraftError({
        errorCode: validation.errorCode,
        field: validation.field,
        existingEntryRef: validation.existingEntryRef,
        maxReversibleDisplay: validation.maxReversibleDisplay,
      })
      if (validation.field === 'tenant') tenantSelectRef.current?.focus()
      else if (validation.field === 'externalReferenceId') extRefInputRef.current?.focus()
      else if (validation.field === 'originalEntry') origSelectRef.current?.focus()
      else if (validation.field === 'amount') amountInputRef.current?.focus()
      else if (validation.field === 'quotaCap') quotaCapInputRef.current?.focus()
      else if (validation.field === 'reason') reasonInputRef.current?.focus()
      return
    }

    setDraftError(null)
    if (serverBacked) {
      void submitToServer(validation.draft)
      return
    }
    const nowMs = nowProvider ? nowProvider() : Date.now()
    const pendingItem = createPendingWalletReview({
      draft: validation.draft,
      initiatorStaffId: currentStaffId,
      nowMs,
    })

    onSnapshotChange({
      ...snapshot,
      pendingReviews: [...snapshot.pendingReviews, pendingItem],
    })
    clearDraft()
    onAnnounce(copy.liveAnnouncer.reviewSubmitted)
  }

  function clearDraft() {
    setExternalReferenceId('')
    setOriginalEntrySafeKey('')
    setAmountMajor('')
    setQuotaCapInput('')
    setReason('')
  }

  async function submitToServer(draft: Extract<ReturnType<typeof validateWalletAdjustmentDraft>, { ok: true }>['draft']) {
    if (submittingDraft || !onReload) return
    const content = {
      actionType: draft.actionType,
      tenantId: draft.tenant.rawTenantId,
      currency: draft.tenant.currency,
      ...(draft.amountMicros === undefined ? { amountMinor: draft.amountMinor.toString() } : { amountMicros: draft.amountMicros.toString() }),
      quotaCapUnits: draft.quotaCapUnits?.toString() ?? null,
      externalReferenceId: draft.externalReferenceId,
      originalEntryId: draft.originalEntry?.rawEntryId ?? null,
      reason: draft.reason,
    }
    const signature = JSON.stringify(content)
    if (submissionRef.current?.signature !== signature) submissionRef.current = { signature, key: crypto.randomUUID() }
    setSubmittingDraft(true)
    const result = await postOpsJson(WALLET_ADJUSTMENTS_ENDPOINT, { ...content, idempotencyKey: submissionRef.current.key })
    if (!result.ok) {
      setDraftError({ errorCode: writeErrorCode(result), field: 'role' })
      setSubmittingDraft(false)
      return
    }
    submissionRef.current = null
    clearDraft()
    await onReload()
    setSubmittingDraft(false)
    onAnnounce(copy.liveAnnouncer.reviewSubmitted)
  }

  async function handleTotpApproveSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!activeReviewItem || submittingTotp) return

    const nowMs = nowProvider ? nowProvider() : Date.now()
    const checkResult = approveAndApplyWalletReview({
      snapshot,
      reviewId: activeReviewItem.reviewId,
      reviewerStaffId: currentStaffId,
      reviewerRole: currentStaffRole,
      totpCode,
      // 服务端模式下动态口令只由服务端核验。
      expectedTotpCode: serverBacked ? undefined : expectedTotpCode,
      receiptRef: serverBacked && activeReviewItem.rawReviewId ? toShortEntityRef(activeReviewItem.rawReviewId, 'WLT') : undefined,
      reviewReason,
      quotaUnitsSuffix: copy.wallet.quotaUnitsSuffix,
      nowMs,
    })

    if (!checkResult.ok) {
      setTotpError({ errorCode: checkResult.errorCode, field: checkResult.field })
      if (checkResult.field === 'totp') totpInputRef.current?.focus()
      else if (checkResult.field === 'reviewReason') reviewReasonRef.current?.focus()
      return
    }

    setSubmittingTotp(true)
    const result = await postOpsJson(WALLET_ADJUSTMENTS_ENDPOINT, {
      reviewId: activeReviewItem.rawReviewId ?? activeReviewItem.reviewId,
      auditRef: activeReviewItem.auditRef,
      actionType: activeReviewItem.actionType,
      tenantShortRef: activeReviewItem.tenantShortRef,
      currency: activeReviewItem.currency,
      amountMinor: activeReviewItem.amountMinor.toString(),
      quotaCapUnits: activeReviewItem.quotaCapUnits?.toString() ?? null,
      externalReferenceId: activeReviewItem.externalReferenceId,
      originalEntryShortRef: activeReviewItem.originalEntryShortRef,
      reason: activeReviewItem.reason,
      reviewReason: reviewReason.trim(),
      totpCode: totpCode.trim(),
    })
    if (!result.ok) {
      const errorCode = writeErrorCode(result)
      setTotpError({ errorCode, field: errorCode === 'TOTP_MISMATCH' || errorCode === 'TOTP_LOCKED' || errorCode === 'INVALID_TOTP_FORMAT' ? 'totp' : 'role' })
      if (errorCode === 'CONFLICT') await onReload?.()
      setSubmittingTotp(false)
      return
    }

    if (onReload) await onReload()
    else onSnapshotChange(checkResult.nextSnapshot)
    // 服务端模式下回执只显示服务端记下的余额；没有就不显示。
    setLatestReceipt(
      serverBacked
        ? {
            ...checkResult.receipt,
            updatedBalanceDisplay:
              result.balanceAfterMinor !== null
                ? formatMinorCurrency(BigInt(result.balanceAfterMinor), activeReviewItem.currency)
                : activeReviewItem.actionType === 'FREE_QUOTA_CAP_ADJUST'
                  ? checkResult.receipt.updatedBalanceDisplay
                  : '',
          }
        : checkResult.receipt,
    )
    setTotpError(null)
    setTotpCode('')
    setReviewReason('')
    setActiveReviewItem(null)
    setSubmittingTotp(false)
    onAnnounce(copy.liveAnnouncer.reviewApproved)
  }

  async function handleClose(event: FormEvent<HTMLFormElement>, item: PendingWalletReviewItem) {
    event.preventDefault()
    const length = closeReason.trim().length
    if (length < 4 || length > 500) {
      setCloseError(copy.wallet.errors[length < 4 ? 'REASON_TOO_SHORT' : 'REASON_TOO_LONG'])
      return
    }
    const result = await postOpsJson(WALLET_ADJUSTMENTS_ENDPOINT, {
      reviewId: item.rawReviewId ?? item.reviewId,
      decision: 'CLOSE',
      reviewReason: closeReason.trim(),
    })
    if (!result.ok) setCloseError(copy.wallet.errors[writeErrorCode(result)])
    else setClosingId(null)
    // a conflict means someone else has already decided it: read the queue again either way
    await onReload?.()
    if (result.ok) onAnnounce(copy.wallet.closeDone)
  }

  return (
    <section
      data-wallet-adjustment-panel=""
      aria-labelledby={sectionHeadingId}
      className="min-w-0 space-y-6 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="min-w-0 space-y-1">
        <h2 id={sectionHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
          {copy.wallet.sectionTitle}
        </h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.wallet.sectionSubtitle}</p>
      </div>

      {showDesktopTable ? (
        <div className={`${desktopContainerClass} overflow-x-auto rounded-[var(--radius-control)] border border-line`}>
          <table className="w-full min-w-full border-collapse text-left text-sm">
            <caption className="border-b border-line bg-surface-muted px-4 py-2.5 text-left text-xs font-medium text-ink-muted">
              {copy.wallet.accountsTableCaption}
            </caption>
            <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
              <tr>
                <th scope="col" className="px-4 py-3">
                  {copy.wallet.cols.tenant}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.wallet.cols.currency}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.wallet.cols.mainBalance}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.wallet.cols.compBalance}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.wallet.cols.freeQuotaCap}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {snapshot.tenants.map((tenant) => (
                <tr key={tenant.safeKey} data-tenant-wallet-row={tenant.shortRef} className="hover:bg-surface-hover">
                  <td className="px-4 py-3 font-medium text-ink">
                    <div>{tenant.tenantName}</div>
                    <div className="text-xs text-ink-muted">{tenant.shortRef}</div>
                  </td>
                  <td className="px-4 py-3 text-ink">{tenant.currency}</td>
                  <td className="px-4 py-3 font-medium tabular-nums text-ink">{exactOr(tenant.balanceMicros, tenant.balanceMinor, tenant.currency)}</td>
                  <td className="px-4 py-3 tabular-nums text-ink">{formatMinorCurrency(tenant.compensationBalanceMinor, tenant.currency)}</td>
                  <td className="px-4 py-3 tabular-nums text-ink">
                    {formatIntegerBigInt(tenant.freeQuotaCapUnits)} {copy.wallet.quotaUnitsSuffix}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {showMobileCards ? (
        <div className={`${mobileContainerClass} space-y-3`}>
          {snapshot.tenants.map((tenant) => (
            <article
              key={tenant.safeKey}
              data-mobile-card="tenant-wallet"
              className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-ink [overflow-wrap:anywhere]">{tenant.tenantName}</span>
                <span className="rounded-full bg-surface-muted px-2.5 py-0.5 text-xs text-ink-muted">{tenant.shortRef}</span>
              </div>
              <dl className="grid grid-cols-1 gap-1.5 text-xs">
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-ink-muted">{copy.wallet.cols.mainBalance}</dt>
                  <dd className="font-medium tabular-nums text-ink">{exactOr(tenant.balanceMicros, tenant.balanceMinor, tenant.currency)}</dd>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-ink-muted">{copy.wallet.cols.compBalance}</dt>
                  <dd className="tabular-nums text-ink">{formatMinorCurrency(tenant.compensationBalanceMinor, tenant.currency)}</dd>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-ink-muted">{copy.wallet.cols.freeQuotaCap}</dt>
                  <dd className="tabular-nums text-ink">
                    {formatIntegerBigInt(tenant.freeQuotaCapUnits)} {copy.wallet.quotaUnitsSuffix}
                  </dd>
                </div>
              </dl>
            </article>
          ))}
        </div>
      ) : null}

      {latestReceipt ? (
        <section
          data-wallet-execution-receipt={latestReceipt.receiptRef}
          aria-label={copy.wallet.receipt.heading}
          className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-ok bg-ok-soft p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="type-h3 text-ok">{copy.wallet.receipt.heading}</h3>
            <span className="rounded-full bg-surface px-2.5 py-0.5 text-xs font-medium text-ok">{latestReceipt.auditRef}</span>
          </div>
          <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-ink-muted">{copy.wallet.receipt.receiptRefLabel}</dt>
              <dd className="font-medium text-ink">{latestReceipt.receiptRef}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.wallet.receipt.auditRefLabel}</dt>
              <dd className="font-medium text-ink">{latestReceipt.auditRef}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.wallet.receipt.actionLabel}</dt>
              <dd className="font-medium text-ink">{copy.wallet.actions[latestReceipt.actionType]}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.wallet.receipt.tenantLabel}</dt>
              <dd className="font-medium text-ink [overflow-wrap:anywhere]">
                {latestReceipt.tenantName} ({latestReceipt.tenantShortRef})
              </dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.wallet.receipt.amountLabel}</dt>
              <dd className="font-medium tabular-nums text-ink">{latestReceipt.amountDisplay}</dd>
            </div>
            {latestReceipt.updatedBalanceDisplay ? (
              <div>
                <dt className="text-ink-muted">{copy.wallet.receipt.updatedBalanceLabel}</dt>
                <dd className="font-medium tabular-nums text-ink">{latestReceipt.updatedBalanceDisplay}</dd>
              </div>
            ) : null}
            <div>
              <dt className="text-ink-muted">{copy.wallet.receipt.reviewerLabel}</dt>
              <dd className="font-medium text-ink">{latestReceipt.reviewerLabel}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.wallet.receipt.effectiveAtLabel}</dt>
              <dd className="font-medium tabular-nums text-ink">{latestReceipt.effectiveAtUtc8}</dd>
            </div>
          </dl>
        </section>
      ) : null}

      {canWrite ? (
        <form
          data-wallet-adjustment-form=""
          method="POST"
          action={WALLET_ADJUSTMENTS_ENDPOINT}
          aria-labelledby={formHeadingId}
          noValidate
          onSubmit={handleDraftSubmit}
          className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
        >
          <h3 id={formHeadingId} className="type-h3 text-ink">
            {copy.wallet.formHeading}
          </h3>

          {allowed.includes('MANUAL_CREDIT') ? null : (
            <p data-wallet-role-note="" className="text-xs text-ink-muted">
              {copy.wallet.financeOnlyNote}
            </p>
          )}

          <fieldset className="min-w-0 space-y-2 border-0 p-0">
            <legend className="text-xs font-medium text-ink-muted">{copy.wallet.actionLegend}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {allowed.map((act) => {
                const radioId = `${formHeadingId}-action-${act}`
                const checked = actionType === act
                return (
                  <div
                    key={act}
                    className={`flex min-h-11 items-center gap-2.5 rounded-[var(--radius-control)] border px-3 py-2 text-sm ${
                      checked ? 'border-brand bg-brand-soft font-medium text-ink' : 'border-line bg-surface text-ink'
                    }`}
                  >
                    <input
                      id={radioId}
                      type="radio"
                      name="actionType"
                      value={act}
                      checked={checked}
                      onChange={() => {
                        if (serverBacked) {
                          setAmountMajor('')
                          setOriginalEntrySafeKey('')
                        }
                        setActionType(act)
                        setDraftError(null)
                      }}
                    />
                    <label htmlFor={radioId} className="inline-flex min-h-11 flex-1 cursor-pointer items-center">
                      {copy.wallet.actions[act]}
                    </label>
                  </div>
                )
              })}
            </div>
          </fieldset>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <label htmlFor={tenantSelectId} className="block text-xs font-medium text-ink">
                {copy.wallet.tenantLabel}
              </label>
              <select
                ref={tenantSelectRef}
                id={tenantSelectId}
                name="tenantSafeKey"
                value={selectedTenant?.safeKey ?? ''}
                aria-invalid={draftError?.field === 'tenant' ? 'true' : 'false'}
                aria-describedby={draftError?.field === 'tenant' ? formErrorId : undefined}
                onChange={(e) => {
                  setTenantSafeKey(e.target.value)
                  setOriginalEntrySafeKey('')
                  if (draftError?.field === 'tenant') setDraftError(null)
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              >
                {snapshot.tenants.map((tenant) => (
                  <option key={tenant.safeKey} value={tenant.safeKey}>
                    {tenant.tenantName} ({tenant.shortRef} · {tenant.currency})
                  </option>
                ))}
              </select>
            </div>

            {actionType === 'MANUAL_CREDIT' ? (
              <div className="min-w-0 space-y-1">
                <label htmlFor={extRefId} className="block text-xs font-medium text-ink">
                  {copy.wallet.externalRefLabel}
                </label>
                <input
                  ref={extRefInputRef}
                  id={extRefId}
                  name="externalReferenceId"
                  type="text"
                  required
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={externalReferenceId}
                  placeholder={copy.wallet.externalRefPlaceholder}
                  aria-invalid={draftError?.field === 'externalReferenceId' ? 'true' : 'false'}
                  aria-describedby={draftError?.field === 'externalReferenceId' ? formErrorId : undefined}
                  onChange={(e) => {
                    setExternalReferenceId(e.target.value)
                    if (draftError?.field === 'externalReferenceId') setDraftError(null)
                  }}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                />
              </div>
            ) : null}

            {actionType === 'REVERSAL' ? (
              <div className="min-w-0 space-y-1">
                <label htmlFor={origEntryId} className="block text-xs font-medium text-ink">
                  {copy.wallet.originalEntryLabel}
                </label>
                <select
                  ref={origSelectRef}
                  id={origEntryId}
                  name="originalEntrySafeKey"
                  required
                  value={originalEntrySafeKey}
                  aria-invalid={draftError?.field === 'originalEntry' ? 'true' : 'false'}
                  aria-describedby={draftError?.field === 'originalEntry' ? formErrorId : undefined}
                  onChange={(e) => {
                    setOriginalEntrySafeKey(e.target.value)
                    if (serverBacked) {
                      const entry = eligibleOriginalEntries.find((item) => item.safeKey === e.target.value)
                      setAmountMajor(
                        entry?.remainingReversibleMicros !== undefined
                          ? formatMicrosAmount(entry.remainingReversibleMicros).replaceAll(',', '')
                          : entry
                            ? formatMinorToMajorInput(entry.remainingReversibleMinor, entry.currency)
                            : '',
                      )
                    }
                    if (draftError?.field === 'originalEntry') setDraftError(null)
                  }}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                >
                  <option value="">{copy.wallet.originalEntryPlaceholder}</option>
                  {eligibleOriginalEntries
                    .filter((entry) => !serverBacked || entry.remainingReversibleMinor > 0n || entry.remainingReversibleMicros !== undefined)
                    .map((entry) => (
                      <option key={entry.safeKey} value={entry.safeKey}>
                        {entry.shortRef} · {copy.wallet.entryTypes[entry.entryType]} · {copy.wallet.remainingReversibleHint}
                        {exactOr(entry.remainingReversibleMicros, entry.remainingReversibleMinor, entry.currency)}
                      </option>
                    ))}
                </select>
              </div>
            ) : null}

            {actionType === 'FREE_QUOTA_CAP_ADJUST' ? (
              <div className="min-w-0 space-y-1">
                <label htmlFor={quotaCapId} className="block text-xs font-medium text-ink">
                  {copy.wallet.quotaCapLabel}
                </label>
                <input
                  ref={quotaCapInputRef}
                  id={quotaCapId}
                  name="quotaCapUnits"
                  type="text"
                  required
                  inputMode="numeric"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={quotaCapInput}
                  placeholder={copy.wallet.quotaCapPlaceholder}
                  aria-invalid={draftError?.field === 'quotaCap' ? 'true' : 'false'}
                  aria-describedby={draftError?.field === 'quotaCap' ? formErrorId : undefined}
                  onChange={(e) => {
                    setQuotaCapInput(e.target.value)
                    if (draftError?.field === 'quotaCap') setDraftError(null)
                  }}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                />
              </div>
            ) : (
              <div className="min-w-0 space-y-1">
                <label htmlFor={amountId} className="block text-xs font-medium text-ink">
                  {copy.wallet.amountLabel}
                </label>
                <input
                  ref={amountInputRef}
                  id={amountId}
                  name="amountMajor"
                  type="text"
                  required
                  inputMode="decimal"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={amountMajor}
                  readOnly={fullAmountOnly}
                  placeholder={copy.wallet.amountPlaceholder}
                  aria-invalid={draftError?.field === 'amount' ? 'true' : 'false'}
                  aria-describedby={draftError?.field === 'amount' ? formErrorId : undefined}
                  onChange={(e) => {
                    setAmountMajor(e.target.value)
                    if (draftError?.field === 'amount') setDraftError(null)
                  }}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm tabular-nums text-ink"
                />
                {fullAmountOnly ? <p className="text-xs text-ink-muted">{copy.wallet.fullReversalOnly}</p> : null}
                {minorPreview?.ok ? (
                  <p className="text-xs tabular-nums text-ink-muted">
                    {copy.wallet.minorPreviewPrefix} {minorPreview.minor.toString()}
                  </p>
                ) : null}
              </div>
            )}
          </div>

          <div className="min-w-0 space-y-1">
            <label htmlFor={reasonId} className="block text-xs font-medium text-ink">
              {copy.wallet.reasonLabel}
            </label>
            <textarea
              ref={reasonInputRef}
              id={reasonId}
              name="reason"
              rows={3}
              required
              minLength={4}
              maxLength={500}
              value={reason}
              placeholder={copy.wallet.reasonPlaceholder}
              aria-invalid={draftError?.field === 'reason' ? 'true' : 'false'}
              aria-describedby={draftError?.field === 'reason' ? formErrorId : undefined}
              onChange={(e) => {
                setReason(e.target.value)
                if (draftError?.field === 'reason') setDraftError(null)
              }}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
            />
          </div>

          {draftError ? (
            <p
              id={formErrorId}
              role="alert"
              data-wallet-error={draftError.errorCode}
              className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger [overflow-wrap:anywhere]"
            >
              {renderDraftErrorMessage(draftError)}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-3">
            <button
              type="submit"
              disabled={submittingDraft}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-50"
            >
              {copy.wallet.submitForReview}
            </button>
          </div>
        </form>
      ) : null}

      <div className="min-w-0 space-y-3">
        <h3 className="type-h3 text-ink">{copy.wallet.pendingHeading}</h3>
        {snapshot.pendingReviews.length === 0 ? (
          <p className="rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-3 text-xs text-ink-muted">{copy.wallet.pendingEmpty}</p>
        ) : (
          <div className="space-y-3">
            {snapshot.pendingReviews.map((item) => {
              const isSelfInitiator = item.initiatorStaffId.trim() === currentStaffId.trim()
              const displayValue =
                item.actionType === 'FREE_QUOTA_CAP_ADJUST'
                  ? `${formatIntegerBigInt(item.quotaCapUnits ?? 0n)} ${copy.wallet.quotaUnitsSuffix}`
                  : exactOr(item.amountMicros, item.amountMinor, item.currency)

              return (
                <article
                  key={item.reviewId}
                  data-pending-wallet-review={item.reviewId}
                  className="min-w-0 space-y-2.5 rounded-[var(--radius-control)] border border-warn bg-warn-soft p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-sm font-semibold text-ink">
                        {copy.wallet.actions[item.actionType]} · {item.tenantName} ({item.tenantShortRef})
                      </span>
                      <span className="ml-2 inline-block rounded-full bg-surface px-2.5 py-0.5 text-xs font-medium tabular-nums text-ink">{displayValue}</span>
                    </div>
                    <span className="text-xs font-medium text-warn">{item.auditRef}</span>
                  </div>

                  <p className="text-xs text-ink [overflow-wrap:anywhere]">{item.reason}</p>
                  <p className="text-xs text-ink-muted">
                    {copy.wallet.initiatorPrefix} {item.initiatorLabel} · {copy.wallet.requestedAtPrefix} {item.requestedAtUtc8}
                  </p>

                  {isSelfInitiator ? (
                    <p
                      data-self-review-blocked="true"
                      className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-xs font-medium text-warn"
                    >
                      {copy.wallet.selfReviewBlocked.replace('{roles}', deciders(item.actionType))}
                      {hasSecondPerson(item.actionType) ? null : ` ${copy.wallet.addSecondPerson.replace('{roles}', deciders(item.actionType))}`}
                    </p>
                  ) : canWrite && !allowed.includes(item.actionType) ? (
                    <p data-wallet-review-not-yours="" className="text-xs text-ink-muted">
                      {copy.wallet.decidedBy.replace('{roles}', deciders(item.actionType))}
                    </p>
                  ) : canWrite ? (
                    <div className="flex flex-wrap justify-end">
                      <button
                        type="button"
                        data-wallet-review-action="open-totp-approve"
                        onClick={() => {
                          setTotpError(null)
                          setTotpCode('')
                          setReviewReason('')
                          setActiveReviewItem(item)
                        }}
                        className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-xs font-medium text-on-brand hover:bg-brand-strong"
                      >
                        {copy.wallet.openTotpApprove}
                      </button>
                    </div>
                  ) : null}
                  {canWrite && serverBacked && (isSelfInitiator || allowed.includes(item.actionType)) ? (
                    closingId === item.reviewId ? (
                      <form noValidate onSubmit={(e) => void handleClose(e, item)} className="space-y-2">
                        <label className="block text-xs font-medium text-ink">
                          {copy.wallet.closeReasonLabel}
                          <textarea
                            name="closeReason"
                            rows={2}
                            maxLength={500}
                            value={closeReason}
                            onChange={(e) => setCloseReason(e.target.value)}
                            className="ui-interactive mt-1 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                          />
                        </label>
                        {closeError ? (
                          <p role="alert" className="text-xs font-medium text-danger">
                            {closeError}
                          </p>
                        ) : null}
                        <div className="flex flex-wrap justify-end gap-2">
                          <button type="button" onClick={() => setClosingId(null)} className={CLOSE_BUTTON}>
                            {copy.wallet.closeCancel}
                          </button>
                          <button type="submit" className={CLOSE_BUTTON}>
                            {isSelfInitiator ? copy.wallet.withdrawConfirm : copy.wallet.refuseConfirm}
                          </button>
                        </div>
                      </form>
                    ) : (
                      <div className="flex flex-wrap justify-end">
                        <button
                          type="button"
                          data-wallet-review-action="open-close"
                          onClick={() => {
                            setClosingId(item.reviewId)
                            setCloseReason('')
                            setCloseError('')
                          }}
                          className={CLOSE_BUTTON}
                        >
                          {isSelfInitiator ? copy.wallet.withdrawRequest : copy.wallet.refuseRequest}
                        </button>
                      </div>
                    )
                  ) : null}
                </article>
              )
            })}
          </div>
        )}
      </div>

      <div className="min-w-0 space-y-3">
        {showDesktopTable ? (
          <div className={`${desktopContainerClass} overflow-x-auto rounded-[var(--radius-control)] border border-line`}>
            <table className="w-full min-w-full border-collapse text-left text-sm">
              <caption className="border-b border-line bg-surface-muted px-4 py-2.5 text-left text-xs font-medium text-ink-muted">
                {copy.wallet.ledgerTableCaption}
              </caption>
              <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                <tr>
                  <th scope="col" className="px-4 py-3">
                    {copy.wallet.cols.entryRef}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.wallet.cols.tenant}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.wallet.cols.entryType}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.wallet.cols.amount}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.wallet.cols.reversible}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.wallet.cols.externalRef}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.wallet.cols.auditRef}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.wallet.cols.createdAt}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {snapshot.ledgerEntries.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-6 text-center text-xs text-ink-muted">
                      {copy.wallet.ledgerEmpty}
                    </td>
                  </tr>
                ) : (
                  snapshot.ledgerEntries.map((entry) => (
                    <tr key={entry.safeKey} className="hover:bg-surface-hover">
                      <td className="px-4 py-3 font-medium text-ink">{entry.shortRef}</td>
                      <td className="px-4 py-3 text-ink">
                        <div>{entry.tenantName}</div>
                        <div className="text-xs text-ink-muted">{entry.tenantShortRef}</div>
                      </td>
                      <td className="px-4 py-3 text-ink">{copy.wallet.entryTypes[entry.entryType]}</td>
                      <td className="px-4 py-3 font-medium tabular-nums text-ink">{exactOr(entry.amountMicros, entry.amountMinor, entry.currency)}</td>
                      <td className="px-4 py-3 tabular-nums text-ink">
                        {exactOr(entry.remainingReversibleMicros, entry.remainingReversibleMinor, entry.currency)}
                      </td>
                      <td className="px-4 py-3 text-xs text-ink-muted">{entry.externalReferenceId ?? entry.linkedOriginalShortRef ?? '—'}</td>
                      <td className="px-4 py-3 text-xs text-ink-muted">{entry.auditRef}</td>
                      <td className="px-4 py-3 text-xs tabular-nums text-ink-muted">{entry.createdAtUtc8}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : null}

        {showMobileCards ? (
          <div className={`${mobileContainerClass} space-y-3`}>
            {snapshot.ledgerEntries.map((entry) => (
              <article
                key={entry.safeKey}
                data-mobile-card="ledger-entry"
                className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-ink">{entry.shortRef}</span>
                  <span className="text-xs text-ink-muted">{copy.wallet.entryTypes[entry.entryType]}</span>
                </div>
                <p className="text-xs text-ink [overflow-wrap:anywhere]">{entry.tenantName}</p>
                <div className="flex flex-wrap justify-between gap-2 text-xs">
                  <span className="text-ink-muted">{copy.wallet.cols.amount}</span>
                  <span className="font-medium tabular-nums text-ink">{exactOr(entry.amountMicros, entry.amountMinor, entry.currency)}</span>
                </div>
                <div className="flex flex-wrap justify-between gap-2 text-xs">
                  <span className="text-ink-muted">{copy.wallet.cols.createdAt}</span>
                  <span className="tabular-nums text-ink-muted">{entry.createdAtUtc8}</span>
                </div>
              </article>
            ))}
          </div>
        ) : null}
      </div>

      <WalletMeteringDialog
        id="wallet-totp-stepup-dialog"
        open={activeReviewItem !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setActiveReviewItem(null)
            setTotpError(null)
          }
        }}
        title={copy.wallet.totpDialog.title}
        description={copy.wallet.totpDialog.description}
        closeLabel={copy.wallet.totpDialog.closeLabel}
        preventDismiss={submittingTotp}
        viewportMode={viewportMode}
      >
        <form
          method="POST"
          action={WALLET_ADJUSTMENTS_ENDPOINT}
          aria-labelledby="wallet-totp-stepup-dialog-title"
          noValidate
          onSubmit={handleTotpApproveSubmit}
          className="space-y-4"
        >
          <div className="min-w-0 space-y-1">
            <label htmlFor={totpInputId} className="block text-xs font-medium text-ink">
              {copy.wallet.totpDialog.totpLabel}
            </label>
            <OneTimeCodeInput
              ref={totpInputRef}
              id={totpInputId}
              name="totpCode"
              required
              autoComplete="one-time-code"
              minLength={6}
              value={totpCode}
              placeholder={copy.wallet.totpDialog.totpPlaceholder}
              aria-invalid={totpError?.field === 'totp' ? 'true' : 'false'}
              aria-describedby={totpError?.field === 'totp' ? totpErrorId : undefined}
              onChange={(next) => {
                setTotpCode(next)
                if (totpError?.field === 'totp') setTotpError(null)
              }}
            />
          </div>

          <div className="min-w-0 space-y-1">
            <label htmlFor={reviewReasonId} className="block text-xs font-medium text-ink">
              {copy.wallet.totpDialog.reviewReasonLabel}
            </label>
            <textarea
              ref={reviewReasonRef}
              id={reviewReasonId}
              name="reviewReason"
              rows={3}
              required
              minLength={4}
              maxLength={500}
              value={reviewReason}
              placeholder={copy.wallet.totpDialog.reviewReasonPlaceholder}
              aria-invalid={totpError?.field === 'reviewReason' ? 'true' : 'false'}
              aria-describedby={totpError?.field === 'reviewReason' ? totpErrorId : undefined}
              onChange={(e) => {
                setReviewReason(e.target.value)
                if (totpError?.field === 'reviewReason') setTotpError(null)
              }}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
            />
          </div>

          {totpError ? (
            <p
              id={totpErrorId}
              role="alert"
              data-totp-error={totpError.errorCode}
              className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger [overflow-wrap:anywhere]"
            >
              {copy.wallet.errors[totpError.errorCode]}
            </p>
          ) : null}

          <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:items-center sm:justify-end">
            <button
              type="button"
              disabled={submittingTotp}
              onClick={() => setActiveReviewItem(null)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.wallet.totpDialog.cancelButton}
            </button>
            <button
              type="submit"
              disabled={submittingTotp}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-50"
            >
              {copy.wallet.totpDialog.confirmButton}
            </button>
          </div>
        </form>
      </WalletMeteringDialog>
    </section>
  )
}
