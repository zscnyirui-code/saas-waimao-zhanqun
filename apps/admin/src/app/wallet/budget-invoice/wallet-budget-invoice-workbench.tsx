'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/ui/toast-viewport'
import { cn } from '@/lib/utils'
import { formatExactMicros } from '../exact-amount'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  type BudgetInvoiceValidationErrorCode,
  createUnconnectedBudgetInvoiceSnapshot,
  evaluateWalletAlertState,
  formatMicrosUnitPrice,
  formatMinorAmount,
  formatMinorToPlainMajor,
  type NormalizedWalletBudgetInvoiceSnapshot,
  type NormalizedWalletInAppAlertMessage,
  type NormalizedWalletRateScheduleVersion,
  normalizeWalletBudgetInvoiceSnapshot,
  parseAutoTopupSaveConfirmation,
  parseBudgetSaveConfirmation,
  parseInvoiceSaveConfirmation,
  parseWalletBudgetInvoiceApiResponse,
  toShortEntityRef,
  validateAutoTopupFormInput,
  validateBudgetFormInput,
  validateInvoiceProfileInput,
  type WalletAlertLevel,
  type WalletBudgetInvoiceMessages,
  type WalletBudgetInvoiceSummaryInput,
} from './wallet-budget-invoice-model'
import { WalletBudgetInvoiceOverlay } from './wallet-budget-invoice-overlay'

export type BudgetInvoiceDialogMode = 'budget' | 'auto_topup' | 'invoice' | 'rates'

export interface WalletBudgetInvoiceWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialSnapshot?: WalletBudgetInvoiceSummaryInput
  readonly defaultDialogMode?: BudgetInvoiceDialogMode | null
}

type FieldErrorKey =
  | 'role'
  | 'psp'
  | 'monthlyCap'
  | 'warningRatio'
  | 'lowBalanceThreshold'
  | 'triggerBelow'
  | 'rechargeAmount'
  | 'monthlyAutoCap'
  | 'legalName'
  | 'taxId'
  | 'registeredAddress'
  | 'billingEmail'

interface SavedBudgetReceipt {
  readonly shortRef: string
  readonly version: string
  readonly monthlyCapMinor: bigint
  readonly warningRatioPct: number
  readonly lowBalanceThresholdMinor: bigint
  readonly updatedAt: string
}

interface SavedAutoTopupReceipt {
  readonly shortRef: string
  readonly version: string
  readonly enabled: boolean
  readonly triggerBelowMinor: bigint
  readonly rechargeAmountMinor: bigint
  readonly monthlyAutoCapMinor: bigint
  readonly updatedAt: string
}

interface SavedInvoiceReceipt {
  readonly shortRef: string
  readonly version: string
  readonly legalName: string
  readonly taxId: string
  readonly billingEmail: string
  readonly updatedAt: string
}

function getAlertCopy(
  level: WalletAlertLevel,
  copy: WalletBudgetInvoiceMessages,
): { readonly title: string; readonly body: string; readonly inboxSubject: string } | null {
  switch (level) {
    case 'zero_balance':
      return {
        title: copy.alerts.zeroBalanceTitle,
        body: copy.alerts.zeroBalanceBody,
        inboxSubject: copy.inbox.zeroBalanceSubject,
      }
    case 'low_balance':
      return {
        title: copy.alerts.lowBalanceTitle,
        body: copy.alerts.lowBalanceBody,
        inboxSubject: copy.inbox.lowBalanceSubject,
      }
    case 'budget_reached':
      return {
        title: copy.alerts.budgetReachedTitle,
        body: copy.alerts.budgetReachedBody,
        inboxSubject: copy.inbox.budgetReachedSubject,
      }
    case 'budget_warning':
      return {
        title: copy.alerts.budgetWarningTitle,
        body: copy.alerts.budgetWarningBody,
        inboxSubject: copy.inbox.budgetWarningSubject,
      }
    case 'none':
      return null
  }
}

function getInboxSubjectByKind(kind: NormalizedWalletInAppAlertMessage['kind'], copy: WalletBudgetInvoiceMessages): string {
  switch (kind) {
    case 'zero_balance':
      return copy.inbox.zeroBalanceSubject
    case 'low_balance':
      return copy.inbox.lowBalanceSubject
    case 'budget_reached':
      return copy.inbox.budgetReachedSubject
    case 'budget_warning':
      return copy.inbox.budgetWarningSubject
  }
}

function RateVersionBlock({
  version,
  locale,
  copy,
}: {
  readonly version: NormalizedWalletRateScheduleVersion
  readonly locale: EnabledAdminLocale
  readonly copy: WalletBudgetInvoiceMessages
}) {
  const isUpcoming = version.status === 'upcoming'
  const isPast = version.status === 'past'
  // Only an increase carries the 30-day rule; a reduction may take effect sooner.
  const hasIncrease = version.items.some((item) => item.changeKind === 'increase_30d_notice')
  const summary = locale === 'en' ? version.summaryEn : version.summaryZh
  const upcomingNoticeText = copy.rates.upcomingNoticeTemplate.replace('{effectiveFrom}', version.effectiveFrom).replace('{days}', String(version.noticeDays))

  return (
    <article
      data-rate-version={version.version}
      data-rate-version-status={version.status}
      className={cn('min-w-0 space-y-3.5 rounded-[var(--radius-control)] border p-4', isUpcoming ? 'border-info/30 bg-info-soft' : 'border-line bg-canvas')}
    >
      <div className="flex flex-wrap items-start justify-between gap-2.5">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="type-h3 font-mono text-ink">{version.version}</span>
            <span
              className={cn(
                'inline-flex items-center rounded-full border px-2.5 py-0.5 type-caption font-medium',
                isUpcoming ? 'border-info/30 bg-surface text-info' : isPast ? 'border-line bg-surface-muted text-ink-muted' : 'border-ok/30 bg-ok-soft text-ok',
              )}
            >
              {isUpcoming ? copy.rates.statusUpcoming : isPast ? copy.rates.statusPast : copy.rates.statusActive}
            </span>
          </div>
          {summary ? <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{summary}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-3 type-caption text-ink-muted">
          <span>
            {copy.rates.effectiveFromPrefix}
            <strong className="font-mono text-ink">{version.effectiveFrom}</strong>
          </span>
          {version.announcedAt ? (
            <span>
              {copy.rates.announcedAtPrefix}
              <span className="font-mono text-ink">{version.announcedAt}</span>
            </span>
          ) : null}
        </div>
      </div>

      {isUpcoming && hasIncrease ? (
        <div data-rate-notice="upcoming-30d" role="status" className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-info/30 bg-surface p-3">
          <p className="type-caption font-medium text-info [overflow-wrap:anywhere]">{copy.rates.upcomingNoticeBadge}</p>
          <p className="type-caption text-ink [overflow-wrap:anywhere]">{upcomingNoticeText}</p>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-2.5">
        {version.items.map((item) => {
          const itemTitle = locale === 'en' ? item.titleEn : item.titleZh
          const unitLabel = locale === 'en' ? item.unitLabelEn : item.unitLabelZh
          return (
            <div
              key={`${version.shortRef}-${item.shortRef}`}
              data-rate-item={item.shortRef}
              className="flex min-w-0 flex-col justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface p-3 sm:flex-row sm:items-center"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="type-body font-medium text-ink [overflow-wrap:anywhere]">{itemTitle}</span>
                  <span className="rounded-full border border-line bg-surface-muted px-2 py-0.5 type-caption text-ink-muted">
                    {copy.rates.categoryLabels[item.category]}
                  </span>
                </div>
                <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {unitLabel} · {copy.rates.changeLabels[item.changeKind]}
                </p>
              </div>
              <div className="shrink-0 sm:text-right">
                <span className="type-h3 font-mono text-ink">{formatMicrosUnitPrice(item.unitPriceMicros, locale, item.currency)}</span>
              </div>
            </div>
          )
        })}
      </div>
    </article>
  )
}

/** the cap as the field shows it: no cap, no figure */
const capText = (minor: bigint, currency: Parameters<typeof formatMinorToPlainMajor>[1]) => (minor > 0n ? formatMinorToPlainMajor(minor, currency) : '')

export function WalletBudgetInvoiceWorkbench(props: WalletBudgetInvoiceWorkbenchProps) {
  const { locale, autoFetch, viewportMode = 'auto', initialSnapshot, defaultDialogMode = null } = props
  const copy = locale === 'en' ? enMessages : zhMessages
  const { pushToast } = useToast()
  const baseId = useId()
  const shouldAutoFetch = autoFetch ?? initialSnapshot === undefined

  const [appliedInitialSnapshot, setAppliedInitialSnapshot] = useState<WalletBudgetInvoiceSummaryInput | undefined>(initialSnapshot)
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error' | 'forbidden'>(() => (shouldAutoFetch ? 'loading' : 'ready'))
  const [snapshot, setSnapshot] = useState<NormalizedWalletBudgetInvoiceSnapshot>(() =>
    initialSnapshot ? normalizeWalletBudgetInvoiceSnapshot(initialSnapshot) : createUnconnectedBudgetInvoiceSnapshot(),
  )
  const [reloading, setReloading] = useState(false)

  const fetchSeqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)

  // 双形态 <dialog> 面板状态与四类子视图
  const [dialogOpen, setDialogOpen] = useState<boolean>(Boolean(defaultDialogMode))
  const [dialogMode, setDialogMode] = useState<BudgetInvoiceDialogMode>(defaultDialogMode ?? 'budget')

  // 月度预算与零余额提醒表单状态
  // A cap of zero is no cap: nothing enforces it, and the field stays empty until the person types one
  const noBudget = snapshot.budget.monthlyCapMinor === 0n
  const [monthlyCapMajor, setMonthlyCapMajor] = useState(() => capText(snapshot.budget.monthlyCapMinor, snapshot.currency))
  const [warningRatioInput, setWarningRatioInput] = useState(() => String(snapshot.budget.warningRatioPct))
  const [lowBalanceThresholdMajor, setLowBalanceThresholdMajor] = useState(() =>
    formatMinorToPlainMajor(snapshot.budget.lowBalanceThresholdMinor, snapshot.currency),
  )
  const [hardStopOnCap, setHardStopOnCap] = useState<boolean>(snapshot.budget.hardStopOnCap)
  const [zeroBalanceToastEnabled, setZeroBalanceToastEnabled] = useState<boolean>(snapshot.budget.zeroBalanceToastEnabled)
  const [zeroBalanceInboxEnabled, setZeroBalanceInboxEnabled] = useState<boolean>(snapshot.budget.zeroBalanceInboxEnabled)
  const [budgetReceipt, setBudgetReceipt] = useState<SavedBudgetReceipt | null>(null)

  // 自动充值阈值与月度熔断上限表单状态
  const [autoTopupEnabled, setAutoTopupEnabled] = useState<boolean>(snapshot.autoTopup.enabled)
  const [triggerBelowMajor, setTriggerBelowMajor] = useState(() => formatMinorToPlainMajor(snapshot.autoTopup.triggerBelowMinor, snapshot.currency))
  const [rechargeAmountMajor, setRechargeAmountMajor] = useState(() => formatMinorToPlainMajor(snapshot.autoTopup.rechargeAmountMinor, snapshot.currency))
  const [monthlyAutoCapMajor, setMonthlyAutoCapMajor] = useState(() => formatMinorToPlainMajor(snapshot.autoTopup.monthlyAutoCapMinor, snapshot.currency))
  const [autoTopupReceipt, setAutoTopupReceipt] = useState<SavedAutoTopupReceipt | null>(null)

  // 企业税务开票抬头表单状态
  const [legalName, setLegalName] = useState(snapshot.invoiceProfile.legalName)
  const [taxId, setTaxId] = useState(snapshot.invoiceProfile.taxId)
  const [registeredAddress, setRegisteredAddress] = useState(snapshot.invoiceProfile.registeredAddress)
  const [billingEmail, setBillingEmail] = useState(snapshot.invoiceProfile.billingEmail)
  const [invoiceReceipt, setInvoiceReceipt] = useState<SavedInvoiceReceipt | null>(null)

  // 校验、提交与服务端确认状态追踪
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldErrorKey, BudgetInvoiceValidationErrorCode>>>({})
  const [apiUnconnectedNotice, setApiUnconnectedNotice] = useState(false)
  const [submitFailedError, setSubmitFailedError] = useState(false)
  const [providerUnavailableSaveError, setProviderUnavailableSaveError] = useState(false)
  const [unconfirmedReceiptNotice, setUnconfirmedReceiptNotice] = useState(false)
  const [submitForbiddenError, setSubmitForbiddenError] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [lastRetryTarget, setLastRetryTarget] = useState<'budget' | 'auto_topup' | 'invoice' | null>(null)
  const [liveErrorAnnouncement, setLiveErrorAnnouncement] = useState('')
  const [toastAlertEmitted, setToastAlertEmitted] = useState(false)

  // 表单首个错误控件聚焦引用（MWG accessible-error-announcement）
  const monthlyCapRef = useRef<HTMLInputElement>(null)
  const warningRatioRef = useRef<HTMLInputElement>(null)
  const lowBalanceRef = useRef<HTMLInputElement>(null)
  const triggerBelowRef = useRef<HTMLInputElement>(null)
  const rechargeAmountRef = useRef<HTMLInputElement>(null)
  const monthlyAutoCapRef = useRef<HTMLInputElement>(null)
  const legalNameRef = useRef<HTMLInputElement>(null)
  const taxIdRef = useRef<HTMLInputElement>(null)
  const addressRef = useRef<HTMLTextAreaElement>(null)
  const emailRef = useRef<HTMLInputElement>(null)

  const syncFormDraftsFromSnapshot = useCallback((nextSnap: NormalizedWalletBudgetInvoiceSnapshot) => {
    setMonthlyCapMajor(capText(nextSnap.budget.monthlyCapMinor, nextSnap.currency))
    setWarningRatioInput(String(nextSnap.budget.warningRatioPct))
    setLowBalanceThresholdMajor(formatMinorToPlainMajor(nextSnap.budget.lowBalanceThresholdMinor, nextSnap.currency))
    setHardStopOnCap(nextSnap.budget.hardStopOnCap)
    setZeroBalanceToastEnabled(nextSnap.budget.zeroBalanceToastEnabled)
    setZeroBalanceInboxEnabled(nextSnap.budget.zeroBalanceInboxEnabled)

    setAutoTopupEnabled(nextSnap.autoTopup.enabled)
    setTriggerBelowMajor(formatMinorToPlainMajor(nextSnap.autoTopup.triggerBelowMinor, nextSnap.currency))
    setRechargeAmountMajor(formatMinorToPlainMajor(nextSnap.autoTopup.rechargeAmountMinor, nextSnap.currency))
    setMonthlyAutoCapMajor(formatMinorToPlainMajor(nextSnap.autoTopup.monthlyAutoCapMinor, nextSnap.currency))

    setLegalName(nextSnap.invoiceProfile.legalName)
    setTaxId(nextSnap.invoiceProfile.taxId)
    setRegisteredAddress(nextSnap.invoiceProfile.registeredAddress)
    setBillingEmail(nextSnap.invoiceProfile.billingEmail)
  }, [])

  const clearTransientDialogNotices = useCallback(() => {
    setFieldErrors({})
    setApiUnconnectedNotice(false)
    setSubmitFailedError(false)
    setProviderUnavailableSaveError(false)
    setUnconfirmedReceiptNotice(false)
    setSubmitForbiddenError(false)
    setLiveErrorAnnouncement('')
  }, [])

  if (appliedInitialSnapshot !== initialSnapshot && !shouldAutoFetch) {
    setAppliedInitialSnapshot(initialSnapshot)
    const nextSnap = initialSnapshot ? normalizeWalletBudgetInvoiceSnapshot(initialSnapshot) : createUnconnectedBudgetInvoiceSnapshot()
    setSnapshot(nextSnap)
    setPhase('ready')
    syncFormDraftsFromSnapshot(nextSnap)
    setDialogMode(defaultDialogMode ?? 'budget')
    setDialogOpen(Boolean(defaultDialogMode))
    setBudgetReceipt(null)
    setAutoTopupReceipt(null)
    setInvoiceReceipt(null)
    setFieldErrors({})
    setApiUnconnectedNotice(false)
    setSubmitFailedError(false)
    setProviderUnavailableSaveError(false)
    setUnconfirmedReceiptNotice(false)
    setSubmitForbiddenError(false)
    setToastAlertEmitted(false)
  }

  const loadSnapshot = useCallback(async () => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const seq = ++fetchSeqRef.current
    setPhase('loading')

    try {
      const res = await fetch('/api/wallet/budget-invoice', {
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

      if (res.status === 404 || res.status === 501) {
        const unconnected = createUnconnectedBudgetInvoiceSnapshot()
        setSnapshot(unconnected)
        setPhase('ready')
        return
      }

      if (!res.ok) {
        setPhase('error')
        return
      }

      const parsed = parseWalletBudgetInvoiceApiResponse(await res.json().catch(() => null))
      if (controller.signal.aborted || seq !== fetchSeqRef.current) return
      if (!parsed) {
        setPhase('error')
        return
      }

      setSnapshot(parsed)
      syncFormDraftsFromSnapshot(parsed)
      setPhase('ready')
    } catch {
      if (!controller.signal.aborted && seq === fetchSeqRef.current) {
        setPhase('error')
      }
    }
  }, [syncFormDraftsFromSnapshot])

  // 在不卸载当前界面与打开弹层的前提下，向服务端发起 GET 回读以核实最新持久化确认态
  const reloadConfirmedSnapshot = useCallback(async () => {
    if (reloading || submitting) return
    setReloading(true)
    try {
      const res = await fetch('/api/wallet/budget-invoice', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (res.status === 403) {
        setSubmitForbiddenError(true)
        return
      }
      if (res.status === 404 || res.status === 501) {
        setApiUnconnectedNotice(true)
        return
      }
      if (!res.ok) {
        if (res.status === 503) {
          setProviderUnavailableSaveError(true)
          setSnapshot((prev) => ({ ...prev, providerUnavailable: true }))
        }
        setSubmitFailedError(true)
        return
      }
      const parsed = parseWalletBudgetInvoiceApiResponse(await res.json().catch(() => null))
      if (!parsed) {
        setSubmitFailedError(true)
        return
      }
      setSnapshot(parsed)
      syncFormDraftsFromSnapshot(parsed)
      clearTransientDialogNotices()
    } catch {
      setSubmitFailedError(true)
    } finally {
      setReloading(false)
    }
  }, [reloading, submitting, syncFormDraftsFromSnapshot, clearTransientDialogNotices])

  // 保存收到服务端确认载荷后，在真实接口模式下自动执行一次 GET 回读对齐服务端持久化版本与状态
  const reconcileFromServerGet = useCallback(async (): Promise<NormalizedWalletBudgetInvoiceSnapshot | null> => {
    if (!shouldAutoFetch) return null
    try {
      const res = await fetch('/api/wallet/budget-invoice', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (!res.ok) return null
      const parsed = parseWalletBudgetInvoiceApiResponse(await res.json().catch(() => null))
      if (!parsed) return null
      setSnapshot(parsed)
      syncFormDraftsFromSnapshot(parsed)
      return parsed
    } catch {
      return null
    }
  }, [shouldAutoFetch, syncFormDraftsFromSnapshot])

  useEffect(() => {
    const fetchOnMount = props.autoFetch ?? props.initialSnapshot === undefined
    if (fetchOnMount) {
      void loadSnapshot()
    }
    return () => {
      abortRef.current?.abort()
    }
  }, [props, loadSnapshot])

  const alertState = useMemo(() => {
    if (!snapshot.apiConnected || snapshot.availableBalanceMinor === null || snapshot.monthUsedMinor === null) {
      return {
        level: 'none' as WalletAlertLevel,
        shouldShowToastBanner: false,
        shouldSyncInAppInbox: false,
        usageRatioBps: 0,
      }
    }
    return evaluateWalletAlertState({
      availableBalanceMinor: snapshot.availableBalanceMinor,
      monthUsedMinor: snapshot.monthUsedMinor,
      monthlyCapMinor: snapshot.budget.monthlyCapMinor,
      warningRatioPct: snapshot.budget.warningRatioPct,
      lowBalanceThresholdMinor: snapshot.budget.lowBalanceThresholdMinor,
      zeroBalanceToastEnabled: snapshot.budget.zeroBalanceToastEnabled,
      zeroBalanceInboxEnabled: snapshot.budget.zeroBalanceInboxEnabled,
    })
  }, [snapshot])

  const alertCopy = getAlertCopy(alertState.level, copy)

  const clearSingleFieldError = (key: FieldErrorKey) => {
    if (!fieldErrors[key]) return
    setFieldErrors((prev) => {
      const next = { ...prev }
      delete next[key]
      return next
    })
    setLiveErrorAnnouncement('')
  }

  const handleOpenDialog = (mode: BudgetInvoiceDialogMode) => {
    if (submitting) return
    if (mode !== 'rates' && !snapshot.canManage) return
    if (mode === 'auto_topup' && !snapshot.pspConnected) return
    syncFormDraftsFromSnapshot(snapshot)
    setBudgetReceipt(null)
    setAutoTopupReceipt(null)
    setInvoiceReceipt(null)
    clearTransientDialogNotices()
    setDialogMode(mode)
    setDialogOpen(true)
  }

  const handleSwitchDialogTab = (mode: BudgetInvoiceDialogMode) => {
    if (submitting) return
    if (mode !== 'rates' && !snapshot.canManage) return
    clearTransientDialogNotices()
    setBudgetReceipt(null)
    setAutoTopupReceipt(null)
    setInvoiceReceipt(null)
    setDialogMode(mode)
  }

  const executeBudgetSave = async () => {
    if (submitting) return

    const check = validateBudgetFormInput({
      canManage: snapshot.canManage,
      currency: snapshot.currency,
      monthlyCapMajor,
      warningRatioInput,
      lowBalanceThresholdMajor,
      hardStopOnCap,
      zeroBalanceToastEnabled,
      zeroBalanceInboxEnabled,
      capOptional: noBudget,
    })

    if (!check.ok) {
      setFieldErrors(check.errors)
      const firstCode = check.errors.monthlyCap ?? check.errors.warningRatio ?? check.errors.lowBalanceThreshold ?? check.errors.role
      if (firstCode) {
        setLiveErrorAnnouncement(copy.dialog.errors[firstCode])
      }
      if (check.errors.monthlyCap) monthlyCapRef.current?.focus()
      else if (check.errors.warningRatio) warningRatioRef.current?.focus()
      else if (check.errors.lowBalanceThreshold) lowBalanceRef.current?.focus()
      return
    }

    clearTransientDialogNotices()
    setLastRetryTarget('budget')
    setSubmitting(true)

    try {
      const res = await fetch('/api/wallet/budget', {
        method: 'PUT',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currency: snapshot.currency,
          monthlyCapMinor: String(check.monthlyCapMinor),
          monthlyCapMajor: formatMinorToPlainMajor(check.monthlyCapMinor, snapshot.currency),
          warningRatioPct: check.warningRatioPct,
          // Sent only when changed: sending the shown value back would record it as the merchant's choice
          ...(check.lowBalanceThresholdMinor === snapshot.budget.lowBalanceThresholdMinor
            ? {}
            : {
                lowBalanceThresholdMinor: String(check.lowBalanceThresholdMinor),
                lowBalanceThresholdMajor: formatMinorToPlainMajor(check.lowBalanceThresholdMinor, snapshot.currency),
              }),
          hardStopOnCap: check.hardStopOnCap,
          zeroBalanceToastEnabled: check.zeroBalanceToastEnabled,
          zeroBalanceInboxEnabled: check.zeroBalanceInboxEnabled,
        }),
      })

      if (res.status === 403) {
        setSubmitForbiddenError(true)
        return
      }
      if (res.status === 404 || res.status === 501) {
        setApiUnconnectedNotice(true)
        return
      }
      if (!res.ok) {
        if (res.status === 503) {
          setProviderUnavailableSaveError(true)
        }
        setSubmitFailedError(true)
        return
      }

      const rawJson = await res.json().catch(() => null)
      const confirmation = parseBudgetSaveConfirmation({
        status: res.status,
        rawBody: rawJson,
        submitted: {
          monthlyCapMinor: check.monthlyCapMinor,
          warningRatioPct: check.warningRatioPct,
          lowBalanceThresholdMinor: check.lowBalanceThresholdMinor,
          hardStopOnCap: check.hardStopOnCap,
          zeroBalanceToastEnabled: check.zeroBalanceToastEnabled,
          zeroBalanceInboxEnabled: check.zeroBalanceInboxEnabled,
        },
      })

      if (!confirmation.confirmed) {
        setUnconfirmedReceiptNotice(true)
        return
      }

      const confirmedBudget = confirmation.budget
      const nextAlertEval = evaluateWalletAlertState({
        availableBalanceMinor: snapshot.availableBalanceMinor ?? 0n,
        monthUsedMinor: snapshot.monthUsedMinor ?? 0n,
        monthlyCapMinor: confirmedBudget.monthlyCapMinor,
        warningRatioPct: confirmedBudget.warningRatioPct,
        lowBalanceThresholdMinor: confirmedBudget.lowBalanceThresholdMinor,
        zeroBalanceToastEnabled: confirmedBudget.zeroBalanceToastEnabled,
        zeroBalanceInboxEnabled: confirmedBudget.zeroBalanceInboxEnabled,
      })

      const msgShortRef = confirmation.inAppNotificationShortRef || toShortEntityRef(`msg-${confirmation.shortRef || confirmation.version || 'budget'}`, 'MSG')

      setSnapshot((prev) => {
        let nextMessages = [...prev.inAppMessages]
        if (nextAlertEval.shouldSyncInAppInbox && nextAlertEval.level !== 'none') {
          const newEntry: NormalizedWalletInAppAlertMessage = {
            shortRef: msgShortRef,
            kind: nextAlertEval.level,
            createdAt: confirmedBudget.updatedAt,
            unread: true,
          }
          nextMessages = [newEntry, ...nextMessages.filter((m) => m.kind !== nextAlertEval.level && m.shortRef !== msgShortRef)]
        }
        return {
          ...prev,
          version: confirmation.version || prev.version,
          budget: confirmedBudget,
          inAppMessages: nextMessages,
        }
      })

      const reconciled = await reconcileFromServerGet()
      const activeBudget = reconciled?.budget ?? confirmedBudget

      setBudgetReceipt({
        shortRef: confirmation.shortRef,
        version: activeBudget.version || confirmation.version,
        monthlyCapMinor: activeBudget.monthlyCapMinor,
        warningRatioPct: activeBudget.warningRatioPct,
        lowBalanceThresholdMinor: activeBudget.lowBalanceThresholdMinor,
        updatedAt: activeBudget.updatedAt || confirmation.updatedAt,
      })

      const nextAlertCopy = getAlertCopy(nextAlertEval.level, copy)
      if (nextAlertEval.shouldShowToastBanner && nextAlertCopy) {
        setToastAlertEmitted(true)
        pushToast({
          tone: 'warn',
          message: `${copy.alerts.toastPrefix}${nextAlertCopy.title}`,
        })
      } else {
        pushToast({
          tone: 'success',
          message: copy.dialog.budgetForm.savedTitle,
        })
      }
    } catch {
      setSubmitFailedError(true)
    } finally {
      setSubmitting(false)
    }
  }

  const executeAutoTopupSave = async () => {
    if (submitting) return

    const check = validateAutoTopupFormInput({
      canManage: snapshot.canManage,
      pspConnected: snapshot.pspConnected,
      currency: snapshot.currency,
      enabled: autoTopupEnabled,
      triggerBelowMajor,
      rechargeAmountMajor,
      monthlyAutoCapMajor,
    })

    if (!check.ok) {
      setFieldErrors(check.errors)
      const firstCode = check.errors.psp ?? check.errors.triggerBelow ?? check.errors.rechargeAmount ?? check.errors.monthlyAutoCap ?? check.errors.role
      if (firstCode) {
        setLiveErrorAnnouncement(copy.dialog.errors[firstCode])
      }
      if (check.errors.triggerBelow) triggerBelowRef.current?.focus()
      else if (check.errors.rechargeAmount) rechargeAmountRef.current?.focus()
      else if (check.errors.monthlyAutoCap) monthlyAutoCapRef.current?.focus()
      return
    }

    clearTransientDialogNotices()
    setLastRetryTarget('auto_topup')
    setSubmitting(true)

    try {
      const res = await fetch('/api/wallet/auto-topup', {
        method: 'PUT',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currency: snapshot.currency,
          enabled: check.enabled,
          triggerBelowMinor: String(check.triggerBelowMinor),
          rechargeAmountMinor: String(check.rechargeAmountMinor),
          monthlyAutoCapMinor: String(check.monthlyAutoCapMinor),
        }),
      })

      if (res.status === 403) {
        setSubmitForbiddenError(true)
        return
      }
      if (res.status === 404 || res.status === 501) {
        setApiUnconnectedNotice(true)
        return
      }
      if (res.status === 503) {
        // 严格分离支付服务商暂时不可用（providerUnavailable）与自动充值策略启停（autoTopup.enabled）：
        // 绝不覆写最后一次服务端确认的 autoTopup 配置，亦绝不把 pspConnected 误设为未接入
        setSnapshot((prev) => ({
          ...prev,
          providerUnavailable: true,
        }))
        setProviderUnavailableSaveError(true)
        setSubmitFailedError(true)
        return
      }
      if (!res.ok) {
        setSubmitFailedError(true)
        return
      }

      const rawJson = await res.json().catch(() => null)
      const confirmation = parseAutoTopupSaveConfirmation({
        status: res.status,
        rawBody: rawJson,
        submitted: {
          enabled: check.enabled,
          triggerBelowMinor: check.triggerBelowMinor,
          rechargeAmountMinor: check.rechargeAmountMinor,
          monthlyAutoCapMinor: check.monthlyAutoCapMinor,
        },
        currentMonthAutoTopupUsedMinor: snapshot.autoTopup.monthAutoTopupUsedMinor,
      })

      if (!confirmation.confirmed) {
        setUnconfirmedReceiptNotice(true)
        return
      }

      const confirmedAutoTopup = confirmation.autoTopup
      setSnapshot((prev) => ({
        ...prev,
        providerUnavailable: false,
        version: confirmation.version || prev.version,
        autoTopup: confirmedAutoTopup,
      }))

      const reconciled = await reconcileFromServerGet()
      const activeAutoTopup = reconciled?.autoTopup ?? confirmedAutoTopup

      setAutoTopupReceipt({
        shortRef: confirmation.shortRef,
        version: activeAutoTopup.version || confirmation.version,
        enabled: activeAutoTopup.enabled,
        triggerBelowMinor: activeAutoTopup.triggerBelowMinor,
        rechargeAmountMinor: activeAutoTopup.rechargeAmountMinor,
        monthlyAutoCapMinor: activeAutoTopup.monthlyAutoCapMinor,
        updatedAt: activeAutoTopup.updatedAt || confirmation.updatedAt,
      })

      pushToast({
        tone: 'success',
        message: copy.dialog.autoTopupForm.savedTitle,
      })
    } catch {
      setSubmitFailedError(true)
    } finally {
      setSubmitting(false)
    }
  }

  const executeInvoiceProfileSave = async () => {
    if (submitting) return

    const check = validateInvoiceProfileInput({
      canManage: snapshot.canManage,
      legalName,
      taxId,
      registeredAddress,
      billingEmail,
    })

    if (!check.ok) {
      setFieldErrors(check.errors)
      const firstCode = check.errors.legalName ?? check.errors.taxId ?? check.errors.registeredAddress ?? check.errors.billingEmail ?? check.errors.role
      if (firstCode) {
        setLiveErrorAnnouncement(copy.dialog.errors[firstCode])
      }
      if (check.errors.legalName) legalNameRef.current?.focus()
      else if (check.errors.taxId) taxIdRef.current?.focus()
      else if (check.errors.registeredAddress) addressRef.current?.focus()
      else if (check.errors.billingEmail) emailRef.current?.focus()
      return
    }

    clearTransientDialogNotices()
    setLastRetryTarget('invoice')
    setSubmitting(true)

    try {
      const res = await fetch('/api/wallet/invoices/profile', {
        method: 'PUT',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          legalName: check.legalName,
          taxId: check.taxId,
          registeredAddress: check.registeredAddress,
          billingEmail: check.billingEmail,
        }),
      })

      if (res.status === 403) {
        setSubmitForbiddenError(true)
        return
      }
      if (res.status === 404 || res.status === 501) {
        setApiUnconnectedNotice(true)
        return
      }
      if (!res.ok) {
        if (res.status === 503) {
          setProviderUnavailableSaveError(true)
        }
        setSubmitFailedError(true)
        return
      }

      const rawJson = await res.json().catch(() => null)
      const confirmation = parseInvoiceSaveConfirmation({
        status: res.status,
        rawBody: rawJson,
        submitted: {
          legalName: check.legalName,
          taxId: check.taxId,
          registeredAddress: check.registeredAddress,
          billingEmail: check.billingEmail,
        },
      })

      if (!confirmation.confirmed) {
        setUnconfirmedReceiptNotice(true)
        return
      }

      const confirmedInvoice = confirmation.invoiceProfile
      setSnapshot((prev) => ({
        ...prev,
        version: confirmation.version || prev.version,
        invoiceProfile: confirmedInvoice,
      }))

      setLegalName(confirmedInvoice.legalName)
      setTaxId(confirmedInvoice.taxId)
      setRegisteredAddress(confirmedInvoice.registeredAddress)
      setBillingEmail(confirmedInvoice.billingEmail)

      const reconciled = await reconcileFromServerGet()
      const activeInvoice = reconciled?.invoiceProfile ?? confirmedInvoice

      setInvoiceReceipt({
        shortRef: confirmation.shortRef,
        version: activeInvoice.version || confirmation.version,
        legalName: activeInvoice.legalName,
        taxId: activeInvoice.taxId,
        billingEmail: activeInvoice.billingEmail,
        updatedAt: activeInvoice.updatedAt || confirmation.updatedAt,
      })

      pushToast({
        tone: 'success',
        message: copy.dialog.invoiceForm.savedTitle,
      })
    } catch {
      setSubmitFailedError(true)
    } finally {
      setSubmitting(false)
    }
  }

  const handleSubmitBudgetForm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void executeBudgetSave()
  }

  const handleSubmitAutoTopupForm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void executeAutoTopupSave()
  }

  const handleSubmitInvoiceForm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void executeInvoiceProfileSave()
  }

  const handleRetryFailedSave = () => {
    if (lastRetryTarget === 'budget') void executeBudgetSave()
    else if (lastRetryTarget === 'auto_topup') void executeAutoTopupSave()
    else if (lastRetryTarget === 'invoice') void executeInvoiceProfileSave()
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
        <Button type="button" variant="outline" data-action="retry-load" onClick={() => void loadSnapshot()} className="min-h-11">
          {copy.states.retryBtn}
        </Button>
      </div>
    )
  }

  const budgetFormHeadingId = `${baseId}-budget-form-heading`
  const autoFormHeadingId = `${baseId}-auto-form-heading`
  const invoiceFormHeadingId = `${baseId}-invoice-form-heading`

  const capInputId = `${baseId}-monthly-cap`
  const capHintId = `${baseId}-monthly-cap-hint`
  const capErrId = `${baseId}-monthly-cap-err`

  const ratioInputId = `${baseId}-warning-ratio`
  const ratioHintId = `${baseId}-warning-ratio-hint`
  const ratioErrId = `${baseId}-warning-ratio-err`

  const lowBalInputId = `${baseId}-low-balance`
  const lowBalHintId = `${baseId}-low-balance-hint`
  const lowBalErrId = `${baseId}-low-balance-err`

  const hardStopCheckId = `${baseId}-hard-stop`
  const toastCheckId = `${baseId}-toast-channel`
  const inboxCheckId = `${baseId}-inbox-channel`

  const autoEnabledCheckId = `${baseId}-auto-enabled`
  const triggerInputId = `${baseId}-trigger-below`
  const triggerHintId = `${baseId}-trigger-below-hint`
  const triggerErrId = `${baseId}-trigger-below-err`

  const rechargeInputId = `${baseId}-recharge-amount`
  const rechargeHintId = `${baseId}-recharge-amount-hint`
  const rechargeErrId = `${baseId}-recharge-amount-err`

  const autoCapInputId = `${baseId}-monthly-auto-cap`
  const autoCapHintId = `${baseId}-monthly-auto-cap-hint`
  const autoCapErrId = `${baseId}-monthly-auto-cap-err`

  const legalNameInputId = `${baseId}-legal-name`
  const legalNameHintId = `${baseId}-legal-name-hint`
  const legalNameErrId = `${baseId}-legal-name-err`

  const taxIdInputId = `${baseId}-tax-id`
  const taxIdHintId = `${baseId}-tax-id-hint`
  const taxIdErrId = `${baseId}-tax-id-err`

  const addressInputId = `${baseId}-registered-address`
  const addressHintId = `${baseId}-registered-address-hint`
  const addressErrId = `${baseId}-registered-address-err`

  const emailInputId = `${baseId}-billing-email`
  const emailHintId = `${baseId}-billing-email-hint`
  const emailErrId = `${baseId}-billing-email-err`

  const capErrMsg = fieldErrors.monthlyCap ? copy.dialog.errors[fieldErrors.monthlyCap] : null
  const ratioErrMsg = fieldErrors.warningRatio ? copy.dialog.errors[fieldErrors.warningRatio] : null
  const lowBalErrMsg = fieldErrors.lowBalanceThreshold ? copy.dialog.errors[fieldErrors.lowBalanceThreshold] : null
  const triggerErrMsg = fieldErrors.triggerBelow ? copy.dialog.errors[fieldErrors.triggerBelow] : null
  const rechargeErrMsg = fieldErrors.rechargeAmount ? copy.dialog.errors[fieldErrors.rechargeAmount] : null
  const autoCapErrMsg = fieldErrors.monthlyAutoCap ? copy.dialog.errors[fieldErrors.monthlyAutoCap] : null
  const legalNameErrMsg = fieldErrors.legalName ? copy.dialog.errors[fieldErrors.legalName] : null
  const taxIdErrMsg = fieldErrors.taxId ? copy.dialog.errors[fieldErrors.taxId] : null
  const addressErrMsg = fieldErrors.registeredAddress ? copy.dialog.errors[fieldErrors.registeredAddress] : null
  const emailErrMsg = fieldErrors.billingEmail ? copy.dialog.errors[fieldErrors.billingEmail] : null

  const channelSummaryLabel =
    snapshot.budget.zeroBalanceToastEnabled && snapshot.budget.zeroBalanceInboxEnabled
      ? copy.cards.channelsBoth
      : snapshot.budget.zeroBalanceToastEnabled
        ? copy.cards.channelsToastOnly
        : snapshot.budget.zeroBalanceInboxEnabled
          ? copy.cards.channelsInboxOnly
          : copy.cards.channelsMuted

  const availableTabs: readonly BudgetInvoiceDialogMode[] = snapshot.canManage ? ['budget', 'auto_topup', 'invoice', 'rates'] : ['rates']
  const lastConfirmedAutoTopupBadge = snapshot.autoTopup.enabled ? copy.cards.lastConfirmedEnabledBadge : copy.cards.lastConfirmedDisabledBadge

  return (
    <div className="min-w-0 space-y-6">
      {/* 单点礼貌无障碍错误播报区（MWG: accessible-error-announcement） */}
      <div aria-live="polite" className="sr-only">
        {liveErrorAnnouncement}
      </div>

      {/* 顶部诚实状态横幅：接口未接入 / 支付机构未接入 / 支付服务商暂时不可用（保留最后确认策略） / 只读权限 / 零余额核心免费保障 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {!snapshot.apiConnected ? (
          <div
            data-notice="budget-invoice-api-unconnected"
            className="flex min-w-0 flex-col justify-between gap-3 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4"
          >
            <div className="min-w-0 space-y-1">
              <h2 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.notices.apiUnconnectedTitle}</h2>
              <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.notices.apiUnconnectedBody}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {shouldAutoFetch ? (
                <Button type="button" variant="outline" size="sm" onClick={() => void loadSnapshot()} className="min-h-11">
                  {copy.notices.refreshBtn}
                </Button>
              ) : null}
              <Button asChild variant="outline" size="sm" className="min-h-11">
                <Link href="/wallet/topup" className="min-h-11">
                  {copy.notices.openTopupBtn}
                </Link>
              </Button>
            </div>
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
                <Link href="/wallet/topup" className="min-h-11">
                  {copy.notices.openTopupBtn}
                </Link>
              </Button>
            </div>
          </div>
        ) : null}

        {snapshot.apiConnected && snapshot.pspConnected && snapshot.providerUnavailable ? (
          <div
            data-notice="provider-unavailable"
            role="status"
            className="flex min-w-0 flex-col justify-between gap-3 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4"
          >
            <div className="min-w-0 space-y-1">
              <h2 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.notices.providerUnavailableTitle}</h2>
              <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.notices.providerUnavailableBody}</p>
              <p className="type-caption font-medium text-ink [overflow-wrap:anywhere]">{lastConfirmedAutoTopupBadge}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-action="reload-from-banner"
                disabled={reloading || submitting}
                onClick={() => void reloadConfirmedSnapshot()}
                className="min-h-11"
              >
                {reloading ? copy.notices.reloadingBtn : copy.notices.refreshBtn}
              </Button>
              <Button asChild variant="outline" size="sm" className="min-h-11">
                <Link href="/wallet/topup" className="min-h-11">
                  {copy.notices.openTopupBtn}
                </Link>
              </Button>
            </div>
          </div>
        ) : null}

        {!snapshot.canManage ? (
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
          className="flex min-w-0 flex-col justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface-muted p-4"
        >
          <div className="min-w-0 space-y-1">
            <h2 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.notices.freeCoreTitle}</h2>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.notices.freeCoreBody}</p>
          </div>
          {snapshot.apiConnected ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-action="refresh-wallet-state"
                disabled={reloading || submitting}
                onClick={() => void reloadConfirmedSnapshot()}
                className="min-h-11"
              >
                {reloading ? copy.notices.reloadingBtn : copy.notices.refreshBtn}
              </Button>
            </div>
          ) : null}
        </div>
      </div>

      {/* 零余额 / 低余额 / 预算比例预警：界面横幅 + 即时提示（Toast）联动 */}
      {snapshot.apiConnected && alertState.shouldShowToastBanner && alertCopy ? (
        <section
          data-alert-banner="zero-or-low-balance"
          role="status"
          className="flex min-w-0 flex-col justify-between gap-3 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 sm:flex-row sm:items-center"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="type-h3 text-ink [overflow-wrap:anywhere]">{alertCopy.title}</h2>
            <p className="type-caption text-ink [overflow-wrap:anywhere]">{alertCopy.body}</p>
            {toastAlertEmitted ? (
              <p data-toast-notice="balance-alert" role="status" className="type-caption font-medium text-ink [overflow-wrap:anywhere]">
                {copy.alerts.toastPrefix}
                {alertCopy.title}
              </p>
            ) : null}
          </div>
          <Button asChild variant="outline" className="min-h-11 shrink-0">
            <Link href="/wallet/topup" className="min-h-11">
              {copy.alerts.topupAction}
            </Link>
          </Button>
        </section>
      ) : null}

      {/* 4 项核心财务指标总览 */}
      <section aria-label={copy.pageTitle} className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <article className="min-w-0 space-y-1.5 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.metrics.availableBalanceLabel}</p>
          <p data-wallet-metric="available-balance" className="type-h2 font-mono text-ink [overflow-wrap:anywhere]">
            {snapshot.availableBalanceMinor !== null
              ? snapshot.availableBalanceMicros
                ? formatExactMicros(snapshot.availableBalanceMicros, locale, snapshot.currency)
                : formatMinorAmount(snapshot.availableBalanceMinor, locale, snapshot.currency)
              : copy.metrics.unconnectedValue}
          </p>
          <p className="type-caption text-ink-subtle [overflow-wrap:anywhere]">
            {snapshot.availableBalanceMinor !== null ? copy.metrics.availableBalanceHint : copy.metrics.unconnectedHint}
          </p>
        </article>

        <article className="min-w-0 space-y-1.5 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.metrics.monthlyBudgetLabel}</p>
          <p data-wallet-metric="monthly-budget" className="type-h2 font-mono text-ink [overflow-wrap:anywhere]">
            {!snapshot.apiConnected
              ? copy.metrics.unconnectedValue
              : !noBudget
                ? formatMinorAmount(snapshot.budget.monthlyCapMinor, locale, snapshot.currency)
                : copy.cards.notConfiguredText}
          </p>
          <p className="type-caption text-ink-subtle [overflow-wrap:anywhere]">
            {snapshot.apiConnected && snapshot.monthUsedMinor !== null
              ? `${copy.metrics.monthlyUsedPrefix}${snapshot.monthUsedMicros ? formatExactMicros(snapshot.monthUsedMicros, locale, snapshot.currency) : formatMinorAmount(snapshot.monthUsedMinor, locale, snapshot.currency)}${noBudget ? '' : ` · ${copy.metrics.warningRatioPrefix}${String(snapshot.budget.warningRatioPct)}%`}`
              : copy.metrics.unconnectedHint}
          </p>
        </article>

        <article className="min-w-0 space-y-1.5 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.metrics.autoTopupLabel}</p>
          <p data-wallet-metric="auto-topup-status" className="type-h2 text-ink [overflow-wrap:anywhere]">
            {!snapshot.apiConnected
              ? copy.metrics.unconnectedValue
              : snapshot.autoTopup.enabled
                ? copy.metrics.autoTopupEnabledValue
                : copy.metrics.autoTopupDisabledValue}
          </p>
          <p className="type-caption text-ink-subtle [overflow-wrap:anywhere]">
            {!snapshot.apiConnected
              ? copy.metrics.unconnectedHint
              : !snapshot.pspConnected
                ? copy.metrics.autoTopupPspBlockedHint
                : snapshot.providerUnavailable
                  ? copy.metrics.autoTopupProviderUnavailableHint
                  : `${copy.metrics.autoTopupTriggerPrefix}${formatMinorAmount(snapshot.autoTopup.triggerBelowMinor, locale, snapshot.currency)}`}
          </p>
        </article>

        <article className="min-w-0 space-y-1.5 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.metrics.invoiceProfileLabel}</p>
          <p data-wallet-metric="invoice-status" className="type-h2 text-ink [overflow-wrap:anywhere]">
            {!snapshot.apiConnected
              ? copy.metrics.unconnectedValue
              : snapshot.invoiceProfile.configured
                ? copy.metrics.invoiceConfiguredValue
                : copy.metrics.invoiceUnconfiguredValue}
          </p>
          <p className="type-caption text-ink-subtle [overflow-wrap:anywhere]">
            {!snapshot.apiConnected ? copy.metrics.unconnectedHint : snapshot.invoiceProfile.legalName || copy.cards.notConfiguredText}
          </p>
        </article>
      </section>

      {/* 三大配置卡片：月度预算与零余额提醒 / 自动充值阈值（严格区分服务商暂时不可用、未接入与策略启停） / 企业税务开票抬头 */}
      {snapshot.apiConnected ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {/* 1. 月度预算与零余额提醒卡（pspConnected=false 时依然正常开放可编辑保存） */}
          <section
            data-card="monthly-budget"
            className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="min-w-0 space-y-3">
              <div className="space-y-1">
                <h2 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.cards.budgetTitle}</h2>
                <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.cards.budgetSubtitle}</p>
              </div>
              <dl className="space-y-2 type-caption">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="text-ink-muted">{copy.cards.budgetCapRow}</dt>
                  <dd className="font-mono font-medium text-ink">
                    {noBudget ? copy.cards.notConfiguredText : formatMinorAmount(snapshot.budget.monthlyCapMinor, locale, snapshot.currency)}
                  </dd>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="text-ink-muted">{copy.cards.budgetRatioRow}</dt>
                  <dd className="font-mono text-ink">{noBudget ? copy.cards.notConfiguredText : `${String(snapshot.budget.warningRatioPct)}%`}</dd>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="text-ink-muted">{copy.cards.lowBalanceRow}</dt>
                  <dd className="font-mono text-ink">{formatMinorAmount(snapshot.budget.lowBalanceThresholdMinor, locale, snapshot.currency)}</dd>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="text-ink-muted">{copy.cards.hardStopRow}</dt>
                  <dd className="text-ink">{snapshot.budget.hardStopOnCap ? copy.cards.yesLabel : copy.cards.noLabel}</dd>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="text-ink-muted">{copy.cards.alertChannelsRow}</dt>
                  <dd className="text-ink [overflow-wrap:anywhere]">{channelSummaryLabel}</dd>
                </div>
                {snapshot.budget.version ? (
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <dt className="text-ink-muted">{copy.cards.confirmedVersionRow}</dt>
                    <dd data-budget-version={snapshot.budget.version} className="font-mono text-ink">
                      {snapshot.budget.version}
                    </dd>
                  </div>
                ) : null}
              </dl>
            </div>
            {snapshot.canManage ? (
              <Button type="button" variant="default" data-action="open-budget-dialog" onClick={() => handleOpenDialog('budget')} className="min-h-11 w-full">
                {copy.cards.editBudgetBtn}
              </Button>
            ) : null}
          </section>

          {/* 2. 自动充值阈值与月度熔断上限卡 */}
          <section
            data-card="auto-topup"
            className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="min-w-0 space-y-3">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.cards.autoTopupTitle}</h2>
                  {!snapshot.pspConnected ? (
                    <span className="rounded-full border border-warn/30 bg-warn-soft px-2.5 py-0.5 type-caption font-medium text-warn">
                      {copy.cards.pspGuardBadge}
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    data-auto-topup-confirmed-state={snapshot.autoTopup.enabled ? 'enabled' : 'disabled'}
                    className={cn(
                      'inline-flex items-center rounded-full border px-2.5 py-0.5 type-caption font-medium',
                      snapshot.autoTopup.enabled ? 'border-ok/30 bg-ok-soft text-ok' : 'border-line bg-surface-muted text-ink-muted',
                    )}
                  >
                    {lastConfirmedAutoTopupBadge}
                  </span>
                  {snapshot.pspConnected && snapshot.providerUnavailable ? (
                    <span className="inline-flex items-center rounded-full border border-warn/30 bg-warn-soft px-2.5 py-0.5 type-caption font-medium text-warn">
                      {copy.cards.providerUnavailableBadge}
                    </span>
                  ) : null}
                </div>
                <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.cards.autoTopupSubtitle}</p>
              </div>

              {!snapshot.pspConnected ? (
                <p
                  data-psp-guard="auto-topup-disabled"
                  className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3 type-caption text-ink [overflow-wrap:anywhere]"
                >
                  {copy.cards.pspGuardDetail}
                </p>
              ) : snapshot.providerUnavailable ? (
                <p
                  data-provider-status="unavailable"
                  className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3 type-caption text-ink [overflow-wrap:anywhere]"
                >
                  {copy.cards.providerUnavailableDetail}
                </p>
              ) : null}

              <dl className="space-y-2 type-caption">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="text-ink-muted">{copy.cards.autoTriggerRow}</dt>
                  <dd className="font-mono text-ink">{formatMinorAmount(snapshot.autoTopup.triggerBelowMinor, locale, snapshot.currency)}</dd>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="text-ink-muted">{copy.cards.autoRechargeRow}</dt>
                  <dd className="font-mono text-ink">{formatMinorAmount(snapshot.autoTopup.rechargeAmountMinor, locale, snapshot.currency)}</dd>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="text-ink-muted">{copy.cards.autoMonthlyCapRow}</dt>
                  <dd className="font-mono text-ink">{formatMinorAmount(snapshot.autoTopup.monthlyAutoCapMinor, locale, snapshot.currency)}</dd>
                </div>
                {snapshot.autoTopup.version ? (
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <dt className="text-ink-muted">{copy.cards.confirmedVersionRow}</dt>
                    <dd data-auto-topup-version={snapshot.autoTopup.version} className="font-mono text-ink">
                      {snapshot.autoTopup.version}
                    </dd>
                  </div>
                ) : null}
                {snapshot.autoTopup.updatedAt ? (
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <dt className="text-ink-muted">{copy.cards.confirmedUpdatedAtRow}</dt>
                    <dd data-auto-topup-updated-at={snapshot.autoTopup.updatedAt} className="font-mono text-ink">
                      {snapshot.autoTopup.updatedAt}
                    </dd>
                  </div>
                ) : null}
              </dl>
            </div>
            {snapshot.canManage ? (
              <Button
                type="button"
                variant="outline"
                data-action="open-auto-topup-dialog"
                disabled={!snapshot.pspConnected}
                onClick={() => handleOpenDialog('auto_topup')}
                className="min-h-11 w-full"
              >
                {copy.cards.editAutoTopupBtn}
              </Button>
            ) : null}
          </section>

          {/* 3. 企业税务开票抬头档案卡（pspConnected=false 时依然正常开放可编辑保存） */}
          <section
            data-card="invoice-profile"
            className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="min-w-0 space-y-3">
              <div className="space-y-1">
                <h2 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.cards.invoiceTitle}</h2>
                <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.cards.invoiceSubtitle}</p>
              </div>
              <dl className="space-y-2 type-caption">
                <div className="space-y-0.5">
                  <dt className="text-ink-muted">{copy.cards.legalNameRow}</dt>
                  <dd className="font-medium text-ink [overflow-wrap:anywhere]">{snapshot.invoiceProfile.legalName || copy.cards.notConfiguredText}</dd>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="text-ink-muted">{copy.cards.taxIdRow}</dt>
                  <dd className="font-mono text-ink [overflow-wrap:anywhere]">{snapshot.invoiceProfile.taxId || copy.cards.notConfiguredText}</dd>
                </div>
                <div className="space-y-0.5">
                  <dt className="text-ink-muted">{copy.cards.addressRow}</dt>
                  <dd className="text-ink [overflow-wrap:anywhere]">{snapshot.invoiceProfile.registeredAddress || copy.cards.notConfiguredText}</dd>
                </div>
                <div className="space-y-0.5">
                  <dt className="text-ink-muted">{copy.cards.billingEmailRow}</dt>
                  <dd className="font-mono text-ink [overflow-wrap:anywhere]">{snapshot.invoiceProfile.billingEmail || copy.cards.notConfiguredText}</dd>
                </div>
                {snapshot.invoiceProfile.version ? (
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <dt className="text-ink-muted">{copy.cards.confirmedVersionRow}</dt>
                    <dd data-invoice-version={snapshot.invoiceProfile.version} className="font-mono text-ink">
                      {snapshot.invoiceProfile.version}
                    </dd>
                  </div>
                ) : null}
              </dl>
            </div>
            {snapshot.canManage ? (
              <Button type="button" variant="outline" data-action="open-invoice-dialog" onClick={() => handleOpenDialog('invoice')} className="min-h-11 w-full">
                {copy.cards.editInvoiceBtn}
              </Button>
            ) : null}
          </section>
        </div>
      ) : null}

      {/* 站内信通知联动记录区 */}
      {snapshot.apiConnected ? (
        <section
          data-slot="in-app-inbox-linkage"
          className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1">
            <h2 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.inbox.sectionTitle}</h2>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.inbox.sectionSubtitle}</p>
          </div>
          {!snapshot.budget.zeroBalanceInboxEnabled ? (
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.inbox.disabledHint}</p>
          ) : snapshot.inAppMessages.length === 0 ? (
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.inbox.emptyHint}</p>
          ) : (
            <ul className="space-y-2">
              {snapshot.inAppMessages.map((msg) => (
                <li
                  key={msg.shortRef}
                  data-inbox-alert={msg.kind === 'zero_balance' || msg.kind === 'low_balance' ? 'zero-or-low-balance' : msg.kind}
                  className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5"
                >
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    <span className="rounded-full border border-warn/30 bg-warn-soft px-2 py-0.5 type-caption font-medium text-warn">
                      {msg.inInbox ? copy.inbox.badgeUnread : copy.inbox.badgePageOnly}
                    </span>
                    <span className="type-caption font-mono text-ink-subtle">{msg.shortRef}</span>
                    <span className="type-caption font-medium text-ink [overflow-wrap:anywhere]">{getInboxSubjectByKind(msg.kind, copy)}</span>
                  </div>
                  {msg.createdAt ? <span className="type-caption text-ink-subtle">{msg.createdAt}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {/* 版本化按量计费价目表（当前生效版本 + 提前 30 天通知即将生效版本） */}
      <section
        data-section="rate-schedule"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-[1_1_16rem] space-y-1">
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.rates.sectionTitle}</h2>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.rates.sectionSubtitle}</p>
          </div>
          {snapshot.apiConnected && snapshot.rateVersions.length > 0 ? (
            <Button type="button" variant="outline" data-action="open-rates-dialog" onClick={() => handleOpenDialog('rates')} className="min-h-11 shrink-0">
              {copy.rates.openDialogBtn}
            </Button>
          ) : null}
        </div>

        {!snapshot.apiConnected ? (
          <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-4">
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.rates.unconnectedBody}</p>
          </div>
        ) : snapshot.rateVersions.length === 0 ? (
          <div data-empty-state="rate-versions" className="space-y-1 rounded-[var(--radius-control)] border border-line bg-surface-muted p-5">
            <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.rates.emptyTitle}</h3>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.rates.emptyBody}</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4">
            {snapshot.rateVersions.map((ver) => (
              <RateVersionBlock key={ver.shortRef} version={ver} locale={locale} copy={copy} />
            ))}
          </div>
        )}
      </section>

      {/* 原生 <dialog> 双形态（1440 桌面居中弹窗 + 390 移动底部弹层）：月度预算 / 自动充值 / 开票抬头 / 版本价目表 */}
      <WalletBudgetInvoiceOverlay
        id="wallet-budget-invoice-dialog"
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title={copy.dialog.titles[dialogMode]}
        description={copy.dialog.descriptions[dialogMode]}
        closeLabel={copy.dialog.closeLabel}
        preventDismiss={submitting}
        viewportMode={viewportMode}
      >
        <div className="min-w-0 space-y-5">
          {availableTabs.length > 1 ? (
            <nav aria-label={copy.dialog.tabGroupLabel} className="flex flex-wrap items-center gap-2 border-b border-line pb-3">
              {availableTabs.map((tab) => {
                const active = dialogMode === tab
                return (
                  <Button
                    key={tab}
                    type="button"
                    size="sm"
                    variant={active ? 'default' : 'outline'}
                    data-dialog-tab={tab}
                    aria-pressed={active}
                    disabled={submitting}
                    onClick={() => handleSwitchDialogTab(tab)}
                    className="min-h-11"
                  >
                    {copy.dialog.tabs[tab]}
                  </Button>
                )
              })}
            </nav>
          ) : null}

          {apiUnconnectedNotice ? (
            <div
              data-dialog-notice="api-unconnected"
              role="alert"
              className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5"
            >
              <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.dialog.apiUnconnectedTitle}</h3>
              <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.dialog.apiUnconnectedBody}</p>
            </div>
          ) : null}

          {unconfirmedReceiptNotice ? (
            <div
              data-dialog-notice="unconfirmed-receipt"
              role="alert"
              className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.dialog.unconfirmedReceiptTitle}</h3>
                <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.dialog.unconfirmedReceiptBody}</p>
              </div>
              <Button
                type="button"
                variant="outline"
                data-action="reload-confirmed-state"
                disabled={reloading || submitting}
                onClick={() => void reloadConfirmedSnapshot()}
                className="min-h-11"
              >
                {reloading ? copy.notices.reloadingBtn : copy.dialog.reloadConfirmedBtn}
              </Button>
            </div>
          ) : null}

          {submitFailedError ? (
            <div
              data-dialog-error="submit-failed"
              data-provider-unavailable={providerUnavailableSaveError ? 'true' : undefined}
              role="alert"
              className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <h3 className="type-h3 text-danger [overflow-wrap:anywhere]">
                  {providerUnavailableSaveError ? copy.dialog.providerUnavailableSubmitTitle : copy.dialog.submitFailedTitle}
                </h3>
                <p className="type-caption text-ink [overflow-wrap:anywhere]">
                  {providerUnavailableSaveError ? copy.dialog.providerUnavailableSubmitBody : copy.dialog.submitFailedBody}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  data-action="reload-confirmed-state"
                  disabled={reloading || submitting}
                  onClick={() => void reloadConfirmedSnapshot()}
                  className="min-h-11"
                >
                  {reloading ? copy.notices.reloadingBtn : copy.dialog.reloadConfirmedBtn}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  data-action="retry-submit"
                  disabled={submitting || reloading}
                  onClick={handleRetryFailedSave}
                  className="min-h-11"
                >
                  {copy.dialog.retryBtn}
                </Button>
              </div>
            </div>
          ) : null}

          {submitForbiddenError ? (
            <div data-dialog-error="forbidden" role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5">
              <p className="type-caption text-danger [overflow-wrap:anywhere]">{copy.dialog.forbiddenSubmitBody}</p>
            </div>
          ) : null}

          {/* 面板 1：月度预算表单与零余额提醒设置 */}
          {dialogMode === 'budget' ? (
            budgetReceipt ? (
              <div
                data-budget-flow="saved"
                data-confirmed-version={budgetReceipt.version || undefined}
                role="status"
                className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4"
              >
                <div className="space-y-1">
                  <span className="inline-flex rounded-full border border-ok/30 bg-surface px-2.5 py-0.5 type-caption font-medium text-ok">
                    {copy.dialog.budgetForm.savedBadge}
                  </span>
                  <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.dialog.budgetForm.savedTitle}</h3>
                </div>
                <dl className="space-y-2 type-caption">
                  {budgetReceipt.shortRef ? (
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <dt className="text-ink-muted">{copy.dialog.budgetForm.savedRefLabel}</dt>
                      <dd className="font-mono text-ink">{budgetReceipt.shortRef}</dd>
                    </div>
                  ) : null}
                  {budgetReceipt.version ? (
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <dt className="text-ink-muted">{copy.dialog.confirmedVersionLabel}</dt>
                      <dd className="font-mono text-ink">{budgetReceipt.version}</dd>
                    </div>
                  ) : null}
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <dt className="text-ink-muted">{copy.dialog.budgetForm.savedCapLabel}</dt>
                    <dd className="font-mono font-medium text-ink">
                      {budgetReceipt.monthlyCapMinor > 0n
                        ? formatMinorAmount(budgetReceipt.monthlyCapMinor, locale, snapshot.currency)
                        : copy.cards.notConfiguredText}
                    </dd>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <dt className="text-ink-muted">{copy.dialog.budgetForm.savedRatioLabel}</dt>
                    <dd className="font-mono text-ink">{String(budgetReceipt.warningRatioPct)}%</dd>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <dt className="text-ink-muted">{copy.dialog.budgetForm.savedLowBalanceLabel}</dt>
                    <dd className="font-mono text-ink">{formatMinorAmount(budgetReceipt.lowBalanceThresholdMinor, locale, snapshot.currency)}</dd>
                  </div>
                  {budgetReceipt.updatedAt ? (
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <dt className="text-ink-muted">{copy.dialog.budgetForm.savedUpdatedAtLabel}</dt>
                      <dd className="font-mono text-ink">{budgetReceipt.updatedAt}</dd>
                    </div>
                  ) : null}
                </dl>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button type="button" variant="outline" onClick={() => setBudgetReceipt(null)} className="min-h-11">
                    {copy.dialog.editAgainBtn}
                  </Button>
                  <Button type="button" variant="default" onClick={() => setDialogOpen(false)} className="min-h-11">
                    {copy.dialog.doneBtn}
                  </Button>
                </div>
              </div>
            ) : (
              <form
                method="POST"
                action="/api/wallet/budget"
                noValidate
                data-form="budget"
                aria-labelledby={budgetFormHeadingId}
                onSubmit={handleSubmitBudgetForm}
                className="min-w-0 space-y-4"
              >
                <h3 id={budgetFormHeadingId} className="sr-only">
                  {copy.dialog.titles.budget}
                </h3>

                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={capInputId} className="block type-caption font-medium text-ink">
                    {copy.dialog.budgetForm.monthlyCapLabel} ({snapshot.currency})
                  </label>
                  <input
                    ref={monthlyCapRef}
                    id={capInputId}
                    name="monthlyCapMajor"
                    type="text"
                    inputMode="decimal"
                    required={!noBudget}
                    value={monthlyCapMajor}
                    placeholder={copy.dialog.budgetForm.monthlyCapPlaceholder}
                    aria-invalid={capErrMsg ? 'true' : 'false'}
                    aria-describedby={capErrMsg ? `${capHintId} ${capErrId}` : capHintId}
                    onChange={(e) => {
                      setMonthlyCapMajor(e.target.value)
                      clearSingleFieldError('monthlyCap')
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono type-body text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                  />
                  <p id={capHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.dialog.budgetForm.monthlyCapHint}
                  </p>
                  {capErrMsg ? (
                    <p id={capErrId} className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                      {capErrMsg}
                    </p>
                  ) : null}
                </div>

                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={ratioInputId} className="block type-caption font-medium text-ink">
                    {copy.dialog.budgetForm.warningRatioLabel}
                  </label>
                  <input
                    ref={warningRatioRef}
                    id={ratioInputId}
                    name="warningRatioPct"
                    type="text"
                    inputMode="numeric"
                    required
                    value={warningRatioInput}
                    aria-invalid={ratioErrMsg ? 'true' : 'false'}
                    aria-describedby={ratioErrMsg ? `${ratioHintId} ${ratioErrId}` : ratioHintId}
                    onChange={(e) => {
                      setWarningRatioInput(e.target.value)
                      clearSingleFieldError('warningRatio')
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono type-body text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                  />
                  <p id={ratioHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.dialog.budgetForm.warningRatioHint}
                  </p>
                  {ratioErrMsg ? (
                    <p id={ratioErrId} className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                      {ratioErrMsg}
                    </p>
                  ) : null}
                </div>

                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={lowBalInputId} className="block type-caption font-medium text-ink">
                    {copy.dialog.budgetForm.lowBalanceLabel} ({snapshot.currency})
                  </label>
                  <input
                    ref={lowBalanceRef}
                    id={lowBalInputId}
                    name="lowBalanceThresholdMajor"
                    type="text"
                    inputMode="decimal"
                    required
                    value={lowBalanceThresholdMajor}
                    aria-invalid={lowBalErrMsg ? 'true' : 'false'}
                    aria-describedby={lowBalErrMsg ? `${lowBalHintId} ${lowBalErrId}` : lowBalHintId}
                    onChange={(e) => {
                      setLowBalanceThresholdMajor(e.target.value)
                      clearSingleFieldError('lowBalanceThreshold')
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono type-body text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                  />
                  <p id={lowBalHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.dialog.budgetForm.lowBalanceHint}
                  </p>
                  {lowBalErrMsg ? (
                    <p id={lowBalErrId} className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                      {lowBalErrMsg}
                    </p>
                  ) : null}
                </div>

                <div className="flex min-h-11 min-w-0 items-start gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
                  <input
                    id={hardStopCheckId}
                    name="hardStopOnCap"
                    type="checkbox"
                    checked={hardStopOnCap}
                    onChange={(e) => setHardStopOnCap(e.target.checked)}
                    className="mt-1 size-4 shrink-0"
                  />
                  <label htmlFor={hardStopCheckId} className="min-w-0 flex-1 cursor-pointer space-y-0.5">
                    <span className="block type-body font-medium text-ink [overflow-wrap:anywhere]">{copy.dialog.budgetForm.hardStopLabel}</span>
                    <span className="block type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.dialog.budgetForm.hardStopDesc}</span>
                  </label>
                </div>

                <fieldset className="min-w-0 space-y-2">
                  <legend className="type-caption font-medium text-ink">{copy.dialog.budgetForm.channelsLegend}</legend>
                  <div className="flex min-h-11 min-w-0 items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2">
                    <input
                      id={toastCheckId}
                      name="zeroBalanceToastEnabled"
                      type="checkbox"
                      checked={zeroBalanceToastEnabled}
                      onChange={(e) => setZeroBalanceToastEnabled(e.target.checked)}
                      className="size-4 shrink-0"
                    />
                    <label htmlFor={toastCheckId} className="min-w-0 flex-1 cursor-pointer type-body text-ink [overflow-wrap:anywhere]">
                      {copy.dialog.budgetForm.toastChannelLabel}
                    </label>
                  </div>
                  <div className="flex min-h-11 min-w-0 items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2">
                    <input
                      id={inboxCheckId}
                      name="zeroBalanceInboxEnabled"
                      type="checkbox"
                      checked={zeroBalanceInboxEnabled}
                      onChange={(e) => setZeroBalanceInboxEnabled(e.target.checked)}
                      className="size-4 shrink-0"
                    />
                    <label htmlFor={inboxCheckId} className="min-w-0 flex-1 cursor-pointer type-body text-ink [overflow-wrap:anywhere]">
                      {copy.dialog.budgetForm.inboxChannelLabel}
                    </label>
                  </div>
                </fieldset>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                  <Button type="button" variant="outline" disabled={submitting} onClick={() => setDialogOpen(false)} className="min-h-11">
                    {copy.dialog.cancelBtn}
                  </Button>
                  <Button type="submit" variant="default" data-action="save-budget" disabled={submitting} className="min-h-11">
                    {submitting ? copy.dialog.budgetForm.submittingBtn : copy.dialog.budgetForm.submitBtn}
                  </Button>
                </div>
              </form>
            )
          ) : null}

          {/* 面板 2：自动充值阈值与支付机构状态分离 */}
          {dialogMode === 'auto_topup' ? (
            autoTopupReceipt ? (
              <div
                data-auto-topup-flow="saved"
                data-confirmed-version={autoTopupReceipt.version || undefined}
                role="status"
                className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4"
              >
                <div className="space-y-1">
                  <span className="inline-flex rounded-full border border-ok/30 bg-surface px-2.5 py-0.5 type-caption font-medium text-ok">
                    {copy.dialog.autoTopupForm.savedBadge}
                  </span>
                  <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.dialog.autoTopupForm.savedTitle}</h3>
                </div>
                <dl className="space-y-2 type-caption">
                  {autoTopupReceipt.shortRef ? (
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <dt className="text-ink-muted">{copy.dialog.autoTopupForm.savedRefLabel}</dt>
                      <dd className="font-mono text-ink">{autoTopupReceipt.shortRef}</dd>
                    </div>
                  ) : null}
                  {autoTopupReceipt.version ? (
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <dt className="text-ink-muted">{copy.dialog.confirmedVersionLabel}</dt>
                      <dd className="font-mono text-ink">{autoTopupReceipt.version}</dd>
                    </div>
                  ) : null}
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <dt className="text-ink-muted">{copy.dialog.autoTopupForm.savedPolicyStatusLabel}</dt>
                    <dd className="font-medium text-ink">
                      {autoTopupReceipt.enabled ? copy.cards.lastConfirmedEnabledBadge : copy.cards.lastConfirmedDisabledBadge}
                    </dd>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <dt className="text-ink-muted">{copy.dialog.autoTopupForm.savedTriggerLabel}</dt>
                    <dd className="font-mono text-ink">{formatMinorAmount(autoTopupReceipt.triggerBelowMinor, locale, snapshot.currency)}</dd>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <dt className="text-ink-muted">{copy.dialog.autoTopupForm.savedRechargeLabel}</dt>
                    <dd className="font-mono font-medium text-ink">{formatMinorAmount(autoTopupReceipt.rechargeAmountMinor, locale, snapshot.currency)}</dd>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <dt className="text-ink-muted">{copy.dialog.autoTopupForm.savedMonthlyCapLabel}</dt>
                    <dd className="font-mono text-ink">{formatMinorAmount(autoTopupReceipt.monthlyAutoCapMinor, locale, snapshot.currency)}</dd>
                  </div>
                  {autoTopupReceipt.updatedAt ? (
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <dt className="text-ink-muted">{copy.dialog.autoTopupForm.savedUpdatedAtLabel}</dt>
                      <dd className="font-mono text-ink">{autoTopupReceipt.updatedAt}</dd>
                    </div>
                  ) : null}
                </dl>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button type="button" variant="outline" onClick={() => setAutoTopupReceipt(null)} className="min-h-11">
                    {copy.dialog.editAgainBtn}
                  </Button>
                  <Button type="button" variant="default" onClick={() => setDialogOpen(false)} className="min-h-11">
                    {copy.dialog.doneBtn}
                  </Button>
                </div>
              </div>
            ) : (
              <form
                method="POST"
                action="/api/wallet/auto-topup"
                noValidate
                data-form="auto-topup"
                aria-labelledby={autoFormHeadingId}
                onSubmit={handleSubmitAutoTopupForm}
                className="min-w-0 space-y-4"
              >
                <h3 id={autoFormHeadingId} className="sr-only">
                  {copy.dialog.titles.auto_topup}
                </h3>

                {/* 始终清晰展示最后一次服务端确认策略状态（即使草稿未确认或遇到 503 服务商不可用也绝不混淆为已停用） */}
                <div
                  data-dialog-last-confirmed="auto-topup"
                  data-last-confirmed-policy={snapshot.autoTopup.enabled ? 'enabled' : 'disabled'}
                  className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-2.5 type-caption"
                >
                  <span className="font-medium text-ink [overflow-wrap:anywhere]">
                    {copy.dialog.autoTopupForm.lastConfirmedSummaryPrefix}
                    {lastConfirmedAutoTopupBadge}
                  </span>
                  {snapshot.autoTopup.version ? (
                    <span className="font-mono text-ink-muted">
                      {copy.dialog.confirmedVersionLabel}: {snapshot.autoTopup.version}
                    </span>
                  ) : null}
                </div>

                {!snapshot.pspConnected ? (
                  <div
                    data-psp-guard="auto-topup-disabled"
                    role="status"
                    className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5"
                  >
                    <h4 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.dialog.autoTopupForm.pspDisabledTitle}</h4>
                    <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.dialog.autoTopupForm.pspDisabledBody}</p>
                  </div>
                ) : null}

                <div
                  className={cn(
                    'flex min-h-11 min-w-0 items-start gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3',
                    !snapshot.pspConnected && 'opacity-60',
                  )}
                >
                  <input
                    id={autoEnabledCheckId}
                    name="autoTopupEnabled"
                    type="checkbox"
                    checked={autoTopupEnabled}
                    disabled={!snapshot.pspConnected || submitting}
                    onChange={(e) => setAutoTopupEnabled(e.target.checked)}
                    className="mt-1 size-4 shrink-0"
                  />
                  <label htmlFor={autoEnabledCheckId} className="min-w-0 flex-1 cursor-pointer space-y-0.5">
                    <span className="block type-body font-medium text-ink [overflow-wrap:anywhere]">{copy.dialog.autoTopupForm.enabledLabel}</span>
                    <span className="block type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.dialog.autoTopupForm.enabledDesc}</span>
                  </label>
                </div>

                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={triggerInputId} className="block type-caption font-medium text-ink">
                    {copy.dialog.autoTopupForm.triggerBelowLabel} ({snapshot.currency})
                  </label>
                  <input
                    ref={triggerBelowRef}
                    id={triggerInputId}
                    name="triggerBelowMajor"
                    type="text"
                    inputMode="decimal"
                    required
                    disabled={!snapshot.pspConnected || submitting}
                    value={triggerBelowMajor}
                    aria-invalid={triggerErrMsg ? 'true' : 'false'}
                    aria-describedby={triggerErrMsg ? `${triggerHintId} ${triggerErrId}` : triggerHintId}
                    onChange={(e) => {
                      setTriggerBelowMajor(e.target.value)
                      clearSingleFieldError('triggerBelow')
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono type-body text-ink disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                  />
                  <p id={triggerHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.dialog.autoTopupForm.triggerBelowHint}
                  </p>
                  {triggerErrMsg ? (
                    <p id={triggerErrId} className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                      {triggerErrMsg}
                    </p>
                  ) : null}
                </div>

                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={rechargeInputId} className="block type-caption font-medium text-ink">
                    {copy.dialog.autoTopupForm.rechargeAmountLabel} ({snapshot.currency})
                  </label>
                  <input
                    ref={rechargeAmountRef}
                    id={rechargeInputId}
                    name="rechargeAmountMajor"
                    type="text"
                    inputMode="decimal"
                    required
                    disabled={!snapshot.pspConnected || submitting}
                    value={rechargeAmountMajor}
                    aria-invalid={rechargeErrMsg ? 'true' : 'false'}
                    aria-describedby={rechargeErrMsg ? `${rechargeHintId} ${rechargeErrId}` : rechargeHintId}
                    onChange={(e) => {
                      setRechargeAmountMajor(e.target.value)
                      clearSingleFieldError('rechargeAmount')
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono type-body text-ink disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                  />
                  <p id={rechargeHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.dialog.autoTopupForm.rechargeAmountHint}
                  </p>
                  {rechargeErrMsg ? (
                    <p id={rechargeErrId} className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                      {rechargeErrMsg}
                    </p>
                  ) : null}
                </div>

                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={autoCapInputId} className="block type-caption font-medium text-ink">
                    {copy.dialog.autoTopupForm.monthlyAutoCapLabel} ({snapshot.currency})
                  </label>
                  <input
                    ref={monthlyAutoCapRef}
                    id={autoCapInputId}
                    name="monthlyAutoCapMajor"
                    type="text"
                    inputMode="decimal"
                    required
                    disabled={!snapshot.pspConnected || submitting}
                    value={monthlyAutoCapMajor}
                    aria-invalid={autoCapErrMsg ? 'true' : 'false'}
                    aria-describedby={autoCapErrMsg ? `${autoCapHintId} ${autoCapErrId}` : autoCapHintId}
                    onChange={(e) => {
                      setMonthlyAutoCapMajor(e.target.value)
                      clearSingleFieldError('monthlyAutoCap')
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono type-body text-ink disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                  />
                  <p id={autoCapHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.dialog.autoTopupForm.monthlyAutoCapHint}
                  </p>
                  {autoCapErrMsg ? (
                    <p id={autoCapErrId} className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                      {autoCapErrMsg}
                    </p>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                  <Button type="button" variant="outline" disabled={submitting} onClick={() => setDialogOpen(false)} className="min-h-11">
                    {copy.dialog.cancelBtn}
                  </Button>
                  <Button type="submit" variant="default" data-action="save-auto-topup" disabled={!snapshot.pspConnected || submitting} className="min-h-11">
                    {submitting ? copy.dialog.autoTopupForm.submittingBtn : copy.dialog.autoTopupForm.submitBtn}
                  </Button>
                </div>
              </form>
            )
          ) : null}

          {/* 面板 3：企业税务开票抬头表单与保存回执 */}
          {dialogMode === 'invoice' ? (
            invoiceReceipt ? (
              <div
                data-invoice-flow="saved"
                data-confirmed-version={invoiceReceipt.version || undefined}
                role="status"
                className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4"
              >
                <div className="space-y-1">
                  <span className="inline-flex rounded-full border border-ok/30 bg-surface px-2.5 py-0.5 type-caption font-medium text-ok">
                    {copy.dialog.invoiceForm.savedBadge}
                  </span>
                  <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.dialog.invoiceForm.savedTitle}</h3>
                </div>
                <dl className="space-y-2 type-caption">
                  {invoiceReceipt.shortRef ? (
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <dt className="text-ink-muted">{copy.dialog.invoiceForm.savedRefLabel}</dt>
                      <dd className="font-mono text-ink">{invoiceReceipt.shortRef}</dd>
                    </div>
                  ) : null}
                  {invoiceReceipt.version ? (
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <dt className="text-ink-muted">{copy.dialog.confirmedVersionLabel}</dt>
                      <dd className="font-mono text-ink">{invoiceReceipt.version}</dd>
                    </div>
                  ) : null}
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <dt className="text-ink-muted">{copy.dialog.invoiceForm.savedLegalNameLabel}</dt>
                    <dd className="font-medium text-ink [overflow-wrap:anywhere]">{invoiceReceipt.legalName}</dd>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <dt className="text-ink-muted">{copy.dialog.invoiceForm.savedTaxIdLabel}</dt>
                    <dd className="font-mono text-ink">{invoiceReceipt.taxId}</dd>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <dt className="text-ink-muted">{copy.dialog.invoiceForm.savedEmailLabel}</dt>
                    <dd className="font-mono text-ink [overflow-wrap:anywhere]">{invoiceReceipt.billingEmail}</dd>
                  </div>
                  {invoiceReceipt.updatedAt ? (
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <dt className="text-ink-muted">{copy.dialog.invoiceForm.savedUpdatedAtLabel}</dt>
                      <dd className="font-mono text-ink">{invoiceReceipt.updatedAt}</dd>
                    </div>
                  ) : null}
                </dl>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button type="button" variant="outline" onClick={() => setInvoiceReceipt(null)} className="min-h-11">
                    {copy.dialog.editAgainBtn}
                  </Button>
                  <Button type="button" variant="default" onClick={() => setDialogOpen(false)} className="min-h-11">
                    {copy.dialog.doneBtn}
                  </Button>
                </div>
              </div>
            ) : (
              <form
                method="POST"
                action="/api/wallet/invoices/profile"
                noValidate
                data-form="invoice-profile"
                aria-labelledby={invoiceFormHeadingId}
                onSubmit={handleSubmitInvoiceForm}
                className="min-w-0 space-y-4"
              >
                <h3 id={invoiceFormHeadingId} className="sr-only">
                  {copy.dialog.titles.invoice}
                </h3>

                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={legalNameInputId} className="block type-caption font-medium text-ink">
                    {copy.dialog.invoiceForm.legalNameLabel}
                  </label>
                  <input
                    ref={legalNameRef}
                    id={legalNameInputId}
                    name="legalName"
                    type="text"
                    autoComplete="organization"
                    required
                    value={legalName}
                    placeholder={copy.dialog.invoiceForm.legalNamePlaceholder}
                    aria-invalid={legalNameErrMsg ? 'true' : 'false'}
                    aria-describedby={legalNameErrMsg ? `${legalNameHintId} ${legalNameErrId}` : legalNameHintId}
                    onChange={(e) => {
                      setLegalName(e.target.value)
                      clearSingleFieldError('legalName')
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 type-body text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                  />
                  <p id={legalNameHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.dialog.invoiceForm.legalNameHint}
                  </p>
                  {legalNameErrMsg ? (
                    <p id={legalNameErrId} className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                      {legalNameErrMsg}
                    </p>
                  ) : null}
                </div>

                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={taxIdInputId} className="block type-caption font-medium text-ink">
                    {copy.dialog.invoiceForm.taxIdLabel}
                  </label>
                  <input
                    ref={taxIdRef}
                    id={taxIdInputId}
                    name="taxId"
                    type="text"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    required
                    value={taxId}
                    placeholder={copy.dialog.invoiceForm.taxIdPlaceholder}
                    aria-invalid={taxIdErrMsg ? 'true' : 'false'}
                    aria-describedby={taxIdErrMsg ? `${taxIdHintId} ${taxIdErrId}` : taxIdHintId}
                    onChange={(e) => {
                      setTaxId(e.target.value)
                      clearSingleFieldError('taxId')
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono type-body text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                  />
                  <p id={taxIdHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.dialog.invoiceForm.taxIdHint}
                  </p>
                  {taxIdErrMsg ? (
                    <p id={taxIdErrId} className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                      {taxIdErrMsg}
                    </p>
                  ) : null}
                </div>

                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={addressInputId} className="block type-caption font-medium text-ink">
                    {copy.dialog.invoiceForm.addressLabel}
                  </label>
                  <textarea
                    ref={addressRef}
                    id={addressInputId}
                    name="registeredAddress"
                    autoComplete="street-address"
                    rows={3}
                    required
                    value={registeredAddress}
                    placeholder={copy.dialog.invoiceForm.addressPlaceholder}
                    aria-invalid={addressErrMsg ? 'true' : 'false'}
                    aria-describedby={addressErrMsg ? `${addressHintId} ${addressErrId}` : addressHintId}
                    onChange={(e) => {
                      setRegisteredAddress(e.target.value)
                      clearSingleFieldError('registeredAddress')
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 type-body text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                  />
                  <p id={addressHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.dialog.invoiceForm.addressHint}
                  </p>
                  {addressErrMsg ? (
                    <p id={addressErrId} className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                      {addressErrMsg}
                    </p>
                  ) : null}
                </div>

                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={emailInputId} className="block type-caption font-medium text-ink">
                    {copy.dialog.invoiceForm.emailLabel}
                  </label>
                  <input
                    ref={emailRef}
                    id={emailInputId}
                    name="billingEmail"
                    type="email"
                    autoComplete="email"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    required
                    value={billingEmail}
                    placeholder={copy.dialog.invoiceForm.emailPlaceholder}
                    aria-invalid={emailErrMsg ? 'true' : 'false'}
                    aria-describedby={emailErrMsg ? `${emailHintId} ${emailErrId}` : emailHintId}
                    onChange={(e) => {
                      setBillingEmail(e.target.value)
                      clearSingleFieldError('billingEmail')
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono type-body text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                  />
                  <p id={emailHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.dialog.invoiceForm.emailHint}
                  </p>
                  {emailErrMsg ? (
                    <p id={emailErrId} className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                      {emailErrMsg}
                    </p>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                  <Button type="button" variant="outline" disabled={submitting} onClick={() => setDialogOpen(false)} className="min-h-11">
                    {copy.dialog.cancelBtn}
                  </Button>
                  <Button type="submit" variant="default" data-action="save-invoice-profile" disabled={submitting} className="min-h-11">
                    {submitting ? copy.dialog.invoiceForm.submittingBtn : copy.dialog.invoiceForm.submitBtn}
                  </Button>
                </div>
              </form>
            )
          ) : null}

          {/* 面板 4：版本化按量计费价目表（弹层对照视图） */}
          {dialogMode === 'rates' ? (
            <div className="min-w-0 space-y-4">
              {snapshot.rateVersions.length === 0 ? (
                <div className="space-y-1 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4">
                  <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.rates.emptyTitle}</h3>
                  <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.rates.emptyBody}</p>
                </div>
              ) : (
                snapshot.rateVersions.map((ver) => <RateVersionBlock key={ver.shortRef} version={ver} locale={locale} copy={copy} />)
              )}
              <div className="flex justify-end pt-2">
                <Button type="button" variant="default" onClick={() => setDialogOpen(false)} className="min-h-11">
                  {copy.dialog.doneBtn}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </WalletBudgetInvoiceOverlay>
    </div>
  )
}
