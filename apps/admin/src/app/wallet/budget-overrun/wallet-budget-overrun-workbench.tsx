'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { cn } from '@/lib/utils'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  type AmountParseErrorCode,
  type AutoTopupFieldKey,
  type AutoTopupFormInput,
  type AutoTopupSnapshot,
  type AutoTopupValidationErrorCode,
  autoTopupSnapshotToForm,
  BUDGET_CATEGORY_KEYS,
  type BudgetCategoryKey,
  type BudgetFormFieldKey,
  budgetCategoriesExceedTotal,
  budgetsSnapshotToDraftForm,
  buildPresetTaskEstimateView,
  clearBudgetDraftFromSession,
  computeLiveAllocatedTotalCents,
  createDefaultAutoTopupSnapshot,
  createDefaultBudgetsSnapshot,
  formatHoldMinorAmount,
  normalizeAutoTopupResponse,
  normalizeBudgetsResponse,
  normalizeOverrunHoldsResponse,
  type OverrunHoldDecisionReceipt,
  type OverrunHoldItem,
  readBudgetDraftFromSession,
  resolveOverrunDecisionReceipt,
  saveBudgetDraftToSession,
  type TaskEstimateState,
  validateAutoTopupForm,
  validateBudgetDraftForm,
  type WalletBudgetDraftForm,
  type WalletBudgetsSnapshot,
} from './wallet-budget-overrun-model'
import { WalletOverrunAuthorizeDialog } from './wallet-overrun-authorize-dialog'
import { WalletTaskEstimateCard } from './wallet-task-estimate-card'

export interface WalletBudgetOverrunWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly scopeKey?: string
  readonly showAutoTopup?: boolean
  readonly showEstimatePreview?: boolean
  readonly initialEstimateState?: TaskEstimateState
  readonly initialBudgets?: WalletBudgetsSnapshot
  readonly initialCurrency?: string | null
  readonly initialHolds?: readonly OverrunHoldItem[]
  /** False for a role that reads the wallet but does not decide about it (admin) */
  readonly canDecide?: boolean
  readonly initialAutoTopup?: AutoTopupSnapshot
}

const CATEGORY_FORM_FIELD_MAP: Record<BudgetCategoryKey, BudgetFormFieldKey> = {
  socialMarketing: 'socialMarketingYuan',
  inquiryHandling: 'inquiryHandlingYuan',
  siteSupport: 'siteSupportYuan',
  weeklyReport: 'weeklyReportYuan',
}

function getSafeSessionStorage(): Storage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

export function WalletBudgetOverrunWorkbench({
  locale,
  scopeKey = 'default',
  showAutoTopup = true,
  showEstimatePreview = true,
  initialEstimateState = 'ready_to_freeze',
  initialBudgets,
  initialCurrency,
  initialHolds,
  initialAutoTopup,
  canDecide = true,
}: WalletBudgetOverrunWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const baseId = useId()
  const effectiveScopeKey = scopeKey.trim() || 'default'

  // ---------- 1. 月度总预算 + 四项分项预算与 sessionStorage 草稿持久化 ----------
  const initialRestoredDraft = useMemo(() => readBudgetDraftFromSession(getSafeSessionStorage(), effectiveScopeKey), [effectiveScopeKey])
  const hasUnsavedBudgetDraftRef = useRef<boolean>(initialRestoredDraft !== null)
  const budgetSaveInFlightRef = useRef<boolean>(false)

  const [confirmedBudgets, setConfirmedBudgets] = useState<WalletBudgetsSnapshot>(() => initialBudgets ?? createDefaultBudgetsSnapshot())
  // Amounts are stored in the wallet's currency; CNY is only the fallback before it is known
  const [currency, setCurrency] = useState<string | null>(() => initialCurrency ?? null)
  const inCurrency = (label: string): string =>
    currency === null || currency === 'CNY' ? label : label.replace('(CNY)', `(${currency})`).replace('（元）', `（${currency}）`)
  const [budgetForm, setBudgetForm] = useState<WalletBudgetDraftForm>(
    () => initialRestoredDraft ?? budgetsSnapshotToDraftForm(initialBudgets ?? createDefaultBudgetsSnapshot(), initialCurrency),
  )
  const [budgetDraftRestored, setBudgetDraftRestored] = useState<boolean>(initialRestoredDraft !== null)
  const [budgetErrors, setBudgetErrors] = useState<Partial<Record<BudgetFormFieldKey, AmountParseErrorCode>>>({})
  const [budgetSaving, setBudgetSaving] = useState<boolean>(false)
  const [budgetSaveStatus, setBudgetSaveStatus] = useState<'idle' | 'saved' | 'failed'>('idle')

  const liveAllocatedTotalCents = useMemo(() => computeLiveAllocatedTotalCents(budgetForm, currency), [budgetForm, currency])

  // ---------- 2. 1.5 倍超额停顿卡与二次确认续跑决断 ----------
  const [holds, setHolds] = useState<readonly OverrunHoldItem[]>(() => initialHolds ?? [])
  const [dialogHoldId, setDialogHoldId] = useState<string | null>(null)
  const [decidingHoldIds, setDecidingHoldIds] = useState<ReadonlySet<string>>(() => new Set())
  const [holdReceipts, setHoldReceipts] = useState<Readonly<Record<string, OverrunHoldDecisionReceipt>>>({})
  const [holdSubmitError, setHoldSubmitError] = useState<string | null>(null)
  const inFlightHoldIdsRef = useRef<Set<string>>(new Set())
  const decidedHoldIdsRef = useRef<Set<string>>(new Set())

  const activeDialogHold = useMemo(() => (dialogHoldId ? (holds.find((item) => item.holdId === dialogHoldId) ?? null) : null), [dialogHoldId, holds])

  // ---------- 3. 任务开始前八态估价卡 ----------
  const [estimateState, setEstimateState] = useState<TaskEstimateState>(initialEstimateState)
  const [switchedToEconomy, setSwitchedToEconomy] = useState<boolean>(false)
  const [taskLaunched, setTaskLaunched] = useState<boolean>(false)

  const currentEstimateView = useMemo(
    () => buildPresetTaskEstimateView(estimateState, { switchedToEconomy, locale }),
    [estimateState, locale, switchedToEconomy],
  )

  // ---------- 4. 自动充值阈值与月度上限（支持 showAutoTopup 隐藏） ----------
  const autoTopupSaveInFlightRef = useRef<boolean>(false)
  const [autoTopupSnapshot, setAutoTopupSnapshot] = useState<AutoTopupSnapshot>(() => initialAutoTopup ?? createDefaultAutoTopupSnapshot())
  const [autoTopupForm, setAutoTopupForm] = useState<AutoTopupFormInput>(() => autoTopupSnapshotToForm(initialAutoTopup ?? createDefaultAutoTopupSnapshot()))
  const [autoTopupErrors, setAutoTopupErrors] = useState<Partial<Record<AutoTopupFieldKey, AutoTopupValidationErrorCode>>>({})
  const [autoTopupSaving, setAutoTopupSaving] = useState<boolean>(false)
  const [autoTopupSaveStatus, setAutoTopupSaveStatus] = useState<'idle' | 'saved' | 'failed'>('idle')

  // ---------- 挂载拉取远端数据（绝不冲掉已恢复的 sessionStorage 未提交预算草稿） ----------
  useEffect(() => {
    let cancelled = false

    async function loadInitialData() {
      if (typeof globalThis.fetch !== 'function') return

      const tasks: Promise<void>[] = []

      if (!initialBudgets) {
        tasks.push(
          globalThis
            .fetch('/api/wallet/budgets', { method: 'GET', headers: { accept: 'application/json' } })
            .then(async (res) => {
              if (!res.ok || cancelled) return
              const data = (await res.json()) as unknown
              if (cancelled) return
              const normalized = normalizeBudgetsResponse(data)
              setConfirmedBudgets(normalized)
              setCurrency((data as { currency?: string | null }).currency ?? null)
              if (!hasUnsavedBudgetDraftRef.current) {
                setBudgetForm(budgetsSnapshotToDraftForm(normalized, (data as { currency?: string | null }).currency))
              }
            })
            .catch(() => {
              // 网络异常时保留安全基线或本地草稿
            }),
        )
      }

      if (!initialHolds) {
        tasks.push(
          globalThis
            .fetch('/api/wallet/holds', { method: 'GET', headers: { accept: 'application/json' } })
            .then(async (res) => {
              if (!res.ok || cancelled) return
              const data = (await res.json()) as unknown
              if (cancelled) return
              setHolds(normalizeOverrunHoldsResponse(data))
            })
            .catch(() => {
              // 静默降级为空待决断列表
            }),
        )
      }

      if (showAutoTopup && !initialAutoTopup) {
        tasks.push(
          globalThis
            .fetch('/api/wallet/auto-topup', { method: 'GET', headers: { accept: 'application/json' } })
            .then(async (res) => {
              if (!res.ok || cancelled) return
              const data = (await res.json()) as unknown
              if (cancelled) return
              const normalized = normalizeAutoTopupResponse(data)
              setAutoTopupSnapshot(normalized)
              setAutoTopupForm(autoTopupSnapshotToForm(normalized, (data as { currency?: string | null }).currency))
            })
            .catch(() => {
              // 保持诚实默认态
            }),
        )
      }

      await Promise.all(tasks)
    }

    void loadInitialData()
    return () => {
      cancelled = true
    }
  }, [initialAutoTopup, initialBudgets, initialHolds, showAutoTopup])

  // ---------- 预算表单变更与提交 ----------
  const updateBudgetField = useCallback((field: BudgetFormFieldKey, nextVal: string) => {
    hasUnsavedBudgetDraftRef.current = true
    setBudgetForm((prev) => ({ ...prev, [field]: nextVal }))
    setBudgetErrors((prev) => {
      if (!prev[field]) return prev
      const copyNext = { ...prev }
      delete copyNext[field]
      return copyNext
    })
    setBudgetSaveStatus('idle')
  }, [])

  const submitBudgetSettings = useCallback(async () => {
    if (budgetSaveInFlightRef.current) return

    const validation = validateBudgetDraftForm(budgetForm, currency)
    if (!validation.ok) {
      setBudgetErrors(validation.errors)
      return
    }

    budgetSaveInFlightRef.current = true
    setBudgetErrors({})
    setBudgetSaving(true)
    setBudgetSaveStatus('idle')

    const requestPayload = {
      monthlyTotalCents: Number(validation.snapshot.monthlyTotalCents),
      categories: {
        socialMarketingCents: Number(validation.snapshot.categories.socialMarketing),
        inquiryHandlingCents: Number(validation.snapshot.categories.inquiryHandling),
        siteSupportCents: Number(validation.snapshot.categories.siteSupport),
        weeklyReportCents: Number(validation.snapshot.categories.weeklyReport),
      },
    }

    try {
      const res = await globalThis.fetch('/api/wallet/budgets', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(requestPayload),
      })

      if (!res.ok) {
        throw new Error(`HTTP_${res.status}`)
      }

      let responseData: unknown = null
      try {
        responseData = await res.json()
      } catch {
        responseData = requestPayload
      }

      const confirmed = normalizeBudgetsResponse(responseData ?? requestPayload)
      const effectiveConfirmed = confirmed.monthlyTotalCents === 0n && validation.snapshot.monthlyTotalCents > 0n ? validation.snapshot : confirmed

      hasUnsavedBudgetDraftRef.current = false
      clearBudgetDraftFromSession(getSafeSessionStorage(), effectiveScopeKey)
      setConfirmedBudgets(effectiveConfirmed)
      setBudgetForm(budgetsSnapshotToDraftForm(effectiveConfirmed, currency))
      setBudgetDraftRestored(false)
      setBudgetSaveStatus('saved')
    } catch {
      hasUnsavedBudgetDraftRef.current = true
      saveBudgetDraftToSession(getSafeSessionStorage(), effectiveScopeKey, budgetForm)
      setBudgetSaveStatus('failed')
    } finally {
      budgetSaveInFlightRef.current = false
      setBudgetSaving(false)
    }
  }, [budgetForm, effectiveScopeKey, currency])

  const handleBudgetFormSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      void submitBudgetSettings()
    },
    [submitBudgetSettings],
  )

  // ---------- 1.5x 超额停顿决断处理 ----------
  const executeHoldDecision = useCallback(
    async (hold: OverrunHoldItem, action: 'approve' | 'stop') => {
      if (inFlightHoldIdsRef.current.has(hold.holdId) || decidedHoldIdsRef.current.has(hold.holdId)) {
        return
      }

      inFlightHoldIdsRef.current.add(hold.holdId)
      setHoldSubmitError(null)
      setDecidingHoldIds((prev) => {
        const next = new Set(prev)
        next.add(hold.holdId)
        return next
      })

      const requestBody =
        action === 'approve'
          ? {
              decision: 'approve',
              taskRef: hold.taskRef,
              requestedNewCapCents: Number(hold.requestedNewCapCents),
            }
          : {
              decision: 'stop',
              taskRef: hold.taskRef,
            }

      try {
        const res = await globalThis.fetch(`/api/wallet/holds/${encodeURIComponent(hold.holdId)}/decision`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(requestBody),
        })

        if (!res.ok) {
          throw new Error(`HTTP_${res.status}`)
        }

        let payload: unknown = null
        try {
          payload = await res.json()
        } catch {
          payload = null
        }

        const receipt = resolveOverrunDecisionReceipt(hold, action, payload)
        decidedHoldIdsRef.current.add(hold.holdId)
        setHoldReceipts((prev) => ({ ...prev, [hold.holdId]: receipt }))
        setHolds((prev) => prev.map((item) => (item.holdId === hold.holdId ? { ...item, status: receipt.decision } : item)))
        setDialogHoldId((current) => (current === hold.holdId ? null : current))
      } catch (error) {
        inFlightHoldIdsRef.current.delete(hold.holdId)
        const refused = error instanceof Error && error.message === 'HTTP_403'
        setHoldSubmitError(refused ? copy.holds.ownerOrFinance : copy.holds.errorNotice)
      } finally {
        setDecidingHoldIds((prev) => {
          const next = new Set(prev)
          next.delete(hold.holdId)
          return next
        })
      }
    },
    [copy.holds.errorNotice, copy.holds.ownerOrFinance],
  )

  // ---------- 自动充值设置提交 ----------
  const updateAutoTopupField = useCallback((field: AutoTopupFieldKey, value: string) => {
    setAutoTopupForm((prev) => ({ ...prev, [field]: value }))
    setAutoTopupErrors((prev) => {
      if (!prev[field]) return prev
      const next = { ...prev }
      delete next[field]
      return next
    })
    setAutoTopupSaveStatus('idle')
  }, [])

  const handleAutoTopupSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      if (autoTopupSaveInFlightRef.current) return

      const validation = validateAutoTopupForm(autoTopupForm, currency)
      if (!validation.ok) {
        setAutoTopupErrors(validation.errors)
        setAutoTopupSaveStatus('idle')
        return
      }

      autoTopupSaveInFlightRef.current = true
      setAutoTopupErrors({})
      setAutoTopupSaving(true)
      setAutoTopupSaveStatus('idle')

      const bodyPayload = {
        enabled: validation.enabled,
        triggerThresholdCents: Number(validation.triggerThresholdCents),
        singleTopupCents: Number(validation.singleTopupCents),
        monthlyCapCents: Number(validation.monthlyCapCents),
      }

      try {
        const res = await globalThis.fetch('/api/wallet/auto-topup', {
          method: 'PUT',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(bodyPayload),
        })

        if (!res.ok) {
          throw new Error(`HTTP_${res.status}`)
        }

        let responseJson: unknown = null
        try {
          responseJson = await res.json()
        } catch {
          responseJson = bodyPayload
        }

        const nextSnapshot = normalizeAutoTopupResponse({
          ...(typeof responseJson === 'object' && responseJson !== null ? responseJson : bodyPayload),
          monthlyUsedCents: Number(autoTopupSnapshot.monthlyUsedCents),
        })
        setAutoTopupSnapshot(nextSnapshot)
        setAutoTopupForm(autoTopupSnapshotToForm(nextSnapshot, currency))
        setAutoTopupSaveStatus('saved')
      } catch {
        setAutoTopupSaveStatus('failed')
      } finally {
        autoTopupSaveInFlightRef.current = false
        setAutoTopupSaving(false)
      }
    },
    [autoTopupForm, autoTopupSnapshot.monthlyUsedCents, currency],
  )

  const monthlyTotalInputId = `${baseId}-monthly-total`
  const monthlyTotalHintId = `${baseId}-monthly-total-hint`
  const monthlyTotalErrorId = `${baseId}-monthly-total-err`

  const triggerInputId = `${baseId}-auto-trigger`
  const triggerHintId = `${baseId}-auto-trigger-hint`
  const triggerErrorId = `${baseId}-auto-trigger-err`

  const singleInputId = `${baseId}-auto-single`
  const singleHintId = `${baseId}-auto-single-hint`
  const singleErrorId = `${baseId}-auto-single-err`

  const monthlyCapInputId = `${baseId}-auto-monthly-cap`
  const monthlyCapHintId = `${baseId}-auto-monthly-cap-hint`
  const monthlyCapErrorId = `${baseId}-auto-monthly-cap-err`

  return (
    <div className="min-w-0 space-y-6">
      {/* 1. 月度总预算与四项分项预算 */}
      <section
        data-section="wallet-budgets"
        className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-6"
      >
        <div className="min-w-0 space-y-1">
          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.budgets.title}</h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.budgets.description}</p>
        </div>

        {budgetDraftRestored ? (
          <div
            data-budget-draft-restored="true"
            role="status"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3"
          >
            <p className="min-w-0 flex-1 type-caption text-warn [overflow-wrap:anywhere]">{copy.budgets.draftRestoredBanner}</p>
            {budgetSaveStatus !== 'failed' ? (
              <Button
                type="button"
                variant="outline"
                data-action="retry-save-budgets"
                disabled={budgetSaving}
                onClick={() => void submitBudgetSettings()}
                className="min-h-11"
              >
                {copy.budgets.retryBtn}
              </Button>
            ) : null}
          </div>
        ) : null}

        {/* 服务端已确认预算摘要 */}
        <div className="min-w-0 space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          <p className="type-caption font-medium text-ink-muted">{copy.budgets.metrics.confirmedTitle}</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3">
              <p className="type-caption text-ink-muted">{copy.budgets.metrics.confirmedMonthlyTotal}</p>
              <p data-budget-confirmed="monthlyTotal" className="mt-1 text-base font-semibold text-ink tabular-nums">
                {formatHoldMinorAmount(confirmedBudgets.monthlyTotalCents, currency)}
              </p>
            </div>
            {BUDGET_CATEGORY_KEYS.map((catKey) => (
              <div key={catKey} className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3">
                <p className="type-caption text-ink-muted">{inCurrency(copy.budgets.categories[catKey].label)}</p>
                <p data-budget-confirmed={catKey} className="mt-1 text-base font-semibold text-ink tabular-nums">
                  {formatHoldMinorAmount(confirmedBudgets.categories[catKey], currency)}
                </p>
              </div>
            ))}
          </div>
        </div>

        <form onSubmit={handleBudgetFormSubmit} noValidate className="min-w-0 space-y-4">
          <div className="min-w-0 space-y-1.5">
            <label htmlFor={monthlyTotalInputId} className="type-body-strong block text-ink">
              {inCurrency(copy.budgets.monthlyTotalLabel)}
            </label>
            <p id={monthlyTotalHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
              {copy.budgets.monthlyTotalHint}
            </p>
            <input
              id={monthlyTotalInputId}
              name="monthlyTotalYuan"
              type="text"
              inputMode="decimal"
              value={budgetForm.monthlyTotalYuan}
              disabled={budgetSaving}
              aria-invalid={budgetErrors.monthlyTotalYuan ? 'true' : undefined}
              aria-describedby={budgetErrors.monthlyTotalYuan ? `${monthlyTotalHintId} ${monthlyTotalErrorId}` : monthlyTotalHintId}
              onChange={(e) => updateBudgetField('monthlyTotalYuan', e.target.value)}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink tabular-nums hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger"
            />
            {budgetErrors.monthlyTotalYuan ? (
              <p id={monthlyTotalErrorId} role="alert" className="type-caption text-danger">
                {copy.budgets.errors[budgetErrors.monthlyTotalYuan]}
              </p>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {BUDGET_CATEGORY_KEYS.map((catKey) => {
              const fieldKey = CATEGORY_FORM_FIELD_MAP[catKey]
              const inputId = `${baseId}-cat-${catKey}`
              const hintId = `${baseId}-cat-${catKey}-hint`
              const errId = `${baseId}-cat-${catKey}-err`
              const errCode = budgetErrors[fieldKey]

              return (
                <div key={catKey} className="min-w-0 space-y-1.5">
                  <label htmlFor={inputId} className="type-body-strong block text-ink">
                    {inCurrency(copy.budgets.categories[catKey].label)}
                  </label>
                  <p id={hintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {copy.budgets.categories[catKey].hint}
                  </p>
                  <input
                    id={inputId}
                    name={fieldKey}
                    type="text"
                    inputMode="decimal"
                    value={budgetForm[fieldKey]}
                    disabled={budgetSaving}
                    aria-invalid={errCode ? 'true' : undefined}
                    aria-describedby={errCode ? `${hintId} ${errId}` : hintId}
                    onChange={(e) => updateBudgetField(fieldKey, e.target.value)}
                    className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink tabular-nums hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger"
                  />
                  {errCode ? (
                    <p id={errId} role="alert" className="type-caption text-danger">
                      {copy.budgets.errors[errCode]}
                    </p>
                  ) : null}
                </div>
              )
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3">
            <div className="flex flex-wrap items-center gap-2 text-sm text-ink">
              <span className="text-ink-muted">{copy.budgets.metrics.allocatedTotal}:</span>
              <span data-budget-metric="allocatedTotal" className="font-semibold tabular-nums">
                {formatHoldMinorAmount(liveAllocatedTotalCents, currency)}
              </span>
            </div>
            <Button type="submit" data-action="save-budgets" disabled={budgetSaving} aria-busy={budgetSaving ? 'true' : undefined} className="min-h-11">
              {budgetSaving ? copy.budgets.savingBtn : copy.budgets.saveBtn}
            </Button>
          </div>
          {budgetCategoriesExceedTotal(budgetForm, currency) ? (
            <p
              role="status"
              data-budget-warning="categories-exceed-total"
              className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3 type-caption text-warn [overflow-wrap:anywhere]"
            >
              {copy.budgets.categoriesExceedTotalWarning}
            </p>
          ) : null}
        </form>

        {budgetSaveStatus === 'saved' ? (
          <div
            data-budget-save-status="saved"
            role="status"
            className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-3 type-caption text-ok [overflow-wrap:anywhere]"
          >
            {copy.budgets.savedStatus}
          </div>
        ) : null}

        {budgetSaveStatus === 'failed' ? (
          <div
            data-budget-save-status="failed"
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3"
          >
            <p className="min-w-0 flex-1 type-caption text-danger [overflow-wrap:anywhere]">{copy.budgets.failedStatus}</p>
            <Button
              type="button"
              variant="outline"
              data-action="retry-save-budgets"
              disabled={budgetSaving}
              onClick={() => void submitBudgetSettings()}
              className="min-h-11"
            >
              {copy.budgets.retryBtn}
            </Button>
          </div>
        ) : null}
      </section>

      {/* 2. 1.5 倍超额停顿任务与二次确认授权续跑 */}
      <section
        data-section="overrun-holds"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-6"
      >
        <div className="min-w-0 space-y-1">
          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.holds.title}</h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.holds.description}</p>
          {canDecide ? null : <p className="type-caption font-medium text-ink [overflow-wrap:anywhere]">{copy.holds.ownerOrFinance}</p>}
        </div>

        {holdSubmitError ? (
          <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 type-caption text-danger">
            {holdSubmitError}
          </div>
        ) : null}

        {holds.length === 0 ? (
          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 type-caption text-ink-muted">{copy.holds.emptyState}</div>
        ) : (
          <div className="grid grid-cols-1 gap-4">
            {holds.map((hold) => {
              const receipt = holdReceipts[hold.holdId]
              const isSubmittingThis = decidingHoldIds.has(hold.holdId)
              const isLocked =
                isSubmittingThis ||
                Boolean(receipt) ||
                hold.status === 'approved' ||
                hold.status === 'stopped' ||
                hold.status === 'settled' ||
                hold.status === 'unknown'

              const badgeText =
                receipt?.decision === 'approved' || hold.status === 'approved'
                  ? copy.holds.badgeApproved
                  : receipt?.decision === 'stopped' || hold.status === 'stopped'
                    ? copy.holds.badgeStopped
                    : hold.status === 'active'
                      ? copy.holds.badgeActive
                      : hold.status === 'settled'
                        ? copy.holds.badgeSettled
                        : hold.status === 'unknown'
                          ? copy.holds.badgeUnknown
                          : copy.holds.badgePaused

              const badgeStyle =
                receipt?.decision === 'approved' || hold.status === 'approved' || hold.status === 'settled'
                  ? 'border-ok/30 bg-ok-soft text-ok'
                  : receipt?.decision === 'stopped' || hold.status === 'stopped' || hold.status === 'unknown'
                    ? 'border-line bg-surface-muted text-ink-muted'
                    : hold.status === 'active'
                      ? 'border-info/30 bg-info-soft text-info'
                      : 'border-warn/30 bg-warn-soft text-warn'

              return (
                <article
                  key={hold.holdId}
                  data-hold-card={hold.holdId}
                  className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <h3 data-hold-field="task-name" className="type-body-strong text-ink [overflow-wrap:anywhere]">
                        {hold.taskName}
                      </h3>
                      <p className="type-caption text-ink-muted">
                        {copy.holds.fields.taskRef}:{' '}
                        <span data-hold-field="task-ref" className="font-mono font-medium text-ink">
                          {hold.taskRef}
                        </span>
                      </p>
                    </div>
                    <span className={cn('inline-flex items-center rounded-[var(--radius-pill)] border px-3 py-1 text-xs font-medium', badgeStyle)}>
                      {badgeText}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 rounded-[var(--radius-control)] border border-line bg-surface p-3.5 sm:grid-cols-2 lg:grid-cols-4">
                    <DataRow
                      label={copy.holds.fields.originalEstimate}
                      value={<span data-hold-field="original-estimate">{formatHoldMinorAmount(hold.originalEstimateCents, hold.currency)}</span>}
                    />
                    <DataRow
                      label={copy.holds.fields.cap150}
                      value={<span data-hold-field="cap-150">{formatHoldMinorAmount(hold.cap150Cents, hold.currency)}</span>}
                    />
                    <DataRow
                      label={copy.holds.fields.actualSpent}
                      value={
                        <span data-hold-field="actual-spent" className="font-semibold text-warn">
                          {hold.actualSpentCents === null
                            ? copy.holds.unsettledSpendLabel
                            : `${formatHoldMinorAmount(hold.actualSpentCents, hold.currency)} (${hold.multiplierLabel})`}
                        </span>
                      }
                    />
                    <DataRow
                      label={copy.holds.fields.requestedNewCap}
                      value={
                        <span data-hold-field="requested-new-cap" className="font-semibold text-brand">
                          {formatHoldMinorAmount(hold.requestedNewCapCents, hold.currency)}
                        </span>
                      }
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2.5">
                    <Button
                      type="button"
                      variant="outline"
                      data-action="stop-hold"
                      disabled={isLocked || !canDecide}
                      onClick={() => void executeHoldDecision(hold, 'stop')}
                      className="min-h-11"
                    >
                      {isSubmittingThis ? copy.holds.submittingBtn : copy.holds.stopBtn}
                    </Button>
                    <Button
                      type="button"
                      data-action="open-approve-hold"
                      disabled={isLocked || !canDecide}
                      onClick={() => {
                        if (inFlightHoldIdsRef.current.has(hold.holdId) || decidedHoldIdsRef.current.has(hold.holdId)) return
                        setHoldSubmitError(null)
                        setDialogHoldId(hold.holdId)
                      }}
                      className="min-h-11"
                    >
                      {copy.holds.approveBtn}
                    </Button>
                  </div>

                  {receipt ? (
                    <div
                      data-hold-receipt={receipt.decision}
                      role="status"
                      className={cn(
                        'min-w-0 space-y-2 rounded-[var(--radius-control)] border p-3.5',
                        receipt.decision === 'approved' ? 'border-ok/30 bg-ok-soft' : 'border-line-strong bg-surface',
                      )}
                    >
                      <p className="type-body-strong text-ink">
                        {receipt.decision === 'approved' ? copy.holds.receipts.approvedTitle : copy.holds.receipts.stoppedTitle}
                      </p>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                        <DataRow label={copy.holds.receipts.receiptRefLabel} value={<span className="font-mono">{receipt.receiptRef}</span>} />
                        <DataRow
                          label={receipt.decision === 'approved' ? copy.holds.receipts.taskRefLabel : copy.holds.receipts.stoppedTaskRefLabel}
                          value={
                            <span data-receipt-field="task-ref" className="font-mono font-semibold">
                              {receipt.taskRef}
                            </span>
                          }
                        />
                        {receipt.decision === 'approved' ? (
                          <DataRow
                            label={copy.holds.receipts.effectiveCapLabel}
                            value={<span data-receipt-field="effective-cap">{formatHoldMinorAmount(receipt.effectiveCapCents, receipt.currency)}</span>}
                          />
                        ) : (
                          <DataRow
                            label={copy.holds.receipts.settledAmountLabel}
                            value={
                              <span data-receipt-field="settled-amount">
                                {receipt.actualSpentCents === null
                                  ? copy.holds.unsettledSpendLabel
                                  : formatHoldMinorAmount(receipt.actualSpentCents, receipt.currency)}
                              </span>
                            }
                          />
                        )}
                      </div>
                    </div>
                  ) : null}
                </article>
              )
            })}
          </div>
        )}
      </section>

      {/* 3. 任务开始前八态估价卡 */}
      {showEstimatePreview ? (
        <WalletTaskEstimateCard
          copy={copy}
          estimate={currentEstimateView}
          launched={taskLaunched}
          onSelectState={(nextState) => {
            setEstimateState(nextState)
            setSwitchedToEconomy(false)
            setTaskLaunched(false)
          }}
          onSwitchToEconomy={() => {
            setSwitchedToEconomy(true)
            setTaskLaunched(false)
          }}
          onLaunchTask={() => {
            if (currentEstimateView.canLaunch) {
              setTaskLaunched(true)
            }
          }}
        />
      ) : null}

      {/* 4. 自动充值阈值与月度上限（支持按 showAutoTopup 隐藏，未接扣款通道诚实降级） */}
      {showAutoTopup ? (
        <section
          data-section="auto-topup"
          className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.autoTopup.title}</h2>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.autoTopup.description}</p>
            </div>
            <span
              className={cn(
                'inline-flex items-center rounded-[var(--radius-pill)] border px-3 py-1 text-xs font-medium',
                autoTopupForm.enabled ? 'border-brand/30 bg-brand-soft text-brand' : 'border-line bg-surface-muted text-ink-muted',
              )}
            >
              {autoTopupForm.enabled ? copy.autoTopup.switchOnBadge : copy.autoTopup.switchOffBadge}
            </span>
          </div>

          <div data-auto-topup-honesty="true" className="space-y-1 rounded-[var(--radius-control)] border border-info/30 bg-info-soft p-3.5">
            <p className="type-body-strong text-info">{copy.autoTopup.honestyBannerTitle}</p>
            <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.autoTopup.honestyBannerBody}</p>
          </div>

          {autoTopupSnapshot.monthlyCapReached ? (
            <div
              data-auto-topup-cap-reached="true"
              role="status"
              className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5"
            >
              <p className="type-body-strong text-warn">{copy.autoTopup.capReachedTitle}</p>
              <p className="type-caption text-ink [overflow-wrap:anywhere]">
                {copy.autoTopup.capReachedBody}
                <span className="font-semibold tabular-nums">
                  {formatHoldMinorAmount(autoTopupSnapshot.monthlyUsedCents, currency)} / {formatHoldMinorAmount(autoTopupSnapshot.monthlyCapCents, currency)}
                </span>
              </p>
            </div>
          ) : null}

          <form onSubmit={(e) => void handleAutoTopupSubmit(e)} noValidate className="min-w-0 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-2.5">
              <span className="type-body-strong text-ink">{copy.autoTopup.switchLabel}</span>
              <button
                type="button"
                role="switch"
                data-action="toggle-auto-topup"
                aria-checked={autoTopupForm.enabled}
                aria-label={copy.autoTopup.switchLabel}
                disabled={autoTopupSaving}
                onClick={() => {
                  setAutoTopupForm((prev) => ({ ...prev, enabled: !prev.enabled }))
                  setAutoTopupSaveStatus('idle')
                }}
                className={cn(
                  'ui-interactive inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-medium',
                  autoTopupForm.enabled ? 'border-brand bg-brand text-on-brand' : 'border-line-strong bg-surface text-ink-muted',
                )}
              >
                <span>{autoTopupForm.enabled ? copy.autoTopup.switchOnBadge : copy.autoTopup.switchOffBadge}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="min-w-0 space-y-1.5">
                <label htmlFor={triggerInputId} className="type-body-strong block text-ink">
                  {inCurrency(copy.autoTopup.fields.triggerThresholdLabel)}
                </label>
                <p id={triggerHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {copy.autoTopup.fields.triggerThresholdHint}
                </p>
                <input
                  id={triggerInputId}
                  name="triggerThresholdYuan"
                  type="text"
                  inputMode="decimal"
                  value={autoTopupForm.triggerThresholdYuan}
                  disabled={autoTopupSaving}
                  aria-invalid={autoTopupErrors.triggerThresholdYuan ? 'true' : undefined}
                  aria-describedby={autoTopupErrors.triggerThresholdYuan ? `${triggerHintId} ${triggerErrorId}` : triggerHintId}
                  onChange={(e) => updateAutoTopupField('triggerThresholdYuan', e.target.value)}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink tabular-nums hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger"
                />
                {autoTopupErrors.triggerThresholdYuan ? (
                  <p id={triggerErrorId} data-auto-topup-error="triggerThresholdYuan" role="alert" className="type-caption text-danger">
                    {copy.autoTopup.errors[autoTopupErrors.triggerThresholdYuan]}
                  </p>
                ) : null}
              </div>

              <div className="min-w-0 space-y-1.5">
                <label htmlFor={singleInputId} className="type-body-strong block text-ink">
                  {inCurrency(copy.autoTopup.fields.singleTopupLabel)}
                </label>
                <p id={singleHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {copy.autoTopup.fields.singleTopupHint}
                </p>
                <input
                  id={singleInputId}
                  name="singleTopupYuan"
                  type="text"
                  inputMode="decimal"
                  value={autoTopupForm.singleTopupYuan}
                  disabled={autoTopupSaving}
                  aria-invalid={autoTopupErrors.singleTopupYuan ? 'true' : undefined}
                  aria-describedby={autoTopupErrors.singleTopupYuan ? `${singleHintId} ${singleErrorId}` : singleHintId}
                  onChange={(e) => updateAutoTopupField('singleTopupYuan', e.target.value)}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink tabular-nums hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger"
                />
                {autoTopupErrors.singleTopupYuan ? (
                  <p id={singleErrorId} data-auto-topup-error="singleTopupYuan" role="alert" className="type-caption text-danger">
                    {copy.autoTopup.errors[autoTopupErrors.singleTopupYuan]}
                  </p>
                ) : null}
              </div>

              <div className="min-w-0 space-y-1.5">
                <label htmlFor={monthlyCapInputId} className="type-body-strong block text-ink">
                  {inCurrency(copy.autoTopup.fields.monthlyCapLabel)}
                </label>
                <p id={monthlyCapHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {copy.autoTopup.fields.monthlyCapHint}
                </p>
                <input
                  id={monthlyCapInputId}
                  name="monthlyCapYuan"
                  type="text"
                  inputMode="decimal"
                  value={autoTopupForm.monthlyCapYuan}
                  disabled={autoTopupSaving}
                  aria-invalid={autoTopupErrors.monthlyCapYuan ? 'true' : undefined}
                  aria-describedby={autoTopupErrors.monthlyCapYuan ? `${monthlyCapHintId} ${monthlyCapErrorId}` : monthlyCapHintId}
                  onChange={(e) => updateAutoTopupField('monthlyCapYuan', e.target.value)}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink tabular-nums hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger"
                />
                {autoTopupErrors.monthlyCapYuan ? (
                  <p id={monthlyCapErrorId} data-auto-topup-error="monthlyCapYuan" role="alert" className="type-caption text-danger">
                    {copy.autoTopup.errors[autoTopupErrors.monthlyCapYuan]}
                  </p>
                ) : null}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3">
              <Button
                type="submit"
                data-action="save-auto-topup"
                disabled={autoTopupSaving}
                aria-busy={autoTopupSaving ? 'true' : undefined}
                className="min-h-11"
              >
                {autoTopupSaving ? copy.autoTopup.savingBtn : copy.autoTopup.saveBtn}
              </Button>
            </div>
          </form>

          {autoTopupSaveStatus === 'saved' ? (
            <div
              data-auto-topup-save-status="saved"
              role="status"
              className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-3 type-caption text-ok [overflow-wrap:anywhere]"
            >
              {copy.autoTopup.savedNotice}
            </div>
          ) : null}

          {autoTopupSaveStatus === 'failed' ? (
            <div
              data-auto-topup-save-status="failed"
              role="alert"
              className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 type-caption text-danger [overflow-wrap:anywhere]"
            >
              {copy.autoTopup.saveFailedNotice}
            </div>
          ) : null}
        </section>
      ) : null}

      <WalletOverrunAuthorizeDialog
        copy={copy}
        targetHold={activeDialogHold}
        submitting={activeDialogHold ? decidingHoldIds.has(activeDialogHold.holdId) : false}
        submitError={holdSubmitError}
        onCancel={() => {
          if (activeDialogHold && decidingHoldIds.has(activeDialogHold.holdId)) return
          setHoldSubmitError(null)
          setDialogHoldId(null)
        }}
        onConfirmApprove={() => {
          if (!activeDialogHold) return
          void executeHoldDecision(activeDialogHold, 'approve')
        }}
      />
    </div>
  )
}
