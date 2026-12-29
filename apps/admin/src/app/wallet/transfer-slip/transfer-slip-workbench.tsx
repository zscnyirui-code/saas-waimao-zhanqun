'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { BankBlockedNotice, WalletCurrencyChoice } from '@/components/wallet-currency-choice'
import { minimumTopupText } from '@/lib/min-topup'
import { cn } from '@/lib/utils'
import {
  bankBlockedReason,
  fetchUnopenedCurrencyOptions,
  preselectedCurrency,
  serverBankRefusal,
  type WalletCurrencyOption,
} from '@/lib/wallet-currency-choice'
import { formatExactMicros } from '../exact-amount'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { TransferSlipDrawerDialog } from './transfer-slip-drawer-dialog'
import {
  canSubmitTransferSlip,
  formatMinorUnitsBigInt,
  formatScaledMinorBigInt,
  formatWalletTimestamp,
  redactRawUuids,
  resolveTransferSlipReceiptFromHttp,
  resolveWalletRatesFromHttp,
  resolveWalletSummaryFromHttp,
  type TransferSlipFieldKey,
  type TransferSlipFileCandidate,
  type TransferSlipReceipt,
  validateTransferSlipDraft,
  WALLET_TRANSFER_SLIP_ENDPOINTS,
  type WalletCurrency,
  type WalletRatesSnapshot,
  type WalletSummarySnapshot,
  type WalletTransferAccountSummary,
} from './transfer-slip-model'

export interface TransferSlipWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly accountSummary: WalletTransferAccountSummary
  readonly initialSummary?: WalletSummarySnapshot | null
  readonly initialRates?: WalletRatesSnapshot | null
  readonly initialRecordedSlips?: readonly RecordedSlipItem[]
  readonly priceListPublished?: boolean | undefined
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
}

export interface RecordedSlipItem {
  readonly receiptRef: string
  readonly slipReferenceNo: string
  readonly state: 'pending' | 'matched'
  readonly currency: WalletCurrency
  readonly amountMinor: bigint
}

const INITIAL_UNCONNECTED_SUMMARY: WalletSummarySnapshot = {
  status: 'unconnected',
  reasonCode: 'NOT_CONNECTED',
  actorRole: null,
}

const INITIAL_UNCONNECTED_RATES: WalletRatesSnapshot = {
  status: 'unconnected',
  reasonCode: 'NOT_CONNECTED',
}

export function TransferSlipWorkbench({
  locale,
  accountSummary,
  initialSummary = null,
  initialRates = null,
  initialRecordedSlips = [],
  priceListPublished,
  autoFetch = true,
  viewportMode = 'auto',
}: TransferSlipWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages

  const safeWorkspaceRef = redactRawUuids(accountSummary.workspaceShortRef, 'ORG')
  const safeAccountRef = redactRawUuids(accountSummary.accountShortRef, 'ACT')

  const [summary, setSummary] = useState<WalletSummarySnapshot>(() => initialSummary ?? INITIAL_UNCONNECTED_SUMMARY)
  // 钱包开户后币种锁定：概览读到后表单默认用它
  const [pickedCurrency, setCurrency] = useState<WalletCurrency | null>(null)
  // before the wallet exists the first slip fixes its currency: only a payable and usable one is offered as selected
  const [unopened, setUnopened] = useState<readonly WalletCurrencyOption[] | null>(null)
  const preferred: WalletCurrency = locale === 'en' ? 'USD' : 'CNY'
  const chosen = unopened ? (pickedCurrency ?? preselectedCurrency(unopened, preferred)) : null
  const currency: WalletCurrency = chosen ?? pickedCurrency ?? (summary.status === 'ready' ? summary.currency : preferred)
  const currencyUnchosen = unopened !== null && chosen === null
  const [refusal, setRefusal] = useState<{ currency: string; text: string } | null>(null)
  const bankBlocked = bankBlockedReason(unopened, chosen, locale) ?? (refusal?.currency === currency ? refusal.text : null)
  const [rates, setRates] = useState<WalletRatesSnapshot>(() => initialRates ?? INITIAL_UNCONNECTED_RATES)
  const [isRefreshing, setIsRefreshing] = useState<boolean>(() => Boolean(autoFetch && (!initialSummary || !initialRates)))
  const [selectedRateVersion, setSelectedRateVersion] = useState<string | null>(() =>
    initialRates?.status === 'ready' ? (initialRates.schedules[0]?.version ?? null) : null,
  )

  const [dialogOpen, setDialogOpen] = useState(false)
  const [amountMajor, setAmountMajor] = useState('')
  const [payerAccountName, setPayerAccountName] = useState('')
  const [slipReferenceNo, setSlipReferenceNo] = useState('')
  const [voucherFile, setVoucherFile] = useState<TransferSlipFileCandidate | null>(null)
  const [voucherCode, setVoucherCode] = useState('')
  const [touchedFields, setTouchedFields] = useState<Partial<Record<TransferSlipFieldKey, boolean>>>({})
  const [validationAttempted, setValidationAttempted] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<TransferSlipFieldKey, string>>>({})
  const [submitErrorCode, setSubmitErrorCode] = useState<string | null>(null)
  const [submitForbidden, setSubmitForbidden] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)

  const [latestReceipt, setLatestReceipt] = useState<TransferSlipReceipt | null>(null)
  const [recordedSlips, setRecordedSlips] = useState<readonly RecordedSlipItem[]>(initialRecordedSlips)

  const triggerButtonRef = useRef<HTMLButtonElement>(null)
  const submittingLockRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadWalletData = useCallback(async (activeAccount: WalletTransferAccountSummary) => {
    setIsRefreshing(true)
    const [summaryOutcome, ratesOutcome] = await Promise.allSettled([
      fetch(WALLET_TRANSFER_SLIP_ENDPOINTS.summary, {
        method: 'GET',
        headers: { accept: 'application/json' },
      }),
      fetch(WALLET_TRANSFER_SLIP_ENDPOINTS.rates, {
        method: 'GET',
        headers: { accept: 'application/json' },
      }),
    ])

    let nextSummary: WalletSummarySnapshot = {
      status: 'error',
      actorRole: activeAccount.actorRole,
    }
    if (summaryOutcome.status === 'fulfilled') {
      let body: unknown = null
      try {
        body = await summaryOutcome.value.json()
      } catch {
        body = null
      }
      const noWallet = (body as { walletOpened?: unknown } | null)?.walletOpened === false
      setUnopened(noWallet ? await fetchUnopenedCurrencyOptions() : null)
      nextSummary = resolveWalletSummaryFromHttp(summaryOutcome.value.status, body, activeAccount.actorRole)
    }

    let nextRates: WalletRatesSnapshot = { status: 'error' }
    if (ratesOutcome.status === 'fulfilled') {
      let body: unknown = null
      try {
        body = await ratesOutcome.value.json()
      } catch {
        body = null
      }
      nextRates = resolveWalletRatesFromHttp(ratesOutcome.value.status, body)
    }

    if (!mountedRef.current) return
    setSummary(nextSummary)
    setRates(nextRates)
    if (nextRates.status === 'ready') {
      setSelectedRateVersion((prev) => {
        if (prev && nextRates.schedules.some((item) => item.version === prev)) return prev
        return nextRates.schedules[0]?.version ?? null
      })
    }
    setIsRefreshing(false)
  }, [])

  useEffect(() => {
    if (!autoFetch || (initialSummary && initialRates)) return
    setSubmitForbidden(false)
    void loadWalletData(accountSummary)
  }, [accountSummary, autoFetch, initialRates, initialSummary, loadWalletData])

  const currentDraftValidation = useMemo(
    () =>
      validateTransferSlipDraft({
        amountMajor,
        currency,
        payerAccountName,
        slipReferenceNo,
        voucherFile,
        voucherCode,
      }),
    [amountMajor, currency, payerAccountName, slipReferenceNo, voucherCode, voucherFile],
  )

  const liveFieldErrors = currentDraftValidation.ok ? {} : currentDraftValidation.fieldErrors

  const effectiveRole = summary.status !== 'forbidden' && summary.actorRole ? summary.actorRole : accountSummary.actorRole
  const serverForbidden = summary.status === 'forbidden' || submitForbidden
  const maySubmitSlip = canSubmitTransferSlip(effectiveRole, serverForbidden)

  const handleOpenDialog = () => {
    if (!maySubmitSlip) return
    setSubmitErrorCode(null)
    setDialogOpen(true)
  }

  const handleCloseDialog = useCallback(() => {
    if (submittingLockRef.current) return
    setDialogOpen(false)
  }, [])

  const handleFieldBlur = useCallback(
    (field: TransferSlipFieldKey) => {
      setTouchedFields((prev) => ({ ...prev, [field]: true }))
      setFieldErrors(liveFieldErrors)
    },
    [liveFieldErrors],
  )

  const handleSubmitSlip = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submittingLockRef.current || !maySubmitSlip || currencyUnchosen || bankBlocked) return

    setValidationAttempted(true)
    const validation = validateTransferSlipDraft({
      amountMajor,
      currency,
      payerAccountName,
      slipReferenceNo,
      voucherFile,
      voucherCode,
    })

    if (!validation.ok) {
      setFieldErrors(validation.fieldErrors)
      return
    }

    setFieldErrors({})
    setSubmitErrorCode(null)
    submittingLockRef.current = true
    setIsSubmitting(true)

    try {
      let fileContentBase64: string | undefined
      if (voucherFile?.rawFile && typeof voucherFile.rawFile.arrayBuffer === 'function') {
        const ab = await voucherFile.rawFile.arrayBuffer()
        const bytes = new Uint8Array(ab)
        if (bytes.byteLength > 0) {
          let binary = ''
          const chunkSize = 0x8000
          for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
            binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
          }
          fileContentBase64 = btoa(binary)
        }
      }

      const response = await fetch(WALLET_TRANSFER_SLIP_ENDPOINTS.transferSlips, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          amountMinor: validation.payload.amountMinorString,
          currency: validation.payload.currency,
          payerAccountName: validation.payload.payerAccountName,
          slipReferenceNo: validation.payload.slipReferenceNo,
          fileName: validation.payload.fileName,
          fileMimeType: validation.payload.fileMimeType,
          fileSizeBytes: validation.payload.fileSizeBytes,
          ...(fileContentBase64 ? { fileContentBase64 } : {}),
          voucherCode: validation.payload.voucherCode,
        }),
      })

      let rawBody: unknown = null
      try {
        rawBody = await response.json()
      } catch {
        rawBody = null
      }

      const outcome = resolveTransferSlipReceiptFromHttp(response.status, rawBody, validation.payload)
      if (!mountedRef.current) return

      if (!outcome.ok) {
        const refused = serverBankRefusal(rawBody, currency, locale)
        if (refused) {
          setRefusal({ currency, text: refused })
        } else if (outcome.reason === 'FORBIDDEN') {
          setSubmitForbidden(true)
          setSubmitErrorCode('SUBMIT_FORBIDDEN')
        } else if (outcome.reason === 'UNCONNECTED') {
          setSubmitErrorCode('SUBMIT_UNCONNECTED')
        } else if (outcome.reason === 'VIRUS_FOUND') {
          setSubmitErrorCode('SUBMIT_VIRUS_FOUND')
        } else if (outcome.reason === 'FILE_REFUSED') {
          setSubmitErrorCode('SUBMIT_FILE_REFUSED')
        } else {
          setSubmitErrorCode('SUBMIT_SERVER_ERROR')
        }
        submittingLockRef.current = false
        setIsSubmitting(false)
        return
      }

      const receipt = outcome.receipt
      setLatestReceipt(receipt)
      setRecordedSlips((prev) => {
        if (receipt.state === 'pending') {
          const filtered = prev.filter((item) => item.receiptRef !== receipt.receiptRef)
          return [
            {
              receiptRef: receipt.receiptRef,
              slipReferenceNo: receipt.slipReferenceNo,
              state: 'pending',
              currency: receipt.currency,
              amountMinor: receipt.submittedAmountMinor,
            },
            ...filtered,
          ]
        }
        if (receipt.state === 'matched') {
          const filtered = prev.filter((item) => item.receiptRef !== receipt.receiptRef)
          return [
            {
              receiptRef: receipt.receiptRef,
              slipReferenceNo: receipt.slipReferenceNo,
              state: 'matched',
              currency: receipt.currency,
              amountMinor: receipt.creditedAmountMinor,
            },
            ...filtered,
          ]
        }
        if (prev.some((item) => item.receiptRef === receipt.originalRecordRef)) {
          return prev
        }
        return [
          ...prev,
          {
            receiptRef: receipt.originalRecordRef,
            slipReferenceNo: receipt.slipReferenceNo,
            state: 'pending',
            currency: receipt.currency,
            amountMinor: receipt.submittedAmountMinor,
          },
        ]
      })

      setAmountMajor('')
      setPayerAccountName('')
      setSlipReferenceNo('')
      setVoucherFile(null)
      setVoucherCode('')
      setTouchedFields({})
      setValidationAttempted(false)
      setFieldErrors({})
      setSubmitErrorCode(null)
      submittingLockRef.current = false
      setIsSubmitting(false)
      setDialogOpen(false)
    } catch {
      if (!mountedRef.current) return
      setSubmitErrorCode('SUBMIT_SERVER_ERROR')
      submittingLockRef.current = false
      setIsSubmitting(false)
    }
  }

  const activeSchedule = rates.status === 'ready' ? (rates.schedules.find((item) => item.version === selectedRateVersion) ?? rates.schedules[0] ?? null) : null

  const summaryUpdatedText = summary.status === 'ready' ? formatWalletTimestamp(summary.updatedAtIso, locale) : null

  const summaryBannerInfo: { readonly code: string; readonly message: string; readonly tone: 'warn' | 'danger' } | null =
    summary.status === 'unconnected'
      ? {
          code: summary.reasonCode,
          message: copy.summary.unconnectedReasons[summary.reasonCode],
          tone: 'warn',
        }
      : summary.status === 'forbidden'
        ? {
            code: 'FORBIDDEN',
            message: copy.summary.unconnectedReasons.FORBIDDEN,
            tone: 'warn',
          }
        : summary.status === 'error'
          ? {
              code: 'ERROR',
              message: copy.summary.unconnectedReasons.ERROR,
              tone: 'danger',
            }
          : null

  const missingHint = summary.status === 'unconnected' && summary.reasonCode === 'NO_WALLET' ? copy.summary.noWalletCardHint : copy.summary.unconnectedCardHint
  // the page never lists prices itself (its rates call answers exchange rates), so it says where they are
  const noRates = priceListPublished === false ? copy.rates.noPriceList : priceListPublished ? copy.rates.priceListElsewhere : copy.rates.unconnectedNotice

  const summaryCards = [
    {
      key: 'available' as const,
      title: copy.summary.cards.available.title,
      value:
        summary.status !== 'ready'
          ? copy.summary.unconnectedPlaceholder
          : summary.availableMicros
            ? formatExactMicros(summary.availableMicros, locale, summary.currency)
            : formatMinorUnitsBigInt(summary.availableMinor, summary.currency, locale),
      hint: summary.status === 'ready' ? copy.summary.cards.available.connectedHint : missingHint,
    },
    {
      key: 'frozen' as const,
      title: copy.summary.cards.frozen.title,
      value: summary.status === 'ready' ? formatMinorUnitsBigInt(summary.frozenMinor, summary.currency, locale) : copy.summary.unconnectedPlaceholder,
      hint: summary.status === 'ready' ? copy.summary.cards.frozen.connectedHint : missingHint,
    },
    {
      key: 'monthly-used' as const,
      title: copy.summary.cards.monthlyUsed.title,
      value:
        summary.status !== 'ready'
          ? copy.summary.unconnectedPlaceholder
          : summary.monthlyUsedMicros
            ? formatExactMicros(summary.monthlyUsedMicros, locale, summary.currency)
            : formatMinorUnitsBigInt(summary.monthlyUsedMinor, summary.currency, locale),
      hint: summary.status === 'ready' ? copy.summary.cards.monthlyUsed.connectedHint : missingHint,
    },
  ]

  const isMobileForced = viewportMode === 'mobile'

  return (
    <div data-wallet-transfer-slip-workbench="" className="min-w-0 space-y-6">
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface px-4 py-3 shadow-[var(--shadow-card)]">
        <div className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2">
          <div className="min-w-0">
            <span className="type-caption text-ink-muted">{copy.workspaceBar.workspaceLabel}：</span>
            <span className="font-mono type-body-strong text-ink">{safeWorkspaceRef}</span>
          </div>
          <div className="min-w-0">
            <span className="type-caption text-ink-muted">{copy.workspaceBar.accountLabel}：</span>
            <span className="font-mono type-body-strong text-ink">{safeAccountRef}</span>
          </div>
          <div className="min-w-0">
            <span className="type-caption text-ink-muted">{copy.workspaceBar.roleLabel}：</span>
            <span className="inline-flex items-center rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 type-caption font-medium text-brand">
              {copy.roles[effectiveRole]}
            </span>
          </div>
        </div>

        <Button
          type="button"
          variant="outline"
          data-action="refresh-wallet-data"
          disabled={isRefreshing}
          onClick={() => void loadWalletData(accountSummary)}
          className="ui-press-outline min-h-11"
        >
          {isRefreshing ? copy.workspaceBar.refreshingAction : copy.workspaceBar.refreshAction}
        </Button>
      </section>

      <div data-layout-grid="" className={cn('grid min-w-0 gap-6', isMobileForced ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-12')}>
        <div className={cn('min-w-0 space-y-6', !isMobileForced && 'lg:col-span-7')}>
          <section
            data-section="wallet-summary"
            className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 space-y-1">
                <h2 className="type-h2 text-ink">{copy.summary.heading}</h2>
                <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.summary.description}</p>
              </div>
              {summaryUpdatedText ? (
                <p className="type-caption text-ink-muted tabular-nums">
                  {copy.summary.updatedAtLabel}：<ReaderTime value={summaryUpdatedText} />
                </p>
              ) : null}
            </div>

            {summaryBannerInfo ? (
              <div
                role={summaryBannerInfo.tone === 'danger' ? 'alert' : 'status'}
                data-summary-unconnected-reason=""
                data-unconnected-code={summaryBannerInfo.code}
                className={cn(
                  'flex items-start gap-3 rounded-[var(--radius-control)] border px-4 py-3',
                  summaryBannerInfo.tone === 'danger' ? 'border-danger/30 bg-danger-soft text-danger' : 'border-warn/30 bg-warn-soft text-warn',
                )}
              >
                <span aria-hidden="true" className="mt-0.5 shrink-0">
                  <Icon name="alertTriangle" size={16} />
                </span>
                <p className="min-w-0 flex-1 type-body-strong [overflow-wrap:anywhere]">{summaryBannerInfo.message}</p>
              </div>
            ) : null}

            <div className={cn('grid min-w-0 gap-4', isMobileForced ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-3')}>
              {summaryCards.map((card) => (
                <article
                  key={card.key}
                  data-summary-card={card.key}
                  className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                >
                  <h3 className="type-caption font-medium text-ink-muted">{card.title}</h3>
                  <p data-summary-value="" className="type-metric text-ink [overflow-wrap:anywhere]">
                    {card.value}
                  </p>
                  <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{card.hint}</p>
                </article>
              ))}
            </div>
          </section>

          <section
            data-section="wallet-rates"
            className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="min-w-0 space-y-1">
              <h2 className="type-h2 text-ink">{copy.rates.heading}</h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.rates.description}</p>
            </div>

            {rates.status === 'ready' && activeSchedule ? (
              <div className="min-w-0 space-y-3">
                <fieldset className="m-0 flex min-w-0 flex-wrap items-center gap-2 border-0 p-0">
                  <legend className="sr-only">{copy.rates.versionSelectorLabel}</legend>
                  {rates.schedules.map((sched) => {
                    const selected = sched.version === activeSchedule.version
                    return (
                      <button
                        key={sched.version}
                        type="button"
                        data-rate-version-select={sched.version}
                        aria-pressed={selected}
                        onClick={() => setSelectedRateVersion(sched.version)}
                        className={cn(
                          'ui-interactive inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border px-3.5 py-2 type-body-strong',
                          selected ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink',
                        )}
                      >
                        <span className="font-mono">{sched.version}</span>
                        <span className="rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 type-caption text-ink-muted">
                          {sched.isActive ? copy.rates.activeVersionTag : copy.rates.archivedVersionTag}
                        </span>
                      </button>
                    )
                  })}
                </fieldset>

                <div className="w-full min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line">
                  <table data-table="wallet-rates" className="w-full min-w-0 border-collapse text-left">
                    <caption className="border-b border-line bg-surface-muted px-4 py-2.5 text-left type-caption text-ink-muted">
                      {copy.rates.captionPrefix}
                      <span className="font-mono font-medium text-ink">{activeSchedule.version}</span>
                      {copy.rates.captionEffectivePrefix}
                      <span className="tabular-nums">
                        <ReaderTime value={formatWalletTimestamp(activeSchedule.effectiveFromIso, locale) ?? activeSchedule.effectiveFromIso} />
                      </span>
                    </caption>
                    <thead className="border-b border-line bg-canvas">
                      <tr>
                        <th scope="col" className="px-4 py-3 type-caption font-semibold text-ink-muted">
                          {copy.rates.columns.category}
                        </th>
                        <th scope="col" className="px-4 py-3 type-caption font-semibold text-ink-muted">
                          {copy.rates.columns.billingUnit}
                        </th>
                        <th scope="col" className="px-4 py-3 type-caption font-semibold text-ink-muted">
                          {copy.rates.columns.unitPrice}
                        </th>
                        <th scope="col" className="px-4 py-3 type-caption font-semibold text-ink-muted">
                          {copy.rates.columns.effectiveFrom}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line bg-surface">
                      {activeSchedule.rows.map((row) => (
                        <tr key={row.rowId} data-rate-row={row.rowId} className="hover:bg-surface-hover">
                          <td className="px-4 py-3 type-body-strong text-ink [overflow-wrap:anywhere]">{row.category}</td>
                          <td className="px-4 py-3 type-body text-ink-muted [overflow-wrap:anywhere]">{row.billingUnit}</td>
                          <td className="px-4 py-3 font-mono type-body-strong text-ink tabular-nums">
                            {formatScaledMinorBigInt(row.unitPriceMinor, row.currency, locale, row.priceScale)}
                          </td>
                          <td className="px-4 py-3 type-caption text-ink-muted tabular-nums">
                            <ReaderTime value={formatWalletTimestamp(row.effectiveFromIso, locale) ?? row.effectiveFromIso} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : rates.status === 'error' ? (
              <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 type-body text-danger">
                {copy.rates.errorNotice}
              </div>
            ) : (
              <div
                data-rates-unconnected=""
                className="rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-3 type-body text-ink-muted [overflow-wrap:anywhere]"
              >
                {noRates}
              </div>
            )}
          </section>
        </div>

        <div className={cn('min-w-0 space-y-6', !isMobileForced && 'lg:col-span-5')}>
          <section
            data-section="transfer-slip-action"
            className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="min-w-0 space-y-1">
              <h2 className="type-h2 text-ink">{copy.transferAction.heading}</h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.transferAction.description}</p>
            </div>

            {maySubmitSlip ? (
              <>
                <Button
                  ref={triggerButtonRef}
                  type="button"
                  data-action="open-transfer-slip-dialog"
                  onClick={handleOpenDialog}
                  className="ui-press-primary min-h-11 w-full sm:w-auto"
                >
                  {copy.transferAction.openButton}
                </Button>

                <TransferSlipDrawerDialog
                  open={dialogOpen}
                  viewportMode={viewportMode}
                  copy={copy.dialog}
                  belowMinimumText={minimumTopupText(currency, locale)}
                  currencyChoice={
                    unopened ? (
                      <>
                        <WalletCurrencyChoice options={unopened} value={chosen} onChange={setCurrency} locale={locale} disabled={isSubmitting} />
                        <BankBlockedNotice text={bankBlocked} />
                      </>
                    ) : null
                  }
                  submitBlocked={currencyUnchosen || bankBlocked !== null}
                  returnFocusRef={triggerButtonRef}
                  amountMajor={amountMajor}
                  currency={currency}
                  payerAccountName={payerAccountName}
                  slipReferenceNo={slipReferenceNo}
                  voucherFile={voucherFile}
                  voucherCode={voucherCode}
                  touchedFields={touchedFields}
                  validationAttempted={validationAttempted}
                  fieldErrors={Object.keys(fieldErrors).length > 0 ? fieldErrors : liveFieldErrors}
                  submitErrorCode={submitErrorCode}
                  isSubmitting={isSubmitting}
                  onAmountChange={setAmountMajor}
                  onCurrencyChange={setCurrency}
                  onPayerAccountChange={setPayerAccountName}
                  onSlipReferenceChange={setSlipReferenceNo}
                  onVoucherFileChange={setVoucherFile}
                  onVoucherCodeChange={setVoucherCode}
                  onFieldBlur={handleFieldBlur}
                  onClose={handleCloseDialog}
                  onSubmit={(e) => void handleSubmitSlip(e)}
                />
              </>
            ) : (
              <div
                role="note"
                data-permission-boundary="readonly"
                className="space-y-1.5 rounded-[var(--radius-control)] border border-info/30 bg-info-soft px-4 py-3"
              >
                <p className="type-body-strong text-info">{copy.transferAction.readonlyTitle}</p>
                <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.transferAction.readonlyNotice}</p>
              </div>
            )}
          </section>

          <section
            data-section="online-direct-topup"
            className="min-w-0 space-y-2.5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="type-h3 text-ink">{copy.onlineTopup.heading}</h2>
              <span className="inline-flex items-center rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 type-caption font-medium text-ink-muted">
                {copy.onlineTopup.badge}
              </span>
            </div>
            <p className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5 type-body text-ink-muted [overflow-wrap:anywhere]">
              {copy.onlineTopup.notice}
            </p>
          </section>

          <section
            data-section="transfer-slip-receipt"
            className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <h2 className="type-h2 text-ink">{copy.receipt.heading}</h2>

            {latestReceipt?.state === 'pending' ? (
              <article
                data-receipt-card=""
                data-receipt-state="pending"
                className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-info/30 bg-info-soft p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-surface px-2.5 py-0.5 type-caption font-semibold text-info">
                    <Icon name="clock" size={14} />
                    {copy.receipt.pending.badge}
                  </span>
                </div>
                <h3 className="type-h3 font-semibold text-ink">{copy.receipt.pending.title}</h3>
                <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.receipt.pending.summary}</p>
                <dl className="grid min-w-0 grid-cols-1 gap-2 border-t border-line pt-3 sm:grid-cols-2">
                  <div className="min-w-0">
                    <dt className="type-caption text-ink-muted">{copy.receipt.pending.receiptRefLabel}</dt>
                    <dd data-receipt-ref="" className="font-mono type-body-strong text-ink [overflow-wrap:anywhere]">
                      {latestReceipt.receiptRef}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="type-caption text-ink-muted">{copy.receipt.pending.slipRefLabel}</dt>
                    <dd className="font-mono type-body text-ink [overflow-wrap:anywhere]">{latestReceipt.slipReferenceNo}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="type-caption text-ink-muted">{copy.receipt.pending.amountLabel}</dt>
                    <dd className="type-body-strong text-ink tabular-nums">
                      {formatMinorUnitsBigInt(latestReceipt.submittedAmountMinor, latestReceipt.currency, locale)}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="type-caption text-ink-muted">{copy.receipt.pending.slaLabel}</dt>
                    <dd data-receipt-sla="" className="type-body-strong text-ink [overflow-wrap:anywhere]">
                      {copy.receipt.pending.slaValuePrefix}
                      {latestReceipt.reviewSlaHours}
                      {copy.receipt.pending.slaValueSuffix}
                    </dd>
                  </div>
                </dl>
              </article>
            ) : latestReceipt?.state === 'duplicate' ? (
              <article
                data-receipt-card=""
                data-receipt-state="duplicate"
                className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-surface px-2.5 py-0.5 type-caption font-semibold text-warn">
                    <Icon name="alertTriangle" size={14} />
                    {copy.receipt.duplicate.badge}
                  </span>
                </div>
                <h3 className="type-h3 font-semibold text-ink">{copy.receipt.duplicate.title}</h3>
                <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.receipt.duplicate.summary}</p>
                {latestReceipt.amountDiffers ? (
                  <p data-duplicate-amount-differs="" className="type-body-strong text-warn [overflow-wrap:anywhere]">
                    {copy.receipt.duplicate.amountDiffers}
                  </p>
                ) : null}
                {latestReceipt.slipKeptFirst ? (
                  <p data-slip-kept-first="" className="type-body-strong text-warn [overflow-wrap:anywhere]">
                    {copy.receipt.duplicate.slipKeptFirst}
                  </p>
                ) : null}
                <dl className="grid min-w-0 grid-cols-1 gap-2 border-t border-line pt-3">
                  <div className="min-w-0">
                    <dt className="type-caption text-ink-muted">{copy.receipt.duplicate.slipRefLabel}</dt>
                    <dd className="font-mono type-body text-ink [overflow-wrap:anywhere]">{latestReceipt.slipReferenceNo}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="type-caption text-ink-muted">{copy.receipt.duplicate.originalRefLabel}</dt>
                    <dd className="min-w-0">
                      <a
                        data-duplicate-original-ref=""
                        href={latestReceipt.originalRecordAnchor}
                        className="ui-interactive inline-flex min-h-11 items-center gap-1.5 font-mono type-body-strong text-brand underline underline-offset-4"
                      >
                        <span>{latestReceipt.originalRecordRef}</span>
                        <span className="font-sans type-caption">({copy.receipt.duplicate.jumpToOriginal})</span>
                      </a>
                    </dd>
                  </div>
                </dl>
              </article>
            ) : latestReceipt?.state === 'matched' ? (
              <article
                data-receipt-card=""
                data-receipt-state="matched"
                className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-surface px-2.5 py-0.5 type-caption font-semibold text-ok">
                    <Icon name="check" size={14} />
                    {copy.receipt.matched.badge}
                  </span>
                </div>
                <h3 className="type-h3 font-semibold text-ink">{copy.receipt.matched.title}</h3>
                <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.receipt.matched.summary}</p>
                <dl className="grid min-w-0 grid-cols-1 gap-2 border-t border-line pt-3 sm:grid-cols-2">
                  <div className="min-w-0">
                    <dt className="type-caption text-ink-muted">{copy.receipt.matched.ledgerNoLabel}</dt>
                    <dd data-matched-ledger-no="" className="font-mono type-body-strong text-ink [overflow-wrap:anywhere]">
                      {latestReceipt.ledgerEntryNo}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="type-caption text-ink-muted">{copy.receipt.matched.creditedAmountLabel}</dt>
                    <dd data-matched-amount="" className="type-body-strong text-ink tabular-nums">
                      {formatMinorUnitsBigInt(latestReceipt.creditedAmountMinor, latestReceipt.currency, locale)}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="type-caption text-ink-muted">{copy.receipt.matched.creditedAtLabel}</dt>
                    <dd data-matched-at="" className="type-body text-ink tabular-nums [overflow-wrap:anywhere]">
                      <ReaderTime value={formatWalletTimestamp(latestReceipt.creditedAtIso, locale) ?? latestReceipt.creditedAtIso} />
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="type-caption text-ink-muted">{copy.receipt.matched.slipRefLabel}</dt>
                    <dd className="font-mono type-body text-ink [overflow-wrap:anywhere]">{latestReceipt.slipReferenceNo}</dd>
                  </div>
                </dl>
              </article>
            ) : recordedSlips.length === 0 ? (
              <p className="rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-3 type-body text-ink-muted [overflow-wrap:anywhere]">
                {copy.receipt.emptyHint}
              </p>
            ) : null}

            {recordedSlips.length > 0 ? (
              <div className="min-w-0 space-y-2 border-t border-line pt-3">
                <h3 className="type-caption font-semibold text-ink-muted">{copy.receipt.history.heading}</h3>
                <ul className="min-w-0 space-y-2">
                  {recordedSlips.map((record) => (
                    <li
                      key={record.receiptRef}
                      id={`slip-record-${record.receiptRef}`}
                      data-recorded-slip-ref={record.receiptRef}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <p className="font-mono type-body-strong text-ink">{record.receiptRef}</p>
                        <p className="font-mono type-caption text-ink-muted [overflow-wrap:anywhere]">{record.slipReferenceNo}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="type-body-strong text-ink tabular-nums">{formatMinorUnitsBigInt(record.amountMinor, record.currency, locale)}</span>
                        <span
                          className={cn(
                            'rounded-[var(--radius-pill)] px-2 py-0.5 type-caption font-medium',
                            record.state === 'matched' ? 'bg-ok-soft text-ok' : 'bg-info-soft text-info',
                          )}
                        >
                          {record.state === 'matched' ? copy.receipt.history.stateMatched : copy.receipt.history.statePending}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  )
}
