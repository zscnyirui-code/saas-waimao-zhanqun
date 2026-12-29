'use client'

import type { WalletCurrency } from '@platform/core'
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { BankBlockedNotice, WalletCurrencyChoice } from '@/components/wallet-currency-choice'
import { minimumTopupText } from '@/lib/min-topup'
import { cn } from '@/lib/utils'
import { bankBlockedReason, fetchUnopenedCurrencyOptions, preselectedCurrency, serverBankRefusal } from '@/lib/wallet-currency-choice'
import { slipFileToBase64 } from '../slip-base64'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  applyBankTransferPendingSettlement,
  applyOnlineTopupScanningOrFailed,
  applyOnlineTopupSettled,
  createUnconnectedTopupSnapshot,
  formatMinorAmount,
  formatMinorToPlainMajor,
  getPresetTopupTiersMinor,
  type NormalizedWalletTopupRecord,
  type NormalizedWalletTopupSnapshot,
  normalizeWalletTopupRecord,
  normalizeWalletTopupSnapshot,
  parseWalletSummaryApiResponse,
  redactRawUuids,
  type SlipFileDescriptor,
  type TopupPaymentMethod,
  type TopupRecordStatus,
  type TopupValidationErrorCode,
  toShortEntityRef,
  validateBankTransferInput,
  validateOnlineTopupInput,
  type WalletTopupSummaryInput,
} from './wallet-topup-model'
import { WalletTopupOverlay } from './wallet-topup-overlay'

export interface WalletTopupWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialSnapshot?: WalletTopupSummaryInput
  readonly defaultDialogOpen?: boolean
}

type OnlineFlowPhase = 'editing' | 'scanning' | 'succeeded' | 'failed'
type TransferFlowPhase = 'editing' | 'pending_settlement'
type RecordFilterTab = 'all' | 'pending_settlement' | 'succeeded'

interface ActiveScanningOrder {
  readonly rawTrackId: string
  readonly shortRef: string
  readonly amountMinor: bigint
  readonly qrCodeText: string
  readonly expiresInSec: number
  /** Only for a SANDBOX test payment: posting here completes it */
  readonly confirmUrl?: string
}

interface SettledOnlineReceipt {
  readonly shortRef: string
  readonly amountMinor: bigint
  readonly availableAfterMinor: bigint
  readonly settledAt: string
}

interface PendingTransferReceipt {
  readonly slipKeptFirst?: boolean
  readonly shortRef: string
  readonly amountMinor: bigint
  readonly remittanceRef: string
  readonly slipFileName?: string
  readonly availableUnchangedMinor: bigint
  readonly submittedAt: string
}

function recordStatusBadgeClass(status: TopupRecordStatus): string {
  switch (status) {
    case 'succeeded':
      return 'border-ok/30 bg-ok-soft text-ok'
    case 'pending_settlement':
      return 'border-warn/30 bg-warn-soft text-warn'
    case 'scanning':
      return 'border-info/30 bg-info-soft text-info'
    case 'failed':
      return 'border-danger/30 bg-danger-soft text-danger'
  }
}

/** Server times are ISO strings: show them in the reader's language and time zone */
function formatWhen(value: string, locale: EnabledAdminLocale): string {
  const time = /^\d{4}-\d{2}-\d{2}T/.test(value) ? new Date(value) : null
  return time && !Number.isNaN(time.getTime())
    ? new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(time)
    : value
}

export function WalletTopupWorkbench(props: WalletTopupWorkbenchProps) {
  const { locale, autoFetch, viewportMode = 'auto', initialSnapshot, defaultDialogOpen = false } = props
  const copy = locale === 'en' ? enMessages : zhMessages
  const baseId = useId()
  const shouldAutoFetch = autoFetch ?? initialSnapshot === undefined

  const [appliedInitialSnapshot, setAppliedInitialSnapshot] = useState<WalletTopupSummaryInput | undefined>(initialSnapshot)
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error' | 'forbidden'>(() => (shouldAutoFetch ? 'loading' : 'ready'))
  const [snapshot, setSnapshot] = useState<NormalizedWalletTopupSnapshot>(() =>
    initialSnapshot ? normalizeWalletTopupSnapshot(initialSnapshot) : createUnconnectedTopupSnapshot(),
  )
  const [recordFilter, setRecordFilter] = useState<RecordFilterTab>('all')

  const fetchSeqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)

  // 充值与对公转账弹层状态机
  const [dialogOpen, setDialogOpen] = useState(defaultDialogOpen)
  const [paymentMethod, setPaymentMethod] = useState<TopupPaymentMethod>(() =>
    initialSnapshot && initialSnapshot.pspConnected === false ? 'bank_transfer' : 'online_qr',
  )
  const [amountMajor, setAmountMajor] = useState('')
  const [onlineFlow, setOnlineFlow] = useState<OnlineFlowPhase>('editing')
  const [scanningOrder, setScanningOrder] = useState<ActiveScanningOrder | null>(null)
  const [remainingCountdownSec, setRemainingCountdownSec] = useState(0)
  const [onlineReceipt, setOnlineReceipt] = useState<SettledOnlineReceipt | null>(null)
  const [onlineFailureReason, setOnlineFailureReason] = useState('')
  const [lastOnlineAmountMinor, setLastOnlineAmountMinor] = useState<bigint | null>(null)

  const [transferFlow, setTransferFlow] = useState<TransferFlowPhase>('editing')
  const [remittanceRef, setRemittanceRef] = useState('')
  const [slipFile, setSlipFile] = useState<SlipFileDescriptor | null>(null)
  const [transferNote, setTransferNote] = useState('')
  const [transferReceipt, setTransferReceipt] = useState<PendingTransferReceipt | null>(null)

  const [fieldErrors, setFieldErrors] = useState<Partial<Record<'role' | 'psp' | 'amount' | 'remittanceRef' | 'slipFile', TopupValidationErrorCode>>>({})
  const [apiUnconnectedNotice, setApiUnconnectedNotice] = useState(false)
  const [submitForbiddenError, setSubmitForbiddenError] = useState(false)
  const [transferSubmitFailed, setTransferSubmitFailed] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [checkingStatus, setCheckingStatus] = useState(false)
  const [liveErrorAnnouncement, setLiveErrorAnnouncement] = useState('')

  const amountInputRef = useRef<HTMLInputElement>(null)
  const remittanceInputRef = useRef<HTMLInputElement>(null)
  const slipInputRef = useRef<HTMLInputElement>(null)
  const slipBytesRef = useRef<File | null>(null)

  if (appliedInitialSnapshot !== initialSnapshot && !shouldAutoFetch) {
    setAppliedInitialSnapshot(initialSnapshot)
    const nextSnap = initialSnapshot ? normalizeWalletTopupSnapshot(initialSnapshot) : createUnconnectedTopupSnapshot()
    setSnapshot(nextSnap)
    setPhase('ready')
    setDialogOpen(defaultDialogOpen)
    setPaymentMethod(nextSnap.pspConnected ? 'online_qr' : 'bank_transfer')
    setOnlineFlow('editing')
    setTransferFlow('editing')
    setFieldErrors({})
    setApiUnconnectedNotice(false)
    setSubmitForbiddenError(false)
    setTransferSubmitFailed(false)
  }

  const loadSummary = useCallback(async () => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const seq = ++fetchSeqRef.current
    setPhase('loading')

    try {
      const res = await fetch('/api/wallet/summary', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      })
      if (controller.signal.aborted || seq !== fetchSeqRef.current) return

      if (res.status === 403) {
        setPhase('forbidden')
        return
      }

      // 404 / 501 后端接口未接入诚实守卫：绝不伪装为空表或假 ¥ 0.00 余额
      if (res.status === 404 || res.status === 501) {
        const unconnected = createUnconnectedTopupSnapshot()
        setSnapshot(unconnected)
        setPaymentMethod('bank_transfer')
        setPhase('ready')
        return
      }

      if (!res.ok) {
        setPhase('error')
        return
      }

      const rawSummary = (await res.json().catch(() => null)) as Record<string, unknown> | null
      if (rawSummary && typeof rawSummary === 'object' && !Array.isArray(rawSummary) && 'walletOpened' in rawSummary && !Array.isArray(rawSummary.records)) {
        if (rawSummary.walletOpened === false) {
          const options = await fetchUnopenedCurrencyOptions()
          if (options) rawSummary.currencyOptions = options
        }
        try {
          const topupsRes = await fetch('/api/wallet/topups', {
            method: 'GET',
            mode: 'same-origin',
            cache: 'no-store',
            signal: controller.signal,
          })
          if (topupsRes.ok) {
            const topupsJson = (await topupsRes.json().catch(() => null)) as { items?: unknown[] } | null
            const items = Array.isArray(topupsJson?.items) ? topupsJson.items : []
            let pendingSum = 0n
            const mappedRecords: Record<string, unknown>[] = []
            for (const item of items) {
              if (!item || typeof item !== 'object') continue
              const rec = item as Record<string, unknown>
              const rawStatus = typeof rec.status === 'string' ? rec.status.toUpperCase() : 'PENDING'
              const amtStr = typeof rec.amountMinor === 'string' && /^\d+$/.test(rec.amountMinor) ? rec.amountMinor : '0'
              if (rawStatus === 'PENDING' && rec.method === 'MANUAL') {
                pendingSum += BigInt(amtStr)
              }
              const mappedStatus =
                rawStatus === 'CREDITED' || rawStatus === 'SUCCEEDED'
                  ? 'succeeded'
                  : rawStatus === 'FAILED' || rawStatus === 'REJECTED' || rawStatus === 'CANCELLED' || rawStatus === 'EXPIRED'
                    ? 'failed'
                    : rec.method === 'MANUAL'
                      ? 'pending_settlement'
                      : 'scanning'
              const rawNote = typeof rec.note === 'string' ? rec.note : ''
              const sepIdx = rawNote.indexOf(' | ')
              const remRef = (sepIdx >= 0 ? rawNote.slice(0, sepIdx) : rawNote).trim()
              mappedRecords.push({
                id: typeof rec.id === 'string' ? rec.id : 'TOP-000000',
                method: rec.method === 'MANUAL' ? 'bank_transfer' : 'online_qr',
                amountMinor: amtStr,
                currency: typeof rec.currency === 'string' ? rec.currency : undefined,
                status: mappedStatus,
                createdAt: typeof rec.createdAt === 'string' ? rec.createdAt : '',
                ...(rec.sandbox === true ? { sandbox: true } : {}),
                ...(remRef ? { remittanceRef: remRef } : {}),
                // why staff did not accept the transfer, as written for the merchant
                ...(typeof rec.refusalNote === 'string' ? { failureReason: rec.refusalNote } : {}),
              })
            }
            rawSummary.records = mappedRecords
            rawSummary.pendingAmountMinor = String(pendingSum)
          }
        } catch {
          // keep summary snapshot if optional topups list fetch fails
        }
      }
      const parsed = parseWalletSummaryApiResponse(rawSummary)
      if (controller.signal.aborted || seq !== fetchSeqRef.current) return
      if (!parsed) {
        setPhase('error')
        return
      }

      setSnapshot(parsed)
      setPaymentMethod(parsed.pspConnected ? 'online_qr' : 'bank_transfer')
      setPhase('ready')
    } catch {
      if (!controller.signal.aborted && seq === fetchSeqRef.current) {
        setPhase('error')
      }
    }
  }, [])

  useEffect(() => {
    const fetchOnMount = props.autoFetch ?? props.initialSnapshot === undefined
    if (fetchOnMount) {
      void loadSummary()
    }
    return () => {
      abortRef.current?.abort()
    }
  }, [props, loadSummary])

  // 扫码等待态（scanning）倒计时刷新器
  useEffect(() => {
    if (!dialogOpen || paymentMethod !== 'online_qr' || onlineFlow !== 'scanning' || remainingCountdownSec <= 0) {
      return
    }
    const timer = setInterval(() => {
      setRemainingCountdownSec((prev) => (prev > 1 ? prev - 1 : 0))
    }, 1000)
    return () => clearInterval(timer)
  }, [dialogOpen, paymentMethod, onlineFlow, remainingCountdownSec])

  // before the wallet exists the first payment fixes its currency: only a payable and usable one is offered as selected
  const unopened = snapshot.currencyOptions ?? null
  const [pickedCurrency, setPickedCurrency] = useState<WalletCurrency | null>(null)
  const preferred: WalletCurrency = locale === 'en' ? 'USD' : 'CNY'
  const chosenCurrency = unopened ? (pickedCurrency ?? preselectedCurrency(unopened, preferred)) : null
  const currencyUnchosen = unopened !== null && chosenCurrency === null
  const activeCurrency = chosenCurrency ?? (unopened ? preferred : (snapshot.balances?.currency ?? 'CNY'))
  const [refusal, setRefusal] = useState<{ currency: string; text: string } | null>(null)
  // no wallet yet: the zeros belong to no currency
  const balanceText = (minor: bigint) => (unopened ? formatMinorToPlainMajor(minor, 'CNY') : formatMinorAmount(minor, locale, activeCurrency))
  const chooseFirst = locale === 'en' ? 'Choose the wallet currency first.' : '请先选择结算币种。'
  const bankBlocked = bankBlockedReason(unopened, chosenCurrency, locale) ?? (refusal?.currency === activeCurrency ? refusal.text : null)
  const errorText = (code: TopupValidationErrorCode): string =>
    code === 'AMOUNT_BELOW_MINIMUM' ? minimumTopupText(activeCurrency, locale) : copy.dialog.errors[code]
  const presetTiersMinor = useMemo(() => getPresetTopupTiersMinor(activeCurrency), [activeCurrency])

  const filteredRecords = useMemo(() => {
    if (recordFilter === 'pending_settlement') {
      return snapshot.records.filter((r) => r.status === 'pending_settlement')
    }
    if (recordFilter === 'succeeded') {
      return snapshot.records.filter((r) => r.status === 'succeeded')
    }
    return snapshot.records
  }, [recordFilter, snapshot.records])

  const resetDialogTransientErrors = () => {
    setFieldErrors({})
    setApiUnconnectedNotice(false)
    setSubmitForbiddenError(false)
    setTransferSubmitFailed(false)
    setLiveErrorAnnouncement('')
  }

  const handleOpenDialogWithMethod = (requestedMethod: TopupPaymentMethod) => {
    if (!snapshot.canSubmitTopup || submitting) return
    const effectiveMethod: TopupPaymentMethod = requestedMethod === 'online_qr' && snapshot.pspConnected ? 'online_qr' : 'bank_transfer'
    const defaultTier = presetTiersMinor[1] ?? presetTiersMinor[0] ?? 100000n
    setPaymentMethod(effectiveMethod)
    setAmountMajor(formatMinorToPlainMajor(defaultTier, activeCurrency))
    setOnlineFlow('editing')
    setScanningOrder(null)
    setOnlineReceipt(null)
    setOnlineFailureReason('')
    setTransferFlow('editing')
    setRemittanceRef('')
    setSlipFile(null)
    slipBytesRef.current = null
    setTransferNote('')
    setTransferReceipt(null)
    resetDialogTransientErrors()
    setDialogOpen(true)
  }

  const handleChooseCurrency = (next: WalletCurrency) => {
    setPickedCurrency(next)
    const tiers = getPresetTopupTiersMinor(next)
    setAmountMajor(formatMinorToPlainMajor(tiers[1] ?? tiers[0] ?? 100000n, next))
    resetDialogTransientErrors()
  }

  const currencyChoice = unopened ? (
    <WalletCurrencyChoice options={unopened} value={chosenCurrency} onChange={handleChooseCurrency} locale={locale} disabled={submitting} />
  ) : null

  const handleSwitchMethod = (nextMethod: TopupPaymentMethod) => {
    if (submitting || checkingStatus) return
    if (nextMethod === 'online_qr' && !snapshot.pspConnected) return
    setPaymentMethod(nextMethod)
    setOnlineFlow('editing')
    setTransferFlow('editing')
    resetDialogTransientErrors()
  }

  const executeOnlineTopupRequest = async (amountMinor: bigint) => {
    if (!snapshot.canSubmitTopup || !snapshot.pspConnected || submitting || currencyUnchosen) return
    setSubmitting(true)
    setApiUnconnectedNotice(false)
    setSubmitForbiddenError(false)
    setOnlineFailureReason('')
    setLastOnlineAmountMinor(amountMinor)

    try {
      const res = await fetch('/api/wallet/topups', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers:
          typeof window !== 'undefined' && window.location?.origin
            ? { 'Content-Type': 'application/json', Origin: window.location.origin }
            : { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method: 'online_qr',
          amountMinor: String(amountMinor),
          amountMajor: formatMinorToPlainMajor(amountMinor, activeCurrency),
          currency: activeCurrency,
        }),
      })

      if (res.status === 403) {
        setSubmitForbiddenError(true)
        return
      }

      // 404 / 501 后端接口未接入诚实守卫：绝不伪造 scanning 或 succeeded
      if (res.status === 404 || res.status === 501) {
        setApiUnconnectedNotice(true)
        return
      }

      const rawJson = (await res.json().catch(() => null)) as Record<string, unknown> | null

      // B-007 运行时支付机构未连接降级
      if (res.status === 503 || rawJson?.pspConnected === false) {
        setSnapshot((prev) => ({ ...prev, pspConnected: false }))
        setPaymentMethod('bank_transfer')
        setOnlineFlow('editing')
        return
      }

      if (!res.ok || rawJson?.status === 'failed') {
        const reason = typeof rawJson?.failureReason === 'string' ? redactRawUuids(rawJson.failureReason, 'ERR') : ''
        setOnlineFailureReason(reason)
        setSnapshot((prev) => ({
          ...prev,
          balances: prev.balances ? applyOnlineTopupScanningOrFailed(prev.balances) : null,
        }))
        setOnlineFlow('failed')
        return
      }

      // A real payment continues on its own page, which opens the provider's hosted checkout
      if (typeof rawJson?.redirectUrl === 'string' && rawJson.redirectUrl.startsWith('/wallet/topup/pay/')) {
        window.location.assign(rawJson.redirectUrl)
        return
      }

      const rawId = typeof rawJson?.topupId === 'string' ? rawJson.topupId : `top-${String(amountMinor)}`
      const shortRef = toShortEntityRef(rawId, 'TOP')

      if (rawJson?.status === 'succeeded') {
        const settledAt = redactRawUuids(typeof rawJson?.settledAt === 'string' ? rawJson.settledAt : '2026-12-16T12:00:00Z', 'TIM')
        const nextBalances = snapshot.balances ? applyOnlineTopupSettled(snapshot.balances, amountMinor) : null
        const settledRecord = normalizeWalletTopupRecord(
          {
            id: rawId,
            method: 'online_qr',
            amountMinor,
            currency: activeCurrency,
            status: 'succeeded',
            createdAt: settledAt,
          },
          activeCurrency,
        )
        setSnapshot((prev) => ({
          ...prev,
          balances: prev.balances ? applyOnlineTopupSettled(prev.balances, amountMinor) : null,
          records: [settledRecord, ...prev.records.filter((r) => r.shortRef !== settledRecord.shortRef)],
        }))
        setOnlineReceipt({
          shortRef,
          amountMinor,
          availableAfterMinor: nextBalances?.availableBalanceMinor ?? amountMinor,
          settledAt,
        })
        setOnlineFlow('succeeded')
        return
      }

      // 进入 OW02 扫码等待态（scanning）：可用余额绝不提前增加！
      const expiresSec = typeof rawJson?.expiresInSec === 'number' && rawJson.expiresInSec > 0 ? Math.trunc(rawJson.expiresInSec) : 180
      const qrText = typeof rawJson?.qrCodeText === 'string' ? redactRawUuids(rawJson.qrCodeText, 'QRC') : shortRef
      setSnapshot((prev) => ({
        ...prev,
        balances: prev.balances ? applyOnlineTopupScanningOrFailed(prev.balances) : null,
      }))
      setScanningOrder({
        rawTrackId: rawId,
        shortRef,
        amountMinor,
        qrCodeText: qrText,
        ...(rawJson?.sandbox === true && typeof rawJson.confirmUrl === 'string' ? { confirmUrl: rawJson.confirmUrl } : {}),
        expiresInSec: expiresSec,
      })
      setRemainingCountdownSec(expiresSec)
      setOnlineFlow('scanning')
    } catch {
      setOnlineFailureReason('')
      setOnlineFlow('failed')
    } finally {
      setSubmitting(false)
    }
  }

  const handleSubmitOnlineForm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting) return

    const validation = validateOnlineTopupInput({
      pspConnected: snapshot.pspConnected,
      canSubmitTopup: snapshot.canSubmitTopup,
      amountMajor,
      currency: activeCurrency,
    })

    if (!validation.ok) {
      setFieldErrors(validation.errors)
      if (validation.errors.amount) {
        setLiveErrorAnnouncement(errorText(validation.errors.amount))
        amountInputRef.current?.focus()
      }
      return
    }

    resetDialogTransientErrors()
    void executeOnlineTopupRequest(validation.amountMinor)
  }

  const handleCheckScanningStatus = async () => {
    if (!scanningOrder || checkingStatus || submitting) return
    setCheckingStatus(true)
    setApiUnconnectedNotice(false)

    try {
      const res = scanningOrder.confirmUrl
        ? await fetch(scanningOrder.confirmUrl, {
            method: 'POST',
            mode: 'same-origin',
            cache: 'no-store',
            headers:
              typeof window !== 'undefined' && window.location?.origin
                ? { 'Content-Type': 'application/json', Origin: window.location.origin }
                : { 'Content-Type': 'application/json' },
            body: '{}',
          })
        : await fetch(`/api/wallet/topups/${encodeURIComponent(scanningOrder.rawTrackId)}`, {
            method: 'GET',
            mode: 'same-origin',
            cache: 'no-store',
          })

      if (res.status === 404 || res.status === 501) {
        setApiUnconnectedNotice(true)
        return
      }

      const rawJson = (await res.json().catch(() => null)) as Record<string, unknown> | null

      if (!res.ok || rawJson?.status === 'failed' || rawJson?.status === 'expired') {
        const reason = typeof rawJson?.failureReason === 'string' ? redactRawUuids(rawJson.failureReason, 'ERR') : ''
        setOnlineFailureReason(reason)
        setSnapshot((prev) => ({
          ...prev,
          balances: prev.balances ? applyOnlineTopupScanningOrFailed(prev.balances) : null,
        }))
        setOnlineFlow('failed')
        return
      }

      if (rawJson?.status === 'succeeded') {
        const settledAt = redactRawUuids(typeof rawJson?.settledAt === 'string' ? rawJson.settledAt : '2026-12-16T12:00:00Z', 'TIM')
        const settledBalances = snapshot.balances ? applyOnlineTopupSettled(snapshot.balances, scanningOrder.amountMinor) : null
        const nextBalances =
          settledBalances && typeof rawJson.availableBalanceMinor === 'string'
            ? { ...settledBalances, availableBalanceMinor: BigInt(rawJson.availableBalanceMinor) }
            : settledBalances
        const settledRecord = normalizeWalletTopupRecord(
          {
            id: scanningOrder.rawTrackId,
            method: 'online_qr',
            amountMinor: scanningOrder.amountMinor,
            currency: activeCurrency,
            status: 'succeeded',
            ...(scanningOrder.confirmUrl ? { sandbox: true } : {}),
            createdAt: settledAt,
          },
          activeCurrency,
        )
        setSnapshot((prev) => ({
          ...prev,
          balances: nextBalances,
          records: [settledRecord, ...prev.records.filter((r) => r.shortRef !== settledRecord.shortRef)],
        }))
        setOnlineReceipt({
          shortRef: scanningOrder.shortRef,
          amountMinor: scanningOrder.amountMinor,
          availableAfterMinor: nextBalances?.availableBalanceMinor ?? scanningOrder.amountMinor,
          settledAt,
        })
        setOnlineFlow('succeeded')
        return
      }

      // 仍处于 scanning：保持等待态，绝不伪造成功！
      if (typeof rawJson?.expiresInSec === 'number' && rawJson.expiresInSec >= 0) {
        setRemainingCountdownSec(Math.trunc(rawJson.expiresInSec))
      }
    } catch {
      setOnlineFailureReason('')
      setOnlineFlow('failed')
    } finally {
      setCheckingStatus(false)
    }
  }

  const executeBankTransferSubmit = async () => {
    if (submitting || currencyUnchosen || bankBlocked) return

    const validation = validateBankTransferInput({
      canSubmitTopup: snapshot.canSubmitTopup,
      amountMajor,
      currency: activeCurrency,
      remittanceRef,
      slipFile,
      note: transferNote,
    })

    if (!validation.ok) {
      setFieldErrors(validation.errors)
      const firstErrCode = validation.errors.amount ?? validation.errors.remittanceRef ?? validation.errors.slipFile
      if (firstErrCode) {
        setLiveErrorAnnouncement(errorText(firstErrCode))
      }
      if (validation.errors.amount) {
        amountInputRef.current?.focus()
      } else if (validation.errors.remittanceRef) {
        remittanceInputRef.current?.focus()
      } else if (validation.errors.slipFile) {
        slipInputRef.current?.focus()
      }
      return
    }

    resetDialogTransientErrors()
    setSubmitting(true)

    try {
      const res = await fetch('/api/wallet/transfers', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers:
          typeof window !== 'undefined' && window.location?.origin
            ? { 'Content-Type': 'application/json', Origin: window.location.origin }
            : { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method: 'bank_transfer',
          amountMinor: String(validation.amountMinor),
          amountMajor: formatMinorToPlainMajor(validation.amountMinor, activeCurrency),
          currency: activeCurrency,
          remittanceRef: validation.cleanRemittanceRef,
          ...(validation.cleanFileName
            ? { slipFileName: validation.cleanFileName, slipMimeType: validation.mimeType, slipSizeBytes: validation.sizeBytes }
            : {}),
          ...(validation.cleanFileName && slipBytesRef.current ? { fileContentBase64: await slipFileToBase64(slipBytesRef.current) } : {}),
          note: validation.cleanNote,
        }),
      })

      if (res.status === 403) {
        setSubmitForbiddenError(true)
        return
      }

      // 404 / 501 后端未接入诚实守卫：绝不伪造 pending_settlement 记录或篡改待到账余额
      if (res.status === 404 || res.status === 501) {
        setApiUnconnectedNotice(true)
        return
      }

      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { reason?: unknown } | null
        const refused = serverBankRefusal(body, activeCurrency, locale)
        if (refused) {
          setRefusal({ currency: activeCurrency, text: refused })
          return
        }
        const reason = body?.reason
        const fileRefused =
          reason === 'virus_found' ? 'SLIP_VIRUS' : (res.status === 400 || res.status === 413) && validation.cleanFileName ? 'SLIP_INVALID_MIME' : null
        if (fileRefused) {
          setFieldErrors({ slipFile: fileRefused })
          setLiveErrorAnnouncement(errorText(fileRefused))
          return
        }
        setTransferSubmitFailed(true)
        return
      }

      const rawJson = (await res.json().catch(() => null)) as Record<string, unknown> | null
      const transferObj =
        rawJson && typeof rawJson.transfer === 'object' && rawJson.transfer !== null && !Array.isArray(rawJson.transfer)
          ? (rawJson.transfer as Record<string, unknown>)
          : rawJson
      // the first slip stays on the transfer: do not show this file name as if it had been saved
      const slipKeptFirst = rawJson?.slipKeptFirst === true
      const savedFileName = slipKeptFirst ? undefined : validation.cleanFileName
      const rawId = typeof transferObj?.transferId === 'string' ? transferObj.transferId : `trf-${validation.cleanRemittanceRef}`
      const submittedAt = redactRawUuids(typeof transferObj?.submittedAt === 'string' ? transferObj.submittedAt : '2026-12-16T12:20:00Z', 'TIM')

      const pendingRecord: NormalizedWalletTopupRecord = normalizeWalletTopupRecord(
        {
          id: rawId,
          method: 'bank_transfer',
          amountMinor: validation.amountMinor,
          currency: activeCurrency,
          status: 'pending_settlement',
          createdAt: submittedAt,
          remittanceRef: validation.cleanRemittanceRef,
          slipFileName: savedFileName,
        },
        activeCurrency,
      )

      const preservedAvailable = snapshot.balances?.availableBalanceMinor ?? 0n

      // 核心财务红线：仅增加 pendingAmountMinor，availableBalanceMinor 严格保持原值不变！
      setSnapshot((prev) => ({
        ...prev,
        balances: prev.balances ? applyBankTransferPendingSettlement(prev.balances, validation.amountMinor) : null,
        records: [pendingRecord, ...prev.records.filter((r) => r.shortRef !== pendingRecord.shortRef)],
      }))

      setTransferReceipt({
        shortRef: pendingRecord.shortRef,
        amountMinor: validation.amountMinor,
        remittanceRef: validation.cleanRemittanceRef,
        slipFileName: savedFileName,
        slipKeptFirst,
        availableUnchangedMinor: preservedAvailable,
        submittedAt,
      })
      setTransferFlow('pending_settlement')
    } catch {
      setTransferSubmitFailed(true)
    } finally {
      setSubmitting(false)
    }
  }

  const handleSubmitBankTransferForm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void executeBankTransferSubmit()
  }

  if (phase === 'loading') {
    return (
      <div data-workbench-state="loading" aria-busy="true" className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5">
        <p className="type-body text-ink-muted">{copy.states.loadingTitle}</p>
        <div className="h-16 rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
      </div>
    )
  }

  if (phase === 'forbidden') {
    return (
      <section data-workbench-state="forbidden" role="alert" className="min-w-0 space-y-2 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-5">
        <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.states.forbiddenTitle}</h2>
        <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.states.forbiddenBody}</p>
      </section>
    )
  }

  if (phase === 'error') {
    return (
      <div
        data-slot="wallet-load-error"
        role="alert"
        className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-5"
      >
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="type-h3 text-danger [overflow-wrap:anywhere]">{copy.states.loadErrorTitle}</h2>
          <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.states.loadErrorBody}</p>
        </div>
        <Button type="button" variant="outline" data-action="retry-load" onClick={() => void loadSummary()} className="min-h-11">
          {copy.states.retryBtn}
        </Button>
      </div>
    )
  }

  const methodOnlineId = `${baseId}-method-online`
  const methodTransferId = `${baseId}-method-transfer`
  const pspUnconnectedReasonId = `${baseId}-psp-unconnected-reason`
  const onlineFormHeadingId = `${baseId}-online-form-heading`
  const transferFormHeadingId = `${baseId}-transfer-form-heading`

  const amountInputId = `${baseId}-amount-major`
  const amountHintId = `${baseId}-amount-hint`
  const amountErrorId = `${baseId}-amount-error`

  const remittanceInputId = `${baseId}-remittance-ref`
  const remittanceHintId = `${baseId}-remittance-hint`
  const remittanceErrorId = `${baseId}-remittance-error`

  const slipInputId = `${baseId}-slip-file`
  const slipHintId = `${baseId}-slip-hint`
  const slipErrorId = `${baseId}-slip-error`

  const transferNoteId = `${baseId}-transfer-note`

  const amountErrMsg = fieldErrors.amount ? errorText(fieldErrors.amount) : null
  const remittanceErrMsg = fieldErrors.remittanceRef ? errorText(fieldErrors.remittanceRef) : null
  const slipErrMsg = fieldErrors.slipFile ? errorText(fieldErrors.slipFile) : null

  return (
    <div className="min-w-0 space-y-6">
      {/* 辅助技术无障碍单点礼貌播报区 */}
      <div aria-live="polite" className="sr-only">
        {liveErrorAnnouncement}
      </div>

      {/* 顶部诚实状态横幅：汇总接口未接入 / B-007 支付机构未接入 / 只读角色提示 / 免费核心保障 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {!snapshot.apiConnected ? (
          <div
            data-notice="summary-api-unconnected"
            className="flex min-w-0 flex-col justify-between gap-3 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4"
          >
            <div className="min-w-0 space-y-1">
              <h2 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.notices.summaryUnconnectedTitle}</h2>
              <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.notices.summaryUnconnectedBody}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {shouldAutoFetch ? (
                <Button type="button" variant="outline" size="sm" onClick={() => void loadSummary()} className="min-h-11">
                  {copy.notices.refreshBtn}
                </Button>
              ) : null}
              <Button asChild variant="outline" size="sm" className="min-h-11">
                <Link href="/wallet/billing" className="min-h-11">
                  {copy.notices.openBillingBtn}
                </Link>
              </Button>
            </div>
          </div>
        ) : null}

        {snapshot.providerSandbox ? (
          <p data-notice="provider-sandbox" role="status" className="rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 type-body text-ink">
            {copy.sandbox.providerNotice}
          </p>
        ) : null}

        {snapshot.paymentSandbox ? (
          <div data-notice="payment-sandbox" role="status" className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4">
            <h2 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.sandbox.noticeTitle}</h2>
            <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.sandbox.noticeBody}</p>
          </div>
        ) : null}

        {snapshot.apiConnected && !snapshot.pspConnected ? (
          <div
            data-notice="psp-unconnected"
            className="flex min-w-0 flex-col justify-between gap-3 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4"
          >
            <div className="min-w-0 space-y-1">
              <h2 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.notices.pspUnconnectedTitle}</h2>
              <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.notices.pspUnconnectedBody}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild variant="outline" size="sm" className="min-h-11">
                <Link href="/wallet/billing" className="min-h-11">
                  {copy.notices.openBillingBtn}
                </Link>
              </Button>
            </div>
          </div>
        ) : null}

        {!snapshot.canSubmitTopup ? (
          <div
            data-notice="readonly-role"
            role="status"
            className="flex min-w-0 flex-col justify-between gap-2 rounded-[var(--radius-card)] border border-info/30 bg-info-soft p-4"
          >
            <h2 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.notices.readonlyRoleTitle}</h2>
            <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.notices.readonlyRoleBody}</p>
          </div>
        ) : null}

        <div
          data-notice="free-core-unaffected"
          className="flex min-w-0 flex-col justify-between gap-2 rounded-[var(--radius-card)] border border-line bg-surface-muted p-4"
        >
          <h2 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.notices.freeCoreTitle}</h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.notices.freeCoreBody}</p>
        </div>
      </div>

      {/* 钱包余额严格隔离指标卡：当前可用余额 vs 待到账核对金额 vs 任务预占冻结额 */}
      <section aria-label={copy.pageTitle} className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <article className="min-w-0 space-y-1.5 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.metrics.availableBalanceLabel}</p>
          <p data-wallet-metric="available-balance" className="type-h2 font-mono text-ink [overflow-wrap:anywhere]">
            {snapshot.balances ? balanceText(snapshot.balances.availableBalanceMinor) : copy.metrics.unconnectedValue}
          </p>
          <p className="type-caption text-ink-subtle [overflow-wrap:anywhere]">
            {!snapshot.balances
              ? copy.metrics.unconnectedHint
              : snapshot.sandboxMinor
                ? `${copy.sandbox.balanceIncludes}${formatMinorAmount(snapshot.sandboxMinor, locale, activeCurrency)}`
                : copy.metrics.availableBalanceHint}
          </p>
        </article>

        <article className="min-w-0 space-y-1.5 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.metrics.pendingAmountLabel}</p>
          <p data-wallet-metric="pending-amount" className="type-h2 font-mono text-ink [overflow-wrap:anywhere]">
            {snapshot.balances ? balanceText(snapshot.balances.pendingAmountMinor) : copy.metrics.unconnectedValue}
          </p>
          <p className="type-caption text-ink [overflow-wrap:anywhere]">{snapshot.balances ? copy.metrics.pendingAmountHint : copy.metrics.unconnectedHint}</p>
        </article>

        <article className="min-w-0 space-y-1.5 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.metrics.frozenHoldLabel}</p>
          <p data-wallet-metric="frozen-hold" className="type-h2 font-mono text-ink [overflow-wrap:anywhere]">
            {snapshot.balances ? balanceText(snapshot.balances.frozenHoldMinor) : copy.metrics.unconnectedValue}
          </p>
          <p className="type-caption text-ink-subtle [overflow-wrap:anywhere]">
            {snapshot.balances ? copy.metrics.frozenHoldHint : copy.metrics.unconnectedHint}
          </p>
        </article>
      </section>

      {/* 发起充值与提交对公转账操作区（B-007 未接入时严格隐藏在线充值按钮；只读角色隐藏全部提交按钮） */}
      {snapshot.canSubmitTopup ? (
        <section className="flex min-w-0 flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.actions.sectionTitle}</h2>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.actions.sectionSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            {snapshot.pspConnected ? (
              <Button
                type="button"
                variant="default"
                data-action="open-online-topup"
                onClick={() => handleOpenDialogWithMethod('online_qr')}
                className="min-h-11"
              >
                {snapshot.paymentSandbox ? copy.sandbox.openBtn : copy.actions.openOnlineTopupBtn}
              </Button>
            ) : null}
            <Button
              type="button"
              variant={snapshot.pspConnected ? 'outline' : 'default'}
              data-action="open-bank-transfer"
              onClick={() => handleOpenDialogWithMethod('bank_transfer')}
              className="min-h-11"
            >
              {copy.actions.openBankTransferBtn}
            </Button>
          </div>
        </section>
      ) : null}

      {/* 待到账人工核对队列与充值流水区 */}
      <section
        data-section="topup-records"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.records.sectionTitle}</h2>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.records.sectionSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(['all', 'pending_settlement', 'succeeded'] as const).map((tab) => {
              const label = tab === 'all' ? copy.records.filterAll : tab === 'pending_settlement' ? copy.records.filterPending : copy.records.filterSettled
              const active = recordFilter === tab
              return (
                <Button
                  key={tab}
                  type="button"
                  size="sm"
                  variant={active ? 'default' : 'outline'}
                  aria-pressed={active}
                  onClick={() => setRecordFilter(tab)}
                  className="min-h-11"
                >
                  {label}
                </Button>
              )
            })}
          </div>
        </div>

        {!snapshot.apiConnected ? (
          <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-4">
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.records.unconnectedBody}</p>
          </div>
        ) : filteredRecords.length === 0 ? (
          <div data-empty-state="topup-records" className="space-y-1 rounded-[var(--radius-control)] border border-line bg-surface-muted p-5">
            <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.records.emptyTitle}</h3>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.records.emptyBody}</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3">
            {filteredRecords.map((rec) => (
              <article
                key={rec.shortRef}
                data-record-ref={rec.shortRef}
                data-record-status={rec.status}
                className="flex min-w-0 flex-col justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="type-caption font-mono font-medium text-ink">{rec.shortRef}</span>
                    <span className="type-caption text-ink-muted">{rec.sandbox ? copy.sandbox.methodLabel : copy.records.methodLabels[rec.method]}</span>
                    <span
                      className={cn('inline-flex items-center rounded-full border px-2.5 py-0.5 type-caption font-medium', recordStatusBadgeClass(rec.status))}
                    >
                      {rec.sandbox && rec.status === 'scanning'
                        ? copy.sandbox.recordPending
                        : rec.sandbox && rec.status === 'succeeded'
                          ? copy.sandbox.recordCredited
                          : copy.records.statusLabels[rec.status]}
                    </span>
                  </div>
                  <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {rec.method === 'bank_transfer'
                      ? `${rec.remittanceRef ? `${copy.records.remittancePrefix}${rec.remittanceRef}` : ''}${
                          rec.slipFileName ? ` · ${copy.records.slipPrefix}${rec.slipFileName}` : ''
                        }`
                      : rec.sandbox
                        ? copy.sandbox.recordNote
                        : copy.records.onlineChannelNote}
                  </p>
                  {rec.method === 'bank_transfer' && rec.status === 'failed' ? (
                    <p data-record-refusal="" className="type-caption text-ink [overflow-wrap:anywhere]">
                      {rec.failureReason ? `${locale === 'en' ? 'Not accepted: ' : '未通过：'}${rec.failureReason} ` : ''}
                      <a href="/wallet/transfer" className="inline-flex min-h-11 items-center underline">
                        {locale === 'en' ? 'Submit a new transfer' : '重新提交转账'}
                      </a>
                    </p>
                  ) : null}
                </div>
                <div className="flex shrink-0 flex-wrap items-baseline justify-between gap-3 sm:flex-col sm:items-end sm:gap-1">
                  <span className="type-h3 font-mono text-ink">{formatMinorAmount(rec.amountMinor, locale, rec.currency)}</span>
                  {rec.createdAt ? (
                    <time dateTime={rec.createdAt} className="type-caption text-ink-subtle">
                      {formatWhen(rec.createdAt, locale)}
                    </time>
                  ) : null}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* 原生 <dialog> 双形态（1440 居中弹窗 + 390 底部弹层）：充值金额与方式 / 扫码等待 / 成功 / 失败 / 对公水单核对 */}
      <WalletTopupOverlay
        id="wallet-topup-dialog"
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title={copy.dialog.title}
        description={copy.dialog.description}
        closeLabel={copy.dialog.closeLabel}
        preventDismiss={submitting || checkingStatus}
        viewportMode={viewportMode}
      >
        <div className="min-w-0 space-y-5">
          {/* 支付方式切换（2 选 1 单选组，遵循 MWG forms Selection Control Decision Matrix） */}
          <fieldset className="min-w-0 space-y-2.5">
            <legend className="type-caption font-medium text-ink">{copy.dialog.methodLegend}</legend>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div
                className={cn(
                  'flex min-h-11 min-w-0 items-start gap-2.5 rounded-[var(--radius-control)] border p-3',
                  paymentMethod === 'online_qr' ? 'border-brand bg-brand-soft' : 'border-line bg-canvas',
                  !snapshot.pspConnected && 'opacity-60',
                )}
              >
                <input
                  type="radio"
                  id={methodOnlineId}
                  name="paymentMethod"
                  value="online_qr"
                  checked={paymentMethod === 'online_qr'}
                  disabled={!snapshot.pspConnected || submitting || checkingStatus}
                  aria-describedby={!snapshot.pspConnected ? pspUnconnectedReasonId : undefined}
                  onChange={() => handleSwitchMethod('online_qr')}
                  className="mt-1 size-4 shrink-0"
                />
                <label htmlFor={methodOnlineId} className="min-w-0 flex-1 cursor-pointer space-y-0.5">
                  <span className="block type-body font-medium text-ink [overflow-wrap:anywhere]">
                    {snapshot.paymentSandbox ? copy.sandbox.methodLabel : copy.dialog.methodOnlineLabel}
                  </span>
                  <span className="block type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {snapshot.paymentSandbox ? copy.sandbox.methodDesc : copy.dialog.methodOnlineDesc}
                  </span>
                </label>
              </div>

              <div
                className={cn(
                  'flex min-h-11 min-w-0 items-start gap-2.5 rounded-[var(--radius-control)] border p-3',
                  paymentMethod === 'bank_transfer' ? 'border-brand bg-brand-soft' : 'border-line bg-canvas',
                )}
              >
                <input
                  type="radio"
                  id={methodTransferId}
                  name="paymentMethod"
                  value="bank_transfer"
                  checked={paymentMethod === 'bank_transfer'}
                  disabled={submitting || checkingStatus}
                  onChange={() => handleSwitchMethod('bank_transfer')}
                  className="mt-1 size-4 shrink-0"
                />
                <label htmlFor={methodTransferId} className="min-w-0 flex-1 cursor-pointer space-y-0.5">
                  <span className="block type-body font-medium text-ink [overflow-wrap:anywhere]">{copy.dialog.methodTransferLabel}</span>
                  <span className="block type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.dialog.methodTransferDesc}</span>
                </label>
              </div>
            </div>

            {!snapshot.pspConnected ? (
              <p id={pspUnconnectedReasonId} className="type-caption text-warn [overflow-wrap:anywhere]">
                {copy.dialog.pspUnconnectedReason}
              </p>
            ) : null}
          </fieldset>

          {/* 403 只读拦截提示 */}
          {submitForbiddenError ? (
            <div data-topup-error="forbidden" role="alert" className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5">
              <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.dialog.forbiddenSubmitBody}</p>
            </div>
          ) : null}

          {/* 404 / 501 提交接口未接入诚实提示 */}
          {apiUnconnectedNotice ? (
            <div
              data-topup-notice="api-unconnected"
              role="alert"
              className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5"
            >
              <p className="type-body font-medium text-ink [overflow-wrap:anywhere]">{copy.dialog.apiUnconnectedTitle}</p>
              <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.dialog.apiUnconnectedBody}</p>
            </div>
          ) : null}

          {/* 分支 A：在线扫码 / 快捷支付四态（editing -> scanning -> succeeded / failed） */}
          {paymentMethod === 'online_qr' ? (
            onlineFlow === 'editing' ? (
              <form
                method="POST"
                action="/api/wallet/topups"
                data-topup-form="online_qr"
                aria-labelledby={onlineFormHeadingId}
                noValidate
                onSubmit={handleSubmitOnlineForm}
                className="min-w-0 space-y-4"
              >
                {currencyChoice}
                <h3 id={onlineFormHeadingId} className="sr-only">
                  {copy.dialog.methodOnlineLabel}
                </h3>

                <fieldset className="min-w-0 space-y-2">
                  <legend className="type-caption font-medium text-ink">{copy.dialog.tiersLegend}</legend>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {currencyUnchosen ? <p className="col-span-full type-caption text-ink-muted">{chooseFirst}</p> : null}
                    {(currencyUnchosen ? [] : presetTiersMinor).map((tierMinor) => {
                      const tierPlain = formatMinorToPlainMajor(tierMinor, activeCurrency)
                      const isSelected = amountMajor.trim() === tierPlain
                      return (
                        <Button
                          key={String(tierMinor)}
                          type="button"
                          variant={isSelected ? 'default' : 'outline'}
                          data-tier-minor={String(tierMinor)}
                          aria-pressed={isSelected}
                          onClick={() => {
                            setAmountMajor(tierPlain)
                            setFieldErrors((prev) => ({ ...prev, amount: undefined }))
                          }}
                          className="min-h-11 font-mono"
                        >
                          {formatMinorAmount(tierMinor, locale, activeCurrency)}
                        </Button>
                      )
                    })}
                  </div>
                </fieldset>

                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={amountInputId} className="block type-caption font-medium text-ink">
                    {copy.dialog.amountLabel}
                    {currencyUnchosen ? '' : ` (${activeCurrency})`}
                  </label>
                  <input
                    ref={amountInputRef}
                    type="text"
                    inputMode="decimal"
                    id={amountInputId}
                    name="amountMajor"
                    required
                    value={amountMajor}
                    placeholder={copy.dialog.amountPlaceholder}
                    aria-invalid={amountErrMsg ? 'true' : 'false'}
                    aria-describedby={amountErrMsg ? `${amountHintId} ${amountErrorId}` : amountHintId}
                    onChange={(e) => {
                      setAmountMajor(e.currentTarget.value)
                      if (fieldErrors.amount) {
                        setFieldErrors((prev) => ({ ...prev, amount: undefined }))
                      }
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono text-base text-ink"
                  />
                  <p id={amountHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.dialog.amountHint}
                  </p>
                  {amountErrMsg ? (
                    <p id={amountErrorId} className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                      {amountErrMsg}
                    </p>
                  ) : null}
                </div>

                <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
                  <Button type="button" variant="outline" onClick={() => setDialogOpen(false)} disabled={submitting} className="min-h-11">
                    {copy.dialog.cancelBtn}
                  </Button>
                  <Button type="submit" variant="default" data-action="submit-online-topup" disabled={submitting || currencyUnchosen} className="min-h-11">
                    {submitting ? copy.dialog.onlineSubmittingBtn : snapshot.paymentSandbox ? copy.sandbox.submitBtn : copy.dialog.onlineSubmitBtn}
                  </Button>
                </div>
              </form>
            ) : onlineFlow === 'scanning' && scanningOrder?.confirmUrl ? (
              <div data-online-flow="sandbox" role="status" className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4">
                <div className="space-y-1">
                  <span className="inline-flex rounded-full border border-warn/30 bg-surface px-2.5 py-0.5 type-caption font-medium text-warn">
                    {copy.sandbox.badge}
                  </span>
                  <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.sandbox.confirmTitle}</h3>
                  <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.sandbox.confirmBody}</p>
                </div>
                <dl className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-surface p-3.5 sm:grid-cols-2">
                  <div>
                    <dt className="type-caption text-ink-muted">{copy.dialog.scanning.orderRefLabel}</dt>
                    <dd className="font-mono type-body text-ink">{scanningOrder.shortRef}</dd>
                  </div>
                  <div>
                    <dt className="type-caption text-ink-muted">{copy.sandbox.creditedLabel}</dt>
                    <dd className="font-mono type-body font-medium text-ink">{formatMinorAmount(scanningOrder.amountMinor, locale, activeCurrency)}</dd>
                  </div>
                </dl>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button type="button" variant="outline" disabled={checkingStatus} onClick={() => setOnlineFlow('editing')} className="min-h-11">
                    {copy.dialog.scanning.backToEditBtn}
                  </Button>
                  <Button
                    type="button"
                    variant="default"
                    data-action="confirm-sandbox-payment"
                    disabled={checkingStatus}
                    onClick={() => void handleCheckScanningStatus()}
                    className="min-h-11"
                  >
                    {checkingStatus ? copy.sandbox.confirmingBtn : copy.sandbox.confirmBtn}
                  </Button>
                </div>
              </div>
            ) : onlineFlow === 'scanning' && scanningOrder ? (
              <div data-online-flow="scanning" role="status" className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-info/30 bg-info-soft p-4">
                <div className="space-y-1">
                  <span className="inline-flex rounded-full border border-info/30 bg-surface px-2.5 py-0.5 type-caption font-medium text-info">
                    {copy.dialog.scanning.badge}
                  </span>
                  <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.dialog.scanning.title}</h3>
                  <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.dialog.scanning.body}</p>
                </div>

                <dl className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-surface p-3.5 sm:grid-cols-2">
                  <div>
                    <dt className="type-caption text-ink-muted">{copy.dialog.scanning.orderRefLabel}</dt>
                    <dd className="font-mono type-body text-ink">{scanningOrder.shortRef}</dd>
                  </div>
                  <div>
                    <dt className="type-caption text-ink-muted">{copy.dialog.scanning.amountLabel}</dt>
                    <dd className="font-mono type-body font-medium text-ink">{formatMinorAmount(scanningOrder.amountMinor, locale, activeCurrency)}</dd>
                  </div>
                  <div>
                    <dt className="type-caption text-ink-muted">{copy.dialog.scanning.countdownLabel}</dt>
                    <dd data-scanning-countdown="" className="font-mono type-body text-ink">
                      {remainingCountdownSec} {copy.dialog.scanning.countdownUnitSec}
                    </dd>
                  </div>
                  <div>
                    <dt className="type-caption text-ink-muted">{copy.dialog.scanning.qrPayloadLabel}</dt>
                    <dd className="font-mono type-caption text-ink [overflow-wrap:anywhere]">{scanningOrder.qrCodeText}</dd>
                  </div>
                </dl>

                {remainingCountdownSec === 0 ? (
                  <p className="type-caption font-medium text-warn [overflow-wrap:anywhere]">{copy.dialog.scanning.expiredHint}</p>
                ) : null}

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    data-action="back-to-edit"
                    disabled={checkingStatus || submitting}
                    onClick={() => setOnlineFlow('editing')}
                    className="min-h-11"
                  >
                    {copy.dialog.scanning.backToEditBtn}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    data-action="refresh-qr"
                    disabled={checkingStatus || submitting}
                    onClick={() => void executeOnlineTopupRequest(scanningOrder.amountMinor)}
                    className="min-h-11"
                  >
                    {copy.dialog.scanning.refreshQrBtn}
                  </Button>
                  <Button
                    type="button"
                    variant="default"
                    data-action="check-topup-status"
                    disabled={checkingStatus || submitting}
                    onClick={() => void handleCheckScanningStatus()}
                    className="min-h-11"
                  >
                    {checkingStatus ? copy.dialog.scanning.checkingStatusBtn : copy.dialog.scanning.checkStatusBtn}
                  </Button>
                </div>
              </div>
            ) : onlineFlow === 'succeeded' && onlineReceipt ? (
              <div data-online-flow="succeeded" role="status" className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-4">
                <div className="space-y-1">
                  <span className="inline-flex rounded-full border border-ok/30 bg-surface px-2.5 py-0.5 type-caption font-medium text-ok">
                    {snapshot.paymentSandbox ? copy.sandbox.badge : copy.dialog.succeeded.badge}
                  </span>
                  <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">
                    {snapshot.paymentSandbox ? copy.sandbox.succeededTitle : copy.dialog.succeeded.title}
                  </h3>
                </div>

                <dl className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-surface p-3.5 sm:grid-cols-2">
                  <div>
                    <dt className="type-caption text-ink-muted">{copy.dialog.succeeded.orderRefLabel}</dt>
                    <dd className="font-mono type-body text-ink">{onlineReceipt.shortRef}</dd>
                  </div>
                  <div>
                    <dt className="type-caption text-ink-muted">
                      {snapshot.paymentSandbox ? copy.sandbox.creditedLabel : copy.dialog.succeeded.creditedAmountLabel}
                    </dt>
                    <dd className="font-mono type-body font-medium text-ok">{formatMinorAmount(onlineReceipt.amountMinor, locale, activeCurrency)}</dd>
                  </div>
                  <div>
                    <dt className="type-caption text-ink-muted">{copy.dialog.succeeded.availableAfterLabel}</dt>
                    <dd className="font-mono type-body text-ink">{formatMinorAmount(onlineReceipt.availableAfterMinor, locale, activeCurrency)}</dd>
                  </div>
                  <div>
                    <dt className="type-caption text-ink-muted">{copy.dialog.succeeded.settledAtLabel}</dt>
                    <dd className="type-caption text-ink">{formatWhen(onlineReceipt.settledAt, locale)}</dd>
                  </div>
                </dl>

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setOnlineReceipt(null)
                      setOnlineFlow('editing')
                    }}
                    className="min-h-11"
                  >
                    {copy.dialog.succeeded.topupAgainBtn}
                  </Button>
                  <Button type="button" variant="default" data-action="finish-topup" onClick={() => setDialogOpen(false)} className="min-h-11">
                    {copy.dialog.succeeded.doneBtn}
                  </Button>
                </div>
              </div>
            ) : (
              <div data-online-flow="failed" role="alert" className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-4">
                <div className="space-y-1">
                  <span className="inline-flex rounded-full border border-danger/30 bg-surface px-2.5 py-0.5 type-caption font-medium text-danger">
                    {copy.dialog.failed.badge}
                  </span>
                  <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.dialog.failed.title}</h3>
                  <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.dialog.failed.body}</p>
                  {onlineFailureReason ? (
                    <p className="type-caption font-mono text-ink [overflow-wrap:anywhere]">
                      {copy.dialog.failed.reasonPrefix}
                      {onlineFailureReason}
                    </p>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button type="button" variant="outline" data-action="back-to-edit" onClick={() => setOnlineFlow('editing')} className="min-h-11">
                    {copy.dialog.failed.backToEditBtn}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    data-action="switch-to-transfer"
                    onClick={() => handleSwitchMethod('bank_transfer')}
                    className="min-h-11"
                  >
                    {copy.dialog.failed.switchToTransferBtn}
                  </Button>
                  <Button
                    type="button"
                    variant="default"
                    data-action="retry-online-topup"
                    disabled={submitting}
                    onClick={() => {
                      if (lastOnlineAmountMinor && lastOnlineAmountMinor > 0n) {
                        void executeOnlineTopupRequest(lastOnlineAmountMinor)
                      } else {
                        setOnlineFlow('editing')
                      }
                    }}
                    className="min-h-11"
                  >
                    {copy.dialog.failed.retryBtn}
                  </Button>
                </div>
              </div>
            )
          ) : transferFlow === 'editing' ? (
            /* 分支 B：内测对公银行转账凭证提交（OW09） */
            <form
              method="POST"
              action="/api/wallet/transfers"
              data-topup-form="bank_transfer"
              aria-labelledby={transferFormHeadingId}
              noValidate
              onSubmit={handleSubmitBankTransferForm}
              className="min-w-0 space-y-4"
            >
              {currencyChoice}
              <h3 id={transferFormHeadingId} className="sr-only">
                {copy.dialog.methodTransferLabel}
              </h3>

              {/* 对公专户信息展示 */}
              <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5">
                <p className="type-caption font-medium text-ink">{copy.dialog.transfer.beneficiaryTitle}</p>
                {snapshot.bankAccountConfigured ? (
                  <dl className="grid grid-cols-1 gap-1.5 type-caption sm:grid-cols-3">
                    <div>
                      <dt className="text-ink-muted">{copy.dialog.transfer.beneficiaryNameLabel}</dt>
                      <dd className="font-medium text-ink [overflow-wrap:anywhere]">{snapshot.beneficiaryName}</dd>
                    </div>
                    <div>
                      <dt className="text-ink-muted">{copy.dialog.transfer.beneficiaryBankLabel}</dt>
                      <dd className="font-medium text-ink [overflow-wrap:anywhere]">{snapshot.beneficiaryBank}</dd>
                    </div>
                    <div>
                      <dt className="text-ink-muted">{copy.dialog.transfer.beneficiaryAccountLabel}</dt>
                      <dd className="font-mono font-medium text-ink [overflow-wrap:anywhere]">
                        {snapshot.beneficiaryAccount ?? snapshot.beneficiaryAccountMasked}
                      </dd>
                    </div>
                    {snapshot.beneficiarySwift ? (
                      <div>
                        <dt className="text-ink-muted">{copy.dialog.transfer.beneficiarySwiftLabel}</dt>
                        <dd className="font-mono font-medium text-ink [overflow-wrap:anywhere]">{snapshot.beneficiarySwift}</dd>
                      </div>
                    ) : null}
                    {snapshot.beneficiaryCurrency ? (
                      <div>
                        <dt className="text-ink-muted">{copy.dialog.transfer.beneficiaryCurrencyLabel}</dt>
                        <dd className="font-medium text-ink">{snapshot.beneficiaryCurrency}</dd>
                      </div>
                    ) : null}
                  </dl>
                ) : (
                  <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.dialog.transfer.beneficiaryUnconfigured}</p>
                )}
                {snapshot.bankAccountConfigured ? (
                  snapshot.remittanceCode ? (
                    <p className="type-caption text-ink [overflow-wrap:anywhere]">
                      {copy.dialog.transfer.remittanceCodeLabel}
                      <strong className="ml-1 font-mono">{snapshot.remittanceCode}</strong>
                    </p>
                  ) : (
                    <p className="type-caption text-ink [overflow-wrap:anywhere]">
                      {copy.dialog.transfer.remittanceCodeMissing}{' '}
                      <a href="/onboarding/first-fund?from=wallet-topup" className="inline-flex min-h-11 items-center font-medium underline">
                        {copy.dialog.transfer.chooseCurrency}
                      </a>
                    </p>
                  )
                ) : null}
                <p className="type-caption text-warn [overflow-wrap:anywhere]">{copy.dialog.transfer.isolationRuleNotice}</p>
              </div>

              {transferSubmitFailed ? (
                <div
                  data-topup-error="submit-failed"
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="type-caption font-medium text-danger">{copy.dialog.transfer.submitFailedTitle}</p>
                    <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.dialog.transfer.submitFailedBody}</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-action="retry-bank-transfer"
                    disabled={submitting}
                    onClick={() => void executeBankTransferSubmit()}
                    className="min-h-11"
                  >
                    {copy.dialog.transfer.retryBtn}
                  </Button>
                </div>
              ) : null}

              <fieldset className="min-w-0 space-y-2">
                <legend className="type-caption font-medium text-ink">{copy.dialog.tiersLegend}</legend>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {currencyUnchosen ? <p className="col-span-full type-caption text-ink-muted">{chooseFirst}</p> : null}
                  {(currencyUnchosen ? [] : presetTiersMinor).map((tierMinor) => {
                    const tierPlain = formatMinorToPlainMajor(tierMinor, activeCurrency)
                    const isSelected = amountMajor.trim() === tierPlain
                    return (
                      <Button
                        key={String(tierMinor)}
                        type="button"
                        variant={isSelected ? 'default' : 'outline'}
                        data-tier-minor={String(tierMinor)}
                        aria-pressed={isSelected}
                        onClick={() => {
                          setAmountMajor(tierPlain)
                          setFieldErrors((prev) => ({ ...prev, amount: undefined }))
                        }}
                        className="min-h-11 font-mono"
                      >
                        {formatMinorAmount(tierMinor, locale, activeCurrency)}
                      </Button>
                    )
                  })}
                </div>
              </fieldset>

              <div className="min-w-0 space-y-1.5">
                <label htmlFor={amountInputId} className="block type-caption font-medium text-ink">
                  {copy.dialog.amountLabel}
                  {currencyUnchosen ? '' : ` (${activeCurrency})`}
                </label>
                <input
                  ref={amountInputRef}
                  type="text"
                  inputMode="decimal"
                  id={amountInputId}
                  name="amountMajor"
                  required
                  value={amountMajor}
                  placeholder={copy.dialog.amountPlaceholder}
                  aria-invalid={amountErrMsg ? 'true' : 'false'}
                  aria-describedby={amountErrMsg ? `${amountHintId} ${amountErrorId}` : amountHintId}
                  onChange={(e) => {
                    setAmountMajor(e.currentTarget.value)
                    if (fieldErrors.amount) {
                      setFieldErrors((prev) => ({ ...prev, amount: undefined }))
                    }
                  }}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono text-base text-ink"
                />
                <p id={amountHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {copy.dialog.amountHint}
                </p>
                {amountErrMsg ? (
                  <p id={amountErrorId} className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                    {amountErrMsg}
                  </p>
                ) : null}
              </div>

              <div className="min-w-0 space-y-1.5">
                <label htmlFor={remittanceInputId} className="block type-caption font-medium text-ink">
                  {copy.dialog.transfer.remittanceRefLabel}
                </label>
                <input
                  ref={remittanceInputRef}
                  type="text"
                  id={remittanceInputId}
                  name="remittanceRef"
                  required
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={remittanceRef}
                  placeholder={copy.dialog.transfer.remittanceRefPlaceholder}
                  aria-invalid={remittanceErrMsg ? 'true' : 'false'}
                  aria-describedby={remittanceErrMsg ? `${remittanceHintId} ${remittanceErrorId}` : remittanceHintId}
                  onChange={(e) => {
                    setRemittanceRef(e.currentTarget.value)
                    if (fieldErrors.remittanceRef) {
                      setFieldErrors((prev) => ({ ...prev, remittanceRef: undefined }))
                    }
                  }}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono text-base text-ink"
                />
                <p id={remittanceHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {copy.dialog.transfer.remittanceRefHint}
                </p>
                {remittanceErrMsg ? (
                  <p id={remittanceErrorId} className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                    {remittanceErrMsg}
                  </p>
                ) : null}
              </div>

              <div className="min-w-0 space-y-1.5">
                <label htmlFor={slipInputId} className="block type-caption font-medium text-ink">
                  {copy.dialog.transfer.slipFileLabel}
                </label>
                <input
                  ref={slipInputRef}
                  type="file"
                  id={slipInputId}
                  name="slipFile"
                  accept="application/pdf,image/jpeg,image/png"
                  aria-invalid={slipErrMsg ? 'true' : 'false'}
                  aria-describedby={slipErrMsg ? `${slipHintId} ${slipErrorId}` : slipHintId}
                  onChange={(e) => {
                    const picked = e.currentTarget.files?.[0] ?? null
                    slipBytesRef.current = picked
                    setSlipFile(picked ? { name: picked.name, type: picked.type, size: picked.size } : null)
                    if (fieldErrors.slipFile) {
                      setFieldErrors((prev) => ({ ...prev, slipFile: undefined }))
                    }
                  }}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
                />
                <p id={slipHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {slipFile ? `${copy.dialog.transfer.selectedFilePrefix}${redactRawUuids(slipFile.name, 'SLP')}` : copy.dialog.transfer.slipFileHint}
                </p>
                {slipErrMsg ? (
                  <p id={slipErrorId} className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                    {slipErrMsg}
                  </p>
                ) : null}
              </div>

              <div className="min-w-0 space-y-1.5">
                <label htmlFor={transferNoteId} className="block type-caption font-medium text-ink">
                  {copy.dialog.transfer.noteLabel}
                </label>
                <textarea
                  id={transferNoteId}
                  name="transferNote"
                  rows={2}
                  maxLength={300}
                  value={transferNote}
                  placeholder={copy.dialog.transfer.notePlaceholder}
                  onChange={(e) => setTransferNote(e.currentTarget.value)}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-base text-ink"
                />
              </div>

              <BankBlockedNotice text={bankBlocked} />

              <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
                <Button type="button" variant="outline" onClick={() => setDialogOpen(false)} disabled={submitting} className="min-h-11">
                  {copy.dialog.cancelBtn}
                </Button>
                <Button
                  type="submit"
                  variant="default"
                  data-action="submit-bank-transfer"
                  disabled={submitting || currencyUnchosen || bankBlocked !== null}
                  className="min-h-11"
                >
                  {submitting ? copy.dialog.transfer.submittingBtn : copy.dialog.transfer.submitBtn}
                </Button>
              </div>
            </form>
          ) : transferReceipt ? (
            /* OW10：对公转账凭证已提交进入待到账人工核对队列（pending_settlement），当前可用余额严格不变 */
            <div
              data-transfer-flow="pending_settlement"
              role="status"
              className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4"
            >
              <div className="space-y-1">
                <span className="inline-flex rounded-full border border-warn/30 bg-surface px-2.5 py-0.5 type-caption font-medium text-warn">
                  {copy.dialog.transfer.pendingReceiptBadge}
                </span>
                <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.dialog.transfer.pendingReceiptTitle}</h3>
                <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.dialog.transfer.pendingReceiptBody}</p>
              </div>

              <dl className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-surface p-3.5 sm:grid-cols-2">
                <div>
                  <dt className="type-caption text-ink-muted">{copy.dialog.transfer.receiptRefLabel}</dt>
                  <dd className="font-mono type-body text-ink">{transferReceipt.shortRef}</dd>
                </div>
                <div>
                  <dt className="type-caption text-ink-muted">{copy.dialog.transfer.pendingAmountRowLabel}</dt>
                  <dd className="font-mono type-body font-medium text-ink">{formatMinorAmount(transferReceipt.amountMinor, locale, activeCurrency)}</dd>
                </div>
                <div>
                  <dt className="type-caption text-ink-muted">{copy.dialog.transfer.remittanceRowLabel}</dt>
                  <dd className="font-mono type-caption text-ink [overflow-wrap:anywhere]">{transferReceipt.remittanceRef}</dd>
                </div>
                {transferReceipt.slipKeptFirst ? (
                  <div className="sm:col-span-2">
                    <dd data-slip-kept-first="" className="type-caption font-medium text-warn [overflow-wrap:anywhere]">
                      {copy.dialog.transfer.slipKeptFirst}
                    </dd>
                  </div>
                ) : null}
                {transferReceipt.slipFileName ? (
                  <div>
                    <dt className="type-caption text-ink-muted">{copy.dialog.transfer.slipNameRowLabel}</dt>
                    <dd className="type-caption text-ink [overflow-wrap:anywhere]">{transferReceipt.slipFileName}</dd>
                  </div>
                ) : null}
                <div className="sm:col-span-2">
                  <dt className="type-caption text-ink-muted">{copy.dialog.transfer.availableUnchangedRowLabel}</dt>
                  <dd className="font-mono type-body text-ink">{formatMinorAmount(transferReceipt.availableUnchangedMinor, locale, activeCurrency)}</dd>
                </div>
              </dl>

              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setTransferReceipt(null)
                    setRemittanceRef('')
                    setSlipFile(null)
                    slipBytesRef.current = null
                    setTransferNote('')
                    setTransferFlow('editing')
                  }}
                  className="min-h-11"
                >
                  {copy.dialog.transfer.submitAnotherBtn}
                </Button>
                <Button type="button" variant="default" data-action="finish-transfer" onClick={() => setDialogOpen(false)} className="min-h-11">
                  {copy.dialog.transfer.doneBtn}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </WalletTopupOverlay>
    </div>
  )
}
