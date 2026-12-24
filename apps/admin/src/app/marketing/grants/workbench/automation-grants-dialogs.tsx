'use client'

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import {
  AUTOMATION_GRANTS_API_ENDPOINTS,
  defaultChannelsForScope,
  formatUsdAmount,
  GRANT_CHANNEL_KEYS,
  GRANT_SCOPE_KEYS,
  type GrantChannelKey,
  type GrantDraftErrorCode,
  type GrantDraftField,
  type GrantScopeKey,
  type GrantSignOrRenewDraftInput,
  type NormalizedStandingGrant,
  type NormalizedWorkflowApprovalItem,
  type ValidatedGrantSubmission,
  validateApprovalRejectionReason,
  validateGrantSignOrRenewDraft,
  validateSixDigitStepUpCode,
} from './automation-grants-model'
import type zhMessages from './messages.zh-CN.json'

type WorkbenchCopy = typeof zhMessages

function applyTemplate(template: string, vars: Readonly<Record<string, string | number>>): string {
  let result = template
  for (const [k, v] of Object.entries(vars)) {
    result = result.replaceAll(`{${k}}`, String(v))
  }
  return result
}

export interface GrantSignOrRenewDialogProps {
  readonly open: boolean
  readonly intent: 'sign' | 'renew'
  readonly targetGrant: NormalizedStandingGrant | null
  readonly defaultScope?: GrantScopeKey
  readonly copy: WorkbenchCopy
  readonly busy: boolean
  readonly locked: boolean
  readonly serverError: string | null
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly onClose: () => void
  readonly onClearServerError: () => void
  readonly onSubmitValidated: (submission: ValidatedGrantSubmission) => Promise<void>
}

/**
 * 原生 <dialog> 常设授权签署与到期续签模态向导（MWG: dialog, forms, accessible-error-announcement）：
 * - 统一使用 showModal() 打开顶层模态框，仅绑定 aria-labelledby 与 aria-describedby，零冗余模态 ARIA；
 * - 未完成字段校验与 6 位动态码格式校验，或用户取消关闭时，严格 0 次写请求发出；
 * - 服务端 500/501 或动态码校验失败时完整保留用户草稿以便原地修正重试。
 */
export function GrantSignOrRenewDialog({
  open,
  intent,
  targetGrant,
  defaultScope = 'social_publish',
  copy,
  busy,
  locked,
  serverError,
  viewportMode = 'auto',
  onClose,
  onClearServerError,
  onSubmitValidated,
}: GrantSignOrRenewDialogProps) {
  const uid = useId()
  const titleId = `grant-sign-title-${uid}`
  const descId = `grant-sign-desc-${uid}`
  const scopeId = `grant-scope-${uid}`
  const scopeHintId = `grant-scope-hint-${uid}`
  const channelsErrId = `grant-channels-err-${uid}`
  const dailyId = `grant-daily-${uid}`
  const dailyHintId = `grant-daily-hint-${uid}`
  const dailyErrId = `grant-daily-err-${uid}`
  const budgetId = `grant-budget-${uid}`
  const budgetHintId = `grant-budget-hint-${uid}`
  const budgetErrId = `grant-budget-err-${uid}`
  const durationId = `grant-duration-${uid}`
  const termsId = `grant-terms-${uid}`
  const termsErrId = `grant-terms-err-${uid}`
  const codeId = `grant-stepup-${uid}`
  const codeHintId = `grant-stepup-hint-${uid}`
  const codeErrId = `grant-stepup-err-${uid}`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const firstChannelRef = useRef<HTMLInputElement>(null)
  const dailyInputRef = useRef<HTMLInputElement>(null)
  const budgetInputRef = useRef<HTMLInputElement>(null)
  const termsInputRef = useRef<HTMLInputElement>(null)
  const codeInputRef = useRef<HTMLInputElement>(null)
  const pressedOutsideRef = useRef(false)
  const busyRef = useRef(busy)
  const onCloseRef = useRef(onClose)
  const sessionKeyRef = useRef<string | null>(null)

  busyRef.current = busy
  onCloseRef.current = onClose

  const [draft, setDraft] = useState<GrantSignOrRenewDraftInput>({
    intent: 'sign',
    renewFromId: null,
    scope: defaultScope,
    channels: defaultChannelsForScope(defaultScope),
    dailyLimit: '10',
    monthlyBudgetUsd: '300',
    durationDays: 60,
    acknowledgedTerms: false,
    stepUpCode: '',
  })
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<GrantDraftField, GrantDraftErrorCode>>>({})

  useEffect(() => {
    if (open) {
      const nextSessionKey = `${intent}:${targetGrant?.shortRef ?? 'new'}:${defaultScope}`
      if (sessionKeyRef.current !== nextSessionKey) {
        sessionKeyRef.current = nextSessionKey
        if (intent === 'renew' && targetGrant) {
          setDraft({
            intent: 'renew',
            renewFromId: targetGrant.id,
            scope: targetGrant.scope,
            channels: targetGrant.channels,
            dailyLimit: String(targetGrant.dailyLimit),
            monthlyBudgetUsd: String(targetGrant.monthlyBudgetUsd),
            durationDays: 90,
            acknowledgedTerms: false,
            stepUpCode: '',
          })
        } else {
          setDraft({
            intent: 'sign',
            renewFromId: null,
            scope: defaultScope,
            channels: defaultChannelsForScope(defaultScope),
            dailyLimit: '10',
            monthlyBudgetUsd: '300',
            durationDays: 60,
            acknowledgedTerms: false,
            stepUpCode: '',
          })
        }
        setFieldErrors({})
      }
    } else {
      sessionKeyRef.current = null
    }
  }, [open, intent, targetGrant, defaultScope])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.setAttribute('closedby', busy ? 'none' : 'any')
  }, [busy])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
      codeInputRef.current?.focus()
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const handleCancel = (event: Event) => {
      if (busyRef.current) {
        event.preventDefault()
      }
    }

    const handleClose = () => {
      dialog.returnValue = ''
      onCloseRef.current()
    }

    const isOutsidePanel = (event: PointerEvent) => {
      const panel = panelRef.current
      if (!panel) return false
      const rect = panel.getBoundingClientRect()
      return rect.width > 0 && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)
    }

    const handlePointerDown = (event: PointerEvent) => {
      pressedOutsideRef.current = !busyRef.current && isOutsidePanel(event)
    }

    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && !busyRef.current && isOutsidePanel(event)) {
        dialog.close()
      }
      pressedOutsideRef.current = false
    }

    dialog.addEventListener('cancel', handleCancel)
    dialog.addEventListener('close', handleClose)
    dialog.addEventListener('pointerdown', handlePointerDown)
    dialog.addEventListener('pointerup', handlePointerUp)
    return () => {
      dialog.removeEventListener('cancel', handleCancel)
      dialog.removeEventListener('close', handleClose)
      dialog.removeEventListener('pointerdown', handlePointerDown)
      dialog.removeEventListener('pointerup', handlePointerUp)
    }
  }, [])

  const dialogCopy = copy.dialogs.signRenew
  const isForcedMobile = viewportMode === 'mobile'
  const isForcedDesktop = viewportMode === 'desktop'

  const clearFieldError = (field: GrantDraftField) => {
    if (fieldErrors[field]) {
      setFieldErrors((prev) => {
        const next = { ...prev }
        delete next[field]
        return next
      })
    }
    if (serverError) {
      onClearServerError()
    }
  }

  const focusField = (field: GrantDraftField) => {
    switch (field) {
      case 'channels':
        firstChannelRef.current?.focus()
        break
      case 'dailyLimit':
        dailyInputRef.current?.focus()
        break
      case 'monthlyBudgetUsd':
        budgetInputRef.current?.focus()
        break
      case 'acknowledgedTerms':
        termsInputRef.current?.focus()
        break
      case 'stepUpCode':
        codeInputRef.current?.focus()
        break
    }
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy || locked) return

    const validation = validateGrantSignOrRenewDraft(draft)
    if (!validation.ok) {
      setFieldErrors(validation.fieldErrors)
      focusField(validation.firstInvalidField)
      return
    }

    setFieldErrors({})
    await onSubmitValidated(validation.cleaned)
  }

  const toggleChannel = (channel: GrantChannelKey, checked: boolean) => {
    setDraft((prev) => {
      const nextChannels = checked ? Array.from(new Set([...prev.channels, channel])) : prev.channels.filter((item) => item !== channel)
      return { ...prev, channels: nextChannels }
    })
    clearFieldError('channels')
  }

  const hasChannelsErr = Boolean(fieldErrors.channels)
  const hasDailyErr = Boolean(fieldErrors.dailyLimit)
  const hasBudgetErr = Boolean(fieldErrors.monthlyBudgetUsd)
  const hasTermsErr = Boolean(fieldErrors.acknowledgedTerms)
  const hasCodeErr = Boolean(fieldErrors.stepUpCode)

  return (
    <dialog
      ref={dialogRef}
      data-dialog-kind="grant-sign-renew"
      data-grant-intent={intent}
      aria-labelledby={titleId}
      aria-describedby={descId}
      className={cn(
        'max-w-none border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] overscroll-contain backdrop:overflow-hidden backdrop:bg-scrim backdrop:overscroll-contain open:flex open:flex-col motion-reduce:animate-none motion-reduce:transition-none',
        isForcedMobile
          ? 'fixed inset-x-0 bottom-0 top-auto m-0 mx-auto w-full rounded-t-[var(--radius-card)] rounded-b-none border-b-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]'
          : isForcedDesktop
            ? 'm-auto w-[min(36rem,calc(100%-1.5rem))] rounded-[var(--radius-card)]'
            : 'm-auto w-[min(36rem,calc(100%-1.5rem))] rounded-[var(--radius-card)] max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:m-0 max-sm:w-full max-sm:rounded-b-none max-sm:border-b-0 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]',
      )}
    >
      <div ref={panelRef} className="flex max-h-[88dvh] min-w-0 flex-col">
        <div
          aria-hidden="true"
          className={cn('mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-line-strong', isForcedMobile ? 'block' : isForcedDesktop ? 'hidden' : 'sm:hidden')}
        />

        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 space-y-1">
            <h2 id={titleId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {intent === 'renew' ? dialogCopy.renewTitle : dialogCopy.signTitle}
            </h2>
            <p id={descId} className="type-body text-ink-muted [overflow-wrap:anywhere]">
              {intent === 'renew' ? dialogCopy.renewDescription : dialogCopy.signDescription}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label={copy.dialogs.closeAriaLabel}
            onClick={() => {
              if (!busy) dialogRef.current?.close()
            }}
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-45"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <form
          method="POST"
          action={AUTOMATION_GRANTS_API_ENDPOINTS.grants}
          noValidate
          aria-labelledby={titleId}
          onSubmit={handleSubmit}
          className="flex min-w-0 flex-1 flex-col overflow-hidden"
        >
          <div className="min-w-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {intent === 'renew' && targetGrant ? (
              <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-2.5">
                <p className="type-caption text-ink-muted">
                  {dialogCopy.targetRefLabel}: <span className="font-mono font-semibold text-ink">{targetGrant.shortRef}</span>
                </p>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <label htmlFor={scopeId} className="block type-body-strong text-ink">
                {dialogCopy.scopeLabel}
              </label>
              <p id={scopeHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                {dialogCopy.scopeHint}
              </p>
              <select
                id={scopeId}
                name="grantScope"
                disabled={busy || locked || intent === 'renew'}
                value={draft.scope}
                aria-describedby={scopeHintId}
                onChange={(e) => {
                  const nextScope = e.target.value as GrantScopeKey
                  setDraft((prev) => ({
                    ...prev,
                    scope: nextScope,
                    channels: defaultChannelsForScope(nextScope),
                  }))
                  clearFieldError('channels')
                }}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink disabled:cursor-not-allowed disabled:bg-surface-muted disabled:opacity-70"
              >
                {GRANT_SCOPE_KEYS.map((scopeKey) => (
                  <option key={scopeKey} value={scopeKey}>
                    {copy.grantsSection.scopes[scopeKey]}
                  </option>
                ))}
              </select>
            </div>

            <fieldset className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line p-3">
              <legend className="px-1 type-body-strong text-ink">{dialogCopy.channelsLegend}</legend>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {GRANT_CHANNEL_KEYS.map((channelKey, idx) => {
                  const checkboxId = `${uid}-channel-${channelKey}`
                  const isChecked = draft.channels.includes(channelKey)
                  return (
                    <div key={channelKey} className="flex min-h-11 min-w-0 items-center gap-2.5 rounded-[var(--radius-control)] px-2 hover:bg-surface-hover">
                      <input
                        ref={idx === 0 ? firstChannelRef : undefined}
                        id={checkboxId}
                        name={`channel_${channelKey}`}
                        type="checkbox"
                        checked={isChecked}
                        disabled={busy || locked}
                        aria-invalid={hasChannelsErr ? 'true' : 'false'}
                        aria-describedby={hasChannelsErr ? channelsErrId : undefined}
                        onChange={(e) => toggleChannel(channelKey, e.target.checked)}
                        className="size-5 shrink-0 cursor-pointer rounded border-line-strong"
                      />
                      <label htmlFor={checkboxId} className="cursor-pointer select-none type-body text-ink [overflow-wrap:anywhere]">
                        {copy.grantsSection.channels[channelKey]}
                      </label>
                    </div>
                  )
                })}
              </div>
              {fieldErrors.channels ? (
                <p id={channelsErrId} role="alert" className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                  {dialogCopy.errors[fieldErrors.channels]}
                </p>
              ) : null}
            </fieldset>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="min-w-0 space-y-1.5">
                <label htmlFor={dailyId} className="block type-body-strong text-ink">
                  {dialogCopy.dailyLimitLabel}
                </label>
                <p id={dailyHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {dialogCopy.dailyLimitHint}
                </p>
                <input
                  ref={dailyInputRef}
                  id={dailyId}
                  name="dailyLimit"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={500}
                  required
                  disabled={busy || locked}
                  value={draft.dailyLimit}
                  aria-invalid={hasDailyErr ? 'true' : 'false'}
                  aria-describedby={hasDailyErr ? `${dailyHintId} ${dailyErrId}` : dailyHintId}
                  onChange={(e) => {
                    setDraft((prev) => ({ ...prev, dailyLimit: e.target.value }))
                    clearFieldError('dailyLimit')
                  }}
                  className={cn(
                    'min-h-11 w-full rounded-[var(--radius-control)] border bg-surface px-3 py-2 text-sm text-ink disabled:cursor-not-allowed disabled:bg-surface-muted',
                    hasDailyErr ? 'border-danger' : 'border-line-strong',
                  )}
                />
                {fieldErrors.dailyLimit ? (
                  <p id={dailyErrId} role="alert" className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                    {dialogCopy.errors[fieldErrors.dailyLimit]}
                  </p>
                ) : null}
              </div>

              <div className="min-w-0 space-y-1.5">
                <label htmlFor={budgetId} className="block type-body-strong text-ink">
                  {dialogCopy.monthlyBudgetLabel}
                </label>
                <p id={budgetHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {dialogCopy.monthlyBudgetHint}
                </p>
                <input
                  ref={budgetInputRef}
                  id={budgetId}
                  name="monthlyBudgetUsd"
                  type="number"
                  inputMode="decimal"
                  min={1}
                  max={100000}
                  step="1"
                  required
                  disabled={busy || locked}
                  value={draft.monthlyBudgetUsd}
                  aria-invalid={hasBudgetErr ? 'true' : 'false'}
                  aria-describedby={hasBudgetErr ? `${budgetHintId} ${budgetErrId}` : budgetHintId}
                  onChange={(e) => {
                    setDraft((prev) => ({ ...prev, monthlyBudgetUsd: e.target.value }))
                    clearFieldError('monthlyBudgetUsd')
                  }}
                  className={cn(
                    'min-h-11 w-full rounded-[var(--radius-control)] border bg-surface px-3 py-2 text-sm text-ink disabled:cursor-not-allowed disabled:bg-surface-muted',
                    hasBudgetErr ? 'border-danger' : 'border-line-strong',
                  )}
                />
                {fieldErrors.monthlyBudgetUsd ? (
                  <p id={budgetErrId} role="alert" className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                    {dialogCopy.errors[fieldErrors.monthlyBudgetUsd]}
                  </p>
                ) : null}
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor={durationId} className="block type-body-strong text-ink">
                {dialogCopy.durationLabel}
              </label>
              <select
                id={durationId}
                name="durationDays"
                disabled={busy || locked}
                value={String(draft.durationDays)}
                onChange={(e) => {
                  const val = Number(e.target.value)
                  const durationDays: 30 | 60 | 90 = val === 30 || val === 90 ? val : 60
                  setDraft((prev) => ({ ...prev, durationDays }))
                }}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink disabled:cursor-not-allowed disabled:bg-surface-muted"
              >
                <option value="30">{dialogCopy.durationOptions.days30}</option>
                <option value="60">{dialogCopy.durationOptions.days60}</option>
                <option value="90">{dialogCopy.durationOptions.days90}</option>
              </select>
            </div>

            <div className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5">
              <div className="flex min-h-11 items-center gap-3">
                <input
                  ref={termsInputRef}
                  id={termsId}
                  name="acknowledgedTerms"
                  type="checkbox"
                  checked={draft.acknowledgedTerms}
                  disabled={busy || locked}
                  aria-invalid={hasTermsErr ? 'true' : 'false'}
                  aria-describedby={hasTermsErr ? termsErrId : undefined}
                  onChange={(e) => {
                    setDraft((prev) => ({ ...prev, acknowledgedTerms: e.target.checked }))
                    clearFieldError('acknowledgedTerms')
                  }}
                  className="size-5 shrink-0 cursor-pointer rounded border-line-strong"
                />
                <label htmlFor={termsId} className="cursor-pointer select-none type-body text-ink [overflow-wrap:anywhere]">
                  {dialogCopy.termsLabel}
                </label>
              </div>
              {fieldErrors.acknowledgedTerms ? (
                <p id={termsErrId} role="alert" className="mt-1.5 type-caption font-medium text-danger [overflow-wrap:anywhere]">
                  {dialogCopy.errors[fieldErrors.acknowledgedTerms]}
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <label htmlFor={codeId} className="block type-body-strong text-ink">
                {dialogCopy.stepUpLabel}
              </label>
              <p id={codeHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                {dialogCopy.stepUpHint}
              </p>
              <input
                ref={codeInputRef}
                id={codeId}
                name="stepUpCode"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                pattern="\d{6}"
                maxLength={6}
                required
                disabled={busy || locked}
                placeholder={dialogCopy.stepUpPlaceholder}
                value={draft.stepUpCode}
                aria-invalid={hasCodeErr ? 'true' : 'false'}
                aria-describedby={hasCodeErr ? `${codeHintId} ${codeErrId}` : codeHintId}
                onChange={(e) => {
                  setDraft((prev) => ({ ...prev, stepUpCode: e.target.value }))
                  clearFieldError('stepUpCode')
                }}
                className={cn(
                  'min-h-11 w-full rounded-[var(--radius-control)] border bg-surface px-3.5 py-2 font-mono text-base tracking-[0.28em] text-ink placeholder:text-ink-subtle disabled:cursor-not-allowed disabled:bg-surface-muted disabled:opacity-60',
                  hasCodeErr ? 'border-danger' : 'border-line-strong',
                )}
              />
              {fieldErrors.stepUpCode ? (
                <p id={codeErrId} role="alert" className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                  {dialogCopy.errors[fieldErrors.stepUpCode]}
                </p>
              ) : null}
            </div>

            {serverError ? (
              <p
                role="alert"
                className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 type-caption font-medium text-danger [overflow-wrap:anywhere]"
              >
                {serverError}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-end">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              data-dialog-cancel="true"
              onClick={() => {
                if (!busy) dialogRef.current?.close()
              }}
              className="ui-press-outline min-h-11"
            >
              {dialogCopy.cancelCta}
            </Button>
            <Button
              type="submit"
              variant="default"
              disabled={busy || locked}
              aria-busy={busy ? 'true' : undefined}
              data-dialog-confirm="true"
              className="ui-press-primary min-h-11"
            >
              {busy ? dialogCopy.processingCta : intent === 'renew' ? dialogCopy.confirmRenewCta : dialogCopy.confirmSignCta}
            </Button>
          </div>
        </form>
      </div>
    </dialog>
  )
}

export interface GrantRevokeStepUpDialogProps {
  readonly open: boolean
  readonly grant: NormalizedStandingGrant | null
  readonly locale: 'zh-CN' | 'en'
  readonly copy: WorkbenchCopy
  readonly busy: boolean
  readonly locked: boolean
  readonly serverError: string | null
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly onClose: () => void
  readonly onClearServerError: () => void
  readonly onConfirmRevoke: (grantId: string, stepUpCode: string) => Promise<void>
  /** false for an account without two-factor: there is no code to ask for */
  readonly codeRequired?: boolean
}

export function GrantRevokeStepUpDialog({
  open,
  grant,
  locale,
  copy,
  busy,
  locked,
  serverError,
  viewportMode = 'auto',
  onClose,
  onClearServerError,
  onConfirmRevoke,
  codeRequired = true,
}: GrantRevokeStepUpDialogProps) {
  const uid = useId()
  const titleId = `grant-revoke-title-${uid}`
  const descId = `grant-revoke-desc-${uid}`
  const inputId = `grant-revoke-code-${uid}`
  const hintId = `grant-revoke-hint-${uid}`
  const errId = `grant-revoke-err-${uid}`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const pressedOutsideRef = useRef(false)
  const busyRef = useRef(busy)
  const onCloseRef = useRef(onClose)

  busyRef.current = busy
  onCloseRef.current = onClose

  const [codeValue, setCodeValue] = useState('')
  const [localErrorKey, setLocalErrorKey] = useState<'STEP_UP_REQUIRED' | 'STEP_UP_INVALID_SIX_DIGITS' | null>(null)

  useEffect(() => {
    if (open && grant) {
      setCodeValue('')
      setLocalErrorKey(null)
    }
  }, [open, grant])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.setAttribute('closedby', busy ? 'none' : 'any')
  }, [busy])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && grant) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
      inputRef.current?.focus()
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open, grant])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const handleCancel = (event: Event) => {
      if (busyRef.current) event.preventDefault()
    }
    const handleClose = () => {
      dialog.returnValue = ''
      onCloseRef.current()
    }
    const isOutsidePanel = (event: PointerEvent) => {
      const panel = panelRef.current
      if (!panel) return false
      const rect = panel.getBoundingClientRect()
      return rect.width > 0 && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)
    }
    const handlePointerDown = (event: PointerEvent) => {
      pressedOutsideRef.current = !busyRef.current && isOutsidePanel(event)
    }
    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && !busyRef.current && isOutsidePanel(event)) {
        dialog.close()
      }
      pressedOutsideRef.current = false
    }

    dialog.addEventListener('cancel', handleCancel)
    dialog.addEventListener('close', handleClose)
    dialog.addEventListener('pointerdown', handlePointerDown)
    dialog.addEventListener('pointerup', handlePointerUp)
    return () => {
      dialog.removeEventListener('cancel', handleCancel)
      dialog.removeEventListener('close', handleClose)
      dialog.removeEventListener('pointerdown', handlePointerDown)
      dialog.removeEventListener('pointerup', handlePointerUp)
    }
  }, [])

  const revokeCopy = copy.dialogs.revoke
  const hasCodeError = Boolean(localErrorKey || serverError)
  const isForcedMobile = viewportMode === 'mobile'
  const isForcedDesktop = viewportMode === 'desktop'

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!grant || busy || locked) return

    const validation = codeRequired ? validateSixDigitStepUpCode(codeValue) : ({ ok: true, code: '' } as const)
    if (!validation.ok) {
      setLocalErrorKey(validation.code)
      inputRef.current?.focus()
      return
    }

    setLocalErrorKey(null)
    await onConfirmRevoke(grant.id, validation.code)
  }

  return (
    <dialog
      ref={dialogRef}
      data-dialog-kind="grant-revoke-stepup"
      aria-labelledby={titleId}
      aria-describedby={descId}
      className={cn(
        'max-w-none border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] overscroll-contain backdrop:overflow-hidden backdrop:bg-scrim backdrop:overscroll-contain open:flex open:flex-col motion-reduce:animate-none motion-reduce:transition-none',
        isForcedMobile
          ? 'fixed inset-x-0 bottom-0 top-auto m-0 mx-auto w-full rounded-t-[var(--radius-card)] rounded-b-none border-b-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]'
          : isForcedDesktop
            ? 'm-auto w-[min(32rem,calc(100%-1.5rem))] rounded-[var(--radius-card)]'
            : 'm-auto w-[min(32rem,calc(100%-1.5rem))] rounded-[var(--radius-card)] max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:m-0 max-sm:w-full max-sm:rounded-b-none max-sm:border-b-0 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]',
      )}
    >
      <div ref={panelRef} className="flex max-h-[85dvh] min-w-0 flex-col">
        <div
          aria-hidden="true"
          className={cn('mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-line-strong', isForcedMobile ? 'block' : isForcedDesktop ? 'hidden' : 'sm:hidden')}
        />

        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 space-y-1">
            <h2 id={titleId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {revokeCopy.title}
            </h2>
            <p id={descId} className="type-body text-ink-muted [overflow-wrap:anywhere]">
              {revokeCopy.description}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label={copy.dialogs.closeAriaLabel}
            onClick={() => {
              if (!busy) dialogRef.current?.close()
            }}
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-45"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <form
          method="POST"
          action={grant ? AUTOMATION_GRANTS_API_ENDPOINTS.revokeGrant(grant.shortRef) : AUTOMATION_GRANTS_API_ENDPOINTS.grants}
          noValidate
          aria-labelledby={titleId}
          onSubmit={handleSubmit}
          className="min-w-0"
        >
          <div className="space-y-4 px-5 py-4">
            {grant ? (
              <dl className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <dt className="text-ink-muted">{revokeCopy.summaryRefLabel}</dt>
                  <dd className="font-mono font-semibold text-ink">{grant.shortRef}</dd>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <dt className="text-ink-muted">{revokeCopy.summaryScopeLabel}</dt>
                  <dd className="font-medium text-ink">{copy.grantsSection.scopes[grant.scope]}</dd>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <dt className="text-ink-muted">{revokeCopy.summaryLimitsLabel}</dt>
                  <dd className="text-ink">
                    {grant.capsNote ??
                      `${applyTemplate(copy.grantsSection.limitsFormat.dailyCap, { count: grant.dailyLimit })} · ${formatUsdAmount(grant.monthlyBudgetUsd, locale)}`}
                  </dd>
                </div>
              </dl>
            ) : null}

            {codeRequired ? (
              <div className="space-y-1.5">
                <label htmlFor={inputId} className="block type-body-strong text-ink">
                  {revokeCopy.stepUpLabel}
                </label>
                <p id={hintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {revokeCopy.stepUpHint}
                </p>
                <input
                  ref={inputRef}
                  id={inputId}
                  name="revokeStepUpCode"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  pattern="\d{6}"
                  maxLength={6}
                  required
                  disabled={busy || locked}
                  placeholder={revokeCopy.stepUpPlaceholder}
                  value={codeValue}
                  aria-invalid={hasCodeError ? 'true' : 'false'}
                  aria-describedby={hasCodeError ? `${hintId} ${errId}` : hintId}
                  onChange={(e) => {
                    setCodeValue(e.target.value)
                    if (localErrorKey) setLocalErrorKey(null)
                    if (serverError) onClearServerError()
                  }}
                  className={cn(
                    'min-h-11 w-full rounded-[var(--radius-control)] border bg-surface px-3.5 py-2 font-mono text-base tracking-[0.28em] text-ink placeholder:text-ink-subtle disabled:cursor-not-allowed disabled:bg-surface-muted disabled:opacity-60',
                    hasCodeError ? 'border-danger' : 'border-line-strong',
                  )}
                />
              </div>
            ) : null}

            {localErrorKey ? (
              <p id={errId} role="alert" className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                {revokeCopy.errors[localErrorKey]}
              </p>
            ) : serverError ? (
              <p id={errId} role="alert" className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                {serverError}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-end">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              data-dialog-cancel="true"
              onClick={() => {
                if (!busy) dialogRef.current?.close()
              }}
              className="ui-press-outline min-h-11"
            >
              {revokeCopy.cancelCta}
            </Button>
            <Button
              type="submit"
              variant="danger"
              disabled={busy || locked}
              aria-busy={busy ? 'true' : undefined}
              data-dialog-confirm="true"
              className="min-h-11"
            >
              {busy ? revokeCopy.processingCta : revokeCopy.confirmCta}
            </Button>
          </div>
        </form>
      </div>
    </dialog>
  )
}

export interface WorkflowRejectDialogProps {
  readonly open: boolean
  readonly approval: NormalizedWorkflowApprovalItem | null
  readonly copy: WorkbenchCopy
  readonly busy: boolean
  readonly serverError: string | null
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly onClose: () => void
  readonly onClearServerError: () => void
  readonly onConfirmReject: (approvalId: string, cleanedReason: string) => Promise<void>
}

export function WorkflowRejectDialog({
  open,
  approval,
  copy,
  busy,
  serverError,
  viewportMode = 'auto',
  onClose,
  onClearServerError,
  onConfirmReject,
}: WorkflowRejectDialogProps) {
  const uid = useId()
  const titleId = `wf-reject-title-${uid}`
  const descId = `wf-reject-desc-${uid}`
  const textareaId = `wf-reject-reason-${uid}`
  const hintId = `wf-reject-hint-${uid}`
  const errId = `wf-reject-err-${uid}`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const pressedOutsideRef = useRef(false)
  const busyRef = useRef(busy)
  const onCloseRef = useRef(onClose)
  const activeApprovalRef = useRef<string | null>(null)

  busyRef.current = busy
  onCloseRef.current = onClose

  const [reasonText, setReasonText] = useState('')
  const [localErrorCode, setLocalErrorCode] = useState<'REASON_REQUIRED' | 'REASON_TOO_SHORT' | 'REASON_TOO_LONG' | null>(null)

  useEffect(() => {
    if (open && approval) {
      if (activeApprovalRef.current !== approval.shortRef) {
        activeApprovalRef.current = approval.shortRef
        setReasonText('')
        setLocalErrorCode(null)
      }
    } else if (!open) {
      activeApprovalRef.current = null
    }
  }, [open, approval])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.setAttribute('closedby', busy ? 'none' : 'any')
  }, [busy])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && approval) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
      textareaRef.current?.focus()
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open, approval])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const handleCancel = (event: Event) => {
      if (busyRef.current) event.preventDefault()
    }
    const handleClose = () => {
      dialog.returnValue = ''
      onCloseRef.current()
    }
    const isOutsidePanel = (event: PointerEvent) => {
      const panel = panelRef.current
      if (!panel) return false
      const rect = panel.getBoundingClientRect()
      return rect.width > 0 && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)
    }
    const handlePointerDown = (event: PointerEvent) => {
      pressedOutsideRef.current = !busyRef.current && isOutsidePanel(event)
    }
    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && !busyRef.current && isOutsidePanel(event)) {
        dialog.close()
      }
      pressedOutsideRef.current = false
    }

    dialog.addEventListener('cancel', handleCancel)
    dialog.addEventListener('close', handleClose)
    dialog.addEventListener('pointerdown', handlePointerDown)
    dialog.addEventListener('pointerup', handlePointerUp)
    return () => {
      dialog.removeEventListener('cancel', handleCancel)
      dialog.removeEventListener('close', handleClose)
      dialog.removeEventListener('pointerdown', handlePointerDown)
      dialog.removeEventListener('pointerup', handlePointerUp)
    }
  }, [])

  const rejectCopy = copy.dialogs.rejectWorkflow
  const hasError = Boolean(localErrorCode || serverError)
  const isForcedMobile = viewportMode === 'mobile'
  const isForcedDesktop = viewportMode === 'desktop'

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!approval || busy) return

    const validation = validateApprovalRejectionReason(reasonText)
    if (!validation.ok) {
      setLocalErrorCode(validation.code)
      textareaRef.current?.focus()
      return
    }

    setLocalErrorCode(null)
    await onConfirmReject(approval.id, validation.cleanedReason)
  }

  return (
    <dialog
      ref={dialogRef}
      data-dialog-kind="workflow-approval-reject"
      aria-labelledby={titleId}
      aria-describedby={descId}
      className={cn(
        'max-w-none border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] overscroll-contain backdrop:overflow-hidden backdrop:bg-scrim backdrop:overscroll-contain open:flex open:flex-col motion-reduce:animate-none motion-reduce:transition-none',
        isForcedMobile
          ? 'fixed inset-x-0 bottom-0 top-auto m-0 mx-auto w-full rounded-t-[var(--radius-card)] rounded-b-none border-b-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]'
          : isForcedDesktop
            ? 'm-auto w-[min(34rem,calc(100%-1.5rem))] rounded-[var(--radius-card)]'
            : 'm-auto w-[min(34rem,calc(100%-1.5rem))] rounded-[var(--radius-card)] max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:m-0 max-sm:w-full max-sm:rounded-b-none max-sm:border-b-0 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]',
      )}
    >
      <div ref={panelRef} className="flex max-h-[85dvh] min-w-0 flex-col">
        <div
          aria-hidden="true"
          className={cn('mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-line-strong', isForcedMobile ? 'block' : isForcedDesktop ? 'hidden' : 'sm:hidden')}
        />

        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 space-y-1">
            <h2 id={titleId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {rejectCopy.title}
            </h2>
            <p id={descId} className="type-body text-ink-muted [overflow-wrap:anywhere]">
              {rejectCopy.description}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label={copy.dialogs.closeAriaLabel}
            onClick={() => {
              if (!busy) dialogRef.current?.close()
            }}
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-45"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <form
          method="POST"
          action={approval ? AUTOMATION_GRANTS_API_ENDPOINTS.workflowApproval(approval.shortRef) : AUTOMATION_GRANTS_API_ENDPOINTS.workflowRuns}
          noValidate
          aria-labelledby={titleId}
          onSubmit={handleSubmit}
          className="min-w-0"
        >
          <div className="space-y-4 px-5 py-4">
            {approval ? (
              <div className="space-y-1 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5">
                <p className="type-caption text-ink-muted">
                  {rejectCopy.approvalRefLabel}: <span className="font-mono font-semibold text-ink">{approval.shortRef}</span>
                </p>
                <p className="type-body-strong text-ink [overflow-wrap:anywhere]">
                  {rejectCopy.actionTitleLabel}: {approval.actionTitle}
                </p>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <label htmlFor={textareaId} className="block type-body-strong text-ink">
                {rejectCopy.reasonLabel}
              </label>
              <p id={hintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                {rejectCopy.reasonHint}
              </p>
              <textarea
                ref={textareaRef}
                id={textareaId}
                name="rejectionReason"
                rows={4}
                maxLength={500}
                required
                disabled={busy}
                placeholder={rejectCopy.reasonPlaceholder}
                value={reasonText}
                aria-invalid={hasError ? 'true' : 'false'}
                aria-describedby={hasError ? `${hintId} ${errId}` : hintId}
                onChange={(e) => {
                  setReasonText(e.target.value)
                  if (localErrorCode) setLocalErrorCode(null)
                  if (serverError) onClearServerError()
                }}
                className={cn(
                  'min-h-11 w-full rounded-[var(--radius-control)] border bg-surface px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-subtle disabled:cursor-not-allowed disabled:bg-surface-muted',
                  hasError ? 'border-danger' : 'border-line-strong',
                )}
              />
            </div>

            {localErrorCode ? (
              <p id={errId} role="alert" className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                {rejectCopy.errors[localErrorCode]}
              </p>
            ) : serverError ? (
              <p id={errId} role="alert" className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                {serverError}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-end">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              data-dialog-cancel="true"
              onClick={() => {
                if (!busy) dialogRef.current?.close()
              }}
              className="ui-press-outline min-h-11"
            >
              {rejectCopy.cancelCta}
            </Button>
            <Button type="submit" variant="danger" disabled={busy} aria-busy={busy ? 'true' : undefined} data-dialog-confirm="true" className="min-h-11">
              {busy ? rejectCopy.processingCta : rejectCopy.confirmCta}
            </Button>
          </div>
        </form>
      </div>
    </dialog>
  )
}

/** The one authorization with a service behind it, showing only what that service enforces. */
export function FaqGrantSignDialog({
  copy,
  codeRequired,
  onClose,
  onSigned,
}: {
  readonly copy: typeof import('./messages.en.json')['faqSign']
  readonly codeRequired: boolean
  readonly onClose: () => void
  readonly onSigned: () => void
}) {
  const titleId = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [accepted, setAccepted] = useState(false)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog && !dialog.open) dialog.showModal?.()
  }, [])

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    if (!accepted) return setError(copy.termsRequired)
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/merchant/automation/grants', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scope: 'comment_faq', acknowledgedTerms: true, stepUpCode: code.trim() }),
      })
      if (res.ok) return onSigned()
      setError(res.status === 401 ? copy.wrongCode : res.status === 429 ? copy.locked : copy.failed)
    } catch {
      setError(copy.failed)
    }
    setBusy(false)
  }

  return (
    <dialog
      ref={dialogRef}
      data-dialog-kind="faq-grant-sign"
      aria-labelledby={titleId}
      onClose={onClose}
      className="m-auto w-[min(32rem,calc(100%-1.5rem))] rounded-[var(--radius-card)] border border-line bg-surface p-5 text-ink backdrop:bg-scrim"
    >
      <form noValidate onSubmit={(event) => void submit(event)} className="space-y-4">
        <h2 id={titleId} className="type-h2 text-ink">
          {copy.title}
        </h2>
        <ul className="list-disc space-y-1 pl-5 type-body text-ink-muted">
          {copy.rules.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ul>
        <label className="flex min-h-11 items-center gap-2 type-body text-ink">
          <input type="checkbox" checked={accepted} onChange={(event) => setAccepted(event.target.checked)} className="size-5 shrink-0" />
          {copy.terms}
        </label>
        {codeRequired ? (
          <label className="block space-y-1 type-body-strong text-ink">
            {copy.codeLabel}
            <input
              name="faqStepUpCode"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(event) => setCode(event.target.value)}
              className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 font-mono"
            />
          </label>
        ) : null}
        {error ? (
          <p role="alert" className="type-caption font-medium text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" className="min-h-11" onClick={() => dialogRef.current?.close()}>
            {copy.cancel}
          </Button>
          <Button type="submit" className="min-h-11" disabled={busy}>
            {copy.confirm}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
