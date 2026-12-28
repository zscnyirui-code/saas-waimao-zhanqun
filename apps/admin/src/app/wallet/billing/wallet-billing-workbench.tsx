'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useId, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { Dialog } from '@/components/ui/dialog'
import { BillingHistorySection } from './billing-history-section'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { TaxProfileSampleSection } from './tax-profile-sample-section'
import {
  type BalanceMovement,
  type BillingAdjustmentEntryInput,
  type BillingDisputeReceipt,
  type BillingDocumentFilter,
  type BillingDocumentRecord,
  type BillingDocumentRecordInput,
  type BillingSortKey,
  type BillingSortState,
  type BillingTaxProfileInput,
  buildDeterministicDisputeRef,
  computeMonthlySummary,
  DEFAULT_BILLING_PERIODS,
  filterAndSortDocuments,
  formatBillingCents,
  nextBillingSortState,
  normalizeAdjustmentEntry,
  normalizeBillingDocument,
  normalizeUsageLineItem,
  redactRawUuids,
  statementBalances,
  type UsageLineItemInput,
  type ValidatedBillingTaxProfile,
  validateBillingPeriod,
} from './wallet-billing-model'

export interface WalletBillingWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialPeriod?: string
  readonly availablePeriods?: readonly string[]
  readonly initialBalanceCents?: number | null
  readonly currency?: string
  readonly sandboxCents?: number
  readonly walletNotOpened?: boolean
  readonly ledgerConnected?: boolean
  readonly statements?: readonly BillingDocumentRecordInput[]
  readonly usageItems?: readonly UsageLineItemInput[]
  readonly adjustments?: readonly BillingAdjustmentEntryInput[]
  /** what the balance did month by month; absent without a connected ledger */
  readonly balanceMovements?: readonly BalanceMovement[]
  readonly initialTaxProfile?: BillingTaxProfileInput | null
  readonly onSaveTaxProfile?: (profile: ValidatedBillingTaxProfile) => void | Promise<void>
  /** The profile is stored on the server: the address is required and there is no bank field */
  readonly serverProfile?: boolean
  readonly onSubmitDispute?: (payload: {
    readonly targetShortRef: string
    readonly period: string
    readonly reason: string
  }) =>
    | { readonly inquiryRef: string; readonly submittedAt: string }
    | undefined
    | Promise<{ readonly inquiryRef: string; readonly submittedAt: string } | undefined>
}

export function WalletBillingWorkbench({
  locale,
  initialPeriod,
  availablePeriods = DEFAULT_BILLING_PERIODS,
  initialBalanceCents = null,
  currency,
  sandboxCents = 0,
  walletNotOpened = false,
  ledgerConnected,
  statements,
  usageItems = [],
  adjustments = [],
  balanceMovements,
  initialTaxProfile = null,
  onSaveTaxProfile,
  serverProfile = false,
  onSubmitDispute,
}: WalletBillingWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const baseId = useId()

  const normalizedPeriods = useMemo(() => {
    const valid = availablePeriods.map((p) => p.trim()).filter((p) => validateBillingPeriod(p))
    return valid.length > 0 ? valid : [...DEFAULT_BILLING_PERIODS]
  }, [availablePeriods])

  const defaultPeriod =
    initialPeriod && validateBillingPeriod(initialPeriod) && normalizedPeriods.includes(initialPeriod.trim())
      ? initialPeriod.trim()
      : (normalizedPeriods[0] ?? DEFAULT_BILLING_PERIODS[0])

  const isConnected = ledgerConnected ?? statements !== undefined

  const [selectedPeriod, setSelectedPeriod] = useState<string>(defaultPeriod)
  const [filterKind, setFilterKind] = useState<BillingDocumentFilter>('all')
  const [sortState, setSortState] = useState<BillingSortState>({ key: null, direction: 'none' })

  const [disputeTarget, setDisputeTarget] = useState<BillingDocumentRecord | null>(null)
  const [disputeReason, setDisputeReason] = useState('')
  const [disputeReasonError, setDisputeReasonError] = useState<string | null>(null)
  const [disputeSubmitError, setDisputeSubmitError] = useState<string | null>(null)
  const [submittingDispute, setSubmittingDispute] = useState(false)
  const [latestDisputeReceipt, setLatestDisputeReceipt] = useState<BillingDisputeReceipt | null>(null)

  const normalizedDocs = useMemo(() => (statements ?? []).map((item) => normalizeBillingDocument(item)), [statements])
  const normalizedUsage = useMemo(() => usageItems.map((item) => normalizeUsageLineItem(item)), [usageItems])
  const normalizedAdjustments = useMemo(() => adjustments.map((item) => normalizeAdjustmentEntry(item)), [adjustments])

  const periodSummary = useMemo(
    () => computeMonthlySummary(selectedPeriod, normalizedDocs, normalizedUsage, normalizedAdjustments),
    [selectedPeriod, normalizedDocs, normalizedUsage, normalizedAdjustments],
  )

  const visibleDocuments = useMemo(
    () => filterAndSortDocuments(normalizedDocs, selectedPeriod, filterKind, sortState),
    [normalizedDocs, selectedPeriod, filterKind, sortState],
  )

  const safeBalanceCents = typeof initialBalanceCents === 'number' && Number.isFinite(initialBalanceCents) ? Math.max(0, initialBalanceCents) : null

  const disputeReasonId = `${baseId}-dispute-reason`
  const disputeReasonHintId = `${baseId}-dispute-reason-hint`
  const disputeReasonErrorId = `${baseId}-dispute-reason-error`

  const handleOpenDispute = (doc: BillingDocumentRecord) => {
    setDisputeTarget(doc)
    setDisputeReason('')
    setDisputeReasonError(null)
    setDisputeSubmitError(null)
  }

  const handleConfirmDispute = async () => {
    if (!disputeTarget || submittingDispute) return

    const cleanReason = redactRawUuids(disputeReason.trim(), 'REF')
    if (cleanReason.length < 6) {
      setDisputeReasonError(copy.dispute.reasonTooShortError)
      return
    }

    setDisputeReasonError(null)
    setDisputeSubmitError(null)
    setSubmittingDispute(true)

    try {
      const payload = {
        targetShortRef: disputeTarget.shortRef,
        period: disputeTarget.period,
        reason: cleanReason,
      }

      if (onSubmitDispute) {
        const result = await onSubmitDispute(payload)
        const rawRef = result?.inquiryRef?.trim() ?? ''
        const rawTs = result?.submittedAt?.trim() ?? ''
        if (!rawRef || !rawTs) {
          setDisputeSubmitError(copy.dispute.submitFailedError)
          return
        }
        setLatestDisputeReceipt({
          inquiryRef: redactRawUuids(rawRef, 'INQ'),
          targetShortRef: disputeTarget.shortRef,
          period: disputeTarget.period,
          reason: cleanReason,
          submittedAt: redactRawUuids(rawTs, 'TIM'),
        })
      } else {
        setLatestDisputeReceipt({
          inquiryRef: buildDeterministicDisputeRef(disputeTarget.shortRef, disputeTarget.period, cleanReason),
          targetShortRef: disputeTarget.shortRef,
          period: disputeTarget.period,
          reason: cleanReason,
          submittedAt: '2026-12-16T00:00:00Z',
        })
      }

      setDisputeTarget(null)
    } catch {
      setDisputeSubmitError(copy.dispute.submitFailedError)
    } finally {
      setSubmittingDispute(false)
    }
  }

  return (
    <div className="min-w-0 space-y-6">
      {/* 诚实降级与边界提示（在线充值/自动扣款未接入 + 法务税务条款审定中） */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div
          data-notice="online-topup-degraded"
          className="flex min-w-0 flex-col justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface-muted p-4"
        >
          <div className="space-y-1">
            <h2 className="type-h3 text-ink">{copy.notices.onlineTopupTitle}</h2>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.notices.onlineTopupBody}</p>
          </div>
          <div>
            <Button asChild variant="outline" size="sm" className="min-h-11">
              <Link href="/wallet/transfer" className="min-h-11">
                {copy.notices.onlineTopupCta}
              </Link>
            </Button>
          </div>
        </div>

        <div
          data-notice="tax-counsel-pending"
          className="flex min-w-0 flex-col justify-between gap-2 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4"
        >
          <h2 className="type-h3 text-ink">{copy.notices.counselTitle}</h2>
          <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.notices.counselBody}</p>
        </div>
      </div>

      {/* 零余额保护引导卡（仅在已知余额 === 0 时出现） */}
      {safeBalanceCents === 0 ? (
        <section
          data-section="zero-balance-safeguard"
          aria-labelledby={`${baseId}-zero-balance-heading`}
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-info/30 bg-info-soft p-5"
        >
          <div className="space-y-1">
            <h2 id={`${baseId}-zero-balance-heading`} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.zeroBalance.title}
            </h2>
            <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.zeroBalance.description}</p>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
              <p className="type-body-strong text-ok">{copy.zeroBalance.freeActiveHeading}</p>
              <p className="mt-1 type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.zeroBalance.freeActiveItems}</p>
            </div>
            <div className="rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
              <p className="type-body-strong text-warn">{copy.zeroBalance.pausedMeteredHeading}</p>
              <p className="mt-1 type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.zeroBalance.pausedMeteredItems}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button asChild className="min-h-11">
              <Link href="/wallet/transfer" className="min-h-11">
                {copy.zeroBalance.topupTransferCta}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/wallet" className="min-h-11">
                {copy.zeroBalance.walletOverviewCta}
              </Link>
            </Button>
          </div>
        </section>
      ) : null}

      {/* 权威账单核查登记回执 */}
      {latestDisputeReceipt ? (
        <div data-section="dispute-receipt" role="status" className="space-y-2 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-4">
          <p className="type-body-strong text-ok">{copy.dispute.receiptTitle}</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <DataRow label={copy.dispute.receiptRefLabel} value={latestDisputeReceipt.inquiryRef} />
            <DataRow label={copy.dispute.receiptTargetLabel} value={latestDisputeReceipt.targetShortRef} />
            <DataRow label={copy.dispute.receiptTimeLabel} value={latestDisputeReceipt.submittedAt} />
          </div>
        </div>
      ) : null}

      {/* 月度汇总与单据历史 */}
      <BillingHistorySection
        locale={locale}
        copy={copy}
        balanceCents={safeBalanceCents}
        currency={currency}
        balanceNote={
          walletNotOpened
            ? copy.summary.walletNotOpenedNote
            : sandboxCents > 0
              ? copy.summary.sandboxNote.replace('{amount}', formatBillingCents(sandboxCents, locale, currency))
              : undefined
        }
        ledgerConnected={isConnected}
        availablePeriods={normalizedPeriods}
        selectedPeriod={selectedPeriod}
        onSelectPeriod={(next) => setSelectedPeriod(next)}
        filterKind={filterKind}
        onSelectFilterKind={(kind) => setFilterKind(kind)}
        sortState={sortState}
        onToggleSort={(key: BillingSortKey) => setSortState((prev) => nextBillingSortState(prev, key))}
        summary={periodSummary}
        documents={visibleDocuments}
        onInspectDocument={(doc) => setSelectedPeriod(doc.period)}
        onOpenDispute={handleOpenDispute}
      />

      {/* 开票主体预登记与非税务对账样票预览/导出 */}
      <TaxProfileSampleSection
        locale={locale}
        copy={copy}
        selectedPeriod={selectedPeriod}
        ledgerConnected={isConnected}
        currency={currency}
        summary={periodSummary}
        usageItems={normalizedUsage}
        adjustments={normalizedAdjustments}
        balances={balanceMovements ? statementBalances(balanceMovements, selectedPeriod) : null}
        initialTaxProfile={initialTaxProfile}
        onSaveTaxProfile={onSaveTaxProfile}
        serverProfile={serverProfile}
      />

      {/* 账单核查原生模态 <dialog> */}
      <Dialog
        id="wallet-billing-dispute-dialog"
        open={disputeTarget !== null}
        onOpenChange={(open) => {
          if (!open && !submittingDispute) {
            setDisputeTarget(null)
          }
        }}
        title={copy.dispute.dialogTitle}
        description={copy.dispute.dialogDescription}
        closeLabel={copy.dispute.closeLabel}
        preventDismiss={submittingDispute}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              data-action="cancel-dispute"
              disabled={submittingDispute}
              onClick={() => setDisputeTarget(null)}
              className="min-h-11"
            >
              {copy.dispute.cancelBtn}
            </Button>
            <Button type="button" data-action="confirm-dispute" disabled={submittingDispute} onClick={handleConfirmDispute} className="min-h-11">
              {submittingDispute ? copy.dispute.submittingBtn : copy.dispute.confirmBtn}
            </Button>
          </>
        }
      >
        {disputeTarget ? (
          <div className="space-y-4">
            <div className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <DataRow label={copy.dispute.targetLabel} value={disputeTarget.shortRef} />
              <DataRow label={copy.dispute.periodLabel} value={disputeTarget.period} />
            </div>

            {disputeSubmitError ? (
              <div
                data-dispute-submit-error=""
                role="alert"
                className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 type-caption text-danger"
              >
                {disputeSubmitError}
              </div>
            ) : null}

            <div className="flex flex-col gap-1.5">
              <label htmlFor={disputeReasonId} className="type-body-strong text-ink">
                {copy.dispute.reasonLabel}
              </label>
              <p id={disputeReasonHintId} className="type-caption text-ink-muted">
                {copy.dispute.reasonHint}
              </p>
              <textarea
                id={disputeReasonId}
                name="disputeReason"
                rows={4}
                value={disputeReason}
                placeholder={copy.dispute.reasonPlaceholder}
                aria-invalid={disputeReasonError ? 'true' : undefined}
                aria-describedby={disputeReasonError ? `${disputeReasonHintId} ${disputeReasonErrorId}` : disputeReasonHintId}
                onChange={(e) => {
                  setDisputeReason(e.target.value)
                  if (disputeReasonError) setDisputeReasonError(null)
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface p-3 text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand aria-invalid:border-danger"
              />
              {disputeReasonError ? (
                <p id={disputeReasonErrorId} role="alert" className="type-caption text-danger">
                  {disputeReasonError}
                </p>
              ) : null}
            </div>
          </div>
        ) : null}
      </Dialog>
    </div>
  )
}
