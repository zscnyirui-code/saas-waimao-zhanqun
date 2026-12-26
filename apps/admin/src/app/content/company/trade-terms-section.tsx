'use client'

import Link from 'next/link'
import { type FormEvent, type KeyboardEvent, useId } from 'react'
import { Button } from '@/components/ui/button'
import {
  type CompanyHttpErrorKind,
  INCOTERM_2020_CODES,
  type Incoterm2020Code,
  MOQ_UNIT_OPTIONS,
  type MoqUnitOption,
  PRESET_PAYMENT_METHODS,
  type StoredTradeTermsSnapshot,
  type TradeTermsFieldErrorCode,
  type TradeTermsFieldKey,
} from './company-story-tradeterms-model'
import type { CompanyMessages } from './story-baseline-section'

export type TradeTermsLoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly snapshot: StoredTradeTermsSnapshot }
  | { readonly status: 'degraded'; readonly errorKind: CompanyHttpErrorKind }

export type TradeTermsSaveFeedbackState =
  | { readonly status: 'idle' }
  | { readonly status: 'saving' }
  | {
      readonly status: 'saved'
      readonly incotermsSynced: boolean
      readonly draftFacts: 'none' | 'recorded' | 'failed'
      readonly keptTerms: readonly ('moq' | 'leadTimeDays')[]
    }
  | { readonly status: 'conflict' }
  | { readonly status: 'failed'; readonly errorKind: CompanyHttpErrorKind }

export type CustomPaymentErrorCode = 'empty' | 'invalid' | 'duplicate' | 'limit_reached'

export interface TradeTermsSectionProps {
  readonly copy: CompanyMessages
  readonly loadState: TradeTermsLoadState
  readonly saveState: TradeTermsSaveFeedbackState
  readonly selectedIncoterms: readonly Incoterm2020Code[]
  readonly moqText: string
  readonly moqUnit: MoqUnitOption
  readonly leadTimeDaysText: string
  readonly paymentMethods: readonly string[]
  readonly customPaymentInput: string
  readonly fieldErrors: Partial<Record<TradeTermsFieldKey, TradeTermsFieldErrorCode>>
  readonly customPaymentError: CustomPaymentErrorCode | null
  readonly onToggleIncoterm: (code: Incoterm2020Code) => void
  readonly onChangeMoqText: (val: string) => void
  readonly onChangeMoqUnit: (unit: MoqUnitOption) => void
  readonly onChangeLeadTimeDays: (val: string) => void
  readonly onTogglePresetPaymentMethod: (method: string) => void
  readonly onChangeCustomPaymentInput: (val: string) => void
  readonly onAddCustomPaymentMethod: () => void
  readonly onRemovePaymentMethod: (method: string) => void
  readonly onSubmitTradeTerms: () => void
  readonly onReloadAfterConflict: () => void
  readonly onRetryLoad: () => void
}

const PRESET_SET = new Set<string>(PRESET_PAYMENT_METHODS)

export function TradeTermsSection({
  copy,
  loadState,
  saveState,
  selectedIncoterms,
  moqText,
  moqUnit,
  leadTimeDaysText,
  paymentMethods,
  customPaymentInput,
  fieldErrors,
  customPaymentError,
  onToggleIncoterm,
  onChangeMoqText,
  onChangeMoqUnit,
  onChangeLeadTimeDays,
  onTogglePresetPaymentMethod,
  onChangeCustomPaymentInput,
  onAddCustomPaymentMethod,
  onRemovePaymentMethod,
  onSubmitTradeTerms,
  onReloadAfterConflict,
  onRetryLoad,
}: TradeTermsSectionProps) {
  const baseId = useId()
  const headingId = `${baseId}-trade-heading`
  const moqId = `${baseId}-moq`
  const moqHintId = `${baseId}-moq-hint`
  const moqErrorId = `${baseId}-moq-error`
  const moqUnitId = `${baseId}-moq-unit`
  const leadId = `${baseId}-lead-days`
  const leadHintId = `${baseId}-lead-hint`
  const leadErrorId = `${baseId}-lead-error`
  const customPmId = `${baseId}-custom-pm`
  const customPmErrorId = `${baseId}-custom-pm-error`

  const isSaving = saveState.status === 'saving'
  const customPaymentMethods = paymentMethods.filter((item) => !PRESET_SET.has(item))

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    onSubmitTradeTerms()
  }

  const handleCustomKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      onAddCustomPaymentMethod()
    }
  }

  const customErrorMessage =
    customPaymentError === 'empty'
      ? copy.tradeTerms.validation.custom_empty
      : customPaymentError === 'invalid'
        ? copy.tradeTerms.validation.custom_invalid
        : customPaymentError === 'duplicate'
          ? copy.tradeTerms.validation.custom_duplicate
          : customPaymentError === 'limit_reached'
            ? copy.tradeTerms.validation.custom_limit
            : null

  const controlClassName =
    'ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger motion-reduce:transition-none'

  return (
    <section
      data-section="trade-terms"
      aria-labelledby={headingId}
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="space-y-1">
        <h2 id={headingId} className="type-h2 text-ink">
          {copy.tradeTerms.heading}
        </h2>
        <p className="type-body text-ink-muted">{copy.tradeTerms.description}</p>
      </div>

      {loadState.status === 'loading' ? (
        <p role="status" className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3 text-sm text-ink-muted">
          {copy.common.loading}
        </p>
      ) : null}

      {loadState.status === 'degraded' ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft px-4 py-3 text-sm">
          <p role="alert" className="min-w-0 flex-1 text-danger">
            {loadState.errorKind === 'unauthenticated'
              ? copy.common.loginRequired
              : loadState.errorKind === 'forbidden'
                ? copy.common.forbidden
                : copy.tradeTerms.degradedError}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {loadState.errorKind === 'unauthenticated' ? (
              <Link
                href="/login"
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {copy.common.goToLogin}
              </Link>
            ) : null}
            <Button type="button" variant="outline" data-retry-source="tradeTerms" className="min-h-11" onClick={onRetryLoad}>
              {copy.common.retry}
            </Button>
          </div>
        </div>
      ) : null}

      {loadState.status === 'ready' ? (
        <form
          method="post"
          action="/api/company/trade-terms/payment-methods"
          aria-labelledby={headingId}
          noValidate
          onSubmit={handleSubmit}
          className="space-y-5"
        >
          {!loadState.snapshot.hasProfile ? (
            <p role="status" className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-2.5 text-xs text-ink-muted">
              {copy.tradeTerms.missingProfileNotice}
            </p>
          ) : null}

          {saveState.status === 'conflict' ? (
            <div
              data-trade-terms-status="conflict"
              role="alert"
              className="space-y-3 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft px-4 py-3.5 text-sm text-ink"
            >
              <div className="space-y-1">
                <p className="font-semibold text-warn">{copy.tradeTerms.conflictTitle}</p>
                <p className="text-ink-muted">{copy.tradeTerms.conflictBody}</p>
              </div>
              <Button type="button" variant="outline" data-action="trade-terms-reload" className="min-h-11" onClick={onReloadAfterConflict}>
                {copy.tradeTerms.conflictReloadAction}
              </Button>
            </div>
          ) : null}

          {saveState.status === 'saved' ? (
            <div
              data-trade-terms-status="saved"
              role="status"
              className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-4 py-3 text-sm font-medium text-ok"
            >
              {saveState.incotermsSynced ? copy.tradeTerms.savedStatus : copy.tradeTerms.savedPaymentOnlyStatus}
              {saveState.keptTerms.map((key) => (
                <p key={key} data-trade-terms-kept={key} className="mt-1">
                  {copy.tradeTerms.keptTerm[key]}
                </p>
              ))}
              {saveState.draftFacts === 'recorded' ? (
                <p data-trade-terms-facts="recorded" className="mt-1">
                  {copy.tradeTerms.factsRecordedStatus}{' '}
                  <Link href="/facts" className="inline-flex min-h-11 items-center underline">
                    {copy.tradeTerms.factsRecordedAction}
                  </Link>
                </p>
              ) : null}
              {saveState.draftFacts === 'failed' ? (
                <p data-trade-terms-facts="failed" role="alert" className="mt-1 text-danger">
                  {copy.tradeTerms.factsFailedStatus}
                </p>
              ) : null}
            </div>
          ) : null}

          {saveState.status === 'failed' ? (
            <div
              data-trade-terms-status="failed"
              role="alert"
              className="rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft px-4 py-3 text-sm text-danger"
            >
              {saveState.errorKind === 'unauthenticated'
                ? copy.common.loginRequired
                : saveState.errorKind === 'forbidden'
                  ? copy.common.forbidden
                  : copy.tradeTerms.saveFailedDegraded}
            </div>
          ) : null}

          <fieldset className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line p-4">
            <legend className="px-1 text-sm font-semibold text-ink">{copy.tradeTerms.incotermsLegend}</legend>
            <p className="type-caption text-ink-muted">{copy.tradeTerms.incotermsHint}</p>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
              {INCOTERM_2020_CODES.map((code) => {
                const cbId = `${baseId}-incoterm-${code}`
                const checked = selectedIncoterms.includes(code)
                return (
                  <label
                    key={code}
                    htmlFor={cbId}
                    className={
                      checked
                        ? 'ui-interactive flex min-h-11 cursor-pointer items-center gap-2 rounded-[var(--radius-control)] border border-brand bg-brand-soft px-3 py-2 text-sm font-semibold text-brand'
                        : 'ui-interactive flex min-h-11 cursor-pointer items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink hover:border-line-strong hover:bg-surface-hover'
                    }
                  >
                    <input
                      id={cbId}
                      type="checkbox"
                      name="incoterms"
                      value={code}
                      checked={checked}
                      data-incoterm-checkbox={code}
                      onChange={() => onToggleIncoterm(code)}
                      className="size-4 shrink-0 accent-[var(--color-brand)]"
                    />
                    <span>{code}</span>
                  </label>
                )
              })}
            </div>

            <p className="text-xs text-ink-muted">
              <span className="font-medium text-ink">{copy.tradeTerms.selectedOrderLabel}</span>
              {selectedIncoterms.length > 0 ? selectedIncoterms.join(' → ') : copy.tradeTerms.noIncotermsSelected}
            </p>

            {fieldErrors.incoterms ? (
              <p role="alert" data-field-error="incoterms" className="text-xs font-medium text-danger">
                {copy.tradeTerms.validation[fieldErrors.incoterms]}
              </p>
            ) : null}
          </fieldset>

          <div className="grid grid-cols-1 gap-4 rounded-[var(--radius-control)] border border-line p-4 sm:grid-cols-3">
            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={moqId} className="type-body-strong text-ink">
                {copy.tradeTerms.moqLabel}
              </label>
              <input
                id={moqId}
                name="moq"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={moqText}
                placeholder={copy.tradeTerms.moqPlaceholder}
                aria-invalid={fieldErrors.moq ? 'true' : undefined}
                aria-describedby={fieldErrors.moq ? `${moqHintId} ${moqErrorId}` : moqHintId}
                onChange={(event) => onChangeMoqText(event.target.value)}
                className={controlClassName}
              />
              <p id={moqHintId} className="type-caption text-ink-muted">
                {copy.tradeTerms.moqHint}
              </p>
              {fieldErrors.moq ? (
                <p id={moqErrorId} role="alert" data-field-error="moq" className="text-xs font-medium text-danger">
                  {copy.tradeTerms.validation[fieldErrors.moq]}
                </p>
              ) : null}
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={moqUnitId} className="type-body-strong text-ink">
                {copy.tradeTerms.moqUnitLabel}
              </label>
              <select
                id={moqUnitId}
                name="moqUnit"
                value={moqUnit}
                onChange={(event) => onChangeMoqUnit(event.target.value as MoqUnitOption)}
                className={controlClassName}
              >
                {MOQ_UNIT_OPTIONS.map((unitKey) => (
                  <option key={unitKey} value={unitKey}>
                    {copy.tradeTerms.moqUnits[unitKey]}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={leadId} className="type-body-strong text-ink">
                {copy.tradeTerms.leadTimeLabel}
              </label>
              <input
                id={leadId}
                name="leadTimeDays"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={leadTimeDaysText}
                placeholder={copy.tradeTerms.leadTimePlaceholder}
                aria-invalid={fieldErrors.leadTimeDays ? 'true' : undefined}
                aria-describedby={fieldErrors.leadTimeDays ? `${leadHintId} ${leadErrorId}` : leadHintId}
                onChange={(event) => onChangeLeadTimeDays(event.target.value)}
                className={controlClassName}
              />
              <p id={leadHintId} className="type-caption text-ink-muted">
                {copy.tradeTerms.leadTimeHint}
              </p>
              {fieldErrors.leadTimeDays ? (
                <p id={leadErrorId} role="alert" data-field-error="leadTimeDays" className="text-xs font-medium text-danger">
                  {copy.tradeTerms.validation[fieldErrors.leadTimeDays]}
                </p>
              ) : null}
            </div>
          </div>

          <fieldset className="min-w-0 space-y-3.5 rounded-[var(--radius-control)] border border-line p-4">
            <legend className="px-1 text-sm font-semibold text-ink">{copy.tradeTerms.paymentMethodsLegend}</legend>
            <p className="type-caption text-ink-muted">{copy.tradeTerms.paymentMethodsHint}</p>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {PRESET_PAYMENT_METHODS.map((method) => {
                const pmId = `${baseId}-pm-${method.replace(/[^a-zA-Z0-9]/g, '-')}`
                const checked = paymentMethods.includes(method)
                const labelText = (copy.tradeTerms.paymentMethodLabels as Record<string, string>)[method] ?? method
                return (
                  <label
                    key={method}
                    htmlFor={pmId}
                    className={
                      checked
                        ? 'ui-interactive flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-brand bg-brand-soft px-3 py-2 text-sm font-medium text-brand'
                        : 'ui-interactive flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink hover:border-line-strong hover:bg-surface-hover'
                    }
                  >
                    <input
                      id={pmId}
                      type="checkbox"
                      name="paymentMethods"
                      value={method}
                      checked={checked}
                      data-payment-checkbox={method}
                      onChange={() => onTogglePresetPaymentMethod(method)}
                      className="size-4 shrink-0 accent-[var(--color-brand)]"
                    />
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{labelText}</span>
                  </label>
                )
              })}
            </div>

            <div className="space-y-1.5 pt-1">
              <label htmlFor={customPmId} className="type-body-strong text-ink">
                {copy.tradeTerms.customPaymentLabel}
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  id={customPmId}
                  name="customPaymentMethod"
                  type="text"
                  autoComplete="off"
                  value={customPaymentInput}
                  placeholder={copy.tradeTerms.customPaymentPlaceholder}
                  aria-invalid={customErrorMessage ? 'true' : undefined}
                  aria-describedby={customErrorMessage ? customPmErrorId : undefined}
                  onChange={(event) => onChangeCustomPaymentInput(event.target.value)}
                  onKeyDown={handleCustomKeyDown}
                  className={`${controlClassName} sm:max-w-xs`}
                />
                <Button type="button" variant="outline" data-action="add-payment-method" className="min-h-11" onClick={onAddCustomPaymentMethod}>
                  {copy.tradeTerms.addPaymentAction}
                </Button>
              </div>
              {customErrorMessage ? (
                <p id={customPmErrorId} role="alert" data-field-error="customPaymentMethod" className="text-xs font-medium text-danger">
                  {customErrorMessage}
                </p>
              ) : null}
            </div>

            {customPaymentMethods.length > 0 ? (
              <div className="space-y-2 pt-1">
                <p className="text-xs font-medium text-ink-muted">{copy.tradeTerms.activePaymentsLabel}</p>
                <div className="flex flex-wrap items-center gap-2">
                  {customPaymentMethods.map((method) => (
                    <button
                      key={method}
                      type="button"
                      data-remove-payment={method}
                      aria-label={`${copy.tradeTerms.removePaymentPrefix}${method}`}
                      onClick={() => onRemovePaymentMethod(method)}
                      className="ui-interactive inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border border-brand bg-brand-soft px-3 text-sm font-medium text-brand hover:bg-surface-hover"
                    >
                      <span className="[overflow-wrap:anywhere]">{method}</span>
                      <span aria-hidden="true" className="text-xs font-bold">
                        ×
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {fieldErrors.paymentMethods ? (
              <p role="alert" data-field-error="paymentMethods" className="text-xs font-medium text-danger">
                {copy.tradeTerms.validation[fieldErrors.paymentMethods]}
              </p>
            ) : null}
          </fieldset>

          <div className="space-y-2.5 rounded-[var(--radius-control)] border border-line bg-surface-muted/60 p-4">
            <h3 className="type-h3 text-ink">{copy.tradeTerms.storedPoliciesHeading}</h3>
            <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
              <div className="min-w-0 space-y-0.5">
                <dt className="text-xs font-medium text-ink-muted">{copy.tradeTerms.portsLabel}</dt>
                <dd className="text-ink [overflow-wrap:anywhere]">
                  {loadState.snapshot.ports.length > 0 ? (
                    <bdi dir="auto">{loadState.snapshot.ports.join(', ')}</bdi>
                  ) : (
                    <span className="text-ink-subtle">{copy.tradeTerms.policyNotConfigured}</span>
                  )}
                </dd>
              </div>
              <div className="min-w-0 space-y-0.5">
                <dt className="text-xs font-medium text-ink-muted">{copy.tradeTerms.samplePolicyLabel}</dt>
                <dd className="text-ink [overflow-wrap:anywhere]">
                  {loadState.snapshot.samplePolicy ? (
                    <bdi dir="auto">{loadState.snapshot.samplePolicy}</bdi>
                  ) : (
                    <span className="text-ink-subtle">{copy.tradeTerms.policyNotConfigured}</span>
                  )}
                </dd>
              </div>
              <div className="min-w-0 space-y-0.5">
                <dt className="text-xs font-medium text-ink-muted">{copy.tradeTerms.warrantyLabel}</dt>
                <dd className="text-ink [overflow-wrap:anywhere]">
                  {loadState.snapshot.warranty ? (
                    <bdi dir="auto">{loadState.snapshot.warranty}</bdi>
                  ) : (
                    <span className="text-ink-subtle">{copy.tradeTerms.policyNotConfigured}</span>
                  )}
                </dd>
              </div>
              <div className="min-w-0 space-y-0.5">
                <dt className="text-xs font-medium text-ink-muted">{copy.tradeTerms.afterSalesLabel}</dt>
                <dd className="text-ink [overflow-wrap:anywhere]">
                  {loadState.snapshot.afterSales ? (
                    <bdi dir="auto">{loadState.snapshot.afterSales}</bdi>
                  ) : (
                    <span className="text-ink-subtle">{copy.tradeTerms.policyNotConfigured}</span>
                  )}
                </dd>
              </div>
            </dl>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
            <Button type="submit" variant="default" data-action="save-trade-terms" disabled={isSaving} className="min-h-11">
              {isSaving ? copy.tradeTerms.savingAction : copy.tradeTerms.saveAction}
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  )
}
