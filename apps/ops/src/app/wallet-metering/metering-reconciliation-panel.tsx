'use client'

import { type FormEvent, useId, useRef, useState } from 'react'
import { postOpsJson } from '@/components/ops-post'
import { WalletMeteringDialog } from './wallet-metering-dialog'
import {
  acknowledgeReconciliationVariance,
  buildReconciliationAckEndpoint,
  filterReconciliationItems,
  formatMinorCurrency,
  formatMinorToMajorInput,
  formatSignedBpsPercentage,
  type MeteringReconciliationItem,
  type RateLimitCalibrationStatus,
  summarizeMonthlyThirdPartyFees,
  WALLET_METERING_SNAPSHOT_ENDPOINT,
  type WalletMeteringFilterParams,
  type WalletMeteringMessages,
  type WalletMeteringSnapshot,
  type WalletValidationErrorCode,
} from './wallet-metering-model'

export interface MeteringReconciliationPanelProps {
  readonly copy: WalletMeteringMessages
  readonly snapshot: WalletMeteringSnapshot
  readonly filters: WalletMeteringFilterParams
  readonly canWrite: boolean
  readonly currentStaffId: string
  readonly currentStaffRole: string
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowProvider?: () => number
  readonly onSnapshotChange: (next: WalletMeteringSnapshot) => void
  readonly onTransferToAdjust: (item: MeteringReconciliationItem, amountMajor: string) => void
  readonly onAnnounce: (message: string) => void
  /** 给出时表示数据来自服务端：登记后重新读取。 */
  readonly onReload?: () => Promise<void>
}

function calibrationBadgeTone(status: RateLimitCalibrationStatus): string {
  if (status === 'CALIBRATED') return 'bg-ok-soft text-ok'
  if (status === 'THROTTLED') return 'bg-danger-soft text-danger'
  return 'bg-warn-soft text-warn'
}

export function MeteringReconciliationPanel({
  copy,
  snapshot,
  filters,
  canWrite,
  currentStaffId,
  currentStaffRole,
  viewportMode = 'auto',
  nowProvider,
  onSnapshotChange,
  onTransferToAdjust,
  onAnnounce,
  onReload,
}: MeteringReconciliationPanelProps) {
  const sectionHeadingId = useId()
  const feesHeadingId = useId()
  const ackNoteId = useId()
  const ackErrorId = useId()

  const [ackTarget, setAckTarget] = useState<MeteringReconciliationItem | null>(null)
  const [ackNote, setAckNote] = useState('')
  const [ackError, setAckError] = useState<WalletValidationErrorCode | null>(null)
  const [submittingAck, setSubmittingAck] = useState(false)

  const ackNoteRef = useRef<HTMLTextAreaElement>(null)

  const filteredItems = filterReconciliationItems(snapshot.reconciliationItems, filters)
  const feeSummary = summarizeMonthlyThirdPartyFees(snapshot.monthlyFeeLedger)
  const summaryCurrency = snapshot.monthlyFeeLedger[0]?.currency ?? 'USD'
  const hasProviderDisconnected = !snapshot.providerConnected || snapshot.reconciliationItems.some((item) => !item.providerConnected)

  const showDesktopTable = viewportMode !== 'mobile'
  const showMobileCards = viewportMode !== 'desktop'
  const desktopContainerClass = viewportMode === 'desktop' ? 'block' : 'hidden md:block'
  const mobileContainerClass = viewportMode === 'mobile' ? 'block' : 'md:hidden'

  async function handleAckSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!ackTarget || submittingAck) return

    const nowMs = nowProvider ? nowProvider() : Date.now()
    const ackRes = acknowledgeReconciliationVariance(ackTarget, {
      actorStaffId: currentStaffId,
      actorRole: currentStaffRole,
      note: ackNote,
      nowMs,
    })

    if (!ackRes.ok) {
      setAckError(ackRes.errorCode)
      ackNoteRef.current?.focus()
      return
    }

    setSubmittingAck(true)
    const result = await postOpsJson(buildReconciliationAckEndpoint(ackTarget.rawId), {
      reconciliationShortRef: ackTarget.shortRef,
      billingDate: ackTarget.billingDate,
      tenantShortRef: ackTarget.tenantShortRef,
      ackAuditRef: ackRes.ackAuditRef,
      note: ackRes.updatedItem.ackReason,
    })
    if (!result.ok) {
      setAckError('WRITE_REQUEST_FAILED')
      setSubmittingAck(false)
      return
    }

    if (onReload) await onReload()
    else {
      onSnapshotChange({
        ...snapshot,
        reconciliationItems: snapshot.reconciliationItems.map((item) => (item.safeKey === ackTarget.safeKey ? ackRes.updatedItem : item)),
      })
    }
    setAckTarget(null)
    setAckNote('')
    setAckError(null)
    setSubmittingAck(false)
    onAnnounce(copy.liveAnnouncer.varianceAcknowledged)
  }

  function handleTransferClick(item: MeteringReconciliationItem) {
    const absDelta = item.deltaMinor !== null ? (item.deltaMinor < 0n ? -item.deltaMinor : item.deltaMinor) : 0n
    const majorStr = formatMinorToMajorInput(absDelta, item.currency)
    onSnapshotChange({
      ...snapshot,
      reconciliationItems: snapshot.reconciliationItems.map((row) =>
        row.safeKey === item.safeKey && row.status === 'VARIANCE_ALERT' ? { ...row, status: 'ADJUSTMENT_INITIATED' } : row,
      ),
    })
    onTransferToAdjust(item, majorStr)
    onAnnounce(copy.liveAnnouncer.transferredToAdjust)
  }

  return (
    <section
      data-metering-reconciliation-panel=""
      aria-labelledby={sectionHeadingId}
      className="min-w-0 space-y-6 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="min-w-0 space-y-1">
        <h2 id={sectionHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
          {copy.metering.sectionTitle}
        </h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.metering.sectionSubtitle}</p>
      </div>

      {hasProviderDisconnected ? (
        <div
          data-provider-unconnected-banner="true"
          className="rounded-[var(--radius-control)] border border-info bg-info-soft px-4 py-3 text-xs font-medium text-info [overflow-wrap:anywhere]"
        >
          {copy.metering.providerUnconnectedNotice}
        </div>
      ) : null}

      <div data-recon-list-region="" className="min-w-0 space-y-3">
        {showDesktopTable ? (
          <div className={`${desktopContainerClass} overflow-x-auto rounded-[var(--radius-control)] border border-line`}>
            <table className="w-full min-w-full border-collapse text-left text-sm">
              <caption className="border-b border-line bg-surface-muted px-4 py-2.5 text-left text-xs font-medium text-ink-muted">
                {copy.metering.reconTableCaption}
              </caption>
              <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                <tr>
                  <th scope="col" className="px-4 py-3">
                    {copy.metering.cols.billingDate}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.metering.cols.tenant}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.metering.cols.provider}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.metering.cols.platformCost}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.metering.cols.providerUsage}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.metering.cols.variance}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.metering.cols.status}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.metering.cols.actions}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredItems.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-6 text-center text-xs text-ink-muted">
                      {copy.metering.reconEmpty}
                    </td>
                  </tr>
                ) : (
                  filteredItems.map((item) => {
                    const isUnconnected = !item.providerConnected || item.providerUsageDailyMinor === null
                    const statusTone = isUnconnected
                      ? 'bg-surface-muted text-ink-muted'
                      : item.status === 'VARIANCE_ALERT'
                        ? 'bg-danger-soft text-danger'
                        : item.status === 'VARIANCE_ACKNOWLEDGED_NO_ADJUST'
                          ? 'bg-warn-soft text-warn'
                          : 'bg-ok-soft text-ok'

                    return (
                      <tr
                        key={item.safeKey}
                        data-variance-alert={item.isVarianceAlert ? 'true' : 'false'}
                        className={item.isVarianceAlert ? 'bg-danger-soft/30 hover:bg-surface-hover' : 'hover:bg-surface-hover'}
                      >
                        <td className="px-4 py-3 tabular-nums text-ink">{item.billingDate}</td>
                        <td className="px-4 py-3 text-ink">
                          <div className="font-medium">{item.platformWide ? copy.metering.platformWideLabel : item.tenantName}</div>
                          <div className="text-xs text-ink-muted">{item.tenantShortRef}</div>
                        </td>
                        <td className="px-4 py-3 text-xs text-ink">{item.providerCode}</td>
                        <td className="px-4 py-3 font-medium tabular-nums text-ink">{formatMinorCurrency(item.costDailyMinor, item.currency)}</td>
                        <td className="px-4 py-3 tabular-nums text-ink">
                          {isUnconnected ? (
                            <span data-provider-status="PROVIDER_UNCONNECTED" className="text-xs font-medium text-ink-muted">
                              {copy.metering.providerUnconnectedLabel}
                            </span>
                          ) : (
                            formatMinorCurrency(item.providerUsageDailyMinor, item.currency)
                          )}
                        </td>
                        <td className="px-4 py-3 tabular-nums text-ink">
                          {isUnconnected ? (
                            <span className="text-xs font-medium text-ink-muted">{copy.metering.providerUnconnectedLabel}</span>
                          ) : (
                            <div>
                              <div className="font-medium">{formatMinorCurrency(item.deltaMinor ?? 0n, item.currency)}</div>
                              <div className={`text-xs font-semibold ${item.isVarianceAlert ? 'text-danger' : 'text-ink-muted'}`}>
                                {formatSignedBpsPercentage(item.varianceBps ?? 0n)}
                              </div>
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <span data-recon-status={item.status} className={`inline-flex rounded-full px-2.5 py-1 text-xs font-medium ${statusTone}`}>
                            {copy.metering.statuses[item.status]}
                          </span>
                          {item.ackAuditRef ? (
                            <div className="mt-1.5 text-xs text-ink-muted [overflow-wrap:anywhere]">
                              {copy.metering.ackAuditTrailPrefix} {item.ackAuditRef} · {item.acknowledgedAtUtc8} · {item.ackReason}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-4 py-3">
                          {canWrite && !isUnconnected && item.isVarianceAlert && item.status !== 'VARIANCE_ACKNOWLEDGED_NO_ADJUST' ? (
                            <div className="flex flex-wrap gap-2">
                              {snapshot.canAcknowledge === false ? null : (
                                <button
                                  type="button"
                                  data-recon-action="open-ack-dialog"
                                  onClick={() => {
                                    setAckTarget(item)
                                    setAckNote('')
                                    setAckError(null)
                                  }}
                                  className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover"
                                >
                                  {copy.metering.ackButton}
                                </button>
                              )}
                              {item.platformWide ? null : (
                                <button
                                  type="button"
                                  data-recon-action="transfer-to-adjust"
                                  onClick={() => handleTransferClick(item)}
                                  className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-3 py-1.5 text-xs font-medium text-on-brand hover:bg-brand-strong"
                                >
                                  {copy.metering.transferToAdjustButton}
                                </button>
                              )}
                            </div>
                          ) : (
                            <span className="text-xs text-ink-muted">—</span>
                          )}
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
        ) : null}

        {showMobileCards ? (
          <div className={`${mobileContainerClass} space-y-3`}>
            {filteredItems.map((item) => {
              const isUnconnected = !item.providerConnected || item.providerUsageDailyMinor === null
              return (
                <article
                  key={item.safeKey}
                  data-mobile-card="recon-item"
                  data-variance-alert={item.isVarianceAlert ? 'true' : 'false'}
                  className="min-w-0 space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-ink [overflow-wrap:anywhere]">
                      {item.platformWide ? copy.metering.platformWideLabel : item.tenantName}
                    </span>
                    <span className="text-xs tabular-nums text-ink-muted">{item.billingDate}</span>
                  </div>
                  <dl className="space-y-1.5 text-xs">
                    <div className="flex flex-wrap justify-between gap-2">
                      <dt className="text-ink-muted">{copy.metering.cols.platformCost}</dt>
                      <dd className="font-medium tabular-nums text-ink">{formatMinorCurrency(item.costDailyMinor, item.currency)}</dd>
                    </div>
                    <div className="flex flex-wrap justify-between gap-2">
                      <dt className="text-ink-muted">{copy.metering.cols.providerUsage}</dt>
                      <dd className="tabular-nums text-ink">
                        {isUnconnected ? (
                          <span data-provider-status="PROVIDER_UNCONNECTED">{copy.metering.providerUnconnectedLabel}</span>
                        ) : (
                          formatMinorCurrency(item.providerUsageDailyMinor, item.currency)
                        )}
                      </dd>
                    </div>
                    <div className="flex flex-wrap justify-between gap-2">
                      <dt className="text-ink-muted">{copy.metering.cols.variance}</dt>
                      <dd className="font-medium tabular-nums text-ink">
                        {isUnconnected
                          ? copy.metering.providerUnconnectedLabel
                          : `${formatMinorCurrency(item.deltaMinor ?? 0n, item.currency)} (${formatSignedBpsPercentage(item.varianceBps ?? 0n)})`}
                      </dd>
                    </div>
                  </dl>
                  {canWrite && !isUnconnected && item.isVarianceAlert && item.status !== 'VARIANCE_ACKNOWLEDGED_NO_ADJUST' ? (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {snapshot.canAcknowledge === false ? null : (
                        <button
                          type="button"
                          data-recon-action="open-ack-dialog"
                          onClick={() => {
                            setAckTarget(item)
                            setAckNote('')
                            setAckError(null)
                          }}
                          className="ui-interactive ui-press-outline inline-flex min-h-11 flex-1 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
                        >
                          {copy.metering.ackButton}
                        </button>
                      )}
                      {item.platformWide ? null : (
                        <button
                          type="button"
                          data-recon-action="transfer-to-adjust"
                          onClick={() => handleTransferClick(item)}
                          className="ui-interactive ui-press-primary inline-flex min-h-11 flex-1 items-center justify-center rounded-[var(--radius-control)] bg-brand px-3 py-2 text-xs font-medium text-on-brand hover:bg-brand-strong"
                        >
                          {copy.metering.transferToAdjustButton}
                        </button>
                      )}
                    </div>
                  ) : null}
                </article>
              )
            })}
          </div>
        ) : null}
      </div>

      {/* 第三方费用垫付与回收月表（语义 section 地标） */}
      <section data-monthly-fee-ledger="" aria-labelledby={feesHeadingId} className="min-w-0 space-y-3 border-t border-line pt-5">
        <div className="min-w-0 space-y-1">
          <h3 id={feesHeadingId} className="type-h3 text-ink [overflow-wrap:anywhere]">
            {copy.metering.monthlyFeesTitle}
          </h3>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.metering.monthlyFeesSubtitle}</p>
        </div>

        {snapshot.monthlyFeeLedger.length === 0 ? <p className="text-xs text-ink-muted">{copy.metering.monthlyFeesEmpty}</p> : null}

        {showDesktopTable ? (
          <div className={`${desktopContainerClass} overflow-x-auto rounded-[var(--radius-control)] border border-line`}>
            <table className="w-full min-w-full border-collapse text-left text-sm">
              <caption className="border-b border-line bg-surface-muted px-4 py-2.5 text-left text-xs font-medium text-ink-muted">
                {copy.metering.monthlyFeesCaption}
              </caption>
              <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                <tr>
                  <th scope="col" className="px-4 py-3">
                    {copy.metering.feeCols.periodMonth}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.metering.feeCols.channel}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.metering.feeCols.advanced}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.metering.feeCols.recovered}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.metering.feeCols.netPending}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.metering.feeCols.calibration}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.metering.feeCols.lastCalibratedAt}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {snapshot.monthlyFeeLedger.map((row) => (
                  <tr key={`${row.periodMonth}-${row.channelCode}`} className="hover:bg-surface-hover">
                    <td className="px-4 py-3 font-medium tabular-nums text-ink">{row.periodMonth}</td>
                    <td className="px-4 py-3 text-xs text-ink">{row.channelCode}</td>
                    <td className="px-4 py-3 tabular-nums text-ink">{formatMinorCurrency(row.advancedMinor, row.currency)}</td>
                    <td className="px-4 py-3 tabular-nums text-ink">{formatMinorCurrency(row.recoveredMinor, row.currency)}</td>
                    <td className="px-4 py-3 font-medium tabular-nums text-ink">{formatMinorCurrency(row.netPendingMinor, row.currency)}</td>
                    <td className="px-4 py-3">
                      <span
                        data-calibration-status={row.rateLimitCalibrationStatus}
                        className={`inline-flex rounded-full px-2.5 py-1 text-xs font-medium ${calibrationBadgeTone(row.rateLimitCalibrationStatus)}`}
                      >
                        {copy.metering.calibrationStatuses[row.rateLimitCalibrationStatus]}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs tabular-nums text-ink-muted">{row.lastCalibratedAtUtc8}</td>
                  </tr>
                ))}
              </tbody>
              {snapshot.monthlyFeeLedger.length > 0 ? (
                <tfoot className="border-t border-line-strong bg-surface-muted font-medium">
                  <tr>
                    <td colSpan={2} className="px-4 py-3 text-xs text-ink">
                      {copy.metering.feeTotalsLabel}
                    </td>
                    <td className="px-4 py-3 tabular-nums text-ink">{formatMinorCurrency(feeSummary.totalAdvancedMinor, summaryCurrency)}</td>
                    <td className="px-4 py-3 tabular-nums text-ink">{formatMinorCurrency(feeSummary.totalRecoveredMinor, summaryCurrency)}</td>
                    <td className="px-4 py-3 tabular-nums text-ink">{formatMinorCurrency(feeSummary.totalNetPendingMinor, summaryCurrency)}</td>
                    <td colSpan={2} className="px-4 py-3 text-xs text-ink-muted">
                      —
                    </td>
                  </tr>
                </tfoot>
              ) : null}
            </table>
          </div>
        ) : null}

        {showMobileCards ? (
          <div className={`${mobileContainerClass} space-y-3`}>
            {snapshot.monthlyFeeLedger.map((row) => (
              <article
                key={`${row.periodMonth}-${row.channelCode}`}
                data-mobile-card="monthly-fee"
                className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium tabular-nums text-ink">{row.periodMonth}</span>
                  <span
                    data-calibration-status={row.rateLimitCalibrationStatus}
                    className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${calibrationBadgeTone(row.rateLimitCalibrationStatus)}`}
                  >
                    {copy.metering.calibrationStatuses[row.rateLimitCalibrationStatus]}
                  </span>
                </div>
                <p className="text-xs text-ink">{row.channelCode}</p>
                <dl className="space-y-1 text-xs">
                  <div className="flex flex-wrap justify-between gap-2">
                    <dt className="text-ink-muted">{copy.metering.feeCols.advanced}</dt>
                    <dd className="tabular-nums text-ink">{formatMinorCurrency(row.advancedMinor, row.currency)}</dd>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2">
                    <dt className="text-ink-muted">{copy.metering.feeCols.recovered}</dt>
                    <dd className="tabular-nums text-ink">{formatMinorCurrency(row.recoveredMinor, row.currency)}</dd>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2">
                    <dt className="text-ink-muted">{copy.metering.feeCols.netPending}</dt>
                    <dd className="font-medium tabular-nums text-ink">{formatMinorCurrency(row.netPendingMinor, row.currency)}</dd>
                  </div>
                </dl>
              </article>
            ))}
          </div>
        ) : null}
      </section>

      <WalletMeteringDialog
        id="recon-ack-variance-dialog"
        open={ackTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setAckTarget(null)
            setAckError(null)
          }
        }}
        title={copy.metering.ackDialog.title}
        description={copy.metering.ackDialog.description}
        closeLabel={copy.metering.ackDialog.closeLabel}
        preventDismiss={submittingAck}
        viewportMode={viewportMode}
      >
        <form
          method="POST"
          action={ackTarget ? buildReconciliationAckEndpoint(ackTarget.safeKey) : WALLET_METERING_SNAPSHOT_ENDPOINT}
          aria-labelledby="recon-ack-variance-dialog-title"
          noValidate
          onSubmit={handleAckSubmit}
          className="space-y-4"
        >
          <div className="min-w-0 space-y-1">
            <label htmlFor={ackNoteId} className="block text-xs font-medium text-ink">
              {copy.metering.ackDialog.noteLabel}
            </label>
            <textarea
              ref={ackNoteRef}
              id={ackNoteId}
              name="ackNote"
              rows={3}
              required
              minLength={4}
              maxLength={500}
              value={ackNote}
              placeholder={copy.metering.ackDialog.notePlaceholder}
              aria-invalid={ackError ? 'true' : 'false'}
              aria-describedby={ackError ? ackErrorId : undefined}
              onChange={(e) => {
                setAckNote(e.target.value)
                if (ackError) setAckError(null)
              }}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
            />
          </div>

          {ackError ? (
            <p
              id={ackErrorId}
              role="alert"
              data-ack-error={ackError}
              className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger [overflow-wrap:anywhere]"
            >
              {copy.wallet.errors[ackError]}
            </p>
          ) : null}

          <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:items-center sm:justify-end">
            <button
              type="button"
              disabled={submittingAck}
              onClick={() => setAckTarget(null)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.metering.ackDialog.cancelButton}
            </button>
            <button
              type="submit"
              disabled={submittingAck}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-50"
            >
              {copy.metering.ackDialog.confirmButton}
            </button>
          </div>
        </form>
      </WalletMeteringDialog>
    </section>
  )
}
