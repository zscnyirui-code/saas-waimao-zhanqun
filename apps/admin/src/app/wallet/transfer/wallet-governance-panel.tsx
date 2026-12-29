'use client'

import { LocalTime } from '@/components/local-time'
import { BankBlockedNotice, currencyOptionLabel, NoUsableCurrencyNotice } from '@/components/wallet-currency-choice'
import { certificateStatement } from '@/lib/certificate-service'
import { bankBlockedReason, serverBankRefusal } from '@/lib/wallet-currency-choice'
import type { WalletCurrencyOption } from '@/server/wallet-currency'
// 钱包转账水单凭证预检、月度预算冻结阈值与单次超额授权面板（MWG: dialog, forms, accessibility）。
// 严守 Tokens v2 零硬编码色值、全交互控件 min-h-11（>=44px）、1440px/390px 零横向溢出、核销前零虚增余额与零虚构费率。

import { isWalletCurrency } from '@platform/core'
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { type FormEvent, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { Dialog } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { isBelowMinimumTopup, minimumTopupText } from '@/lib/min-topup'
import { formatExactMicros } from '../exact-amount'
import { slipFileToBase64 } from '../slip-base64'
import { formatMinorAmount } from '../topup/wallet-topup-model'
import { parseWalletCurrency } from '../transfer-slip/transfer-slip-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  type BudgetHealthStatus,
  evaluateBatchOverrunGate,
  evaluateMonthlyBudget,
  FREE_BASELINE_ITEM_IDS,
  formatCentsToCny,
  formatCentsToPlainYuan,
  METERED_RATE_ITEM_IDS,
  normalizePersistedTransferReceipt,
  type PlatformBeneficiaryAccount,
  parseCnyYuanToCents,
  resolveIdempotentSlipSubmission,
  type SingleOverrunGrant,
  TRANSFER_CHECKLIST_IDS,
  type TransferSlipFileCandidate,
  type TransferSlipReceipt,
  validateRemittanceRef,
  validateTransferSlipFile,
} from './wallet-governance-model'

export interface WalletGovernancePanelProps {
  readonly locale: EnabledAdminLocale
  readonly initialBalanceCents?: number
  readonly initialSpentCents?: number
  /** The exact figures behind the two above, shown when given */
  readonly balanceMicros?: string
  readonly spentMicros?: string
  readonly initialMonthlyCapCents?: number | null
  readonly initialWarning80Enabled?: boolean
  readonly initialWarningRatioPct?: number
  readonly initialFreeze100Enabled?: boolean
  readonly initialOverrunGrant?: SingleOverrunGrant | null
  readonly initialBatchEstimateCents?: number | null
  readonly initialSlipRecords?: readonly TransferSlipReceipt[]
  /** This workspace's memo code, which finance matches the bank credit by; null until the wallet exists. */
  readonly remittanceCode?: string | null
  /** Amount named by the link that led here */
  readonly initialAmountMinor?: number | null
  /** null：工作区还没有钱包，先由商户选结算币种 */
  readonly walletCurrency?: string | null
  readonly liveApiEnabled?: boolean
  /** 非 Owner/Admin/Finance：写接口会拒绝，按钮不开放 */
  readonly readOnly?: boolean
  readonly pricesPublished?: boolean
  readonly beneficiaryAccount?: PlatformBeneficiaryAccount | null
  /** before the wallet exists: which currencies can be paid and used */
  readonly currencyOptions?: readonly WalletCurrencyOption[]
  /** certificateServiceConnected() of the server */
  readonly certificateService?: boolean
  readonly onSubmitTransferSlip?: (receipt: TransferSlipReceipt) => void | Promise<void>
  readonly onSaveBudget?: (config: {
    readonly monthlyCapCents: number
    readonly warning80Enabled: boolean
    readonly freeze100Enabled: boolean
  }) => void | Promise<void>
  readonly onAuthorizeOverrun?: (grant: SingleOverrunGrant) => void | Promise<void>
}

interface TransferFormErrors {
  readonly amount?: string
  readonly payerName?: string
  readonly remittanceRef?: string
  readonly slipFile?: string
  /** Not the merchant's input: the server could not take the submission */
  readonly server?: string
}

interface OverrunDialogErrors {
  readonly limit?: string
  readonly reason?: string
}

function getBudgetStatusTone(status: BudgetHealthStatus): string {
  switch (status) {
    case 'FROZEN_100':
      return 'border-danger/30 bg-danger-soft text-danger'
    case 'WARNING_80':
    case 'EXCEEDED_UNFROZEN':
      return 'border-warn/30 bg-warn-soft text-warn'
    case 'NORMAL':
      return 'border-ok/30 bg-ok-soft text-ok'
    default:
      return 'border-line bg-surface-muted text-ink-muted'
  }
}

function buildJsonMutationHeaders(): Record<string, string> {
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  return origin ? { 'Content-Type': 'application/json', Origin: origin } : { 'Content-Type': 'application/json' }
}

export function WalletGovernancePanel({
  locale,
  initialBalanceCents = 0,
  initialSpentCents = 0,
  balanceMicros,
  spentMicros,
  initialMonthlyCapCents = null,
  initialWarning80Enabled = true,
  initialWarningRatioPct = 80,
  initialFreeze100Enabled = true,
  initialOverrunGrant = null,
  initialBatchEstimateCents = null,
  initialSlipRecords = [],
  walletCurrency: storedCurrency = 'CNY',
  remittanceCode: storedRemittanceCode = null,
  initialAmountMinor = null,
  liveApiEnabled = false,
  readOnly = false,
  pricesPublished = false,
  beneficiaryAccount = null,
  currencyOptions,
  certificateService = false,
  onSubmitTransferSlip,
  onSaveBudget,
  onAuthorizeOverrun,
}: WalletGovernancePanelProps) {
  const baseCopy = locale === 'en' ? enMessages : zhMessages
  const [chosenCurrency, setChosenCurrency] = useState('')
  const currencyLabel = (code: string): string => {
    const option = currencyOptions?.find((o) => o.code === code)
    return option ? currencyOptionLabel(option, locale) : code
  }
  const walletCurrency = storedCurrency ?? (chosenCurrency || null)
  const writeBlocked = readOnly || walletCurrency === null
  const [refusal, setRefusal] = useState<{ currency: string; text: string } | null>(null)
  const bankBlocked =
    storedCurrency === null
      ? (bankBlockedReason(currencyOptions, walletCurrency, locale) ?? (refusal && refusal.currency === walletCurrency ? refusal.text : null))
      : null
  // 文案按人民币写；钱包是别的币种时换成该币种
  const copy =
    walletCurrency === 'CNY'
      ? baseCopy
      : (JSON.parse(
          JSON.stringify(baseCopy).replace(/Chinese Yuan \(CNY\)|CNY Yuan|人民币（CNY）|人民币元/g, walletCurrency ?? baseCopy.currencyChoice.unset),
        ) as typeof baseCopy)
  const formatMoneyCents = (cents: number) => {
    if (walletCurrency === null) return '—'
    return isWalletCurrency(walletCurrency) && walletCurrency !== 'CNY' ? formatMinorAmount(cents, locale, walletCurrency) : formatCentsToCny(cents)
  }
  const plainAmount = (cents: number) => (walletCurrency === 'VND' ? String(cents) : formatCentsToPlainYuan(cents))
  const baseId = useId()

  // 当前可用余额：水单仅进入待核销队列，人工核销前绝不增加余额
  const balanceCents = Math.max(0, Math.trunc(initialBalanceCents))
  const spentThisMonthCents = Math.max(0, Math.trunc(initialSpentCents))

  // ---------- 1. 线下对公转账水单凭证状态 ----------
  const [transferAmountYuan, setTransferAmountYuan] = useState(() => (initialAmountMinor ? plainAmount(initialAmountMinor) : ''))
  const [payerAccountName, setPayerAccountName] = useState('')
  const [remittanceRef, setRemittanceRef] = useState('')
  const [selectedSlipFile, setSelectedSlipFile] = useState<TransferSlipFileCandidate | null>(null)
  const [transferErrors, setTransferErrors] = useState<TransferFormErrors>({})
  const [slipRecords, setSlipRecords] = useState<readonly TransferSlipReceipt[]>(() => [...initialSlipRecords])
  const [latestReceiptState, setLatestReceiptState] = useState<{
    readonly status: 'pending_review' | 'duplicate'
    readonly receipt: TransferSlipReceipt
    readonly slipKeptFirst?: boolean
  } | null>(() => (liveApiEnabled && initialSlipRecords[0] ? { status: 'pending_review', receipt: initialSlipRecords[0] } : null))
  const [submittingSlip, setSubmittingSlip] = useState(false)
  const transferErrorSummaryRef = useRef<HTMLDivElement>(null)
  const slipBytesRef = useRef<File | null>(null)
  const [remittanceCode, setRemittanceCode] = useState(storedRemittanceCode)
  const [codeCopied, setCodeCopied] = useState(false)

  const copyRemittanceCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code)
      setCodeCopied(true)
    } catch {
      // no clipboard access: the code stays on screen to be typed
    }
  }

  // ---------- 2. 月度预算上限、80% 预警与 100% 冻结守卫状态 ----------
  const [savedMonthlyCapCents, setSavedMonthlyCapCents] = useState<number | null>(
    initialMonthlyCapCents !== null && initialMonthlyCapCents > 0 ? Math.trunc(initialMonthlyCapCents) : null,
  )
  const [monthlyCapInput, setMonthlyCapInput] = useState<string>(
    initialMonthlyCapCents !== null && initialMonthlyCapCents > 0 ? plainAmount(Math.trunc(initialMonthlyCapCents)) : '',
  )
  const [warning80Enabled, setWarning80Enabled] = useState(initialWarning80Enabled)
  const [freeze100Enabled, setFreeze100Enabled] = useState(initialFreeze100Enabled)
  const [budgetCapError, setBudgetCapError] = useState<string | null>(null)
  const [budgetSavedNotice, setBudgetSavedNotice] = useState<string | null>(null)
  const [savingBudget, setSavingBudget] = useState(false)

  // ---------- 3. 批次任务预估与单次超额原生 <dialog> 临时授权状态 ----------
  const [batchEstimateCents, setBatchEstimateCents] = useState<number>(
    initialBatchEstimateCents !== null && initialBatchEstimateCents > 0 ? Math.trunc(initialBatchEstimateCents) : 0,
  )
  const [batchEstimateInput, setBatchEstimateInput] = useState<string>(
    initialBatchEstimateCents !== null && initialBatchEstimateCents > 0 ? plainAmount(Math.trunc(initialBatchEstimateCents)) : '',
  )
  const [batchEstimateError, setBatchEstimateError] = useState<string | null>(null)
  const [activeOverrunGrant, setActiveOverrunGrant] = useState<SingleOverrunGrant | null>(initialOverrunGrant)

  const [overrunDialogOpen, setOverrunDialogOpen] = useState(false)
  const [overrunLimitYuan, setOverrunLimitYuan] = useState('')
  const [overrunReason, setOverrunReason] = useState('')
  const [overrunErrors, setOverrunErrors] = useState<OverrunDialogErrors>({})
  const [confirmingOverrun, setConfirmingOverrun] = useState(false)
  const openOverrunBtnRef = useRef<HTMLButtonElement>(null)

  const budgetEval = evaluateMonthlyBudget({
    monthlyCapCents: savedMonthlyCapCents,
    spentThisMonthCents,
    warning80Enabled,
    warningRatioPct: initialWarningRatioPct,
    freeze100Enabled,
  })
  const withRatio = (text: string) => text.replace('{ratio}', String(initialWarningRatioPct))

  const batchGate = evaluateBatchOverrunGate({
    monthlyCapCents: savedMonthlyCapCents,
    spentThisMonthCents,
    freeze100Enabled,
    batchEstimateCents,
    authorizedSingleOverrunCents: activeOverrunGrant?.overrunLimitCents ?? 0,
  })

  const slipFileInputId = `${baseId}-slip-file`
  const slipFileHintId = `${baseId}-slip-file-hint`
  const slipFileErrorId = `${baseId}-slip-file-error`
  const autoTopupReasonId = `${baseId}-auto-topup-reason`
  const overrunReasonId = `${baseId}-overrun-reason`
  const overrunReasonErrorId = `${baseId}-overrun-reason-error`

  const handleSlipSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submittingSlip || bankBlocked) return

    const nextErrors: { amount?: string; payerName?: string; remittanceRef?: string; slipFile?: string } = {}
    const parsedAmount = parseCnyYuanToCents(transferAmountYuan, walletCurrency)
    if (!parsedAmount.ok) {
      if (parsedAmount.code === 'EMPTY') nextErrors.amount = copy.transfer.errors.amountEmpty
      else if (parsedAmount.code === 'NON_POSITIVE') nextErrors.amount = copy.transfer.errors.amountNonPositive
      else if (parsedAmount.code === 'OUT_OF_RANGE') nextErrors.amount = copy.transfer.errors.amountOutOfRange
      else nextErrors.amount = copy.transfer.errors.amountInvalid
    } else if (isBelowMinimumTopup(BigInt(parsedAmount.cents), parseWalletCurrency(walletCurrency))) {
      nextErrors.amount = minimumTopupText(parseWalletCurrency(walletCurrency), locale)
    }

    if (payerAccountName.trim().length < 2) {
      nextErrors.payerName = copy.transfer.errors.payerEmpty
    }

    const refCheck = validateRemittanceRef(remittanceRef)
    if (!refCheck.ok) {
      nextErrors.remittanceRef = refCheck.code === 'EMPTY_REF' ? copy.transfer.errors.refEmpty : copy.transfer.errors.refInvalid
    }

    const fileCheck = validateTransferSlipFile(selectedSlipFile)
    if (!fileCheck.ok) {
      if (fileCheck.code === 'MISSING_FILE') nextErrors.slipFile = copy.transfer.errors.fileMissing
      else if (fileCheck.code === 'EMPTY_FILE') nextErrors.slipFile = copy.transfer.errors.fileEmpty
      else if (fileCheck.code === 'FILE_TOO_LARGE') nextErrors.slipFile = copy.transfer.errors.fileTooLarge
      else nextErrors.slipFile = copy.transfer.errors.fileUnsupported
    }

    if (Object.keys(nextErrors).length > 0 || !parsedAmount.ok || !refCheck.ok || !selectedSlipFile) {
      setTransferErrors(nextErrors)
      queueMicrotask(() => transferErrorSummaryRef.current?.focus())
      return
    }

    setTransferErrors({})
    setSubmittingSlip(true)
    try {
      const resolution = resolveIdempotentSlipSubmission(slipRecords, {
        amountCents: parsedAmount.cents,
        payerAccountName: payerAccountName.trim(),
        remittanceRef: refCheck.value,
        file: selectedSlipFile,
        submittedAt: new Date().toISOString(),
      })

      if (liveApiEnabled && !onSubmitTransferSlip) {
        const res = await fetch('/api/wallet/transfers', {
          method: 'POST',
          mode: 'same-origin',
          cache: 'no-store',
          headers: buildJsonMutationHeaders(),
          body: JSON.stringify({
            currency: walletCurrency,
            amountMinor: parsedAmount.cents,
            remittanceRef: refCheck.value,
            payerAccountName: payerAccountName.trim(),
            slipFileName: selectedSlipFile.name,
            slipFileSize: selectedSlipFile.size,
            slipMimeType: selectedSlipFile.type,
            ...(slipBytesRef.current ? { fileContentBase64: await slipFileToBase64(slipBytesRef.current) } : {}),
          }),
        })
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { reason?: unknown } | null
          const refused = serverBankRefusal(body, walletCurrency ?? '', locale)
          if (refused) {
            setRefusal({ currency: walletCurrency ?? '', text: refused })
            return
          }
          const reason = body?.reason
          // the fields were checked above, so a refused request with a file is the file
          setTransferErrors(
            reason === 'virus_found'
              ? { slipFile: copy.transfer.errors.fileVirus }
              : res.status === 400 || res.status === 413
                ? { slipFile: copy.transfer.errors.fileUnsupported }
                : { server: copy.transfer.errors.serverFailed },
          )
          queueMicrotask(() => transferErrorSummaryRef.current?.focus())
          return
        }
        const rawJson = (await res.json().catch(() => null)) as {
          deduplicated?: boolean
          slipKeptFirst?: unknown
          transfer?: unknown
          wallet?: { remittanceCode?: unknown }
        } | null
        if (typeof rawJson?.wallet?.remittanceCode === 'string') setRemittanceCode(rawJson.wallet.remittanceCode)
        const effectiveReceipt = normalizePersistedTransferReceipt(rawJson?.transfer)
        if (!effectiveReceipt || typeof rawJson?.deduplicated !== 'boolean') {
          setTransferErrors({ server: copy.transfer.errors.serverFailed })
          queueMicrotask(() => transferErrorSummaryRef.current?.focus())
          return
        }
        const nextStatus = rawJson.deduplicated ? 'duplicate' : 'pending_review'
        setSlipRecords([effectiveReceipt, ...slipRecords.filter((item) => item.receiptId !== effectiveReceipt.receiptId)])
        setLatestReceiptState({ status: nextStatus, receipt: effectiveReceipt, slipKeptFirst: rawJson.slipKeptFirst === true })
        return
      }

      setSlipRecords(resolution.records)
      setLatestReceiptState({ status: resolution.status, receipt: resolution.receipt })

      if (resolution.status === 'pending_review') {
        await onSubmitTransferSlip?.(resolution.receipt)
      }
    } catch {
      setTransferErrors({ server: copy.transfer.errors.serverFailed })
      queueMicrotask(() => transferErrorSummaryRef.current?.focus())
    } finally {
      setSubmittingSlip(false)
    }
  }

  const handleBudgetSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (savingBudget) return

    const parsedCap = parseCnyYuanToCents(monthlyCapInput, walletCurrency)
    if (!parsedCap.ok) {
      setBudgetCapError(copy.budget.capError)
      setBudgetSavedNotice(null)
      return
    }

    setBudgetCapError(null)
    setSavingBudget(true)
    try {
      if (liveApiEnabled && !onSaveBudget) {
        const res = await fetch('/api/wallet/budget', {
          method: 'PUT',
          mode: 'same-origin',
          cache: 'no-store',
          headers: buildJsonMutationHeaders(),
          body: JSON.stringify({
            currency: walletCurrency,
            monthlyCapMinor: parsedCap.cents,
            warning80Enabled,
            freeze100Enabled,
          }),
        })
        if (!res.ok) {
          setBudgetCapError(copy.budget.capError)
          setBudgetSavedNotice(null)
          return
        }
      }
      setSavedMonthlyCapCents(parsedCap.cents)
      await onSaveBudget?.({
        monthlyCapCents: parsedCap.cents,
        warning80Enabled,
        freeze100Enabled,
      })
      setBudgetSavedNotice(copy.budget.savedFeedback)
    } finally {
      setSavingBudget(false)
    }
  }

  const handleEvaluateBatch = () => {
    const parsed = parseCnyYuanToCents(batchEstimateInput, walletCurrency)
    if (!parsed.ok) {
      setBatchEstimateError(copy.overrun.estimateError)
      return
    }
    setBatchEstimateError(null)
    setBatchEstimateCents(parsed.cents)
    setActiveOverrunGrant(null)
  }

  const handleOpenOverrunDialog = () => {
    setOverrunLimitYuan('')
    setOverrunReason('')
    setOverrunErrors({})
    setOverrunDialogOpen(true)
  }

  const handleConfirmOverrun = async () => {
    if (confirmingOverrun) return

    const nextErrors: { limit?: string; reason?: string } = {}
    const parsedLimit = parseCnyYuanToCents(overrunLimitYuan, walletCurrency)
    if (!parsedLimit.ok || parsedLimit.cents < batchGate.overrunNeededCents) {
      nextErrors.limit = copy.overrun.dialog.limitInvalidError
    }
    if (overrunReason.trim().length < 4) {
      nextErrors.reason = copy.overrun.dialog.reasonEmptyError
    }

    if (Object.keys(nextErrors).length > 0 || !parsedLimit.ok) {
      setOverrunErrors(nextErrors)
      return
    }

    setOverrunErrors({})
    setConfirmingOverrun(true)
    try {
      let grant: SingleOverrunGrant = {
        grantId: `OVR-${String(parsedLimit.cents)}-${String(Date.now()).slice(-5)}`,
        overrunLimitCents: parsedLimit.cents,
        reason: overrunReason.trim(),
        authorizedAt: new Date().toISOString(),
        scope: 'SINGLE_BATCH_ONLY',
      }

      if (liveApiEnabled && !onAuthorizeOverrun) {
        const res = await fetch('/api/wallet/overrun-grants', {
          method: 'POST',
          mode: 'same-origin',
          cache: 'no-store',
          headers: buildJsonMutationHeaders(),
          body: JSON.stringify({
            currency: walletCurrency,
            overrunLimitMinor: parsedLimit.cents,
            reason: overrunReason.trim(),
          }),
        })
        if (!res.ok) {
          setOverrunErrors({ limit: copy.overrun.dialog.limitInvalidError })
          return
        }
        const rawJson = (await res.json().catch(() => null)) as {
          grant?: {
            grantId?: string
            overrunLimitCents?: number
            reason?: string
            authorizedAt?: string
          }
        } | null
        if (rawJson?.grant?.grantId) {
          grant = {
            grantId: rawJson.grant.grantId,
            overrunLimitCents: typeof rawJson.grant.overrunLimitCents === 'number' ? rawJson.grant.overrunLimitCents : parsedLimit.cents,
            reason: rawJson.grant.reason ?? overrunReason.trim(),
            authorizedAt: rawJson.grant.authorizedAt ?? grant.authorizedAt,
            scope: 'SINGLE_BATCH_ONLY',
          }
        }
      }

      setActiveOverrunGrant(grant)
      await onAuthorizeOverrun?.(grant)
      setOverrunDialogOpen(false)
    } finally {
      setConfirmingOverrun(false)
    }
  }

  const transferErrorList = Object.values(transferErrors).filter((msg): msg is string => Boolean(msg))

  return (
    <div className="min-w-0 space-y-6">
      {readOnly ? (
        <p role="status" className="type-body rounded-[var(--radius-card)] border border-line bg-surface-muted px-4 py-3 text-ink">
          {copy.readOnlyNotice}
        </p>
      ) : null}
      {/* a first slip is in: the currency is fixed now, and finance has to confirm the transfer */}
      {storedCurrency === null && latestReceiptState ? (
        <p role="status" className="type-body rounded-[var(--radius-card)] border border-line bg-surface-muted px-4 py-3 text-ink">
          {copy.currencyChoice.checking}
        </p>
      ) : null}
      {storedCurrency === null && !readOnly && !latestReceiptState ? (
        <div className="space-y-1.5 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft px-4 py-3">
          <label htmlFor={`${baseId}-currency`} className="type-body-strong block text-ink">
            {copy.currencyChoice.label}
          </label>
          <select
            id={`${baseId}-currency`}
            name="settlementCurrency"
            value={chosenCurrency}
            onChange={(e) => setChosenCurrency(e.target.value)}
            className="min-h-11 w-full max-w-xs rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
          >
            <option value="">{copy.currencyChoice.placeholder}</option>
            {['USD', 'MYR', 'SGD', 'CNY', 'VND'].map((code) => (
              <option key={code} value={code}>
                {currencyLabel(code)}
              </option>
            ))}
          </select>
          <p className="type-caption text-ink-muted">{copy.currencyChoice.hint}</p>
          {currencyOptions ? <NoUsableCurrencyNotice options={currencyOptions} locale={locale} /> : null}
        </div>
      ) : null}
      {/* 顶部核心资金与预算概览条 */}
      <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <li className="flex min-w-0 flex-col justify-between gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-4 shadow-[var(--shadow-card)]">
          <span className="type-body text-ink-muted">{copy.summary.balanceLabel}</span>
          <p data-wallet-metric="balance" className="type-metric text-ink">
            {balanceMicros && walletCurrency ? formatExactMicros(balanceMicros, locale, walletCurrency) : formatMoneyCents(balanceCents)}
          </p>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.summary.balanceHint}</p>
        </li>
        <li className="flex min-w-0 flex-col justify-between gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-4 shadow-[var(--shadow-card)]">
          <span className="type-body text-ink-muted">{copy.summary.spentLabel}</span>
          <p data-wallet-metric="spent" className="type-metric text-ink">
            {spentMicros && walletCurrency ? formatExactMicros(spentMicros, locale, walletCurrency) : formatMoneyCents(spentThisMonthCents)}
          </p>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.summary.spentHint}</p>
        </li>
        <li className="flex min-w-0 flex-col justify-between gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-4 shadow-[var(--shadow-card)]">
          <span className="type-body text-ink-muted">{copy.summary.budgetCapLabel}</span>
          <p data-wallet-metric="budget-cap" className="type-metric text-ink">
            {savedMonthlyCapCents !== null ? formatMoneyCents(savedMonthlyCapCents) : copy.summary.budgetUnconfigured}
          </p>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{withRatio(copy.budget.statusLabels[budgetEval.status])}</p>
        </li>
        <li className="flex min-w-0 flex-col justify-between gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-4 shadow-[var(--shadow-card)]">
          <span className="type-body text-ink-muted">{copy.summary.pendingSlipsLabel}</span>
          <p data-wallet-metric="pending-slips" className="type-metric text-ink">
            {slipRecords.length}
          </p>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.summary.pendingSlipsUnit}</p>
        </li>
      </ul>

      {/* 主工作区：1440px 双栏，390px 单列防横向溢出 */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.08fr)_minmax(0,1fr)]">
        {/* 左栏：线下对公转账水单凭证提报 */}
        <section
          aria-labelledby={`${baseId}-transfer-heading`}
          className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1">
            <h2 id={`${baseId}-transfer-heading`} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.transfer.sectionTitle}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.transfer.sectionSubtitle}</p>
          </div>

          {/* 在线支付通道诚实未开通提示 */}
          <div data-section="online-payment-status" className="space-y-1 rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3">
            <p className="type-body-strong text-ink">{copy.transfer.onlineChannelTitle}</p>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.transfer.onlineChannelNotice}</p>
          </div>

          {/* 平台收款账户信息与核对清单 */}
          <div data-section="beneficiary-account" className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="type-h3 text-ink">{copy.transfer.beneficiaryTitle}</h3>
              <span
                className={
                  beneficiaryAccount
                    ? 'rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-0.5 type-caption font-medium text-ok'
                    : 'rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-0.5 type-caption font-medium text-warn'
                }
              >
                {beneficiaryAccount ? copy.transfer.beneficiaryAssignedBadge : copy.transfer.beneficiaryUnassignedBadge}
              </span>
            </div>

            {beneficiaryAccount ? (
              <div className="space-y-2">
                <DataRow label={copy.transfer.beneficiaryAccountNameLabel} value={beneficiaryAccount.accountName} />
                <DataRow label={copy.transfer.beneficiaryBankNameLabel} value={beneficiaryAccount.bankName} />
                <DataRow label={copy.transfer.beneficiaryAccountNumberLabel} value={beneficiaryAccount.accountNumberMasked} />
                {beneficiaryAccount.swiftBic ? <DataRow label={copy.transfer.beneficiarySwiftLabel} value={beneficiaryAccount.swiftBic} /> : null}
                <DataRow label={copy.transfer.beneficiaryCurrencyLabel} value={beneficiaryAccount.currency} />
              </div>
            ) : (
              <p className="type-body text-warn [overflow-wrap:anywhere]">{copy.transfer.beneficiaryUnassignedNotice}</p>
            )}

            <div data-section="remittance-code" className="space-y-1.5 border-t border-line pt-3">
              {remittanceCode ? (
                <>
                  <p className="type-body-strong text-ink">{copy.transfer.remittanceCodeLabel}</p>
                  <div className="flex flex-wrap items-center gap-3">
                    <strong className="font-mono text-lg text-ink [overflow-wrap:anywhere]">{remittanceCode}</strong>
                    <Button
                      type="button"
                      variant="outline"
                      data-action="copy-remittance-code"
                      onClick={() => void copyRemittanceCode(remittanceCode)}
                      className="min-h-11"
                    >
                      {codeCopied ? copy.transfer.remittanceCodeCopied : copy.transfer.remittanceCodeCopy}
                    </Button>
                    <span role="status" className="sr-only">
                      {codeCopied ? copy.transfer.remittanceCodeCopied : ''}
                    </span>
                  </div>
                </>
              ) : (
                <p className="type-caption text-ink [overflow-wrap:anywhere]">
                  {copy.transfer.remittanceCodeMissing}{' '}
                  <a href="/onboarding/first-fund?from=wallet-transfer" className="inline-flex min-h-11 items-center font-medium underline">
                    {copy.transfer.chooseCurrency}
                  </a>
                </p>
              )}
            </div>

            <div className="space-y-1.5 border-t border-line pt-3">
              <p className="type-body-strong text-ink">{copy.transfer.checklistHeading}</p>
              <ul className="list-disc space-y-1 pl-5 type-caption text-ink-muted">
                {TRANSFER_CHECKLIST_IDS.map((itemKey) => (
                  <li key={itemKey} className="[overflow-wrap:anywhere]">
                    {copy.transfer.checklist[itemKey]}
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* 水单预检提报表单 */}
          <form data-form="transfer-slip" aria-labelledby={`${baseId}-slip-form-heading`} noValidate onSubmit={handleSlipSubmit} className="min-w-0 space-y-4">
            <h3 id={`${baseId}-slip-form-heading`} className="type-h3 text-ink">
              {copy.transfer.formTitle}
            </h3>

            {transferErrorList.length > 0 ? (
              <div
                ref={transferErrorSummaryRef}
                role="alert"
                tabIndex={-1}
                className="space-y-1.5 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-danger"
              >
                <p className="type-body-strong">{copy.transfer.errorSummaryTitle}</p>
                <ul className="list-disc space-y-1 pl-5 type-caption">
                  {transferErrorList.map((msg) => (
                    <li key={msg}>{msg}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            <Input
              name="transferAmountYuan"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              label={copy.transfer.amountLabel}
              placeholder={copy.transfer.amountPlaceholder}
              hint={copy.transfer.amountHint}
              error={transferErrors.amount}
              value={transferAmountYuan}
              onChange={(e) => {
                setTransferAmountYuan(e.target.value)
                if (transferErrors.amount) setTransferErrors((prev) => ({ ...prev, amount: undefined }))
              }}
              required
            />

            <Input
              name="payerAccountName"
              type="text"
              autoComplete="organization"
              label={copy.transfer.payerNameLabel}
              placeholder={copy.transfer.payerNamePlaceholder}
              error={transferErrors.payerName}
              value={payerAccountName}
              onChange={(e) => {
                setPayerAccountName(e.target.value)
                if (transferErrors.payerName) setTransferErrors((prev) => ({ ...prev, payerName: undefined }))
              }}
              required
            />

            <Input
              name="remittanceRef"
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              label={copy.transfer.remittanceRefLabel}
              placeholder={copy.transfer.remittanceRefPlaceholder}
              hint={copy.transfer.remittanceRefHint}
              error={transferErrors.remittanceRef}
              value={remittanceRef}
              onChange={(e) => {
                setRemittanceRef(e.target.value)
                if (transferErrors.remittanceRef) setTransferErrors((prev) => ({ ...prev, remittanceRef: undefined }))
              }}
              required
            />

            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={slipFileInputId} className="type-body-strong text-ink">
                {copy.transfer.slipFileLabel}
              </label>
              <input
                id={slipFileInputId}
                name="slipFile"
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                aria-invalid={transferErrors.slipFile ? 'true' : undefined}
                aria-describedby={transferErrors.slipFile ? `${slipFileHintId} ${slipFileErrorId}` : slipFileHintId}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0] ?? null
                  slipBytesRef.current = file
                  setSelectedSlipFile(file ? { name: file.name, size: file.size, type: file.type } : null)
                  if (transferErrors.slipFile) setTransferErrors((prev) => ({ ...prev, slipFile: undefined }))
                }}
                className="ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink file:mr-3 file:rounded-[var(--radius-control)] file:border-0 file:bg-surface-muted file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-ink hover:border-line-strong aria-invalid:border-danger"
              />
              <p id={slipFileHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                {liveApiEnabled
                  ? copy.transfer.liveAttachmentHint
                  : selectedSlipFile
                    ? `${copy.transfer.slipFileSelectedPrefix}${selectedSlipFile.name}`
                    : copy.transfer.slipFileHint}
              </p>
              {transferErrors.slipFile ? (
                <p id={slipFileErrorId} role="alert" className="type-caption text-danger">
                  {transferErrors.slipFile}
                </p>
              ) : null}
            </div>

            <BankBlockedNotice text={bankBlocked} />

            <Button
              type="submit"
              data-action="submit-transfer-slip"
              disabled={writeBlocked || submittingSlip || bankBlocked !== null}
              aria-busy={submittingSlip ? 'true' : undefined}
              className="min-h-11 w-full sm:w-auto"
            >
              {copy.transfer.submitBtn}
            </Button>
          </form>

          {/* 幂等提报回执（诚实标注核销前余额不变） */}
          {latestReceiptState ? (
            <div
              data-section="transfer-receipt"
              data-receipt-status={latestReceiptState.status}
              role="status"
              className={
                latestReceiptState.status === 'duplicate'
                  ? 'space-y-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4'
                  : 'space-y-3 rounded-[var(--radius-control)] border border-info/30 bg-info-soft p-4'
              }
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="rounded-[var(--radius-pill)] bg-surface px-2.5 py-0.5 type-caption font-medium text-ink">
                  {latestReceiptState.status === 'duplicate' ? copy.transfer.receipt.duplicateBadge : copy.transfer.receipt.pendingBadge}
                </span>
                <span className="font-mono type-caption text-ink-muted">{latestReceiptState.receipt.receiptId}</span>
              </div>
              <p className="type-body-strong text-ink [overflow-wrap:anywhere]">
                {latestReceiptState.status === 'duplicate' ? copy.transfer.receipt.duplicateTitle : copy.transfer.receipt.pendingTitle}
              </p>
              <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.transfer.receipt.honestBalancePolicy}</p>
              {latestReceiptState.slipKeptFirst ? (
                <p data-slip-kept-first="" className="type-body-strong text-warn [overflow-wrap:anywhere]">
                  {copy.transfer.receipt.slipKeptFirst}
                </p>
              ) : null}
              <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface p-3">
                <DataRow label={copy.transfer.receipt.receiptIdLabel} value={latestReceiptState.receipt.receiptId} />
                {latestReceiptState.receipt.attachmentState ? (
                  <DataRow label={copy.transfer.receipt.submittedAtLabel} value={<LocalTime iso={latestReceiptState.receipt.submittedAt} />} />
                ) : null}
                <DataRow
                  label={copy.transfer.receipt.remittanceRefLabel}
                  value={latestReceiptState.receipt.remittanceRef || copy.transfer.receipt.notRecorded}
                />
                <DataRow
                  label={copy.transfer.receipt.declaredAmountLabel}
                  value={
                    latestReceiptState.receipt.currency && latestReceiptState.receipt.currency !== 'CNY'
                      ? formatMinorAmount(latestReceiptState.receipt.amountCents, locale, latestReceiptState.receipt.currency)
                      : formatMoneyCents(latestReceiptState.receipt.amountCents)
                  }
                />
                <DataRow label={copy.transfer.receipt.payerLabel} value={latestReceiptState.receipt.payerAccountName || copy.transfer.receipt.notRecorded} />
                <DataRow
                  label={copy.transfer.receipt.attachmentLabel}
                  value={
                    latestReceiptState.receipt.attachmentState === 'NOT_STORED'
                      ? copy.transfer.receipt.attachmentNotStored
                      : latestReceiptState.receipt.attachmentState === 'STORAGE_REFERENCE_RECORDED'
                        ? copy.transfer.receipt.attachmentReferenceRecorded
                        : latestReceiptState.receipt.fileName
                  }
                />
              </div>
            </div>
          ) : null}
        </section>

        {/* 右栏：月度预算分级预警/冻结守卫 + 单次超额临时授权 + 自动充值禁用说明 */}
        <div className="min-w-0 space-y-6">
          <section
            data-section="budget-governance"
            aria-labelledby={`${baseId}-budget-heading`}
            className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="space-y-1">
              <h2 id={`${baseId}-budget-heading`} className="type-h2 text-ink [overflow-wrap:anywhere]">
                {copy.budget.sectionTitle}
              </h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{withRatio(copy.budget.sectionSubtitle)}</p>
            </div>

            {/* 明确承诺：绝不影响买家站正常访问与免费接收询盘 */}
            <div data-section="budget-safeguard-promise" className="space-y-1 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-4 py-3">
              <p className="type-body-strong text-ok">{copy.budget.safeguardTitle}</p>
              <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.budget.safeguardPromise}</p>
            </div>

            {/* 当前预算实时评估状态 */}
            <div
              data-budget-status={budgetEval.status}
              className={`space-y-2 rounded-[var(--radius-control)] border p-4 ${getBudgetStatusTone(budgetEval.status)}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="type-body-strong [overflow-wrap:anywhere]">{withRatio(copy.budget.statusLabels[budgetEval.status])}</span>
                {budgetEval.monthlyCapCents !== null ? <span className="tabular-nums type-body-strong">{`${budgetEval.usagePercentFloor}%`}</span> : null}
              </div>
              {budgetEval.monthlyCapCents !== null &&
              budgetEval.warningThresholdCents !== null &&
              budgetEval.freezeThresholdCents !== null &&
              budgetEval.remainingCents !== null ? (
                <div className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-surface p-3 text-ink">
                  <DataRow label={withRatio(copy.budget.warningThresholdLabel)} value={formatMoneyCents(budgetEval.warningThresholdCents)} />
                  <DataRow label={copy.budget.freezeThresholdLabel} value={formatMoneyCents(budgetEval.freezeThresholdCents)} />
                  <DataRow label={copy.budget.remainingLabel} value={formatMoneyCents(budgetEval.remainingCents)} />
                </div>
              ) : null}
            </div>

            <form
              data-form="monthly-budget"
              aria-labelledby={`${baseId}-budget-heading`}
              noValidate
              onSubmit={handleBudgetSubmit}
              className="min-w-0 space-y-4"
            >
              <Input
                name="monthlyCapYuan"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                label={copy.budget.monthlyCapInputLabel}
                placeholder={copy.budget.monthlyCapPlaceholder}
                hint={copy.budget.monthlyCapHint}
                error={budgetCapError ?? undefined}
                value={monthlyCapInput}
                onChange={(e) => {
                  setMonthlyCapInput(e.target.value)
                  if (budgetCapError) setBudgetCapError(null)
                  if (budgetSavedNotice) setBudgetSavedNotice(null)
                }}
                required
              />

              <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
                <Switch
                  data-control="warning-80-switch"
                  checked={warning80Enabled}
                  onCheckedChange={setWarning80Enabled}
                  label={withRatio(copy.budget.warning80SwitchLabel)}
                  description={withRatio(copy.budget.warning80SwitchDesc)}
                  wrapperClassName="w-full"
                />
                <Switch
                  data-control="freeze-100-switch"
                  checked={freeze100Enabled}
                  onCheckedChange={setFreeze100Enabled}
                  label={copy.budget.freeze100SwitchLabel}
                  description={copy.budget.freeze100SwitchDesc}
                  wrapperClassName="w-full"
                />
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="submit"
                  data-action="save-budget"
                  disabled={writeBlocked || savingBudget}
                  aria-busy={savingBudget ? 'true' : undefined}
                  className="min-h-11"
                >
                  {copy.budget.saveBtn}
                </Button>
                {budgetSavedNotice ? (
                  <p role="status" className="type-caption text-ok">
                    {budgetSavedNotice}
                  </p>
                ) : null}
              </div>
            </form>
          </section>

          {/* 单次超额临时授权与批次预算预检 */}
          <section
            data-section="overrun-governance"
            aria-labelledby={`${baseId}-overrun-heading`}
            className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="space-y-1">
              <h2 id={`${baseId}-overrun-heading`} className="type-h2 text-ink [overflow-wrap:anywhere]">
                {copy.overrun.sectionTitle}
              </h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.overrun.sectionSubtitle}</p>
            </div>

            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <Input
                name="batchEstimateYuan"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                label={copy.overrun.batchEstimateLabel}
                placeholder={copy.overrun.batchEstimatePlaceholder}
                error={batchEstimateError ?? undefined}
                value={batchEstimateInput}
                onChange={(e) => {
                  setBatchEstimateInput(e.target.value)
                  if (batchEstimateError) setBatchEstimateError(null)
                }}
                wrapperClassName="flex-1"
              />
              <Button type="button" variant="outline" data-action="evaluate-batch" onClick={handleEvaluateBatch} className="min-h-11">
                {copy.overrun.evaluateBtn}
              </Button>
            </div>

            <div
              data-gate-status={batchGate.gateStatus}
              className={
                batchGate.gateStatus === 'blocked'
                  ? 'space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4'
                  : batchGate.gateStatus === 'authorized_single'
                    ? 'space-y-3 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4'
                    : 'space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4'
              }
            >
              <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.overrun.gateStates[batchGate.gateStatus]}</p>

              {savedMonthlyCapCents !== null && batchEstimateCents > 0 ? (
                <div className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-surface p-3">
                  <DataRow label={copy.overrun.projectedSpendLabel} value={formatMoneyCents(batchGate.projectedTotalCents)} />
                  <DataRow label={copy.overrun.overrunShortfallLabel} value={formatMoneyCents(batchGate.overrunNeededCents)} />
                </div>
              ) : null}

              {batchGate.gateStatus === 'blocked' ? (
                <div>
                  <Button
                    ref={openOverrunBtnRef}
                    type="button"
                    data-action="open-overrun-dialog"
                    disabled={writeBlocked}
                    onClick={handleOpenOverrunDialog}
                    className="min-h-11"
                  >
                    {copy.overrun.openDialogBtn}
                  </Button>
                </div>
              ) : null}

              {batchGate.gateStatus === 'authorized_single' && activeOverrunGrant ? (
                <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface p-3">
                  <span className="inline-flex rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-0.5 type-caption font-medium text-ok">
                    {copy.overrun.activeGrantBadge}
                  </span>
                  <DataRow label={copy.overrun.activeGrantLimitLabel} value={formatMoneyCents(activeOverrunGrant.overrunLimitCents)} />
                  <DataRow label={copy.overrun.activeGrantReasonLabel} value={activeOverrunGrant.reason} />
                  <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.overrun.activeGrantScopeNote}</p>
                </div>
              ) : null}
            </div>
          </section>

          {/* 自动充值诚实禁用说明（关联 aria-describedby） */}
          <section
            data-section="auto-topup"
            aria-labelledby={`${baseId}-autotopup-heading`}
            className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id={`${baseId}-autotopup-heading`} className="type-h3 text-ink">
                {copy.autoTopup.sectionTitle}
              </h2>
              <span className="rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 type-caption text-ink-muted">{copy.autoTopup.disabledBadge}</span>
            </div>

            <Switch
              data-control="auto-topup-switch"
              checked={false}
              disabled
              label={copy.autoTopup.switchLabel}
              aria-describedby={autoTopupReasonId}
              wrapperClassName="w-full"
            />
            <p id={autoTopupReasonId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
              {copy.autoTopup.disabledReason}
            </p>
          </section>
        </div>
      </div>

      {/* 透明按量计费价目表（免费基线项 vs 按量待公布项，零编造假费率） */}
      <section
        data-section="pricing-table"
        aria-labelledby={`${baseId}-pricing-heading`}
        className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1">
          <h2 id={`${baseId}-pricing-heading`} className="type-h2 text-ink [overflow-wrap:anywhere]">
            {copy.pricing.sectionTitle}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pricing.sectionSubtitle}</p>
        </div>

        <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3 type-caption text-ink-muted [overflow-wrap:anywhere]">
          {copy.pricing.policyNotice}
        </p>

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {/* 免费基线项 */}
          <div data-pricing-tier="free-baseline" className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.pricing.freeTierTitle}</h3>
              <span className="rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-0.5 type-caption font-medium text-ok">{copy.pricing.freeTierBadge}</span>
            </div>
            <ul className="divide-y divide-line">
              {FREE_BASELINE_ITEM_IDS.map((id) => (
                <li key={id} className="flex flex-wrap items-start justify-between gap-2 py-2.5 first:pt-0 last:pb-0">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.pricing.freeItems[id].name}</p>
                    <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                      {id === 'ssl' ? certificateStatement(certificateService, locale) : copy.pricing.freeItems[id].desc}
                    </p>
                  </div>
                  <span className="shrink-0 rounded-[var(--radius-pill)] bg-surface px-2.5 py-0.5 type-caption font-medium text-ok">
                    {copy.pricing.freeRateText}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          {/* 按量计费与第三方按次项（未定价项诚实标注待公布） */}
          <div data-pricing-tier="metered-items" className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.pricing.meteredTierTitle}</h3>
              <span className="rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 type-caption font-medium text-brand">
                {copy.pricing.meteredTierBadge}
              </span>
            </div>
            <div className="overflow-x-auto rounded-[var(--radius-control)] border border-line bg-surface">
              <table className="w-full border-collapse text-left">
                <caption className="sr-only">{copy.pricing.meteredTierTitle}</caption>
                <thead>
                  <tr className="border-b border-line bg-surface-muted">
                    <th scope="col" className="px-3 py-2.5 type-body-strong text-ink">
                      {copy.pricing.colCategory}
                    </th>
                    <th scope="col" className="px-3 py-2.5 type-body-strong text-ink">
                      {copy.pricing.colBillingUnit}
                    </th>
                    <th scope="col" className="px-3 py-2.5 type-body-strong text-ink">
                      {copy.pricing.colPublishedRate}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {METERED_RATE_ITEM_IDS.map((id) => (
                    <tr key={id}>
                      <th scope="row" className="px-3 py-3 align-top type-body-strong text-ink [overflow-wrap:anywhere]">
                        {copy.pricing.meteredItems[id].name}
                      </th>
                      <td className="px-3 py-3 align-top type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.pricing.meteredItems[id].unit}</td>
                      {pricesPublished ? (
                        <td data-published-rates className="px-3 py-3 align-top type-caption font-medium [overflow-wrap:anywhere]">
                          <Link href="/wallet" className="text-brand underline">
                            {copy.pricing.publishedRateLink}
                          </Link>
                        </td>
                      ) : (
                        <td className="px-3 py-3 align-top type-caption font-medium text-warn [overflow-wrap:anywhere]">
                          {copy.pricing.meteredItems[id].rateStatus}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>

      {/* 原生 <dialog> 单次超额临时授权二次确认弹窗（遵循 MWG dialog：无冗余 role/aria-modal） */}
      <Dialog
        id="wallet-overrun-dialog"
        open={overrunDialogOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && confirmingOverrun) return
          setOverrunDialogOpen(nextOpen)
        }}
        title={copy.overrun.dialog.title}
        description={copy.overrun.dialog.description}
        closeLabel={copy.overrun.dialog.closeLabel}
        preventDismiss={confirmingOverrun}
        returnFocusRef={openOverrunBtnRef}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              data-action="cancel-overrun"
              disabled={confirmingOverrun}
              onClick={() => setOverrunDialogOpen(false)}
              className="min-h-11"
            >
              {copy.overrun.dialog.cancelBtn}
            </Button>
            <Button
              type="button"
              data-action="confirm-overrun"
              disabled={confirmingOverrun}
              aria-busy={confirmingOverrun ? 'true' : undefined}
              onClick={handleConfirmOverrun}
              className="min-h-11"
            >
              {copy.overrun.dialog.confirmBtn}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
            <DataRow
              label={copy.overrun.dialog.currentCapLabel}
              value={savedMonthlyCapCents !== null ? formatMoneyCents(savedMonthlyCapCents) : copy.summary.budgetUnconfigured}
            />
            <DataRow label={copy.overrun.dialog.shortfallLabel} value={formatMoneyCents(batchGate.overrunNeededCents)} />
          </div>

          <Input
            name="overrunLimitYuan"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            label={copy.overrun.dialog.limitInputLabel}
            placeholder={copy.overrun.dialog.limitInputPlaceholder}
            hint={copy.overrun.dialog.limitInputHint}
            error={overrunErrors.limit}
            value={overrunLimitYuan}
            onChange={(e) => {
              setOverrunLimitYuan(e.target.value)
              if (overrunErrors.limit) setOverrunErrors((prev) => ({ ...prev, limit: undefined }))
            }}
            required
          />

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={overrunReasonId} className="type-body-strong text-ink">
              {copy.overrun.dialog.reasonLabel}
            </label>
            <textarea
              id={overrunReasonId}
              name="overrunReason"
              rows={3}
              aria-invalid={overrunErrors.reason ? 'true' : undefined}
              aria-describedby={overrunErrors.reason ? overrunReasonErrorId : undefined}
              placeholder={copy.overrun.dialog.reasonPlaceholder}
              value={overrunReason}
              onChange={(e) => {
                setOverrunReason(e.target.value)
                if (overrunErrors.reason) setOverrunErrors((prev) => ({ ...prev, reason: undefined }))
              }}
              className="ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand aria-invalid:border-danger"
              required
            />
            {overrunErrors.reason ? (
              <p id={overrunReasonErrorId} role="alert" className="type-caption text-danger">
                {overrunErrors.reason}
              </p>
            ) : null}
          </div>
        </div>
      </Dialog>
    </div>
  )
}
