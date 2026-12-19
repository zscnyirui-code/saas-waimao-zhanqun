'use client'

import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  extractRedactedReceiptRef,
  type PageMetaMessages,
  SEO_DESCRIPTION_RECOMMENDED_MAX,
  SEO_TEMPLATE_MAX_LENGTH,
  type SeoEditLocale,
  type SiteSeoLocaleTemplate,
  validateSiteSeoTemplateDraft,
} from './page-meta-model'

export type SiteSeoSaveReceipt =
  | { readonly kind: 'persisted'; readonly receiptRef: string | null }
  | { readonly kind: 'degraded'; readonly status: number }
  | { readonly kind: 'error'; readonly status: string }

export interface SiteSeoTemplateCardProps {
  readonly copy: PageMetaMessages['siteTemplate']
  readonly editLocale: SeoEditLocale
  readonly localeBadgeLabel: string
  readonly siteApiId: string
  readonly siteDisplayRef: string
  readonly value: SiteSeoLocaleTemplate
  readonly confirmedFacts?: readonly string[]
  readonly receipt: SiteSeoSaveReceipt | null
  readonly onChange: (patch: Partial<SiteSeoLocaleTemplate>) => void
  readonly onReceiptChange: (next: SiteSeoSaveReceipt | null) => void
}

export function SiteSeoTemplateCard({
  copy,
  editLocale,
  localeBadgeLabel,
  siteApiId,
  siteDisplayRef,
  value,
  confirmedFacts,
  receipt,
  onChange,
  onReceiptChange,
}: SiteSeoTemplateCardProps) {
  const [templateError, setTemplateError] = useState<string | null>(null)
  const [defaultDescError, setDefaultDescError] = useState<string | null>(null)
  const [claimAlerts, setClaimAlerts] = useState<readonly string[]>([])
  const [saving, setSaving] = useState(false)

  const templateInputRef = useRef<HTMLInputElement | null>(null)
  const defaultDescRef = useRef<HTMLTextAreaElement | null>(null)

  function resolveTemplateErrorText(code: 'REQUIRED' | 'TOO_LONG' | 'MISSING_PAGE_TOKEN' | null): string | null {
    if (code === 'REQUIRED') return copy.errors.templateRequired
    if (code === 'TOO_LONG') return copy.errors.templateTooLong
    if (code === 'MISSING_PAGE_TOKEN') return copy.errors.templateMissingPlaceholder
    return null
  }

  function resolveDefaultDescErrorText(code: 'TOO_LONG' | null): string | null {
    if (code === 'TOO_LONG') return copy.errors.defaultDescTooLong
    return null
  }

  function appendPlaceholder(placeholder: '{{pageTitle}}' | '{{siteName}}') {
    if (value.titleTemplate.includes(placeholder)) {
      templateInputRef.current?.focus()
      return
    }
    const separator = value.titleTemplate.trim().length > 0 ? ' | ' : ''
    const nextTemplate = `${value.titleTemplate}${separator}${placeholder}`
    onChange({ titleTemplate: nextTemplate })
    const recheck = validateSiteSeoTemplateDraft({
      titleTemplate: nextTemplate,
      defaultDescription: value.defaultDescription,
      confirmedFacts,
    })
    if (!recheck.templateErrorCode) setTemplateError(null)
    if (recheck.unverifiedClaims.length === 0) setClaimAlerts([])
    templateInputRef.current?.focus()
  }

  async function submitSiteTemplate() {
    const check = validateSiteSeoTemplateDraft({
      titleTemplate: value.titleTemplate,
      defaultDescription: value.defaultDescription,
      confirmedFacts,
    })

    const nextTplError = resolveTemplateErrorText(check.templateErrorCode)
    const nextDescError = resolveDefaultDescErrorText(check.defaultDescErrorCode)
    setTemplateError(nextTplError)
    setDefaultDescError(nextDescError)
    setClaimAlerts(check.unverifiedClaims)

    if (!check.valid) {
      onReceiptChange(null)
      if (nextTplError) {
        templateInputRef.current?.focus()
      } else if (nextDescError) {
        defaultDescRef.current?.focus()
      }
      return
    }

    setSaving(true)
    onReceiptChange(null)
    try {
      const response = await fetch(`/api/sites/${encodeURIComponent(siteApiId)}/settings/seo`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          locale: editLocale,
          titleTemplate: value.titleTemplate.trim(),
          defaultDescription: value.defaultDescription.trim(),
        }),
      })

      if (response.status === 404 || response.status === 501) {
        onReceiptChange({ kind: 'degraded', status: response.status })
        return
      }

      if (!response.ok) {
        onReceiptChange({ kind: 'error', status: String(response.status) })
        return
      }

      let payload: unknown = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      onReceiptChange({
        kind: 'persisted',
        receiptRef: extractRedactedReceiptRef(payload, 'SREV'),
      })
    } catch {
      onReceiptChange({ kind: 'error', status: 'NETWORK_ERR' })
    } finally {
      setSaving(false)
    }
  }

  function handleFormSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void submitSiteTemplate()
  }

  return (
    <section
      aria-labelledby="site-seo-template-heading"
      className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <form
        data-seo-form="site-seo-template"
        aria-labelledby="site-seo-template-heading"
        method="POST"
        action="#"
        noValidate
        onSubmit={handleFormSubmit}
        className="min-w-0 space-y-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id="site-seo-template-heading" className="type-h3 text-ink [overflow-wrap:anywhere]">
              {copy.heading}
            </h2>
            <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">{copy.subtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-1 font-mono text-ink-muted">
              {copy.siteRefLabel}: {siteDisplayRef}
            </span>
            <span className="inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-1 font-medium text-brand">{localeBadgeLabel}</span>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="site-title-template" className="text-sm font-medium text-ink">
                {copy.templateLabel}
              </label>
              <span
                className={`text-xs tabular-nums ${value.titleTemplate.trim().length > SEO_TEMPLATE_MAX_LENGTH ? 'font-medium text-warn' : 'text-ink-muted'}`}
              >
                {value.titleTemplate.length} / {SEO_TEMPLATE_MAX_LENGTH}
              </span>
            </div>
            <p id="site-title-template-hint" className="text-xs text-ink-muted [overflow-wrap:anywhere]">
              {copy.templateHint}
            </p>
            <input
              ref={templateInputRef}
              id="site-title-template"
              name="titleTemplate"
              data-seo-field="titleTemplate"
              type="text"
              required
              value={value.titleTemplate}
              onChange={(event) => {
                const nextVal = event.target.value
                onChange({ titleTemplate: nextVal })
                if (templateError) {
                  const recheck = validateSiteSeoTemplateDraft({
                    titleTemplate: nextVal,
                    defaultDescription: value.defaultDescription,
                    confirmedFacts,
                  })
                  if (!recheck.templateErrorCode) setTemplateError(null)
                }
                if (claimAlerts.length > 0) {
                  const recheck = validateSiteSeoTemplateDraft({
                    titleTemplate: nextVal,
                    defaultDescription: value.defaultDescription,
                    confirmedFacts,
                  })
                  if (recheck.unverifiedClaims.length === 0) setClaimAlerts([])
                }
              }}
              onBlur={() => {
                const check = validateSiteSeoTemplateDraft({
                  titleTemplate: value.titleTemplate,
                  defaultDescription: value.defaultDescription,
                  confirmedFacts,
                })
                setTemplateError(resolveTemplateErrorText(check.templateErrorCode))
              }}
              aria-invalid={templateError ? 'true' : 'false'}
              aria-describedby={templateError ? 'site-title-template-hint site-title-template-error' : 'site-title-template-hint'}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 font-mono text-sm text-ink aria-invalid:border-danger"
            />
            {templateError ? (
              <p id="site-title-template-error" data-seo-error="titleTemplate" role="alert" className="text-xs text-danger">
                {templateError}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={() => appendPlaceholder('{{pageTitle}}')}>
                {copy.insertPageTitle}
              </Button>
              <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={() => appendPlaceholder('{{siteName}}')}>
                {copy.insertSiteName}
              </Button>
            </div>
          </div>

          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="site-default-description" className="text-sm font-medium text-ink">
                {copy.defaultDescLabel}
              </label>
              <span
                className={`text-xs tabular-nums ${
                  value.defaultDescription.trim().length > SEO_DESCRIPTION_RECOMMENDED_MAX ? 'font-medium text-warn' : 'text-ink-muted'
                }`}
              >
                {value.defaultDescription.length} / {SEO_DESCRIPTION_RECOMMENDED_MAX}
              </span>
            </div>
            <p id="site-default-description-hint" className="text-xs text-ink-muted [overflow-wrap:anywhere]">
              {copy.defaultDescHint}
            </p>
            <textarea
              ref={defaultDescRef}
              id="site-default-description"
              name="defaultDescription"
              data-seo-field="defaultDescription"
              value={value.defaultDescription}
              onChange={(event) => {
                const nextVal = event.target.value
                onChange({ defaultDescription: nextVal })
                if (defaultDescError) {
                  const recheck = validateSiteSeoTemplateDraft({
                    titleTemplate: value.titleTemplate,
                    defaultDescription: nextVal,
                    confirmedFacts,
                  })
                  if (!recheck.defaultDescErrorCode) setDefaultDescError(null)
                }
                if (claimAlerts.length > 0) {
                  const recheck = validateSiteSeoTemplateDraft({
                    titleTemplate: value.titleTemplate,
                    defaultDescription: nextVal,
                    confirmedFacts,
                  })
                  if (recheck.unverifiedClaims.length === 0) setClaimAlerts([])
                }
              }}
              onBlur={() => {
                const check = validateSiteSeoTemplateDraft({
                  titleTemplate: value.titleTemplate,
                  defaultDescription: value.defaultDescription,
                  confirmedFacts,
                })
                setDefaultDescError(resolveDefaultDescErrorText(check.defaultDescErrorCode))
              }}
              aria-invalid={defaultDescError ? 'true' : 'false'}
              aria-describedby={defaultDescError ? 'site-default-description-hint site-default-description-error' : 'site-default-description-hint'}
              className="ui-interactive min-h-24 w-full resize-y rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink aria-invalid:border-danger"
            />
            {defaultDescError ? (
              <p id="site-default-description-error" data-seo-error="defaultDescription" role="alert" className="text-xs text-danger">
                {defaultDescError}
              </p>
            ) : null}
          </div>
        </div>

        {claimAlerts.length > 0 ? (
          <div
            data-seo-error="site-claim-guard"
            role="alert"
            className="space-y-1 rounded-[var(--radius-control)] border border-danger bg-danger-soft p-3 text-xs text-danger"
          >
            <p className="font-medium">{copy.errors.claimGuardTitle}</p>
            <p className="[overflow-wrap:anywhere]">
              {copy.errors.claimGuardPrefix}
              {claimAlerts.join(', ')}
            </p>
          </div>
        ) : null}

        {receipt?.kind === 'persisted' ? (
          <div
            data-seo-receipt="site-persisted"
            role="status"
            className="space-y-1 rounded-[var(--radius-control)] border border-ok bg-ok-soft p-3.5 text-xs text-ok"
          >
            <p className="font-medium">{copy.receipts.persistedTitle}</p>
            <p className="text-ink [overflow-wrap:anywhere]">{copy.receipts.persistedBody}</p>
            {receipt.receiptRef ? (
              <p className="font-mono text-ink-muted">
                {copy.receipts.revisionLabel}
                {receipt.receiptRef}
              </p>
            ) : null}
          </div>
        ) : null}

        {receipt?.kind === 'degraded' ? (
          <div
            data-seo-receipt="site-degraded"
            role="status"
            className="space-y-1 rounded-[var(--radius-control)] border border-warn bg-warn-soft p-3.5 text-xs text-warn"
          >
            <p className="font-medium">{copy.receipts.degradedTitle}</p>
            <p className="text-ink [overflow-wrap:anywhere]">{copy.receipts.degradedBody.replace('{status}', String(receipt.status))}</p>
          </div>
        ) : null}

        {receipt?.kind === 'error' ? (
          <div
            data-seo-receipt="site-error"
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger bg-danger-soft p-3.5 text-xs text-danger"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-medium">{copy.receipts.errorTitle}</p>
              <p className="text-ink [overflow-wrap:anywhere]">{copy.receipts.errorBody.replace('{status}', receipt.status)}</p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-seo-action="retry-site-seo"
              disabled={saving}
              className="min-h-11"
              onClick={() => void submitSiteTemplate()}
            >
              {copy.retryAction}
            </Button>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" data-seo-action="save-site-seo" disabled={saving} aria-busy={saving ? 'true' : undefined} className="min-h-11">
            {saving ? copy.savingAction : copy.saveAction}
          </Button>
        </div>
      </form>
    </section>
  )
}
