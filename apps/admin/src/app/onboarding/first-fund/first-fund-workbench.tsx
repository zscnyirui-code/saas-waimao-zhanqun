'use client'

import type { WalletCurrency } from '@platform/core'
import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { bankBlockedReason, serverBankRefusal } from '@/lib/wallet-currency-choice'
import type { WalletCurrencyOption } from '@/server/wallet-currency'
import { slipFileToBase64 } from '../../wallet/slip-base64'
import { BankTransferCard } from './bank-transfer-card'
import { CurrencyLockCard } from './currency-lock-card'
import { EstimateBalanceCard } from './estimate-balance-card'
import {
  applyPendingTransferToWallet,
  type BankTransferFieldErrors,
  buildDeterministicVoucherRef,
  computeFirstBuildEstimateBigInt,
  createDefaultUnconnectedWalletSnapshot,
  type FirstFundPanelPhase,
  type FirstFundTransferPhase,
  parseFirstFundWalletSnapshot,
  parseOnboardingEstimateInputs,
  parseTransferSubmitResponse,
  resolveEffectiveCurrencyState,
  type SafeFirstFundWalletSnapshot,
  type SafeTransferRecordView,
  type TransferSlipFileCandidate,
  validateBankTransferEvidence,
} from './first-fund-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export interface OnboardingFirstFundWorkbenchProps {
  readonly locale: 'zh-CN' | 'en'
  readonly initialCurrency: WalletCurrency
  /** which currencies can be paid and used; absent when it could not be read */
  readonly currencyOptions?: readonly WalletCurrencyOption[]
  /** no currency can be both paid and used: none is shown as selected */
  readonly undecided?: boolean
  /** the wallet page that opened this one: no wizard step number and no wizard links */
  readonly walletBack?: string | null
}

export function OnboardingFirstFundWorkbench({
  locale,
  initialCurrency,
  currencyOptions,
  undecided = false,
  walletBack = null,
}: OnboardingFirstFundWorkbenchProps) {
  const messages = locale === 'en' ? enMessages : zhMessages
  const copy = useMemo(
    () => (walletBack ? { ...messages, estimateCard: { ...messages.estimateCard, badge: messages.nav.estimateBadgeOutsideWizard } } : messages),
    [messages, walletBack],
  )

  // 1. 建站预估输入状态（语种数 + 候选与已确认事实规模）
  const [estimatePhase, setEstimatePhase] = useState<FirstFundPanelPhase>('loading')
  const [estimateInputs, setEstimateInputs] = useState<{
    readonly localeCount: number
    readonly confirmedFactCount: number
    readonly pendingFactCount: number
  } | null>(null)

  // 2. 钱包首充快照与币种锁定状态
  const [walletPhase, setWalletPhase] = useState<FirstFundPanelPhase>('loading')
  const [walletSnapshot, setWalletSnapshot] = useState<SafeFirstFundWalletSnapshot>(createDefaultUnconnectedWalletSnapshot)
  const [draftCurrency, setDraftCurrency] = useState<WalletCurrency>(initialCurrency)
  const [clientLockedCurrency, setClientLockedCurrency] = useState<WalletCurrency | null>(null)

  // 3. 对公转账凭证提交与人工核对状态机
  const [transferPhase, setTransferPhase] = useState<FirstFundTransferPhase>('idle')
  const [amountInput, setAmountInput] = useState('')
  const [payerNameInput, setPayerNameInput] = useState('')
  const [remittanceRefInput, setRemittanceRefInput] = useState('')
  const [selectedFile, setSelectedFile] = useState<TransferSlipFileCandidate | null>(null)
  const [lockFailed, setLockFailed] = useState(false)
  const [lockAckChecked, setLockAckChecked] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<BankTransferFieldErrors>({})
  const [serverSubmitError, setServerSubmitError] = useState<'conflict' | 'failed' | 'file' | 'virus' | null>(null)
  const [slipKeptFirst, setSlipKeptFirst] = useState(false)
  const slipBytesRef = useRef<File | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [refreshingStatus, setRefreshingStatus] = useState(false)
  const [activeTransferRecord, setActiveTransferRecord] = useState<SafeTransferRecordView | null>(null)

  const estimateAbortRef = useRef<AbortController | null>(null)
  const walletAbortRef = useRef<AbortController | null>(null)
  const submitAbortRef = useRef<AbortController | null>(null)
  const estimateSeqRef = useRef(0)
  const walletSeqRef = useRef(0)

  const effectiveCurrencyState = useMemo(
    () =>
      resolveEffectiveCurrencyState({
        serverCurrency: walletSnapshot.currency,
        serverLocked: walletSnapshot.currencyLocked,
        clientLockedCurrency,
        draftCurrency,
      }),
    [walletSnapshot.currency, walletSnapshot.currencyLocked, clientLockedCurrency, draftCurrency],
  )

  const [picked, setPicked] = useState(false)
  const unchosen = undecided && !picked && !effectiveCurrencyState.isLocked
  const [refusal, setRefusal] = useState<{ currency: string; text: string } | null>(null)
  const openingIn = effectiveCurrencyState.isLocked || unchosen ? null : effectiveCurrencyState.effectiveCurrency
  const bankBlocked = bankBlockedReason(currencyOptions, openingIn, locale) ?? (refusal && refusal.currency === openingIn ? refusal.text : null)

  const estimate = useMemo(() => {
    if (!estimateInputs) return null
    return computeFirstBuildEstimateBigInt({
      localeCount: estimateInputs.localeCount,
      confirmedFactCount: estimateInputs.confirmedFactCount,
      pendingFactCount: estimateInputs.pendingFactCount,
      currency: effectiveCurrencyState.effectiveCurrency,
    })
  }, [estimateInputs, effectiveCurrencyState.effectiveCurrency])

  const loadEstimate = useCallback(async () => {
    estimateAbortRef.current?.abort()
    const controller = new AbortController()
    estimateAbortRef.current = controller
    const seq = ++estimateSeqRef.current
    setEstimatePhase('loading')

    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : ''
      const sessionRes = await fetch('/api/onboarding/session', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: origin ? { Origin: origin } : undefined,
        signal: controller.signal,
      })

      if (controller.signal.aborted || seq !== estimateSeqRef.current) return
      if (!sessionRes.ok) {
        setEstimatePhase('error')
        setEstimateInputs(null)
        return
      }

      const [marketsRes, factsRes] = await Promise.all([
        fetch('/api/onboarding/markets', {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        }),
        fetch('/api/merchant/facts', {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        }),
      ])

      if (controller.signal.aborted || seq !== estimateSeqRef.current) return
      if (!marketsRes.ok || !factsRes.ok) {
        setEstimatePhase('error')
        setEstimateInputs(null)
        return
      }

      const [sessionJson, marketsJson, factsJson] = await Promise.all([
        sessionRes.json().catch(() => null),
        marketsRes.json().catch(() => null),
        factsRes.json().catch(() => null),
      ])
      if (controller.signal.aborted || seq !== estimateSeqRef.current) return

      const parsedInputs = parseOnboardingEstimateInputs({
        sessionRaw: sessionJson,
        marketsRaw: marketsJson,
        factsRaw: factsJson,
      })
      if (!parsedInputs) {
        setEstimatePhase('error')
        setEstimateInputs(null)
        return
      }

      setEstimateInputs(parsedInputs)
      setEstimatePhase('ready')
    } catch {
      if (!controller.signal.aborted && seq === estimateSeqRef.current) {
        setEstimatePhase('error')
        setEstimateInputs(null)
      }
    }
  }, [])

  const loadWalletSnapshot = useCallback(async (isManualRefresh = false) => {
    walletAbortRef.current?.abort()
    const controller = new AbortController()
    walletAbortRef.current = controller
    const seq = ++walletSeqRef.current

    if (isManualRefresh) {
      setRefreshingStatus(true)
    } else {
      setWalletPhase('loading')
    }

    try {
      const res = await fetch('/api/wallet/first-fund', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      })
      if (controller.signal.aborted || seq !== walletSeqRef.current) return

      // 服务端钱包接口尚未挂载（404 / 501）时诚实降级为未接通在线网关的零余额基线
      if (res.status === 404 || res.status === 501) {
        if (!isManualRefresh) {
          setWalletSnapshot(createDefaultUnconnectedWalletSnapshot())
          setWalletPhase('ready')
        }
        return
      }

      if (!res.ok) {
        if (!isManualRefresh) {
          setWalletPhase('error')
        }
        return
      }

      const parsed = parseFirstFundWalletSnapshot(await res.json().catch(() => null))
      if (controller.signal.aborted || seq !== walletSeqRef.current) return
      if (!parsed) {
        if (!isManualRefresh) {
          setWalletPhase('error')
        }
        return
      }

      setWalletSnapshot(parsed)
      if (parsed.currencyLocked && parsed.currency) {
        setClientLockedCurrency(parsed.currency)
      }
      if (parsed.latestTransfer) {
        setActiveTransferRecord(parsed.latestTransfer)
        setTransferPhase(parsed.latestTransfer.status)
      }
      setWalletPhase('ready')
    } catch {
      if (!controller.signal.aborted && seq === walletSeqRef.current && !isManualRefresh) {
        setWalletPhase('error')
      }
    } finally {
      if (!controller.signal.aborted && seq === walletSeqRef.current && isManualRefresh) {
        setRefreshingStatus(false)
      }
    }
  }, [])

  useEffect(() => {
    void loadEstimate()
    void loadWalletSnapshot(false)
    return () => {
      estimateAbortRef.current?.abort()
      walletAbortRef.current?.abort()
      submitAbortRef.current?.abort()
    }
  }, [loadEstimate, loadWalletSnapshot])

  const handleSelectCurrency = (next: WalletCurrency) => {
    if (effectiveCurrencyState.isLocked) return
    setDraftCurrency(next)
    setFieldErrors((prev) => (prev.amount ? { ...prev, amount: undefined } : prev))
  }

  const handleConfirmLockCurrency = async (locked: WalletCurrency) => {
    setLockFailed(false)
    const saved = await fetch('/api/wallet/first-fund', {
      method: 'POST',
      mode: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currency: locked }),
    }).then(
      (res) => res,
      () => null,
    )
    if (!saved?.ok) {
      setLockFailed(true)
      // 已锁成别的币种时，读回服务端记录
      if (saved?.status === 409) void loadWalletSnapshot(false)
      return
    }
    setClientLockedCurrency(locked)
    // the wallet exists now, so it has its remittance code: read it
    void loadWalletSnapshot(true)
    setLockAckChecked(true)
    setFieldErrors((prev) => (prev.lockAck ? { ...prev, lockAck: undefined } : prev))
  }

  const handleAmountChange = (value: string) => {
    setAmountInput(value)
    if (fieldErrors.amount) {
      setFieldErrors((prev) => ({ ...prev, amount: undefined }))
    }
  }

  const handlePayerNameChange = (value: string) => {
    setPayerNameInput(value)
    if (fieldErrors.payerName) {
      setFieldErrors((prev) => ({ ...prev, payerName: undefined }))
    }
  }

  const handleRemittanceRefChange = (value: string) => {
    setRemittanceRefInput(value)
    if (fieldErrors.remittanceRef) {
      setFieldErrors((prev) => ({ ...prev, remittanceRef: undefined }))
    }
  }

  const handleSlipFileChange = (file: TransferSlipFileCandidate | null, bytes: File | null) => {
    slipBytesRef.current = bytes
    setSelectedFile(file)
    if (fieldErrors.slipFile) {
      setFieldErrors((prev) => ({ ...prev, slipFile: undefined }))
    }
  }

  const handleLockAckChange = (checked: boolean) => {
    setLockAckChecked(checked)
    if (checked && fieldErrors.lockAck) {
      setFieldErrors((prev) => ({ ...prev, lockAck: undefined }))
    }
  }

  const handleSubmitTransfer = async () => {
    if (submitting || bankBlocked) return
    const activeCurrency = effectiveCurrencyState.effectiveCurrency

    const check = validateBankTransferEvidence({
      amountRaw: amountInput,
      currency: activeCurrency,
      payerAccountNameRaw: payerNameInput,
      remittanceRefRaw: remittanceRefInput,
      slipFile: selectedFile,
      requireLockAck: !effectiveCurrencyState.isLocked,
      lockAckChecked,
    })

    if (!check.ok) {
      setFieldErrors(check.errors)
      setServerSubmitError(null)
      setTransferPhase('evidence_insufficient')
      return
    }

    setFieldErrors({})
    setServerSubmitError(null)
    submitAbortRef.current?.abort()
    const controller = new AbortController()
    submitAbortRef.current = controller
    setSubmitting(true)

    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : ''
      const res = await fetch('/api/wallet/transfers', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: origin ? { 'Content-Type': 'application/json', Origin: origin } : { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currency: activeCurrency,
          amountMinor: check.amountMinor.toString(),
          remittanceRef: check.remittanceRef,
          payerAccountName: check.payerAccountName,
          slipFileName: selectedFile?.name ?? '',
          slipFileSize: selectedFile?.size ?? 0,
          slipMimeType: selectedFile?.type ?? '',
          ...(slipBytesRef.current ? { fileContentBase64: await slipFileToBase64(slipBytesRef.current) } : {}),
          lockCurrency: true,
        }),
        signal: controller.signal,
      })

      if (controller.signal.aborted) return

      if (res.status === 422) {
        const reason = ((await res.json().catch(() => null)) as { reason?: unknown } | null)?.reason
        if (reason === 'virus_found') setServerSubmitError('virus')
        else setTransferPhase('evidence_insufficient')
        return
      }
      if (res.status === 400) {
        const body = await res
          .clone()
          .json()
          .catch(() => null)
        const refused = serverBankRefusal(body, activeCurrency, locale)
        if (refused) {
          setRefusal({ currency: activeCurrency, text: refused })
          return
        }
      }
      // the fields were checked above, so a refused request with a file is the file
      if ((res.status === 400 || res.status === 413) && slipBytesRef.current) {
        setServerSubmitError('file')
        return
      }
      if (res.status === 409) {
        setServerSubmitError('conflict')
        return
      }

      // 服务端转账接口未挂载时（404 / 501），在本地进入诚实待财务核对态（绝不增加可用余额）
      if (res.status === 404 || res.status === 501) {
        const nextLedger = applyPendingTransferToWallet(
          {
            availableBalanceMinor: walletSnapshot.availableBalanceMinor,
            pendingReviewMinor: walletSnapshot.pendingReviewMinor,
            currency: activeCurrency,
            currencyLocked: effectiveCurrencyState.isLocked,
          },
          check.amountMinor,
          activeCurrency,
        )
        const nowDisplay = new Date()
          .toISOString()
          .replace('T', ' ')
          .replace(/\.\d{3}Z$/, ' UTC')
        setClientLockedCurrency(nextLedger.currency)
        setWalletSnapshot((prev) => ({
          ...prev,
          currency: nextLedger.currency,
          currencyLocked: true,
          availableBalanceMinor: nextLedger.availableBalanceMinor,
          pendingReviewMinor: nextLedger.pendingReviewMinor,
        }))
        setActiveTransferRecord({
          displayReceiptRef: buildDeterministicVoucherRef(check.normalizedRef, 'SLIP'),
          status: 'pending_review',
          currency: nextLedger.currency,
          amountMinor: check.amountMinor,
          remittanceRef: check.remittanceRef,
          payerAccountName: check.payerAccountName,
          submittedAtDisplay: nowDisplay,
          creditedAtDisplay: null,
        })
        setTransferPhase('pending_review')
        return
      }

      if (!res.ok) {
        setServerSubmitError('failed')
        return
      }

      const answer = (await res.json().catch(() => null)) as { slipKeptFirst?: unknown } | null
      const parsed = parseTransferSubmitResponse(answer)
      if (controller.signal.aborted) return
      if (!parsed) {
        setServerSubmitError('failed')
        return
      }

      setClientLockedCurrency(parsed.transfer.currency)
      setActiveTransferRecord(parsed.transfer)
      setSlipKeptFirst(answer?.slipKeptFirst === true)
      // a first submission opens the wallet: fetch the code it now has
      if (walletSnapshot.beneficiaryAccount && !walletSnapshot.beneficiaryAccount.memoCode) void loadWalletSnapshot(true)

      if (parsed.transfer.status === 'credited') {
        setWalletSnapshot((prev) => ({
          ...prev,
          currency: parsed.transfer.currency,
          currencyLocked: true,
          availableBalanceMinor: parsed.wallet?.availableBalanceMinor ?? prev.availableBalanceMinor,
          pendingReviewMinor: parsed.wallet?.pendingReviewMinor ?? 0n,
          latestTransfer: parsed.transfer,
        }))
        setTransferPhase('credited')
        return
      }

      // 待人工核对态（pending_review / waitfund）：严格遵守零虚增余额铁律，可用余额保持原值不变！
      const safePendingWallet = applyPendingTransferToWallet(
        {
          availableBalanceMinor: walletSnapshot.availableBalanceMinor,
          pendingReviewMinor: walletSnapshot.pendingReviewMinor,
          currency: parsed.transfer.currency,
          currencyLocked: true,
        },
        parsed.wallet?.pendingReviewMinor ?? parsed.transfer.amountMinor,
        parsed.transfer.currency,
      )
      setWalletSnapshot((prev) => ({
        ...prev,
        currency: safePendingWallet.currency,
        currencyLocked: true,
        availableBalanceMinor: safePendingWallet.availableBalanceMinor,
        pendingReviewMinor: safePendingWallet.pendingReviewMinor,
        latestTransfer: parsed.transfer,
      }))
      setTransferPhase('pending_review')
    } catch {
      if (!controller.signal.aborted) {
        setServerSubmitError('failed')
      }
    } finally {
      if (!controller.signal.aborted) {
        setSubmitting(false)
      }
    }
  }

  return (
    <div data-onboarding-first-fund="" className="mt-5 w-full min-w-0 max-w-6xl space-y-5">
      <EstimateBalanceCard
        copy={copy}
        locale={locale}
        estimatePhase={estimatePhase}
        walletPhase={walletPhase}
        estimate={estimate}
        activeCurrency={effectiveCurrencyState.effectiveCurrency}
        currencyUndecided={unchosen}
        walletOpened={effectiveCurrencyState.isLocked}
        availableBalanceMinor={walletSnapshot.availableBalanceMinor}
        pendingReviewMinor={walletSnapshot.pendingReviewMinor}
        onRetryEstimate={() => void loadEstimate()}
        onRetryWallet={() => void loadWalletSnapshot(false)}
      />

      <CurrencyLockCard
        copy={copy}
        locale={locale}
        activeCurrency={effectiveCurrencyState.effectiveCurrency}
        isLocked={effectiveCurrencyState.isLocked}
        onSelectCurrency={(next) => {
          setPicked(true)
          handleSelectCurrency(next)
        }}
        undecided={unchosen}
        {...(currencyOptions ? { options: currencyOptions } : {})}
        lockFailed={lockFailed}
        onConfirmLockCurrency={(currency) => void handleConfirmLockCurrency(currency)}
      />

      <BankTransferCard
        copy={copy}
        locale={locale}
        activeCurrency={effectiveCurrencyState.effectiveCurrency}
        isCurrencyLocked={effectiveCurrencyState.isLocked}
        currencyUndecided={unchosen}
        bankBlocked={bankBlocked}
        onlineGatewayConnected={walletSnapshot.onlineGatewayConnected}
        beneficiaryAccount={walletSnapshot.beneficiaryAccount}
        availableBalanceMinor={walletSnapshot.availableBalanceMinor}
        recommendedTopupMinor={estimate?.recommendedTopupMinor ?? null}
        transferPhase={transferPhase}
        amountInput={amountInput}
        payerNameInput={payerNameInput}
        remittanceRefInput={remittanceRefInput}
        selectedFile={selectedFile}
        lockAckChecked={lockAckChecked}
        fieldErrors={fieldErrors}
        serverSubmitError={serverSubmitError}
        submitting={submitting}
        refreshingStatus={refreshingStatus}
        activeTransferRecord={activeTransferRecord}
        slipKeptFirst={slipKeptFirst}
        onAmountChange={handleAmountChange}
        onPayerNameChange={handlePayerNameChange}
        onRemittanceRefChange={handleRemittanceRefChange}
        onSlipFileChange={handleSlipFileChange}
        onLockAckChange={handleLockAckChange}
        onSubmitTransfer={() => void handleSubmitTransfer()}
        onRefreshStatus={() => void loadWalletSnapshot(true)}
      />

      {walletBack ? (
        <Button asChild className="ui-press-primary min-h-11">
          <Link href={walletBack} data-wizard-nav="back-wallet-transfer">
            {copy.nav.backToWallet}
          </Link>
        </Button>
      ) : (
        <footer className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:flex-row sm:items-center sm:justify-between">
          <p className="min-w-0 flex-1 type-caption text-ink-muted">{copy.footer.progressNote}</p>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/onboarding/fact-review" data-wizard-nav="back-fact-review">
                {copy.nav.backToFactReview}
              </Link>
            </Button>
            <Button asChild variant="default" className="ui-press-primary min-h-11">
              <Link href="/onboarding/style-preview" data-wizard-nav="continue-style-preview">
                {copy.nav.continueToStylePreview}
              </Link>
            </Button>
          </div>
        </footer>
      )}
    </div>
  )
}
