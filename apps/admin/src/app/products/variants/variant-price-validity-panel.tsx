'use client'

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import type zhCN from './messages.zh-CN.json'
import {
  addUtcCalendarDays,
  buildBuyerStorefrontProjection,
  evaluatePriceValidity,
  formatMinorToInputDecimal,
  PRICE_CONFIG_MODES,
  type PriceConfigMode,
  type PriceValidityState,
  parseMajorPriceToMinor,
  SUPPORTED_CURRENCIES,
  type SupportedCurrency,
  type VariantPriceConfig,
  type VariantWorkbenchItem,
  validateIsoCalendarDate,
} from './variant-price-validity-model'

export type PriceSaveFeedbackState = 'idle' | 'saving' | 'saved_live' | 'saved_sample' | 'degraded' | 'error' | 'forbidden' | 'invalid'

export interface VariantPriceValidityPanelProps {
  readonly contextKey: string
  readonly copy: typeof zhCN
  readonly todayIsoDate: string
  readonly activeVariant: VariantWorkbenchItem | undefined
  readonly priceConfig: VariantPriceConfig
  readonly saveFeedback: PriceSaveFeedbackState
  readonly canEdit?: boolean
  /** 样例用的买家投影核对卡；后台真实商品不显示（它按并不存储的型号来源推算） */
  readonly showProjection?: boolean
  readonly onSavePriceConfig: (nextConfig: VariantPriceConfig) => Promise<void>
}

function getValidityBannerTone(state: PriceValidityState): string {
  switch (state) {
    case 'VALID':
      return 'border-success/30 bg-success-soft'
    case 'EXPIRING_SOON':
    case 'EXPIRED_AUTO_RFQ':
      return 'border-warn/30 bg-warn-soft'
    case 'UNSET_VALIDITY':
    case 'MANUAL_RFQ':
      return 'border-line bg-surface-muted'
  }
}

function getValidityBadgeTone(state: PriceValidityState): string {
  switch (state) {
    case 'VALID':
      return 'border-success/30 bg-surface text-success'
    case 'EXPIRING_SOON':
    case 'EXPIRED_AUTO_RFQ':
      return 'border-warn/30 bg-surface text-warn'
    case 'UNSET_VALIDITY':
    case 'MANUAL_RFQ':
      return 'border-line bg-surface text-ink-muted'
  }
}

export function VariantPriceValidityPanel({
  contextKey,
  copy,
  todayIsoDate,
  activeVariant,
  priceConfig,
  saveFeedback,
  canEdit = true,
  showProjection = true,
  onSavePriceConfig,
}: VariantPriceValidityPanelProps) {
  const baseId = useId()
  const formHeadingId = `${baseId}-price-form-heading`

  const [draftMode, setDraftMode] = useState<PriceConfigMode>(priceConfig.configuredMode)
  const [draftCurrency, setDraftCurrency] = useState<SupportedCurrency>(priceConfig.currency)
  const [minQtyText, setMinQtyText] = useState<string>(() => String(priceConfig.tiers[0]?.minQty ?? 1))
  const [unitPriceText, setUnitPriceText] = useState<string>(() => formatMinorToInputDecimal(priceConfig.tiers[0]?.unitPriceMinor ?? null))
  const [rangeMinText, setRangeMinText] = useState<string>(() => formatMinorToInputDecimal(priceConfig.rangeMinMinor))
  const [rangeMaxText, setRangeMaxText] = useState<string>(() => formatMinorToInputDecimal(priceConfig.rangeMaxMinor))
  const [validUntilText, setValidUntilText] = useState<string>(() => priceConfig.validUntil ?? '')

  const [unitPriceError, setUnitPriceError] = useState<string | null>(null)
  const [rangeMinError, setRangeMinError] = useState<string | null>(null)
  const [rangeMaxError, setRangeMaxError] = useState<string | null>(null)
  const [validUntilError, setValidUntilError] = useState<string | null>(null)

  const unitPriceInputRef = useRef<HTMLInputElement | null>(null)
  const rangeMinInputRef = useRef<HTMLInputElement | null>(null)
  const rangeMaxInputRef = useRef<HTMLInputElement | null>(null)
  const validUntilInputRef = useRef<HTMLInputElement | null>(null)

  // 仅当切换商品或行业包样例上下文时重置表单草稿，保留当前会话内用户刚填写的数值
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset form draft strictly when switching active product/pack contextKey
  useEffect(() => {
    setDraftMode(priceConfig.configuredMode)
    setDraftCurrency(priceConfig.currency)
    setMinQtyText(String(priceConfig.tiers[0]?.minQty ?? 1))
    setUnitPriceText(formatMinorToInputDecimal(priceConfig.tiers[0]?.unitPriceMinor ?? null))
    setRangeMinText(formatMinorToInputDecimal(priceConfig.rangeMinMinor))
    setRangeMaxText(formatMinorToInputDecimal(priceConfig.rangeMaxMinor))
    setValidUntilText(priceConfig.validUntil ?? '')
    setUnitPriceError(null)
    setRangeMinError(null)
    setRangeMaxError(null)
    setValidUntilError(null)
  }, [contextKey])

  const priceEval = evaluatePriceValidity(priceConfig, todayIsoDate)
  const stateCopy = copy.pricing.states[priceEval.validityState]

  const fallbackVariant: VariantWorkbenchItem = activeVariant ?? {
    variantRef: 'VAR-NONE',
    sku: '—',
    modelNo: '—',
    titleZh: '—',
    titleEn: '—',
    sortOrder: 0,
    specs: [],
    publicListed: false,
  }
  const projection = buildBuyerStorefrontProjection(fallbackVariant, priceConfig, todayIsoDate)

  function mapPriceParseError(code: 'EMPTY' | 'INVALID_FORMAT' | 'NON_POSITIVE_ZERO'): string {
    if (code === 'EMPTY') return copy.pricing.form.errors.priceEmpty
    if (code === 'NON_POSITIVE_ZERO') return copy.pricing.form.errors.priceZero
    return copy.pricing.form.errors.priceFormat
  }

  function mapDateValidationError(code: 'EMPTY' | 'INVALID_FORMAT' | 'INVALID_CALENDAR_DATE'): string {
    if (code === 'EMPTY') return copy.pricing.form.errors.dateEmpty
    if (code === 'INVALID_FORMAT') return copy.pricing.form.errors.dateFormat
    return copy.pricing.form.errors.dateCalendar
  }

  function handleQuickExtend(days: number) {
    const nextDate = addUtcCalendarDays(todayIsoDate, days)
    setValidUntilText(nextDate)
    setValidUntilError(null)
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    if (draftMode === 'INQUIRY_ONLY') {
      setUnitPriceError(null)
      setRangeMinError(null)
      setRangeMaxError(null)
      setValidUntilError(null)
      await onSavePriceConfig({
        ...priceConfig,
        configuredMode: 'INQUIRY_ONLY',
        currency: draftCurrency,
        validUntil: null,
      })
      return
    }

    let firstInvalidElement: HTMLInputElement | null = null
    let parsedUnitMinor: number | null = null
    let parsedRangeMin: number | null = null
    let parsedRangeMax: number | null = null

    if (draftMode === 'TIERED_PUBLIC') {
      const unitCheck = parseMajorPriceToMinor(unitPriceText)
      if (!unitCheck.ok) {
        setUnitPriceError(mapPriceParseError(unitCheck.errorCode))
        firstInvalidElement = firstInvalidElement ?? unitPriceInputRef.current
      } else {
        setUnitPriceError(null)
        parsedUnitMinor = unitCheck.minor
      }
    } else if (draftMode === 'RANGE_REFERENCE') {
      const minCheck = parseMajorPriceToMinor(rangeMinText)
      if (!minCheck.ok) {
        setRangeMinError(mapPriceParseError(minCheck.errorCode))
        firstInvalidElement = firstInvalidElement ?? rangeMinInputRef.current
      } else {
        setRangeMinError(null)
        parsedRangeMin = minCheck.minor
      }

      const maxCheck = parseMajorPriceToMinor(rangeMaxText)
      if (!maxCheck.ok) {
        setRangeMaxError(mapPriceParseError(maxCheck.errorCode))
        firstInvalidElement = firstInvalidElement ?? rangeMaxInputRef.current
      } else if (parsedRangeMin !== null && maxCheck.minor < parsedRangeMin) {
        setRangeMaxError(copy.pricing.form.errors.rangeOrder)
        firstInvalidElement = firstInvalidElement ?? rangeMaxInputRef.current
      } else {
        setRangeMaxError(null)
        parsedRangeMax = maxCheck.minor
      }
    }

    const dateCheck = validateIsoCalendarDate(validUntilText)
    if (!dateCheck.ok) {
      setValidUntilError(mapDateValidationError(dateCheck.errorCode))
      firstInvalidElement = firstInvalidElement ?? validUntilInputRef.current
    } else {
      setValidUntilError(null)
    }

    if (firstInvalidElement !== null || !dateCheck.ok) {
      firstInvalidElement?.focus()
      return
    }

    const parsedMoq = Math.max(1, Number.parseInt(minQtyText.trim(), 10) || 1)

    if (draftMode === 'TIERED_PUBLIC' && parsedUnitMinor !== null) {
      await onSavePriceConfig({
        ...priceConfig,
        configuredMode: 'TIERED_PUBLIC',
        currency: draftCurrency,
        // 表单只改第一档；同币种的其余档位原样保留
        tiers: [
          { minQty: parsedMoq, unitPriceMinor: parsedUnitMinor },
          ...(draftCurrency === priceConfig.currency ? priceConfig.tiers.slice(1).filter((tier) => tier.minQty !== parsedMoq) : []),
        ],
        rangeMinMinor: null,
        rangeMaxMinor: null,
        validUntil: dateCheck.isoDate,
      })
      return
    }

    if (draftMode === 'RANGE_REFERENCE' && parsedRangeMin !== null && parsedRangeMax !== null) {
      await onSavePriceConfig({
        ...priceConfig,
        configuredMode: 'RANGE_REFERENCE',
        currency: draftCurrency,
        tiers: [],
        rangeMinMinor: parsedRangeMin,
        rangeMaxMinor: parsedRangeMax,
        validUntil: dateCheck.isoDate,
      })
    }
  }

  const unitPriceInputId = `${baseId}-unit-price`
  const unitPriceErrorId = `${baseId}-unit-price-err`
  const minQtyInputId = `${baseId}-min-qty`
  const rangeMinInputId = `${baseId}-range-min`
  const rangeMinErrorId = `${baseId}-range-min-err`
  const rangeMaxInputId = `${baseId}-range-max`
  const rangeMaxErrorId = `${baseId}-range-max-err`
  const currencySelectId = `${baseId}-currency`
  const validUntilInputId = `${baseId}-valid-until`
  const validUntilHintId = `${baseId}-valid-until-hint`
  const validUntilErrorId = `${baseId}-valid-until-err`

  function renderRemainingText(): string {
    if (priceEval.daysRemaining === null) return '—'
    if (priceEval.daysRemaining > 0) return `${priceEval.daysRemaining} ${copy.pricing.meta.daysUnit}`
    if (priceEval.daysRemaining === 0) return copy.pricing.meta.expiredToday
    return `${copy.pricing.meta.expiredDaysPrefix} ${Math.abs(priceEval.daysRemaining)} ${copy.pricing.meta.daysUnit}`
  }

  return (
    <div className="min-w-0 space-y-5">
      <section
        aria-labelledby={`${baseId}-pricing-heading`}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
      >
        <header className="space-y-1">
          <h2 id={`${baseId}-pricing-heading`} className="type-h2 text-ink [overflow-wrap:anywhere]">
            {copy.pricing.panelTitle}
          </h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.pricing.panelSubtitle}</p>
        </header>

        {/* 价格有效期与临期 / 过期自动转 RFQ 状态横幅 */}
        <div
          role="status"
          data-price-validity-state={priceEval.validityState}
          className={`min-w-0 space-y-2.5 rounded-[var(--radius-control)] border p-4 ${getValidityBannerTone(priceEval.validityState)}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span
              className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-semibold ${getValidityBadgeTone(priceEval.validityState)}`}
            >
              {stateCopy.badge}
            </span>
            {priceConfig.validUntil ? (
              <time dateTime={priceConfig.validUntil} className="font-mono text-xs font-medium tabular-nums text-ink">
                {priceConfig.validUntil}
              </time>
            ) : null}
          </div>
          <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{stateCopy.title}</p>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{stateCopy.description}</p>

          <dl className="grid grid-cols-1 gap-2 border-t border-line pt-2.5 text-xs sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-ink-muted">{copy.pricing.meta.validUntilLabel}</dt>
              <dd className="mt-0.5 font-mono font-medium tabular-nums text-ink">{priceConfig.validUntil ?? copy.pricing.meta.unsetValue}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-ink-muted">{copy.pricing.meta.daysRemainingLabel}</dt>
              <dd className="mt-0.5 font-medium tabular-nums text-ink [overflow-wrap:anywhere]">{renderRemainingText()}</dd>
            </div>
          </dl>
        </div>

        {/* 价格与有效期配置 / 续期表单（MWG forms / accessible-error-announcement / validate-input-after-interaction） */}
        <form
          method="POST"
          action="#price-validity"
          data-price-validity-form=""
          aria-labelledby={formHeadingId}
          noValidate
          onSubmit={handleSubmit}
          className="min-w-0 space-y-4 border-t border-line pt-4"
        >
          <h3 id={formHeadingId} className="type-body-strong text-ink [overflow-wrap:anywhere]">
            {copy.pricing.form.heading}
          </h3>

          <fieldset className="min-w-0 space-y-2">
            <legend className="text-xs font-medium text-ink-muted">{copy.pricing.form.modeLegend}</legend>
            <div className="grid grid-cols-1 gap-2">
              {PRICE_CONFIG_MODES.map((mode) => {
                const radioId = `${baseId}-mode-${mode}`
                const checked = draftMode === mode
                return (
                  <label
                    key={mode}
                    htmlFor={radioId}
                    data-radio-option={mode}
                    className={`flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border px-3 py-2 text-sm transition-colors [overflow-wrap:anywhere] ${
                      checked ? 'border-brand bg-brand-soft font-medium text-ink' : 'border-line bg-canvas text-ink-muted hover:text-ink'
                    }`}
                  >
                    <input
                      id={radioId}
                      type="radio"
                      name="configuredMode"
                      value={mode}
                      checked={checked}
                      aria-invalid="false"
                      onChange={() => {
                        setDraftMode(mode)
                        setUnitPriceError(null)
                        setRangeMinError(null)
                        setRangeMaxError(null)
                        setValidUntilError(null)
                      }}
                      className="accent-brand"
                    />
                    <span>{copy.pricing.form.modes[mode]}</span>
                  </label>
                )
              })}
            </div>
          </fieldset>

          <div className="min-w-0 space-y-1">
            <label htmlFor={currencySelectId} className="block text-xs font-medium text-ink-muted">
              {copy.pricing.form.currencyLabel}
            </label>
            <select
              id={currencySelectId}
              name="currency"
              value={draftCurrency}
              aria-invalid="false"
              onChange={(e) => setDraftCurrency(e.target.value as SupportedCurrency)}
              className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            >
              {SUPPORTED_CURRENCIES.map((cur) => (
                <option key={cur} value={cur}>
                  {cur}
                </option>
              ))}
            </select>
          </div>

          {draftMode === 'TIERED_PUBLIC' ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0 space-y-1">
                <label htmlFor={minQtyInputId} className="block text-xs font-medium text-ink-muted">
                  {copy.pricing.form.minQtyLabel}
                </label>
                <input
                  id={minQtyInputId}
                  name="minQty"
                  type="text"
                  inputMode="numeric"
                  value={minQtyText}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-invalid="false"
                  onChange={(e) => setMinQtyText(e.target.value)}
                  className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono text-sm tabular-nums text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                />
              </div>

              <div className="min-w-0 space-y-1">
                <label htmlFor={unitPriceInputId} className="block text-xs font-medium text-ink-muted">
                  {copy.pricing.form.unitPriceLabel}
                </label>
                <input
                  ref={unitPriceInputRef}
                  id={unitPriceInputId}
                  name="unitPriceMajor"
                  type="text"
                  inputMode="decimal"
                  value={unitPriceText}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  aria-invalid={unitPriceError ? 'true' : 'false'}
                  aria-describedby={unitPriceError ? unitPriceErrorId : undefined}
                  onChange={(e) => {
                    const nextVal = e.target.value
                    setUnitPriceText(nextVal)
                    if (unitPriceError !== null) setUnitPriceError(null)
                  }}
                  onBlur={() => {
                    if (!unitPriceText.trim()) return
                    const check = parseMajorPriceToMinor(unitPriceText)
                    if (!check.ok) setUnitPriceError(mapPriceParseError(check.errorCode))
                  }}
                  className={`min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border bg-canvas px-3 py-2 font-mono text-sm tabular-nums text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${
                    unitPriceError ? 'border-danger' : 'border-line'
                  }`}
                />
                {unitPriceError ? (
                  <p id={unitPriceErrorId} className="text-xs font-medium text-danger [overflow-wrap:anywhere]">
                    {unitPriceError}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}

          {draftMode === 'RANGE_REFERENCE' ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0 space-y-1">
                <label htmlFor={rangeMinInputId} className="block text-xs font-medium text-ink-muted">
                  {copy.pricing.form.rangeMinLabel}
                </label>
                <input
                  ref={rangeMinInputRef}
                  id={rangeMinInputId}
                  name="rangeMinMajor"
                  type="text"
                  inputMode="decimal"
                  value={rangeMinText}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  aria-invalid={rangeMinError ? 'true' : 'false'}
                  aria-describedby={rangeMinError ? rangeMinErrorId : undefined}
                  onChange={(e) => {
                    setRangeMinText(e.target.value)
                    if (rangeMinError !== null) setRangeMinError(null)
                  }}
                  onBlur={() => {
                    if (!rangeMinText.trim()) return
                    const check = parseMajorPriceToMinor(rangeMinText)
                    if (!check.ok) setRangeMinError(mapPriceParseError(check.errorCode))
                  }}
                  className={`min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border bg-canvas px-3 py-2 font-mono text-sm tabular-nums text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${
                    rangeMinError ? 'border-danger' : 'border-line'
                  }`}
                />
                {rangeMinError ? (
                  <p id={rangeMinErrorId} className="text-xs font-medium text-danger [overflow-wrap:anywhere]">
                    {rangeMinError}
                  </p>
                ) : null}
              </div>

              <div className="min-w-0 space-y-1">
                <label htmlFor={rangeMaxInputId} className="block text-xs font-medium text-ink-muted">
                  {copy.pricing.form.rangeMaxLabel}
                </label>
                <input
                  ref={rangeMaxInputRef}
                  id={rangeMaxInputId}
                  name="rangeMaxMajor"
                  type="text"
                  inputMode="decimal"
                  value={rangeMaxText}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  aria-invalid={rangeMaxError ? 'true' : 'false'}
                  aria-describedby={rangeMaxError ? rangeMaxErrorId : undefined}
                  onChange={(e) => {
                    setRangeMaxText(e.target.value)
                    if (rangeMaxError !== null) setRangeMaxError(null)
                  }}
                  onBlur={() => {
                    if (!rangeMaxText.trim()) return
                    const check = parseMajorPriceToMinor(rangeMaxText)
                    if (!check.ok) setRangeMaxError(mapPriceParseError(check.errorCode))
                  }}
                  className={`min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border bg-canvas px-3 py-2 font-mono text-sm tabular-nums text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${
                    rangeMaxError ? 'border-danger' : 'border-line'
                  }`}
                />
                {rangeMaxError ? (
                  <p id={rangeMaxErrorId} className="text-xs font-medium text-danger [overflow-wrap:anywhere]">
                    {rangeMaxError}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}

          {draftMode !== 'INQUIRY_ONLY' ? (
            <div className="min-w-0 space-y-2">
              <div className="min-w-0 space-y-1">
                <label htmlFor={validUntilInputId} className="block text-xs font-medium text-ink-muted">
                  {copy.pricing.form.validUntilLabel}
                </label>
                <p id={validUntilHintId} className="text-xs text-ink-subtle [overflow-wrap:anywhere]">
                  {copy.pricing.form.validUntilHint}
                </p>
                <input
                  ref={validUntilInputRef}
                  id={validUntilInputId}
                  name="validUntil"
                  type="text"
                  inputMode="numeric"
                  placeholder="YYYY-MM-DD"
                  value={validUntilText}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  aria-invalid={validUntilError ? 'true' : 'false'}
                  aria-describedby={validUntilError ? `${validUntilHintId} ${validUntilErrorId}` : validUntilHintId}
                  onChange={(e) => {
                    setValidUntilText(e.target.value)
                    if (validUntilError !== null) setValidUntilError(null)
                  }}
                  onBlur={() => {
                    if (!validUntilText.trim()) return
                    const check = validateIsoCalendarDate(validUntilText)
                    if (!check.ok) setValidUntilError(mapDateValidationError(check.errorCode))
                  }}
                  className={`min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border bg-canvas px-3 py-2 font-mono text-sm tabular-nums text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${
                    validUntilError ? 'border-danger' : 'border-line'
                  }`}
                />
                {validUntilError ? (
                  <p id={validUntilErrorId} className="text-xs font-medium text-danger [overflow-wrap:anywhere]">
                    {validUntilError}
                  </p>
                ) : null}
              </div>

              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" onClick={() => handleQuickExtend(30)} className="min-h-11 max-w-full whitespace-normal">
                  {copy.pricing.form.quickExtend30}
                </Button>
                <Button type="button" variant="outline" onClick={() => handleQuickExtend(90)} className="min-h-11 max-w-full whitespace-normal">
                  {copy.pricing.form.quickExtend90}
                </Button>
              </div>
            </div>
          ) : null}

          {draftMode === 'TIERED_PUBLIC' && priceConfig.tiers.length > 1 ? (
            <p data-extra-price-tiers="" className="text-xs text-ink-muted [overflow-wrap:anywhere]">
              {copy.pricing.form.extraTiers}{' '}
              <span className="font-mono tabular-nums">
                {priceConfig.tiers
                  .slice(1)
                  .map((tier) => `${tier.minQty}+ ${priceConfig.currency} ${formatMinorToInputDecimal(tier.unitPriceMinor)}`)
                  .join(' · ')}
              </span>
            </p>
          ) : null}

          {canEdit ? null : (
            <p data-price-readonly="" className="text-xs text-ink-muted [overflow-wrap:anywhere]">
              {copy.pricing.form.feedback.readOnly}
            </p>
          )}

          <div className="pt-1">
            <Button
              type="submit"
              variant="default"
              disabled={!canEdit || saveFeedback === 'saving'}
              className="ui-press-primary min-h-11 w-full whitespace-normal sm:w-auto"
            >
              {saveFeedback === 'saving' ? copy.pricing.form.submitting : copy.pricing.form.submitSave}
            </Button>
          </div>

          {saveFeedback === 'degraded' ? (
            <div
              role="status"
              data-api-degraded="pricing-write-unconnected"
              className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5 text-xs text-ink [overflow-wrap:anywhere]"
            >
              {copy.pricing.form.feedback.degradedUnconnected}
            </div>
          ) : saveFeedback === 'saved_live' || saveFeedback === 'saved_sample' ? (
            <div
              role="status"
              data-price-save-status="saved"
              className="rounded-[var(--radius-control)] border border-success/30 bg-success-soft p-3.5 text-xs text-ink [overflow-wrap:anywhere]"
            >
              {saveFeedback === 'saved_live' ? copy.pricing.form.feedback.savedLive : copy.pricing.form.feedback.savedSample}
            </div>
          ) : saveFeedback === 'error' || saveFeedback === 'forbidden' || saveFeedback === 'invalid' ? (
            <div
              role="alert"
              data-price-save-status="error"
              className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-xs text-danger [overflow-wrap:anywhere]"
            >
              {saveFeedback === 'forbidden'
                ? copy.pricing.form.feedback.readOnly
                : saveFeedback === 'invalid'
                  ? copy.pricing.form.feedback.invalid
                  : copy.pricing.form.feedback.saveFailed}
            </div>
          ) : null}
        </form>
      </section>

      {showProjection ? (
        <section
          data-buyer-price-projection=""
          data-projection-mode={projection.buyerPriceMode}
          aria-labelledby={`${baseId}-projection-heading`}
          className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
        >
          <h3 id={`${baseId}-projection-heading`} className="type-body-strong text-ink [overflow-wrap:anywhere]">
            {copy.pricing.projection.heading} ({projection.sku})
          </h3>

          <dl className="min-w-0 divide-y divide-line text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2 py-2.5">
              <dt className="text-ink-muted">{copy.pricing.projection.variantVisibilityLabel}</dt>
              <dd className="font-medium text-ink [overflow-wrap:anywhere]">
                {projection.variantPublicVisible ? copy.pricing.projection.visibleValue : copy.pricing.projection.hiddenValue}
              </dd>
            </div>

            <div className="flex flex-wrap items-baseline justify-between gap-2 py-2.5">
              <dt className="text-ink-muted">{copy.pricing.projection.buyerPriceLabel}</dt>
              <dd className="font-mono font-semibold tabular-nums text-ink [overflow-wrap:anywhere]">
                {projection.buyerPriceMode === 'PUBLIC_PRICE' && projection.emittedPriceText !== null
                  ? projection.emittedPriceText
                  : projection.buyerPriceMode === 'RFQ'
                    ? copy.pricing.projection.rfqDisplayValue
                    : copy.pricing.projection.hiddenDisplayValue}
              </dd>
            </div>

            <div className="flex flex-wrap items-baseline justify-between gap-2 py-2.5">
              <dt className="text-ink-muted">{copy.pricing.projection.jsonLdLabel}</dt>
              <dd className="font-medium text-ink [overflow-wrap:anywhere]">
                {projection.emittedJsonLdOffer ? copy.pricing.projection.jsonLdEmitted : copy.pricing.projection.jsonLdOmitted}
              </dd>
            </div>

            <div className="flex flex-wrap items-baseline justify-between gap-2 pt-2.5">
              <dt className="text-ink-muted">{copy.pricing.projection.costGuardLabel}</dt>
              <dd className="font-medium text-success [overflow-wrap:anywhere]">{copy.pricing.projection.costGuardValue}</dd>
            </div>
          </dl>
        </section>
      ) : null}
    </div>
  )
}
