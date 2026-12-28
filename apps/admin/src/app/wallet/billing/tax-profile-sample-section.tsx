'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { Input } from '@/components/ui/input'
import type { WalletBillingMessages } from './billing-history-section'
import {
  type BalanceMovement,
  type BillingAdjustmentEntry,
  type BillingTaxProfileInput,
  balanceRows,
  buildSampleStatementPlainText,
  formatBillingCents,
  formatIntegerCount,
  type MonthlyBillingSummary,
  type TaxProfileErrorCode,
  type UsageLineItem,
  type ValidatedBillingTaxProfile,
  validateTaxProfileInput,
} from './wallet-billing-model'

export interface TaxProfileSampleSectionProps {
  readonly locale: EnabledAdminLocale
  readonly copy: WalletBillingMessages
  readonly selectedPeriod: string
  readonly ledgerConnected: boolean
  readonly currency?: string
  readonly summary: MonthlyBillingSummary
  readonly usageItems: readonly UsageLineItem[]
  readonly adjustments: readonly BillingAdjustmentEntry[]
  readonly balances?: BalanceMovement | null
  readonly initialTaxProfile?: BillingTaxProfileInput | null
  readonly serverProfile?: boolean
  readonly onSaveTaxProfile?: (profile: ValidatedBillingTaxProfile) => void | Promise<void>
}

function resolveInitialValidatedProfile(initial: BillingTaxProfileInput | null | undefined): ValidatedBillingTaxProfile | null {
  if (!initial) return null
  const check = validateTaxProfileInput(initial)
  return check.ok ? check.profile : null
}

export function TaxProfileSampleSection({
  locale,
  copy,
  selectedPeriod,
  ledgerConnected,
  currency,
  summary,
  usageItems,
  adjustments,
  balances,
  initialTaxProfile = null,
  onSaveTaxProfile,
  serverProfile = false,
}: TaxProfileSampleSectionProps) {
  const baseId = useId()
  const taxSectionHeadingId = `${baseId}-tax-profile-heading`
  const sampleSectionHeadingId = `${baseId}-sample-statement-heading`
  const plainTextAreaId = `${baseId}-sample-plain-output`

  const initialValid = resolveInitialValidatedProfile(initialTaxProfile)

  const [legalTitle, setLegalTitle] = useState(initialTaxProfile?.legalTitle ?? '')
  const [taxId, setTaxId] = useState(initialTaxProfile?.taxId ?? '')
  const [billingEmail, setBillingEmail] = useState(initialTaxProfile?.billingEmail ?? '')
  const [addressPhone, setAddressPhone] = useState(initialTaxProfile?.addressPhone ?? '')
  const [bankAccountMasked, setBankAccountMasked] = useState(initialTaxProfile?.bankAccountMasked ?? '')

  const [addressMissing, setAddressMissing] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<'legalTitle' | 'taxId' | 'billingEmail', TaxProfileErrorCode>>>({})
  const [saveError, setSaveError] = useState<string | null>(null)
  const [savedNotice, setSavedNotice] = useState<string | null>(null)
  const [savingProfile, setSavingProfile] = useState(false)
  const [savedTaxProfile, setSavedTaxProfile] = useState<ValidatedBillingTaxProfile | null>(initialValid)

  const [exportStatusMessage, setExportStatusMessage] = useState<string | null>(null)
  const [showPlainTextFallback, setShowPlainTextFallback] = useState(false)

  const errorSummaryRef = useRef<HTMLDivElement>(null)

  const periodUsageItems = usageItems.filter((item) => item.period === selectedPeriod)
  const periodAdjustments = adjustments.filter((adj) => adj.period === selectedPeriod)

  const plainStatementText = buildSampleStatementPlainText({
    locale,
    period: selectedPeriod,
    summary,
    ledgerConnected,
    currency,
    taxProfile: savedTaxProfile,
    usageItems: periodUsageItems,
    adjustments: periodAdjustments,
    ...(balances ? { balances } : {}),
  })

  const handleTaxProfileSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (savingProfile) return

    const validation = validateTaxProfileInput({
      legalTitle,
      taxId,
      billingEmail,
      addressPhone,
      bankAccountMasked,
    })

    const noAddress = serverProfile && addressPhone.trim().length === 0
    setAddressMissing(noAddress)
    if (validation.ok && noAddress) {
      setSaveError(null)
      setSavedNotice(null)
      return
    }

    if (!validation.ok) {
      setFieldErrors(validation.errors)
      setSaveError(null)
      setSavedNotice(null)
      queueMicrotask(() => errorSummaryRef.current?.focus())
      return
    }

    setFieldErrors({})
    setSaveError(null)
    setSavedNotice(null)
    setSavingProfile(true)

    try {
      await onSaveTaxProfile?.(validation.profile)
      setSavedTaxProfile(validation.profile)
      setTaxId(validation.profile.taxId)
      setBillingEmail(validation.profile.billingEmail)
      setSavedNotice(serverProfile ? copy.taxProfile.serverSavedFeedback : copy.taxProfile.savedFeedback)
    } catch {
      setSaveError(copy.taxProfile.saveFailedError)
    } finally {
      setSavingProfile(false)
    }
  }

  const handleCopySampleStatement = async () => {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
        await navigator.clipboard.writeText(plainStatementText)
        setExportStatusMessage(copy.sample.copiedStatus)
        return
      }
      setShowPlainTextFallback(true)
      setExportStatusMessage(copy.sample.copyFallbackStatus)
    } catch {
      setShowPlainTextFallback(true)
      setExportStatusMessage(copy.sample.copyFallbackStatus)
    }
  }

  const handlePrintSampleStatement = () => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print()
    }
    setExportStatusMessage(copy.sample.printedStatus)
  }

  const errorEntries = (['legalTitle', 'taxId', 'billingEmail'] as const)
    .map((key) => (fieldErrors[key] ? copy.taxProfile.errors[fieldErrors[key]] : null))
    .filter((msg): msg is string => Boolean(msg))

  return (
    <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      {/* 左栏：开票主体资料预登记与结构化摘要 */}
      <section
        aria-labelledby={taxSectionHeadingId}
        className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1">
          <h2 id={taxSectionHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
            {copy.taxProfile.sectionTitle}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.taxProfile.sectionSubtitle}</p>
        </div>

        <form data-form="tax-profile" noValidate onSubmit={handleTaxProfileSubmit} className="min-w-0 space-y-4">
          {errorEntries.length > 0 ? (
            <div
              ref={errorSummaryRef}
              data-tax-error-summary=""
              role="alert"
              tabIndex={-1}
              className="space-y-1.5 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-danger"
            >
              <p className="type-body-strong">{copy.taxProfile.errorSummaryTitle}</p>
              <ul className="list-disc space-y-1 pl-5 type-caption">
                {errorEntries.map((msg) => (
                  <li key={msg}>{msg}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {saveError ? (
            <div
              data-tax-save-error=""
              role="alert"
              className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 type-body text-danger"
            >
              {saveError}
            </div>
          ) : null}

          {savedNotice ? (
            <p role="status" className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 type-body text-ok">
              {savedNotice}
            </p>
          ) : null}

          <Input
            name="legalTitle"
            type="text"
            autoComplete="organization"
            label={copy.taxProfile.legalTitleLabel}
            placeholder={copy.taxProfile.legalTitlePlaceholder}
            error={fieldErrors.legalTitle ? copy.taxProfile.errors[fieldErrors.legalTitle] : undefined}
            value={legalTitle}
            onChange={(e) => {
              setLegalTitle(e.target.value)
              if (fieldErrors.legalTitle) setFieldErrors((prev) => ({ ...prev, legalTitle: undefined }))
            }}
            required
          />

          <Input
            name="taxId"
            type="text"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            label={copy.taxProfile.taxIdLabel}
            placeholder={copy.taxProfile.taxIdPlaceholder}
            hint={copy.taxProfile.taxIdHint}
            error={fieldErrors.taxId ? copy.taxProfile.errors[fieldErrors.taxId] : undefined}
            value={taxId}
            onChange={(e) => {
              setTaxId(e.target.value)
              if (fieldErrors.taxId) setFieldErrors((prev) => ({ ...prev, taxId: undefined }))
            }}
            required
          />

          <Input
            name="billingEmail"
            type="email"
            autoComplete="email"
            label={copy.taxProfile.billingEmailLabel}
            placeholder={copy.taxProfile.billingEmailPlaceholder}
            error={fieldErrors.billingEmail ? copy.taxProfile.errors[fieldErrors.billingEmail] : undefined}
            value={billingEmail}
            onChange={(e) => {
              setBillingEmail(e.target.value)
              if (fieldErrors.billingEmail) setFieldErrors((prev) => ({ ...prev, billingEmail: undefined }))
            }}
            required
          />

          <Input
            name="addressPhone"
            type="text"
            autoComplete="street-address"
            label={serverProfile ? copy.taxProfile.addressRequiredLabel : copy.taxProfile.addressPhoneLabel}
            placeholder={copy.taxProfile.addressPhonePlaceholder}
            error={addressMissing ? copy.taxProfile.addressMissingError : undefined}
            value={addressPhone}
            required={serverProfile}
            onChange={(e) => {
              setAddressPhone(e.target.value)
              setAddressMissing(false)
            }}
          />

          {serverProfile ? null : (
            <Input
              name="bankAccountMasked"
              type="text"
              autoComplete="off"
              label={copy.taxProfile.bankAccountLabel}
              placeholder={copy.taxProfile.bankAccountPlaceholder}
              value={bankAccountMasked}
              onChange={(e) => setBankAccountMasked(e.target.value)}
            />
          )}

          <Button type="submit" disabled={savingProfile} className="min-h-11 w-full sm:w-auto">
            {savingProfile ? copy.taxProfile.savingBtn : serverProfile ? copy.taxProfile.serverSaveBtn : copy.taxProfile.saveBtn}
          </Button>
        </form>

        {/* 开票主体结构化预览（严格不编造未审定税率与税票号） */}
        <div data-section="tax-profile-preview" className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="type-h3 text-ink">{copy.taxProfile.previewTitle}</h3>
            <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-0.5 type-caption font-medium text-warn">
              {copy.taxProfile.previewPendingBadge}
            </span>
          </div>

          <div className="space-y-2">
            <DataRow label={copy.taxProfile.legalTitleLabel} value={savedTaxProfile ? savedTaxProfile.legalTitle : copy.taxProfile.previewUnconfigured} />
            <DataRow label={copy.taxProfile.taxIdLabel} value={savedTaxProfile ? savedTaxProfile.taxId : copy.taxProfile.previewUnconfigured} />
            <DataRow label={copy.taxProfile.billingEmailLabel} value={savedTaxProfile ? savedTaxProfile.billingEmail : copy.taxProfile.previewUnconfigured} />
            {savedTaxProfile?.addressPhone ? (
              <DataRow label={serverProfile ? copy.taxProfile.addressRequiredLabel : copy.taxProfile.addressPhoneLabel} value={savedTaxProfile.addressPhone} />
            ) : null}
            {savedTaxProfile?.bankAccountMasked ? <DataRow label={copy.taxProfile.bankAccountLabel} value={savedTaxProfile.bankAccountMasked} /> : null}
            <DataRow label={copy.taxProfile.previewTaxPolicyLabel} value={copy.taxProfile.previewTaxPolicyValue} />
          </div>
        </div>
      </section>

      {/* 右栏：非税务对账样票预览、单笔明细、只读调整分录与复制/打印导出 */}
      <section
        aria-labelledby={sampleSectionHeadingId}
        data-section="sample-statement-preview"
        className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id={sampleSectionHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.sample.sectionTitle}
            </h2>
            <span
              data-sample-watermark=""
              className="inline-flex rounded-[var(--radius-pill)] border border-warn/30 bg-warn-soft px-3 py-1 type-caption font-semibold text-warn"
            >
              {copy.sample.watermarkBadge}
            </span>
          </div>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.sample.sectionSubtitle}</p>
        </div>

        {/* 样票头部对账元数据 */}
        <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          <DataRow label={copy.sample.sampleRefLabel} value={`SAMPLE-${selectedPeriod}`} />
          <DataRow label={copy.sample.officialTaxNoLabel} value={copy.sample.officialTaxNoValue} />
          <DataRow label={copy.sample.periodLabel} value={selectedPeriod} />
          <DataRow label={copy.sample.entityLabel} value={savedTaxProfile ? savedTaxProfile.legalTitle : copy.sample.entityFallback} />
          <DataRow label={copy.sample.taxIdLabel} value={savedTaxProfile ? savedTaxProfile.taxId : copy.sample.taxIdFallback} />
          <DataRow
            label={copy.summary.netSettlementLabel}
            value={ledgerConnected ? formatBillingCents(summary.netSettlementCents, locale, currency) : copy.summary.unconnectedValue}
          />
        </div>

        {/* 单笔按量与第三方按次费用明细 */}
        <div data-section="usage-line-items" className="space-y-2.5">
          <h3 className="type-h3 text-ink">{copy.sample.usageHeading}</h3>
          {periodUsageItems.length === 0 ? (
            <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-3 type-caption text-ink-muted">
              {copy.sample.usageEmpty}
            </p>
          ) : (
            <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
              {periodUsageItems.map((item) => (
                <li key={item.shortId} className="flex flex-wrap items-start justify-between gap-2 px-3.5 py-3">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="type-body-strong text-ink [overflow-wrap:anywhere]">
                      {item.modelOrChannel} <span className="type-caption font-normal text-ink-muted">({item.shortId})</span>
                    </p>
                    <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                      {item.occurredAt} · {item.unitRateNote}
                      {item.tokensCount !== null ? ` · ${formatIntegerCount(item.tokensCount, locale)} ${copy.sample.tokensUnit}` : ''}
                    </p>
                    <p className="type-caption text-ink-muted">
                      {copy.sample.taskRefPrefix}
                      {item.taskShortRef}
                    </p>
                  </div>
                  <span className="whitespace-nowrap type-body-strong text-ink">{formatBillingCents(item.amountCents, locale, currency)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {balances ? (
          <dl data-section="statement-balances" className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
            {balanceRows(balances, locale).map(([label, cents]) => (
              <div key={label} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2">
                <dt className="type-caption text-ink-muted">{label}</dt>
                <dd className="whitespace-nowrap type-body-strong tabular-nums text-ink">{formatBillingCents(cents, locale, currency)}</dd>
              </div>
            ))}
          </dl>
        ) : null}

        {/* 只读账务调整与冲抵分录 */}
        <div data-section="adjustment-entries" className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="type-h3 text-ink">{copy.sample.adjustmentsHeading}</h3>
            <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 type-caption font-medium text-ink-muted">
              {copy.sample.adjustmentsReadonlyBadge}
            </span>
          </div>
          {periodAdjustments.length === 0 ? (
            <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-3 type-caption text-ink-muted">
              {copy.sample.adjustmentsEmpty}
            </p>
          ) : (
            <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
              {periodAdjustments.map((adj) => (
                <li key={adj.shortId} className="flex flex-wrap items-start justify-between gap-2 px-3.5 py-3">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="type-body text-ink [overflow-wrap:anywhere]">{adj.reason}</p>
                    <p className="type-caption text-ink-muted">
                      {adj.shortId} · {adj.recordedAt}
                    </p>
                  </div>
                  <span className="whitespace-nowrap type-body-strong text-ink">{formatBillingCents(adj.deltaCents, locale, currency)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* 复制与打印导出操作栏 */}
        <div className="flex flex-wrap items-center gap-3 pt-1 print:hidden">
          <Button type="button" variant="outline" data-action="copy-sample-statement" onClick={handleCopySampleStatement} className="min-h-11">
            {copy.sample.copyBtn}
          </Button>
          <Button type="button" variant="outline" data-action="print-sample-statement" onClick={handlePrintSampleStatement} className="min-h-11">
            {copy.sample.printBtn}
          </Button>
        </div>

        {exportStatusMessage ? (
          <p
            data-sample-export-status=""
            role="status"
            className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-2.5 type-caption text-ink"
          >
            {exportStatusMessage}
          </p>
        ) : null}

        {showPlainTextFallback ? (
          <div className="space-y-1.5">
            <label htmlFor={plainTextAreaId} className="type-body-strong text-ink">
              {copy.sample.plainTextLabel}
            </label>
            <textarea
              id={plainTextAreaId}
              readOnly
              rows={7}
              value={plainStatementText}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas p-3 font-mono text-xs text-ink"
            />
          </div>
        ) : null}
      </section>
    </div>
  )
}
