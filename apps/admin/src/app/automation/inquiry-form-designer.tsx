'use client'

// DSN-AUTO（A7）：询价表单字段设计器与右侧 390px 买家手机实时效果预览框。
// 遵循 Tokens v2、7 档文字样式及 MWG forms / accessibility / switch / form-factor-adaptation / responsive-design 规范。
import { type FormEvent, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

export const LOCKED_FIELD_KEYS = ['fullName', 'email', 'message'] as const
export const OPTIONAL_FIELD_KEYS = ['quantity', 'unit', 'targetPrice', 'destinationPort', 'buyerType'] as const
export const BUYER_TYPE_KEYS = ['distributor', 'brandOwner', 'retailer', 'projectContractor'] as const
export const UNIT_OPTION_KEYS = ['pieces', 'sets', 'cartons', 'meters'] as const

export type LockedFieldKey = (typeof LOCKED_FIELD_KEYS)[number]
export type OptionalFieldKey = (typeof OPTIONAL_FIELD_KEYS)[number]
export type InquiryFieldKey = LockedFieldKey | OptionalFieldKey
export type PreviewLocale = 'zh-CN' | 'en'

interface OptionalFieldConfig {
  readonly enabled: boolean
  readonly required: boolean
}

function createDefaultOptionalConfig(): Record<OptionalFieldKey, OptionalFieldConfig> {
  return {
    quantity: { enabled: true, required: true },
    unit: { enabled: true, required: false },
    targetPrice: { enabled: false, required: false },
    destinationPort: { enabled: true, required: false },
    buyerType: { enabled: true, required: false },
  }
}

function createDefaultOptionalOrder(): OptionalFieldKey[] {
  return [...OPTIONAL_FIELD_KEYS]
}

export interface InquiryFormDesignerProps {
  readonly locale: string
}

export function InquiryFormDesigner({ locale }: InquiryFormDesignerProps) {
  const adminLang: PreviewLocale = locale === 'en' ? 'en' : 'zh-CN'
  const copy = adminLang === 'en' ? en : zhCN
  const t = copy.formDesigner

  const [previewLang, setPreviewLang] = useState<PreviewLocale>(adminLang)
  const [optionalOrder, setOptionalOrder] = useState<OptionalFieldKey[]>(createDefaultOptionalOrder)
  const [optionalConfig, setOptionalConfig] = useState<Record<OptionalFieldKey, OptionalFieldConfig>>(createDefaultOptionalConfig)

  const headingId = useId()
  const previewFormTitleId = useId()
  const baseInputId = useId()

  const previewCopy = (previewLang === 'en' ? en : zhCN).formDesigner

  const activeOptionalKeys = optionalOrder.filter((key) => optionalConfig[key].enabled)
  const previewSequence: InquiryFieldKey[] = ['fullName', 'email', ...activeOptionalKeys, 'message']

  const visibleCount = previewSequence.length
  const requiredCount = 3 + activeOptionalKeys.filter((key) => optionalConfig[key].required).length
  const summaryText = t.summaryTemplate.replaceAll('{visible}', String(visibleCount)).replaceAll('{required}', String(requiredCount))

  function handleToggleVisible(key: OptionalFieldKey, nextVisible: boolean) {
    setOptionalConfig((prev) => ({
      ...prev,
      [key]: {
        enabled: nextVisible,
        required: nextVisible ? prev[key].required : false,
      },
    }))
  }

  function handleToggleRequired(key: OptionalFieldKey, nextRequired: boolean) {
    setOptionalConfig((prev) => {
      if (!prev[key].enabled) return prev
      return {
        ...prev,
        [key]: { ...prev[key], required: nextRequired },
      }
    })
  }

  function handleMoveOptional(key: OptionalFieldKey, delta: -1 | 1) {
    setOptionalOrder((prev) => {
      const idx = prev.indexOf(key)
      const targetIdx = idx + delta
      if (idx < 0 || targetIdx < 0 || targetIdx >= prev.length) return prev
      const next = [...prev]
      const swapped = next[targetIdx]
      if (!swapped) return prev
      next[targetIdx] = key
      next[idx] = swapped
      return next
    })
  }

  function handleResetDefaults() {
    setOptionalOrder(createDefaultOptionalOrder())
    setOptionalConfig(createDefaultOptionalConfig())
  }

  function handlePreviewSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
  }

  function isFieldRequired(key: InquiryFieldKey): boolean {
    if (key === 'fullName' || key === 'email' || key === 'message') return true
    return optionalConfig[key].required
  }

  return (
    <section
      aria-labelledby={headingId}
      data-inquiry-form-designer=""
      className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id={headingId} className="type-h2 text-ink">
              {t.heading}
            </h2>
            <span className="inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 type-caption font-medium text-brand">{summaryText}</span>
          </div>
          <p className="type-body text-ink-muted">{t.subheading}</p>
        </div>

        <Button type="button" variant="outline" size="sm" data-designer-reset="" className="min-h-11" onClick={handleResetDefaults}>
          {t.resetBtn}
        </Button>
      </div>

      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_390px]">
        <div className="min-w-0 space-y-5">
          <div className="space-y-2.5">
            <h3 className="type-h3 text-ink">{t.coreGroupHeading}</h3>
            <div className="space-y-2.5">
              {LOCKED_FIELD_KEYS.map((key) => {
                const fieldCopy = t.fields[key]
                return (
                  <div
                    key={key}
                    data-designer-field={key}
                    data-field-locked="true"
                    className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-3"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="type-body-strong text-ink">{fieldCopy.label}</span>
                        <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 type-caption font-medium text-ink-muted">
                          {t.lockedBadge}
                        </span>
                      </div>
                      <p className="type-caption text-ink-muted">{fieldCopy.desc}</p>
                    </div>

                    <div className="flex flex-wrap items-center gap-4">
                      <Checkbox
                        data-field-visible-toggle={key}
                        checked={true}
                        disabled={true}
                        label={t.visibleLabel}
                        aria-label={`${t.visibleLabel} ${fieldCopy.label}`}
                      />
                      <Switch
                        data-field-required-toggle={key}
                        checked={true}
                        disabled={true}
                        label={t.requiredLabel}
                        aria-label={`${t.requiredLabel} ${fieldCopy.label}`}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          <div className="space-y-2.5">
            <h3 className="type-h3 text-ink">{t.optionalGroupHeading}</h3>
            <div className="space-y-2.5">
              {optionalOrder.map((key, index) => {
                const fieldCopy = t.fields[key]
                const cfg = optionalConfig[key]
                return (
                  <div
                    key={key}
                    data-designer-field={key}
                    data-field-locked="false"
                    className={cn(
                      'ui-interactive flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border px-4 py-3',
                      cfg.enabled ? 'border-line-strong bg-surface' : 'border-line bg-canvas opacity-80',
                    )}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <span className="type-body-strong block text-ink">{fieldCopy.label}</span>
                      <p className="type-caption text-ink-muted">{fieldCopy.desc}</p>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <Checkbox
                        data-field-visible-toggle={key}
                        checked={cfg.enabled}
                        label={t.visibleLabel}
                        aria-label={`${t.visibleLabel} ${fieldCopy.label}`}
                        onCheckedChange={(checked) => handleToggleVisible(key, checked === true)}
                      />

                      <Switch
                        data-field-required-toggle={key}
                        checked={cfg.required}
                        disabled={!cfg.enabled}
                        label={t.requiredLabel}
                        aria-label={`${t.requiredLabel} ${fieldCopy.label}`}
                        onCheckedChange={(checked) => handleToggleRequired(key, checked)}
                      />

                      <div className="inline-flex items-center gap-1">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-field-move-up={key}
                          disabled={index === 0}
                          aria-label={`${t.moveUpLabelPrefix}${fieldCopy.label}`}
                          className="min-h-11 px-2.5"
                          onClick={() => handleMoveOptional(key, -1)}
                        >
                          <span aria-hidden="true">↑</span>
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-field-move-down={key}
                          disabled={index === optionalOrder.length - 1}
                          aria-label={`${t.moveDownLabelPrefix}${fieldCopy.label}`}
                          className="min-h-11 px-2.5"
                          onClick={() => handleMoveOptional(key, 1)}
                        >
                          <span aria-hidden="true">↓</span>
                        </Button>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </div>

        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="type-h3 text-ink">{t.previewHeading}</h3>
              <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 type-caption font-medium text-ink-muted">
                {t.previewWidthBadge}
              </span>
            </div>

            <fieldset className="inline-flex items-center gap-1 rounded-[var(--radius-control)] bg-surface-muted p-1">
              <legend className="sr-only">{t.previewLangLabel}</legend>
              <button
                type="button"
                data-preview-lang="zh-CN"
                aria-pressed={previewLang === 'zh-CN'}
                onClick={() => setPreviewLang('zh-CN')}
                className={cn(
                  'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[calc(var(--radius-control)-2px)] px-3 text-xs font-medium',
                  previewLang === 'zh-CN' ? 'bg-surface text-ink shadow-[var(--shadow-card)]' : 'text-ink-muted hover:text-ink',
                )}
              >
                {t.previewLangZh}
              </button>
              <button
                type="button"
                data-preview-lang="en"
                aria-pressed={previewLang === 'en'}
                onClick={() => setPreviewLang('en')}
                className={cn(
                  'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[calc(var(--radius-control)-2px)] px-3 text-xs font-medium',
                  previewLang === 'en' ? 'bg-surface text-ink shadow-[var(--shadow-card)]' : 'text-ink-muted hover:text-ink',
                )}
              >
                {t.previewLangEn}
              </button>
            </fieldset>
          </div>

          <div
            data-mobile-preview-frame=""
            data-preview-width="390"
            lang={previewLang}
            className="mx-auto w-full max-w-[390px] rounded-[var(--radius-card)] border border-line-strong bg-canvas p-4 shadow-[var(--shadow-card)]"
          >
            <div className="mb-3 flex items-center justify-between border-b border-line pb-2.5 type-caption text-ink-muted">
              <span className="font-medium text-ink">9:41</span>
              <span>390 px</span>
            </div>

            <form
              aria-labelledby={previewFormTitleId}
              noValidate
              onSubmit={handlePreviewSubmit}
              className="space-y-3.5 rounded-[var(--radius-control)] border border-line bg-surface p-4"
            >
              <div className="space-y-1">
                <h4 id={previewFormTitleId} className="type-h3 text-ink">
                  {previewCopy.previewStoreHeader}
                </h4>
                <p className="type-caption text-ink-muted">{previewCopy.previewSlaHint}</p>
                <p className="type-caption text-ink-subtle">{previewCopy.previewRequiredLegend}</p>
              </div>

              {previewSequence.map((fieldKey) => {
                const fCopy = previewCopy.fields[fieldKey]
                const req = isFieldRequired(fieldKey)
                const ctrlId = `${baseInputId}-preview-${fieldKey}`

                if (fieldKey === 'buyerType') {
                  return (
                    <fieldset key={fieldKey} data-preview-field="buyerType" data-preview-required={req ? 'true' : 'false'} className="space-y-2">
                      <legend className="type-body-strong flex flex-wrap items-center gap-1 text-ink">
                        <span>{fCopy.label}</span>
                        {req ? (
                          <span data-preview-required-mark="buyerType" aria-hidden="true" className="text-danger">
                            *
                          </span>
                        ) : (
                          <span className="type-caption font-normal text-ink-subtle">({previewCopy.previewOptionalTag})</span>
                        )}
                      </legend>
                      <div className="grid grid-cols-2 gap-2">
                        {BUYER_TYPE_KEYS.map((bKey) => (
                          <label
                            key={bKey}
                            className="ui-interactive inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink hover:border-line-strong"
                          >
                            <input type="radio" name="buyerType" value={bKey} required={req} defaultChecked={bKey === 'distributor'} className="shrink-0" />
                            <span className="min-w-0 [overflow-wrap:anywhere]">{previewCopy.buyerTypeOptions[bKey]}</span>
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  )
                }

                return (
                  <div key={fieldKey} data-preview-field={fieldKey} data-preview-required={req ? 'true' : 'false'} className="space-y-1">
                    <label htmlFor={ctrlId} className="type-body-strong flex flex-wrap items-center gap-1 text-ink">
                      <span>{fCopy.label}</span>
                      {req ? (
                        <span data-preview-required-mark={fieldKey} aria-hidden="true" className="text-danger">
                          *
                        </span>
                      ) : (
                        <span className="type-caption font-normal text-ink-subtle">({previewCopy.previewOptionalTag})</span>
                      )}
                    </label>

                    {fieldKey === 'message' ? (
                      <textarea
                        id={ctrlId}
                        name="message"
                        rows={3}
                        required={req}
                        placeholder={fCopy.placeholder}
                        className="ui-interactive min-h-24 w-full resize-y rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle focus-visible:border-brand"
                      />
                    ) : fieldKey === 'unit' ? (
                      <select
                        id={ctrlId}
                        name="unit"
                        required={req}
                        defaultValue="pieces"
                        className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink focus-visible:border-brand"
                      >
                        {UNIT_OPTION_KEYS.map((uKey) => (
                          <option key={uKey} value={uKey}>
                            {previewCopy.unitOptions[uKey]}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id={ctrlId}
                        name={fieldKey}
                        type={fieldKey === 'email' ? 'email' : 'text'}
                        inputMode={fieldKey === 'quantity' ? 'numeric' : fieldKey === 'targetPrice' ? 'decimal' : undefined}
                        autoComplete={fieldKey === 'fullName' ? 'name' : fieldKey === 'email' ? 'email' : undefined}
                        autoCorrect={fieldKey === 'email' ? 'off' : undefined}
                        autoCapitalize={fieldKey === 'email' ? 'none' : undefined}
                        spellCheck={fieldKey === 'email' ? false : undefined}
                        required={req}
                        placeholder={fCopy.placeholder}
                        className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle focus-visible:border-brand"
                      />
                    )}
                  </div>
                )
              })}

              <Button type="submit" className="min-h-11 w-full">
                {previewCopy.previewSubmitBtn}
              </Button>

              <p className="type-caption text-center text-ink-muted">{previewCopy.previewPrivacyNote}</p>
            </form>
          </div>
        </div>
      </div>
    </section>
  )
}
