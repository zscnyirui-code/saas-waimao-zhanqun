'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { walletTaskName } from '../task-name'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { WalletNativeDialog } from './wallet-invoice-dispute-dialog'
import {
  type BillingDisputeTicketReceipt,
  createEmptyUsageLedgerPage,
  createUnconnectedWalletOverview,
  DISPUTE_REASON_CODES,
  type DisputeFieldErrors,
  type DisputeReasonCode,
  formatTokenCount,
  formatWalletLedgerAmount,
  formatWalletMinorAmount,
  type InvoiceApplicationReceipt,
  type InvoiceFieldErrors,
  type NormalizedMerchantWalletOverview,
  type NormalizedUsageLedgerItem,
  type NormalizedUsageLedgerPage,
  normalizeMerchantWalletOverview,
  normalizeUsageLedgerPage,
  redactRawUuids,
  toShortWalletRef,
  type UsageLedgerStatus,
  type ValidatedInvoiceApplication,
  validateBillingDisputeInput,
  validateInvoiceApplicationInput,
  validateInvoiceTaxId,
} from './wallet-live-model'

export interface WalletLiveWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialWallet?: unknown
  readonly initialUsagePage?: unknown
  readonly pageSize?: number
}

type InvoiceFlowStep = 'editing' | 'confirming' | 'submitting' | 'failed' | 'succeeded'

function usageStatusBadgeClass(status: UsageLedgerStatus): string {
  switch (status) {
    case 'SETTLED':
      return 'border-ok/30 bg-ok-soft text-ok'
    case 'DISPUTED':
      return 'border-info/30 bg-info-soft text-info'
    case 'DECLINED':
    case 'ADJUSTED':
      return 'border-line bg-surface-muted text-ink-muted'
  }
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

// The detail panel opens below the list, off screen on a phone. One function, so it runs on opening and not on every render
const showOnOpen = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: 'nearest' })

export function WalletLiveWorkbench(props: WalletLiveWorkbenchProps) {
  const { locale, autoFetch, viewportMode = 'auto', initialWallet, initialUsagePage, pageSize = 10 } = props
  const copy = locale === 'en' ? enMessages : zhMessages
  const baseId = useId()
  const ledgerCaptionId = `${baseId}-ledger-caption`
  const adjustmentsCaptionId = `${baseId}-adjustments-caption`

  const shouldAutoFetch = autoFetch ?? (initialWallet === undefined && initialUsagePage === undefined)

  const [appliedInitialWallet, setAppliedInitialWallet] = useState<unknown>(initialWallet)
  const [appliedInitialUsage, setAppliedInitialUsage] = useState<unknown>(initialUsagePage)
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>(() => (shouldAutoFetch ? 'loading' : 'ready'))
  const [forbidden403, setForbidden403] = useState(false)
  const [loadingPage, setLoadingPage] = useState(false)

  const [wallet, setWallet] = useState<NormalizedMerchantWalletOverview>(() =>
    initialWallet !== undefined ? normalizeMerchantWalletOverview(initialWallet) : createUnconnectedWalletOverview(),
  )
  const [usagePage, setUsagePage] = useState<NormalizedUsageLedgerPage>(() =>
    initialUsagePage !== undefined ? normalizeUsageLedgerPage(initialUsagePage, wallet.currency) : createEmptyUsageLedgerPage(pageSize),
  )
  const [selectedUsageShortId, setSelectedUsageShortId] = useState<string | null>(null)

  // 开票申请四态原生 <dialog> 状态
  const [invoiceDialogOpen, setInvoiceDialogOpen] = useState(false)
  const [invoiceStep, setInvoiceStep] = useState<InvoiceFlowStep>('editing')
  const [invoiceTitle, setInvoiceTitle] = useState('')
  const [taxId, setTaxId] = useState('')
  const [taxIdTouched, setTaxIdTouched] = useState(false)
  const [amountMajor, setAmountMajor] = useState('')
  const [recipientEmail, setRecipientEmail] = useState('')
  const [invoiceErrors, setInvoiceErrors] = useState<InvoiceFieldErrors>({})
  const [validatedInvoice, setValidatedInvoice] = useState<ValidatedInvoiceApplication | null>(null)
  const [invoiceSubmitError, setInvoiceSubmitError] = useState<string | null>(null)
  const [invoiceReceipt, setInvoiceReceipt] = useState<InvoiceApplicationReceipt | null>(null)

  // 单笔流水账单争议原生 <dialog> 状态
  const [disputeDialogOpen, setDisputeDialogOpen] = useState(false)
  const [disputeTargetShortId, setDisputeTargetShortId] = useState<string | null>(null)
  const [disputeReason, setDisputeReason] = useState<DisputeReasonCode>('FAILED_TASK_CHARGED')
  const [disputeDetail, setDisputeDetail] = useState('')
  const [disputeErrors, setDisputeErrors] = useState<DisputeFieldErrors>({})
  const [submittingDispute, setSubmittingDispute] = useState(false)
  const [disputeSubmitError, setDisputeSubmitError] = useState<string | null>(null)
  const [latestDisputeReceipt, setLatestDisputeReceipt] = useState<BillingDisputeTicketReceipt | null>(null)

  const fetchSeqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)

  if (!shouldAutoFetch && (appliedInitialWallet !== initialWallet || appliedInitialUsage !== initialUsagePage)) {
    const nextWallet = initialWallet !== undefined ? normalizeMerchantWalletOverview(initialWallet) : createUnconnectedWalletOverview()
    const nextUsage = initialUsagePage !== undefined ? normalizeUsageLedgerPage(initialUsagePage, nextWallet.currency) : createEmptyUsageLedgerPage(pageSize)
    setAppliedInitialWallet(initialWallet)
    setAppliedInitialUsage(initialUsagePage)
    setWallet(nextWallet)
    setUsagePage(nextUsage)
    setForbidden403(false)
    setPhase('ready')
    setSelectedUsageShortId(null)
    setInvoiceDialogOpen(false)
    setDisputeDialogOpen(false)
  }

  const loadWalletAndUsage = useCallback(
    async (targetPage = 1) => {
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      const seq = ++fetchSeqRef.current
      setPhase('loading')
      setForbidden403(false)

      try {
        const safePageSize = Math.max(1, Math.trunc(pageSize))
        const [walletRes, usageRes] = await Promise.all([
          fetch('/api/merchant/wallet', {
            method: 'GET',
            mode: 'same-origin',
            cache: 'no-store',
            signal: controller.signal,
          }),
          fetch(`/api/merchant/wallet/usage?page=${targetPage}&pageSize=${safePageSize}`, {
            method: 'GET',
            mode: 'same-origin',
            cache: 'no-store',
            signal: controller.signal,
          }),
        ])

        if (controller.signal.aborted || seq !== fetchSeqRef.current) return

        if (walletRes.status === 403 || usageRes.status === 403) {
          setForbidden403(true)
          setWallet(createUnconnectedWalletOverview())
          setUsagePage(createEmptyUsageLedgerPage(safePageSize))
          setPhase('ready')
          return
        }

        if (walletRes.status === 404 || walletRes.status === 501 || walletRes.status === 503) {
          setWallet(createUnconnectedWalletOverview())
          setUsagePage(createEmptyUsageLedgerPage(safePageSize))
          setPhase('ready')
          return
        }

        if (!walletRes.ok) {
          setPhase('error')
          return
        }

        const walletPayload = await walletRes.json().catch(() => null)
        if (controller.signal.aborted || seq !== fetchSeqRef.current) return
        const nextWallet = normalizeMerchantWalletOverview(walletPayload)

        let nextUsage = createEmptyUsageLedgerPage(safePageSize)
        if (usageRes.ok) {
          const usagePayload = await usageRes.json().catch(() => null)
          if (controller.signal.aborted || seq !== fetchSeqRef.current) return
          nextUsage = normalizeUsageLedgerPage(usagePayload, nextWallet.currency)
        }

        setWallet(nextWallet)
        setUsagePage(nextUsage)
        setSelectedUsageShortId(null)
        setPhase('ready')
      } catch {
        if (!controller.signal.aborted && seq === fetchSeqRef.current) {
          setPhase('error')
        }
      }
    },
    [pageSize],
  )

  useEffect(() => {
    const activeAutoFetch = autoFetch ?? (initialWallet === undefined && initialUsagePage === undefined)
    if (activeAutoFetch) {
      void loadWalletAndUsage(1)
    }
    return () => {
      abortRef.current?.abort()
    }
  }, [autoFetch, initialWallet, initialUsagePage, loadWalletAndUsage])

  const handlePageChange = useCallback(
    async (nextPage: number) => {
      if (nextPage < 1 || loadingPage) return
      const safePageSize = Math.max(1, Math.trunc(pageSize))
      setLoadingPage(true)
      try {
        const res = await fetch(`/api/merchant/wallet/usage?page=${nextPage}&pageSize=${safePageSize}`, {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
        })
        if (res.ok) {
          const payload = await res.json().catch(() => null)
          setUsagePage(normalizeUsageLedgerPage(payload, wallet.currency))
          setSelectedUsageShortId(null)
        }
      } finally {
        setLoadingPage(false)
      }
    },
    [loadingPage, pageSize, wallet.currency],
  )

  const handleAdjustmentsPage = useCallback(
    async (nextPage: number) => {
      if (nextPage < 1 || loadingPage) return
      setLoadingPage(true)
      try {
        const res = await fetch(`/api/merchant/wallet?adjustmentsPage=${nextPage}`, { method: 'GET', mode: 'same-origin', cache: 'no-store' })
        if (res.ok) setWallet(normalizeMerchantWalletOverview(await res.json().catch(() => null)))
      } finally {
        setLoadingPage(false)
      }
    },
    [loadingPage],
  )

  const effectiveCanWrite = !forbidden403 && wallet.canWrite
  const effectiveCanDispute = effectiveCanWrite && wallet.canDispute !== false

  const selectedUsageItem = useMemo(
    () => (selectedUsageShortId ? (usagePage.items.find((item) => item.shortId === selectedUsageShortId) ?? null) : null),
    [selectedUsageShortId, usagePage.items],
  )

  const disputeTargetItem = useMemo(
    () => (disputeTargetShortId ? (usagePage.items.find((item) => item.shortId === disputeTargetShortId) ?? null) : null),
    [disputeTargetShortId, usagePage.items],
  )

  const handleOpenInvoiceDialog = () => {
    if (!effectiveCanWrite) return
    setInvoiceStep('editing')
    setInvoiceErrors({})
    setInvoiceSubmitError(null)
    setInvoiceDialogOpen(true)
  }

  const handleTaxIdChange = (nextValue: string) => {
    setTaxId(nextValue)
    if (taxIdTouched || invoiceErrors.taxId) {
      const check = validateInvoiceTaxId(nextValue)
      setInvoiceErrors((prev) => ({
        ...prev,
        taxId: check.ok ? undefined : check.code,
      }))
    }
  }

  const handleTaxIdBlur = () => {
    setTaxIdTouched(true)
    const check = validateInvoiceTaxId(taxId)
    setInvoiceErrors((prev) => ({
      ...prev,
      taxId: check.ok ? undefined : check.code,
    }))
  }

  const handleReviewInvoice = () => {
    setTaxIdTouched(true)
    const validation = validateInvoiceApplicationInput({
      invoiceTitle,
      taxId,
      amountMajor,
      recipientEmail,
      currency: wallet.currency,
      maxInvoiceableMinor: wallet.invoiceableBalanceMinor,
    })
    if (!validation.ok) {
      setInvoiceErrors(validation.errors)
      setInvoiceStep('editing')
      return
    }
    setInvoiceErrors({})
    setInvoiceSubmitError(null)
    setInvoiceTitle(validation.normalized.invoiceTitle)
    setTaxId(validation.normalized.taxId)
    setRecipientEmail(validation.normalized.recipientEmail)
    setValidatedInvoice(validation.normalized)
    setInvoiceStep('confirming')
  }

  const submitInvoicePayload = async (payload: ValidatedInvoiceApplication) => {
    setInvoiceStep('submitting')
    setInvoiceSubmitError(null)

    try {
      const res = await fetch('/api/merchant/invoices', {
        method: 'POST',
        mode: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          invoiceTitle: payload.invoiceTitle,
          taxId: payload.taxId,
          amountMinor: payload.amountMinor.toString(),
          currency: payload.currency,
          recipientEmail: payload.recipientEmail,
        }),
      })

      const body = (await res.json().catch(() => null)) as unknown
      if (!res.ok) {
        const rawErr = isRecord(body) && typeof body.error === 'string' && body.error.trim() ? redactRawUuids(body.error.trim(), 'ERR') : null
        setInvoiceSubmitError(rawErr ?? copy.invoiceDialog.failedAlertFallback)
        setInvoiceStep('failed')
        return
      }

      const rawId =
        isRecord(body) && typeof body.invoiceId === 'string'
          ? body.invoiceId
          : isRecord(body) && typeof body.id === 'string'
            ? body.id
            : `${payload.taxId}-${payload.amountMinor.toString()}`
      const rawTime =
        isRecord(body) && typeof body.submittedAt === 'string' && body.submittedAt.trim()
          ? redactRawUuids(body.submittedAt.trim(), 'TIM')
          : '2026-12-17 00:00 UTC'

      setInvoiceReceipt({
        invoiceRef: toShortWalletRef(rawId, 'INV'),
        invoiceTitle: payload.invoiceTitle,
        taxId: payload.taxId,
        amountMinor: payload.amountMinor,
        currency: payload.currency,
        recipientEmail: payload.recipientEmail,
        submittedAt: rawTime,
      })
      setInvoiceStep('succeeded')
    } catch {
      setInvoiceSubmitError(copy.invoiceDialog.failedAlertFallback)
      setInvoiceStep('failed')
    }
  }

  const handleRetryInvoiceSubmit = async () => {
    const validation = validateInvoiceApplicationInput({
      invoiceTitle,
      taxId,
      amountMajor,
      recipientEmail,
      currency: wallet.currency,
      maxInvoiceableMinor: wallet.invoiceableBalanceMinor,
    })
    if (!validation.ok) {
      setInvoiceErrors(validation.errors)
      setInvoiceStep('editing')
      return
    }
    setInvoiceErrors({})
    setInvoiceTitle(validation.normalized.invoiceTitle)
    setTaxId(validation.normalized.taxId)
    setRecipientEmail(validation.normalized.recipientEmail)
    setValidatedInvoice(validation.normalized)
    await submitInvoicePayload(validation.normalized)
  }

  const handleOpenDisputeDialog = (item: NormalizedUsageLedgerItem) => {
    if (!effectiveCanDispute || !item.canDispute) return
    setDisputeTargetShortId(item.shortId)
    setDisputeReason('FAILED_TASK_CHARGED')
    setDisputeDetail('')
    setDisputeErrors({})
    setDisputeSubmitError(null)
    setDisputeDialogOpen(true)
  }

  const handleSubmitDispute = async () => {
    if (!disputeTargetItem) return
    const check = validateBillingDisputeInput({
      usageShortId: disputeTargetItem.shortId,
      canDispute: disputeTargetItem.canDispute,
      reasonCode: disputeReason,
      detail: disputeDetail,
    })
    if (!check.ok) {
      setDisputeErrors(check.errors)
      return
    }

    setDisputeErrors({})
    setDisputeSubmitError(null)
    setSubmittingDispute(true)

    try {
      const res = await fetch('/api/merchant/billing/disputes', {
        method: 'POST',
        mode: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          usageRef: check.normalized.usageShortId,
          reasonCode: check.normalized.reasonCode,
          detail: check.normalized.detail,
        }),
      })

      const body = (await res.json().catch(() => null)) as unknown
      if (!res.ok) {
        const rawErr = isRecord(body) && typeof body.error === 'string' && body.error.trim() ? redactRawUuids(body.error.trim(), 'ERR') : null
        setDisputeSubmitError(rawErr ?? copy.disputeDialog.submitFailedFallback)
        return
      }

      const rawTicketId =
        isRecord(body) && typeof body.ticketId === 'string'
          ? body.ticketId
          : isRecord(body) && typeof body.id === 'string'
            ? body.id
            : `${check.normalized.usageShortId}:${check.normalized.reasonCode}`
      const submittedAt =
        isRecord(body) && typeof body.submittedAt === 'string' && body.submittedAt.trim()
          ? redactRawUuids(body.submittedAt.trim(), 'TIM')
          : '2026-12-17 00:00 UTC'

      const receipt: BillingDisputeTicketReceipt = {
        ticketRef: toShortWalletRef(rawTicketId, 'DSP'),
        usageShortId: check.normalized.usageShortId,
        reasonCode: check.normalized.reasonCode,
        submittedAt,
      }

      setLatestDisputeReceipt(receipt)
      setUsagePage((prev) => ({
        ...prev,
        items: prev.items.map((entry) => (entry.shortId === check.normalized.usageShortId ? { ...entry, status: 'DISPUTED', canDispute: false } : entry)),
      }))
      setDisputeDialogOpen(false)
    } catch {
      setDisputeSubmitError(copy.disputeDialog.submitFailedFallback)
    } finally {
      setSubmittingDispute(false)
    }
  }

  const titleFieldId = `${baseId}-invoice-title`
  const titleErrorId = `${baseId}-invoice-title-err`
  const taxFieldId = `${baseId}-invoice-tax-id`
  const taxErrorId = `${baseId}-invoice-tax-err`
  const amountFieldId = `${baseId}-invoice-amount`
  const amountErrorId = `${baseId}-invoice-amount-err`
  const emailFieldId = `${baseId}-invoice-email`
  const emailErrorId = `${baseId}-invoice-email-err`
  const disputeReasonFieldId = `${baseId}-dispute-reason`
  const disputeDetailFieldId = `${baseId}-dispute-detail`
  const disputeDetailErrorId = `${baseId}-dispute-detail-err`

  if (phase === 'loading') {
    return (
      <section
        aria-busy="true"
        aria-label={copy.states.loadingLabel}
        className="w-full min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <p role="status" className="type-body text-ink-muted">
          {copy.states.loadingLabel}
        </p>
      </section>
    )
  }

  if (phase === 'error') {
    return (
      <section
        role="alert"
        className="w-full min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1.5">
          <h2 className="type-h2 text-ink">{copy.states.errorTitle}</h2>
          <p className="type-body text-ink-muted">{copy.states.errorDescription}</p>
        </div>
        <Button type="button" variant="outline" onClick={() => void loadWalletAndUsage(1)} className="min-h-11">
          {copy.states.retryButton}
        </Button>
      </section>
    )
  }

  return (
    <div data-wallet-live-workbench="true" data-viewport-mode={viewportMode} className="w-full min-w-0 space-y-6">
      {/* 只读角色权限提示 */}
      {!effectiveCanWrite ? (
        <section
          data-readonly-notice="true"
          className="flex flex-wrap items-start gap-3 rounded-[var(--radius-card)] border border-info/30 bg-info-soft p-4 text-ink"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <p className="type-body-strong text-info">{copy.states.readOnlyBadge}</p>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.states.readOnlyDescription}</p>
          </div>
        </section>
      ) : null}

      {/* 未连接账本服务诚实提示 */}
      {!forbidden403 && !wallet.connected ? (
        <section
          data-wallet-unconnected="true"
          className="flex flex-wrap items-start justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface-muted p-4"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <p className="type-body-strong text-ink">{copy.states.unconnectedBadge}</p>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.states.unconnectedDescription}</p>
          </div>
          {shouldAutoFetch ? (
            <Button type="button" variant="outline" onClick={() => void loadWalletAndUsage(usagePage.page)} className="min-h-11">
              {copy.states.refreshButton}
            </Button>
          ) : null}
        </section>
      ) : null}

      {/* 最新争议工单回执提示 */}
      {latestDisputeReceipt ? (
        <section data-dispute-receipt="true" className="rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-4 text-ink shadow-[var(--shadow-card)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="type-body-strong text-ok">{copy.disputeDialog.receiptHeading}</p>
            <span className="type-caption font-mono text-ink-muted">
              {copy.disputeDialog.receiptTicketLabel}: {latestDisputeReceipt.ticketRef}
            </span>
          </div>
          <p className="mt-1 type-caption text-ink-muted [overflow-wrap:anywhere]">
            {copy.disputeDialog.receiptUsageLabel}: {latestDisputeReceipt.usageShortId} · {copy.disputeDialog.receiptTimeLabel}:{' '}
            {latestDisputeReceipt.submittedAt}
          </p>
        </section>
      ) : null}

      {/* 1. 钱包余额与月度配额概览 */}
      <section aria-labelledby={`${baseId}-overview-heading`} className="w-full min-w-0 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id={`${baseId}-overview-heading`} className="type-h2 text-ink">
            {copy.overview.sectionTitle}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            {shouldAutoFetch ? (
              <Button type="button" variant="outline" onClick={() => void loadWalletAndUsage(usagePage.page)} className="min-h-11">
                {copy.states.refreshButton}
              </Button>
            ) : null}
            {effectiveCanWrite && wallet.walletOpened !== false ? (
              <Button type="button" data-action="open-invoice-dialog" onClick={handleOpenInvoiceDialog} className="min-h-11">
                {copy.overview.applyInvoiceButton}
              </Button>
            ) : null}
          </div>
        </div>

        {wallet.walletOpened === false ? (
          <p role="status" className="type-body text-ink-muted">
            {copy.overview.noWalletHint}{' '}
            <Link href="/wallet/transfer" className="inline-flex min-h-11 items-center underline">
              {copy.nav.openTransfer}
            </Link>
          </p>
        ) : null}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <article data-kpi="availableBalance" className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <p className="type-caption text-ink-muted">{copy.overview.availableBalanceLabel}</p>
            <p className="mt-2 type-metric text-ink [overflow-wrap:anywhere]">
              {wallet.walletOpened === false
                ? '—'
                : formatWalletLedgerAmount(wallet.availableBalanceMicros, wallet.availableBalanceMinor, locale, wallet.currency)}
            </p>
            <p className="mt-2 type-caption text-ink-subtle [overflow-wrap:anywhere]">{copy.overview.availableBalanceHint}</p>
          </article>

          <article data-kpi="monthlyUsage" className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <p className="type-caption text-ink-muted">{copy.overview.monthlyUsageLabel}</p>
            <p className="mt-2 type-metric text-ink [overflow-wrap:anywhere]">
              {wallet.walletOpened === false ? '—' : formatWalletLedgerAmount(wallet.monthlyUsageMicros, wallet.monthlyUsageMinor, locale, wallet.currency)}
            </p>
            <p className="mt-2 type-caption text-ink-subtle [overflow-wrap:anywhere]">{copy.overview.monthlyUsageHint}</p>
          </article>

          <article data-kpi="monthlyBudgetCap" className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <p className="type-caption text-ink-muted">{copy.overview.monthlyBudgetCapLabel}</p>
            <p className="mt-2 type-metric text-ink [overflow-wrap:anywhere]">
              {wallet.walletOpened === false
                ? '—'
                : formatWalletLedgerAmount(wallet.monthlyBudgetCapMicros, wallet.monthlyBudgetCapMinor, locale, wallet.currency)}
            </p>
            <p className="mt-2 type-caption text-ink-subtle [overflow-wrap:anywhere]">
              {wallet.monthlyBudgetCapMinor !== null ? copy.overview.monthlyBudgetCapActiveHint : copy.overview.monthlyBudgetCapUnsetHint}
            </p>
          </article>
        </div>
      </section>

      {/* 硬性验收规则 1：真实可用余额为 0n 时的零余额专属引导卡 */}
      {wallet.connected && wallet.isZeroBalance ? (
        <section
          data-zero-balance-guide="true"
          className="w-full min-w-0 space-y-4 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-5 text-ink shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-warn/30 bg-surface px-3 py-1 type-caption font-medium text-warn">
              <Icon name="check" size={14} />
              {copy.zeroBalance.badge}
            </span>
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.zeroBalance.title}</h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.zeroBalance.description}</p>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div data-zero-balance-active-list="true" className="min-w-0 rounded-[var(--radius-card)] border border-ok/30 bg-surface p-4">
              <h3 className="type-h3 text-ok">{copy.zeroBalance.activeHeading}</h3>
              <ul className="mt-2.5 space-y-2">
                {copy.zeroBalance.activeFeatures.map((item) => (
                  <li key={item} className="flex items-start gap-2 type-body text-ink [overflow-wrap:anywhere]">
                    <span aria-hidden="true" className="mt-1 shrink-0 text-ok">
                      <Icon name="check" size={14} />
                    </span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div data-zero-balance-paused-list="true" className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4">
              <h3 className="type-h3 text-warn">{copy.zeroBalance.pausedHeading}</h3>
              <ul className="mt-2.5 space-y-2">
                {copy.zeroBalance.pausedFeatures.map((item) => (
                  <li key={item} className="flex items-start gap-2 type-body text-ink-muted [overflow-wrap:anywhere]">
                    <span aria-hidden="true" className="mt-1 shrink-0 text-warn">
                      <Icon name="clock" size={14} />
                    </span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button asChild className="min-h-11">
              <Link href="/wallet/transfer" className="min-h-11">
                {copy.zeroBalance.corporateTransferCta}
              </Link>
            </Button>

            {wallet.pspConfigured ? (
              <Button asChild variant="outline" className="min-h-11">
                <Link href="/wallet/topup" data-action="online-topup" className="min-h-11">
                  {copy.zeroBalance.onlineTopupActiveCta}
                </Link>
              </Button>
            ) : (
              <Button type="button" variant="outline" data-action="online-topup" disabled className="h-auto min-h-11 max-w-full shrink whitespace-normal py-2">
                {copy.zeroBalance.onlineTopupDisabledCta}
              </Button>
            )}
          </div>

          {!wallet.pspConfigured ? <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.zeroBalance.pspUnconfiguredHint}</p> : null}
        </section>
      ) : null}

      {/* 2. 用量流水分页表格与单笔计量详情面板 */}
      <section
        data-usage-ledger-section="true"
        className="w-full min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1">
          <h2 className="type-h2 text-ink">{copy.ledger.sectionTitle}</h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.ledger.sectionSubtitle}</p>
        </div>

        <section aria-labelledby={ledgerCaptionId} className="w-full min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line">
          <table className="w-full min-w-full border-collapse text-left">
            <caption id={ledgerCaptionId} className="sr-only">
              {copy.ledger.tableCaption}
            </caption>
            <thead className="border-b border-line bg-surface-muted">
              <tr>
                <th scope="col" className="px-3.5 py-3 type-caption font-medium text-ink-muted">
                  {copy.ledger.colOccurredAt}
                </th>
                <th scope="col" className="px-3.5 py-3 type-caption font-medium text-ink-muted">
                  {copy.ledger.colSummary}
                </th>
                <th scope="col" className="px-3.5 py-3 type-caption font-medium text-ink-muted">
                  {copy.ledger.colModel}
                </th>
                <th scope="col" className="px-3.5 py-3 text-right type-caption font-medium text-ink-muted">
                  {copy.ledger.colTokens}
                </th>
                <th scope="col" className="px-3.5 py-3 text-right type-caption font-medium text-ink-muted">
                  {copy.ledger.colDeducted}
                </th>
                <th scope="col" className="px-3.5 py-3 type-caption font-medium text-ink-muted">
                  {copy.ledger.colStatus}
                </th>
                <th scope="col" className="px-3.5 py-3 text-right type-caption font-medium text-ink-muted">
                  {copy.ledger.colAction}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {usagePage.items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center type-body text-ink-muted">
                    {copy.ledger.emptyLedger}
                  </td>
                </tr>
              ) : (
                usagePage.items.map((item) => {
                  const isSelected = selectedUsageItem?.shortId === item.shortId
                  return (
                    <tr key={item.shortId} className={cn('transition-colors hover:bg-surface-hover', isSelected && 'bg-brand-soft')}>
                      <td className="whitespace-nowrap px-3.5 py-3 type-caption text-ink-muted">
                        {/* On a phone the last column is off screen, so the time opens the detail too */}
                        <button
                          type="button"
                          className="text-left max-md:min-h-11 max-md:text-brand max-md:underline"
                          aria-expanded={isSelected}
                          onClick={() => setSelectedUsageShortId(isSelected ? null : item.shortId)}
                        >
                          {item.occurredAt}
                        </button>
                      </td>
                      <td className="px-3.5 py-3">
                        <div className="min-w-0 space-y-0.5">
                          <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{walletTaskName(item.summary, locale)}</p>
                          <p className="type-caption font-mono text-ink-subtle">{item.shortId}</p>
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3.5 py-3 type-caption font-mono text-ink">{item.modelName}</td>
                      <td className="whitespace-nowrap px-3.5 py-3 text-right type-body tabular-nums text-ink">{formatTokenCount(item.totalTokens, locale)}</td>
                      <td className="whitespace-nowrap px-3.5 py-3 text-right type-body-strong tabular-nums text-ink">
                        {formatWalletLedgerAmount(item.deductedMicros, item.deductedMinor, locale, item.currency)}
                      </td>
                      <td className="whitespace-nowrap px-3.5 py-3">
                        <span
                          className={cn(
                            'inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 type-caption font-medium',
                            usageStatusBadgeClass(item.status),
                          )}
                        >
                          {copy.ledger.status[item.status]}
                          {item.blocked ? ` · ${copy.ledger.blockedShort}` : item.failed ? ` · ${copy.ledger.failedShort}` : ''}
                          {item.capped ? ` · ${copy.ledger.cappedShort}` : ''}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3.5 py-2 text-right">
                        <Button
                          type="button"
                          variant="outline"
                          data-usage-row-trigger={item.shortId}
                          aria-expanded={isSelected}
                          onClick={() => setSelectedUsageShortId(isSelected ? null : item.shortId)}
                          className="min-h-11"
                        >
                          {isSelected ? copy.ledger.hideDetailButton : copy.ledger.viewDetailButton}
                        </Button>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </section>

        {/* 分页控制栏 */}
        <nav data-usage-pagination="true" aria-label={copy.ledger.paginationLabel} className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <p className="type-caption text-ink-muted">
            {copy.ledger.pageIndicatorPrefix} {usagePage.page} {copy.ledger.pageIndicatorDivider} {usagePage.totalPages} {copy.ledger.pageIndicatorSuffix}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              data-page-action="prev"
              disabled={!usagePage.hasPrevPage || loadingPage}
              onClick={() => void handlePageChange(usagePage.page - 1)}
              className="min-h-11"
            >
              {copy.ledger.prevPageButton}
            </Button>
            <Button
              type="button"
              variant="outline"
              data-page-action="next"
              disabled={!usagePage.hasNextPage || loadingPage}
              onClick={() => void handlePageChange(usagePage.page + 1)}
              className="min-h-11"
            >
              {copy.ledger.nextPageButton}
            </Button>
          </div>
        </nav>

        {/* 单笔消耗计量详情面板 */}
        {selectedUsageItem ? (
          <aside
            data-usage-detail-panel="true"
            ref={showOnOpen}
            key={selectedUsageItem.shortId}
            aria-label={copy.detail.panelTitle}
            className="w-full min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line-strong bg-canvas p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
              <div className="min-w-0 space-y-0.5">
                <h3 className="type-h3 text-ink">{copy.detail.panelTitle}</h3>
                <p className="type-caption font-mono text-ink-muted">
                  {copy.detail.fieldLedgerRef}: {selectedUsageItem.shortId} · {copy.detail.fieldOccurredAt}: {selectedUsageItem.occurredAt}
                </p>
              </div>
              <Button type="button" variant="outline" onClick={() => setSelectedUsageShortId(null)} className="min-h-11">
                {copy.detail.closeButton}
              </Button>
            </div>

            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
                <dt className="type-caption text-ink-muted">{copy.detail.fieldModelName}</dt>
                <dd data-detail-field="modelName" className="mt-1 type-body-strong font-mono text-ink [overflow-wrap:anywhere]">
                  {selectedUsageItem.modelName}
                </dd>
              </div>

              <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
                <dt className="type-caption text-ink-muted">{copy.detail.fieldTokens}</dt>
                <dd data-detail-field="tokens" className="mt-1 type-body-strong tabular-nums text-ink [overflow-wrap:anywhere]">
                  {copy.detail.tokensTemplateInput} {formatTokenCount(selectedUsageItem.inputTokens, locale)} ·{' '}
                  {selectedUsageItem.cachedTokens > 0
                    ? `${copy.detail.tokensTemplateCached} ${formatTokenCount(selectedUsageItem.cachedTokens, locale)} · `
                    : ''}
                  {copy.detail.tokensTemplateOutput} {formatTokenCount(selectedUsageItem.outputTokens, locale)} ({copy.detail.tokensTemplateTotal}{' '}
                  {formatTokenCount(selectedUsageItem.totalTokens, locale)})
                </dd>
              </div>

              <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
                <dt className="type-caption text-ink-muted">{copy.detail.fieldUnitPrice}</dt>
                <dd data-detail-field="unitPrice" className="mt-1 type-body text-ink [overflow-wrap:anywhere]">
                  {selectedUsageItem.unitPriceLabel}
                </dd>
              </div>

              {selectedUsageItem.fxRate ? (
                <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
                  <dt className="type-caption text-ink-muted">{copy.detail.fieldFxRate}</dt>
                  <dd data-detail-field="fxRate" className="mt-1 type-body text-ink [overflow-wrap:anywhere]">
                    1 USD = {selectedUsageItem.fxRate} {selectedUsageItem.currency}
                  </dd>
                </div>
              ) : null}

              {selectedUsageItem.memberName ? (
                <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
                  <dt className="type-caption text-ink-muted">{copy.detail.fieldMember}</dt>
                  <dd data-detail-field="member" className="mt-1 type-body text-ink [overflow-wrap:anywhere]">
                    {selectedUsageItem.memberName}
                  </dd>
                </div>
              ) : null}

              {selectedUsageItem.capped ? (
                <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
                  <dt className="type-caption text-ink-muted">{copy.ledger.cappedShort}</dt>
                  <dd data-detail-field="capped" className="mt-1 type-body text-ink [overflow-wrap:anywhere]">
                    {copy.detail.cappedMark}
                  </dd>
                </div>
              ) : null}

              {selectedUsageItem.blocked || selectedUsageItem.failed ? (
                <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
                  <dt className="type-caption text-ink-muted">{copy.detail.fieldOutcome}</dt>
                  <dd data-detail-field="outcome" className="mt-1 type-body text-ink [overflow-wrap:anywhere]">
                    {selectedUsageItem.blocked ? copy.detail.blockedMark : copy.detail.failedMark}
                  </dd>
                </div>
              ) : null}

              <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
                <dt className="type-caption text-ink-muted">{copy.detail.fieldDeductedAmount}</dt>
                <dd data-detail-field="deductedAmount" className="mt-1 type-body-strong tabular-nums text-ink">
                  {formatWalletLedgerAmount(selectedUsageItem.deductedMicros, selectedUsageItem.deductedMinor, locale, selectedUsageItem.currency)}
                </dd>
              </div>

              <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
                <dt className="type-caption text-ink-muted">{copy.detail.fieldBalanceAfter}</dt>
                <dd data-detail-field="balanceAfter" className="mt-1 type-body tabular-nums text-ink">
                  {formatWalletLedgerAmount(selectedUsageItem.balanceAfterMicros, selectedUsageItem.balanceAfterMinor, locale, selectedUsageItem.currency)}
                </dd>
              </div>

              <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
                <dt className="type-caption text-ink-muted">{copy.detail.fieldTaskRef}</dt>
                <dd data-detail-field="taskRef" className="mt-1 type-body-strong font-mono text-ink">
                  {selectedUsageItem.taskShortRef}
                </dd>
              </div>
            </dl>

            {effectiveCanDispute && selectedUsageItem.canDispute ? (
              <div className="flex flex-wrap items-center justify-end pt-1">
                <Button
                  type="button"
                  variant="outline"
                  data-action="open-dispute"
                  onClick={() => handleOpenDisputeDialog(selectedUsageItem)}
                  className="min-h-11"
                >
                  {copy.detail.openDisputeButton}
                </Button>
              </div>
            ) : null}
          </aside>
        ) : null}
      </section>

      {/* 3. 财务调整分录（严格只读，0 编辑控件） */}
      <section
        data-adjustments-section="true"
        className="w-full min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1">
          <h2 className="type-h2 text-ink">{copy.adjustments.sectionTitle}</h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.adjustments.sectionSubtitle}</p>
        </div>

        <section aria-labelledby={adjustmentsCaptionId} className="w-full min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line">
          <table className="w-full min-w-full border-collapse text-left">
            <caption id={adjustmentsCaptionId} className="sr-only">
              {copy.adjustments.tableCaption}
            </caption>
            <thead className="border-b border-line bg-surface-muted">
              <tr>
                <th scope="col" className="px-3.5 py-3 type-caption font-medium text-ink-muted">
                  {copy.adjustments.colRef}
                </th>
                <th scope="col" className="px-3.5 py-3 type-caption font-medium text-ink-muted">
                  {copy.adjustments.colRecordedAt}
                </th>
                <th scope="col" className="px-3.5 py-3 type-caption font-medium text-ink-muted">
                  {copy.adjustments.colDirection}
                </th>
                <th scope="col" className="px-3.5 py-3 text-right type-caption font-medium text-ink-muted">
                  {copy.adjustments.colAmount}
                </th>
                <th scope="col" className="px-3.5 py-3 type-caption font-medium text-ink-muted">
                  {copy.adjustments.colReason}
                </th>
                <th scope="col" className="px-3.5 py-3 type-caption font-medium text-ink-muted">
                  {copy.adjustments.colTicket}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {wallet.adjustments.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center type-body text-ink-muted">
                    {copy.adjustments.emptyAdjustments}
                  </td>
                </tr>
              ) : (
                wallet.adjustments.map((adj) => (
                  <tr key={adj.shortId}>
                    <td className="whitespace-nowrap px-3.5 py-3 type-caption font-mono text-ink">{adj.shortId}</td>
                    <td className="whitespace-nowrap px-3.5 py-3 type-caption text-ink-muted">{adj.recordedAt}</td>
                    <td className="whitespace-nowrap px-3.5 py-3">
                      <span
                        className={cn(
                          'inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 type-caption font-medium',
                          adj.direction === 'CREDIT' ? 'border-ok/30 bg-ok-soft text-ok' : 'border-warn/30 bg-warn-soft text-warn',
                        )}
                      >
                        {adj.direction === 'CREDIT' ? copy.adjustments.directionCredit : copy.adjustments.directionDebit}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3.5 py-3 text-right type-body-strong tabular-nums text-ink">
                      {formatWalletLedgerAmount(adj.deltaMicros, adj.deltaMinor, locale, adj.currency)}
                    </td>
                    <td className="px-3.5 py-3 type-body text-ink [overflow-wrap:anywhere]">{adj.reason}</td>
                    <td className="whitespace-nowrap px-3.5 py-3 type-caption font-mono text-ink-muted">
                      {adj.relatedTicketRef ?? copy.adjustments.noTicketRef}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </section>

        {wallet.adjustmentsPage !== undefined && wallet.adjustmentsTotalPages !== undefined ? (
          <nav
            data-adjustments-pagination="true"
            aria-label={copy.adjustments.paginationLabel}
            className="flex flex-wrap items-center justify-between gap-3 pt-1"
          >
            <p className="type-caption text-ink-muted">
              {copy.ledger.pageIndicatorPrefix} {wallet.adjustmentsPage} {copy.ledger.pageIndicatorDivider} {wallet.adjustmentsTotalPages}{' '}
              {copy.ledger.pageIndicatorSuffix}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                data-adjustments-action="prev"
                disabled={wallet.adjustmentsPage <= 1 || loadingPage}
                onClick={() => void handleAdjustmentsPage((wallet.adjustmentsPage ?? 1) - 1)}
                className="min-h-11"
              >
                {copy.ledger.prevPageButton}
              </Button>
              <Button
                type="button"
                variant="outline"
                data-adjustments-action="next"
                disabled={wallet.adjustmentsPage >= wallet.adjustmentsTotalPages || loadingPage}
                onClick={() => void handleAdjustmentsPage((wallet.adjustmentsPage ?? 1) + 1)}
                className="min-h-11"
              >
                {copy.ledger.nextPageButton}
              </Button>
            </div>
          </nav>
        ) : null}
      </section>

      {/* 4. 开票申请原生 <dialog>（编辑 -> 确认 -> 加载中 -> 成功回执 / 失败保稿重试） */}
      <WalletNativeDialog
        id="wallet-invoice-dialog"
        open={invoiceDialogOpen}
        onOpenChange={setInvoiceDialogOpen}
        title={copy.invoiceDialog.title}
        description={copy.invoiceDialog.description}
        closeLabel={copy.invoiceDialog.closeLabel}
        preventDismiss={invoiceStep === 'submitting'}
        viewportMode={viewportMode}
        footer={
          invoiceStep === 'editing' ? (
            <>
              <Button type="button" variant="outline" onClick={() => setInvoiceDialogOpen(false)} className="min-h-11">
                {copy.invoiceDialog.cancelButton}
              </Button>
              <Button type="button" data-invoice-action="review-confirm" onClick={handleReviewInvoice} className="min-h-11">
                {copy.invoiceDialog.reviewConfirmButton}
              </Button>
            </>
          ) : invoiceStep === 'confirming' || invoiceStep === 'submitting' ? (
            <>
              <Button
                type="button"
                variant="outline"
                data-invoice-action="back-to-edit"
                disabled={invoiceStep === 'submitting'}
                onClick={() => setInvoiceStep('editing')}
                className="min-h-11"
              >
                {copy.invoiceDialog.backToEditButton}
              </Button>
              <Button
                type="button"
                data-invoice-action="confirm-submit"
                disabled={invoiceStep === 'submitting'}
                aria-busy={invoiceStep === 'submitting' ? 'true' : undefined}
                onClick={() => {
                  if (validatedInvoice) void submitInvoicePayload(validatedInvoice)
                }}
                className="min-h-11"
              >
                {invoiceStep === 'submitting' ? copy.invoiceDialog.submittingButton : copy.invoiceDialog.confirmSubmitButton}
              </Button>
            </>
          ) : invoiceStep === 'failed' ? (
            <>
              <Button type="button" variant="outline" onClick={() => setInvoiceDialogOpen(false)} className="min-h-11">
                {copy.invoiceDialog.cancelButton}
              </Button>
              <Button type="button" data-invoice-action="retry-submit" onClick={() => void handleRetryInvoiceSubmit()} className="min-h-11">
                {copy.invoiceDialog.retrySubmitButton}
              </Button>
            </>
          ) : (
            <Button type="button" onClick={() => setInvoiceDialogOpen(false)} className="min-h-11">
              {copy.invoiceDialog.doneButton}
            </Button>
          )
        }
      >
        <div data-invoice-step={invoiceStep} className="space-y-4">
          {invoiceStep === 'failed' ? (
            <div role="alert" className="space-y-1 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-ink">
              <p className="type-body-strong text-danger">{copy.invoiceDialog.failedAlertTitle}</p>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{invoiceSubmitError ?? copy.invoiceDialog.failedAlertFallback}</p>
            </div>
          ) : null}

          {invoiceStep === 'editing' || invoiceStep === 'failed' ? (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor={titleFieldId} className="block type-body-strong text-ink">
                  {copy.invoiceDialog.titleLabel}
                </label>
                <input
                  id={titleFieldId}
                  name="invoiceTitle"
                  type="text"
                  value={invoiceTitle}
                  placeholder={copy.invoiceDialog.titlePlaceholder}
                  aria-invalid={invoiceErrors.invoiceTitle ? 'true' : undefined}
                  aria-describedby={invoiceErrors.invoiceTitle ? titleErrorId : undefined}
                  onChange={(e) => {
                    setInvoiceTitle(e.target.value)
                    if (invoiceErrors.invoiceTitle) {
                      setInvoiceErrors((prev) => ({ ...prev, invoiceTitle: undefined }))
                    }
                  }}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2 type-body text-ink"
                />
                {invoiceErrors.invoiceTitle ? (
                  <p id={titleErrorId} data-field-error="invoiceTitle" className="type-caption text-danger">
                    {copy.invoiceDialog.errors[invoiceErrors.invoiceTitle]}
                  </p>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <label htmlFor={taxFieldId} className="block type-body-strong text-ink">
                  {copy.invoiceDialog.taxIdLabel}
                </label>
                <input
                  id={taxFieldId}
                  name="taxId"
                  type="text"
                  value={taxId}
                  placeholder={copy.invoiceDialog.taxIdPlaceholder}
                  aria-invalid={invoiceErrors.taxId ? 'true' : undefined}
                  aria-describedby={invoiceErrors.taxId ? taxErrorId : undefined}
                  onChange={(e) => handleTaxIdChange(e.target.value)}
                  onBlur={handleTaxIdBlur}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2 font-mono type-body text-ink"
                />
                <p className="type-caption text-ink-subtle">{copy.invoiceDialog.taxIdHint}</p>
                {invoiceErrors.taxId ? (
                  <p id={taxErrorId} data-field-error="taxId" className="type-caption text-danger">
                    {copy.invoiceDialog.errors[invoiceErrors.taxId]}
                  </p>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <label htmlFor={amountFieldId} className="block type-body-strong text-ink">
                  {copy.invoiceDialog.amountLabel}
                </label>
                <input
                  id={amountFieldId}
                  name="amountMajor"
                  type="text"
                  inputMode="decimal"
                  value={amountMajor}
                  placeholder={copy.invoiceDialog.amountPlaceholder}
                  aria-invalid={invoiceErrors.amountMajor ? 'true' : undefined}
                  aria-describedby={invoiceErrors.amountMajor ? amountErrorId : undefined}
                  onChange={(e) => {
                    setAmountMajor(e.target.value)
                    if (invoiceErrors.amountMajor) {
                      setInvoiceErrors((prev) => ({ ...prev, amountMajor: undefined }))
                    }
                  }}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2 tabular-nums type-body text-ink"
                />
                {invoiceErrors.amountMajor ? (
                  <p id={amountErrorId} data-field-error="amountMajor" className="type-caption text-danger">
                    {copy.invoiceDialog.errors[invoiceErrors.amountMajor]}
                  </p>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <label htmlFor={emailFieldId} className="block type-body-strong text-ink">
                  {copy.invoiceDialog.emailLabel}
                </label>
                <input
                  id={emailFieldId}
                  name="recipientEmail"
                  type="email"
                  value={recipientEmail}
                  placeholder={copy.invoiceDialog.emailPlaceholder}
                  aria-invalid={invoiceErrors.recipientEmail ? 'true' : undefined}
                  aria-describedby={invoiceErrors.recipientEmail ? emailErrorId : undefined}
                  onChange={(e) => {
                    setRecipientEmail(e.target.value)
                    if (invoiceErrors.recipientEmail) {
                      setInvoiceErrors((prev) => ({ ...prev, recipientEmail: undefined }))
                    }
                  }}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2 type-body text-ink"
                />
                {invoiceErrors.recipientEmail ? (
                  <p id={emailErrorId} data-field-error="recipientEmail" className="type-caption text-danger">
                    {copy.invoiceDialog.errors[invoiceErrors.recipientEmail]}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}

          {(invoiceStep === 'confirming' || invoiceStep === 'submitting') && validatedInvoice ? (
            <div className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <div className="space-y-1">
                <h3 className="type-h3 text-ink">{copy.invoiceDialog.confirmHeading}</h3>
                <p className="type-caption text-ink-muted">{copy.invoiceDialog.confirmHint}</p>
              </div>
              <dl className="space-y-2 border-t border-line pt-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="type-caption text-ink-muted">{copy.invoiceDialog.receiptTitleLabel}</dt>
                  <dd className="type-body-strong text-ink [overflow-wrap:anywhere]">{validatedInvoice.invoiceTitle}</dd>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="type-caption text-ink-muted">{copy.invoiceDialog.receiptTaxIdLabel}</dt>
                  <dd className="type-body-strong font-mono text-ink">{validatedInvoice.taxId}</dd>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="type-caption text-ink-muted">{copy.invoiceDialog.receiptAmountLabel}</dt>
                  <dd className="type-body-strong tabular-nums text-ink">
                    {formatWalletMinorAmount(validatedInvoice.amountMinor, locale, validatedInvoice.currency)}
                  </dd>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="type-caption text-ink-muted">{copy.invoiceDialog.receiptEmailLabel}</dt>
                  <dd className="type-body text-ink [overflow-wrap:anywhere]">{validatedInvoice.recipientEmail}</dd>
                </div>
              </dl>
            </div>
          ) : null}

          {invoiceStep === 'succeeded' && invoiceReceipt ? (
            <div data-invoice-receipt="true" className="space-y-3 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4">
              <p className="type-h3 text-ok">{copy.invoiceDialog.receiptHeading}</p>
              <dl className="space-y-2 border-t border-line pt-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="type-caption text-ink-muted">{copy.invoiceDialog.receiptRefLabel}</dt>
                  <dd className="type-body-strong font-mono text-ink">{invoiceReceipt.invoiceRef}</dd>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="type-caption text-ink-muted">{copy.invoiceDialog.receiptTitleLabel}</dt>
                  <dd className="type-body text-ink [overflow-wrap:anywhere]">{invoiceReceipt.invoiceTitle}</dd>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="type-caption text-ink-muted">{copy.invoiceDialog.receiptTaxIdLabel}</dt>
                  <dd className="type-body font-mono text-ink">{invoiceReceipt.taxId}</dd>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="type-caption text-ink-muted">{copy.invoiceDialog.receiptAmountLabel}</dt>
                  <dd className="type-body-strong tabular-nums text-ink">
                    {formatWalletMinorAmount(invoiceReceipt.amountMinor, locale, invoiceReceipt.currency)}
                  </dd>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="type-caption text-ink-muted">{copy.invoiceDialog.receiptEmailLabel}</dt>
                  <dd className="type-body text-ink [overflow-wrap:anywhere]">{invoiceReceipt.recipientEmail}</dd>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="type-caption text-ink-muted">{copy.invoiceDialog.receiptTimeLabel}</dt>
                  <dd className="type-caption text-ink-muted">{invoiceReceipt.submittedAt}</dd>
                </div>
              </dl>
            </div>
          ) : null}
        </div>
      </WalletNativeDialog>

      {/* 5. 单笔消耗账单争议原生 <dialog> */}
      <WalletNativeDialog
        id="wallet-dispute-dialog"
        open={disputeDialogOpen}
        onOpenChange={setDisputeDialogOpen}
        title={copy.disputeDialog.title}
        description={copy.disputeDialog.description}
        closeLabel={copy.disputeDialog.closeLabel}
        preventDismiss={submittingDispute}
        viewportMode={viewportMode}
        footer={
          <>
            <Button type="button" variant="outline" disabled={submittingDispute} onClick={() => setDisputeDialogOpen(false)} className="min-h-11">
              {copy.disputeDialog.cancelButton}
            </Button>
            <Button
              type="button"
              data-dispute-action="submit"
              disabled={submittingDispute}
              aria-busy={submittingDispute ? 'true' : undefined}
              onClick={() => void handleSubmitDispute()}
              className="min-h-11"
            >
              {submittingDispute ? copy.disputeDialog.submittingButton : copy.disputeDialog.submitButton}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {disputeSubmitError ? (
            <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 type-caption text-danger">
              {disputeSubmitError}
            </div>
          ) : null}

          {disputeTargetItem ? (
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3">
              <p className="type-caption text-ink-muted">{copy.disputeDialog.targetLabel}</p>
              <p className="mt-0.5 type-body-strong text-ink [overflow-wrap:anywhere]">
                {disputeTargetItem.shortId} · {walletTaskName(disputeTargetItem.summary, locale)} (
                {formatWalletLedgerAmount(disputeTargetItem.deductedMicros, disputeTargetItem.deductedMinor, locale, disputeTargetItem.currency)})
              </p>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <label htmlFor={disputeReasonFieldId} className="block type-body-strong text-ink">
              {copy.disputeDialog.reasonLabel}
            </label>
            <select
              id={disputeReasonFieldId}
              name="disputeReason"
              value={disputeReason}
              onChange={(e) => setDisputeReason(e.target.value as DisputeReasonCode)}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2 type-body text-ink"
            >
              {DISPUTE_REASON_CODES.map((code) => (
                <option key={code} value={code}>
                  {copy.disputeDialog.reasons[code]}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor={disputeDetailFieldId} className="block type-body-strong text-ink">
              {copy.disputeDialog.detailLabel}
            </label>
            <textarea
              id={disputeDetailFieldId}
              name="disputeDetail"
              rows={4}
              value={disputeDetail}
              placeholder={copy.disputeDialog.detailPlaceholder}
              aria-invalid={disputeErrors.disputeDetail ? 'true' : undefined}
              aria-describedby={disputeErrors.disputeDetail ? disputeDetailErrorId : undefined}
              onChange={(e) => {
                setDisputeDetail(e.target.value)
                if (disputeErrors.disputeDetail) {
                  setDisputeErrors((prev) => ({ ...prev, disputeDetail: undefined }))
                }
              }}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2 type-body text-ink"
            />
            {disputeErrors.disputeDetail ? (
              <p id={disputeDetailErrorId} data-field-error="disputeDetail" className="type-caption text-danger">
                {copy.disputeDialog.errors[disputeErrors.disputeDetail]}
              </p>
            ) : null}
          </div>
        </div>
      </WalletNativeDialog>
    </div>
  )
}
