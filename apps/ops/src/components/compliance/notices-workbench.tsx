'use client'

import Link from 'next/link'
import { type FormEvent, useId, useRef, useState } from 'react'
import { type BadgeTone, ResponsiveTable, StatusBadge } from '../workbench/primitives'
import {
  createPlatformNotice,
  formatComplianceUtc8DateTimeLocalInput,
  formatComplianceUtc8Window,
  type PlatformNoticeAudienceScope,
  type PlatformNoticeCategory,
  type PlatformNoticeDeliveryMode,
  type PlatformNoticeErrorCode,
  type PlatformNoticeFieldKey,
  type PlatformNoticePlanTier,
  type PlatformNoticeRecord,
  type PlatformNoticeRegionCode,
  type PlatformNoticeStatus,
  parseComplianceUtc8InputToIso,
  sanitizeMerchantNoticePreviewText,
} from './compliance-model'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'

export interface PlatformNoticesWorkbenchProps {
  readonly locale: string
  readonly viewState?: 'loading' | 'empty' | 'error' | null
  readonly isLiveConnected?: boolean
  readonly initialNotices?: readonly PlatformNoticeRecord[]
  readonly nowProvider?: () => number
  readonly onRetryLoad?: () => void
  readonly onNoticeCreated?: (notice: PlatformNoticeRecord) => void
}

const STATUS_BADGE_TONE: Record<PlatformNoticeStatus, BadgeTone> = {
  SCHEDULED: 'warn',
  PUBLISHED: 'ok',
}

const CATEGORY_BADGE_TONE: Record<PlatformNoticeCategory, BadgeTone> = {
  SCHEDULED_MAINTENANCE: 'info',
  POLICY_UPDATE: 'neutral',
  SECURITY_ADVISORY: 'warn',
}

export function PlatformNoticesWorkbench({
  locale,
  viewState,
  isLiveConnected = false,
  initialNotices,
  nowProvider,
  onRetryLoad,
  onNoticeCreated,
}: PlatformNoticesWorkbenchProps) {
  const isEn = locale === 'en'
  const copy = isEn ? enCopy : zhCopy
  const getNowMs = () => (nowProvider ? nowProvider() : Date.now())

  const [notices, setNotices] = useState<readonly PlatformNoticeRecord[]>(() => initialNotices ?? [])
  const [category, setCategory] = useState<PlatformNoticeCategory>('SCHEDULED_MAINTENANCE')
  const [audienceScope, setAudienceScope] = useState<PlatformNoticeAudienceScope>('ALL_TENANTS')
  const [planTier, setPlanTier] = useState<PlatformNoticePlanTier>('ENTERPRISE')
  const [regionCode, setRegionCode] = useState<PlatformNoticeRegionCode>('SEA_MY_SG')
  const [deliveryMode, setDeliveryMode] = useState<PlatformNoticeDeliveryMode>('SCHEDULE_WINDOW')
  const [effectiveStartInput, setEffectiveStartInput] = useState<string>(() => formatComplianceUtc8DateTimeLocalInput(getNowMs() + 24 * 60 * 60 * 1000))
  const [effectiveEndInput, setEffectiveEndInput] = useState<string>(() => formatComplianceUtc8DateTimeLocalInput(getNowMs() + 26 * 60 * 60 * 1000))
  const [titleZh, setTitleZh] = useState<string>('')
  const [bodyZh, setBodyZh] = useState<string>('')
  const [titleEn, setTitleEn] = useState<string>('')
  const [bodyEn, setBodyEn] = useState<string>('')
  const [previewLang, setPreviewLang] = useState<'zh-CN' | 'en'>(() => (isEn ? 'en' : 'zh-CN'))
  const [errorState, setErrorState] = useState<{ readonly code: PlatformNoticeErrorCode; readonly field: PlatformNoticeFieldKey } | null>(null)

  const formHeadingId = useId()
  const categoryId = useId()
  const scopeId = useId()
  const tierId = useId()
  const regionId = useId()
  const deliveryId = useId()
  const startId = useId()
  const endId = useId()
  const windowHintId = useId()
  const titleZhId = useId()
  const bodyZhId = useId()
  const titleEnId = useId()
  const bodyEnId = useId()
  const errorAlertId = useId()

  const tierRef = useRef<HTMLSelectElement>(null)
  const regionRef = useRef<HTMLSelectElement>(null)
  const startRef = useRef<HTMLInputElement>(null)
  const endRef = useRef<HTMLInputElement>(null)
  const titleZhRef = useRef<HTMLInputElement>(null)
  const bodyZhRef = useRef<HTMLTextAreaElement>(null)
  const titleEnRef = useRef<HTMLInputElement>(null)
  const bodyEnRef = useRef<HTMLTextAreaElement>(null)

  if (viewState === 'loading') {
    return (
      <div data-ops-extended-section="notices" className="space-y-4">
        <section
          data-ops-state="loading"
          aria-busy="true"
          className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 text-xs text-ink-muted">
              <progress aria-label={copy.notices.tristate.loadingLabel} className="h-2 w-28 accent-brand" />
              <span>{copy.notices.tristate.loadingLabel}</span>
            </div>
            <Link
              href="/"
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.common.backToOverview}
            </Link>
          </div>
          <div className="mt-5 space-y-3">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                data-ops-skeleton=""
                aria-hidden="true"
                className="flex items-center justify-between gap-4 rounded-[var(--radius-control)] border border-line p-4"
              >
                <div className="h-4 w-1/3 rounded bg-surface-muted motion-safe:animate-pulse" />
                <div className="h-4 w-1/4 rounded bg-surface-muted motion-safe:animate-pulse" />
                <div className="h-4 w-20 rounded bg-surface-muted motion-safe:animate-pulse" />
              </div>
            ))}
          </div>
        </section>
      </div>
    )
  }

  if (viewState === 'error') {
    return (
      <div data-ops-extended-section="notices" className="space-y-4">
        <section data-ops-state="error" className="rounded-[var(--radius-card)] border border-danger/25 bg-surface p-6 shadow-[var(--shadow-card)]">
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-sm text-danger">
            {copy.notices.tristate.errorMessage}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              data-ops-action="retry"
              onClick={() => {
                if (onRetryLoad) {
                  onRetryLoad()
                } else if (typeof window !== 'undefined') {
                  window.location.reload()
                }
              }}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.common.reload}
            </button>
            <Link
              href="/"
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.common.backToOverview}
            </Link>
          </div>
        </section>
      </div>
    )
  }

  if (viewState === 'empty') {
    return (
      <section
        data-ops-extended-section="notices"
        data-ops-state="empty"
        className="rounded-[var(--radius-card)] border border-line bg-surface px-6 py-10 text-center shadow-[var(--shadow-card)]"
      >
        <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-3 py-1 text-xs font-medium text-ink-muted">
          {isLiveConnected ? (isEn ? 'Live DB' : '真库已连接') : copy.common.pendingTag}
        </span>
        <h2 className="mt-3 text-base font-semibold text-ink">{copy.notices.tristate.emptyTitle}</h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-ink-muted">{copy.notices.tristate.emptyBody}</p>
        <div className="mt-5">
          <Link
            href="/"
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.common.backToOverview}
          </Link>
        </div>
      </section>
    )
  }

  const formatAudienceSummary = (scope: PlatformNoticeAudienceScope, tier: PlatformNoticePlanTier | null, region: PlatformNoticeRegionCode | null): string => {
    if (scope === 'PLAN_TIER' && tier) {
      return `${copy.notices.scopes.PLAN_TIER} · ${copy.notices.planTiers[tier]}`
    }
    if (scope === 'REGION' && region) {
      return `${copy.notices.scopes.REGION} · ${copy.notices.regions[region]}`
    }
    return copy.notices.scopes.ALL_TENANTS
  }

  const clearFieldError = (field: PlatformNoticeFieldKey) => {
    if (errorState?.field === field) {
      setErrorState(null)
    }
  }

  const focusField = (field: PlatformNoticeFieldKey) => {
    switch (field) {
      case 'audienceTarget':
        if (audienceScope === 'PLAN_TIER') tierRef.current?.focus()
        else regionRef.current?.focus()
        break
      case 'effectiveStart':
        startRef.current?.focus()
        break
      case 'effectiveEnd':
        endRef.current?.focus()
        break
      case 'titleZh':
        titleZhRef.current?.focus()
        break
      case 'bodyZh':
        bodyZhRef.current?.focus()
        break
      case 'titleEn':
        titleEnRef.current?.focus()
        break
      case 'bodyEn':
        bodyEnRef.current?.focus()
        break
    }
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const result = createPlatformNotice({
      category,
      audienceScope,
      planTier: audienceScope === 'PLAN_TIER' ? planTier : null,
      regionCode: audienceScope === 'REGION' ? regionCode : null,
      deliveryMode,
      effectiveStartInput,
      effectiveEndInput,
      titleZh,
      bodyZh,
      titleEn,
      bodyEn,
      nowMs: getNowMs(),
    })

    if (!result.ok) {
      setErrorState({ code: result.errorCode, field: result.field })
      focusField(result.field)
      return
    }

    setErrorState(null)
    setNotices((prev) => [result.record, ...prev])
    onNoticeCreated?.(result.record)
    setTitleZh('')
    setBodyZh('')
    setTitleEn('')
    setBodyEn('')
  }

  const parsedStartIso = parseComplianceUtc8InputToIso(effectiveStartInput)
  const parsedEndIso = parseComplianceUtc8InputToIso(effectiveEndInput)
  const previewWindowUtc8 = parsedStartIso && parsedEndIso ? formatComplianceUtc8Window(parsedStartIso, parsedEndIso) : '—'

  const rawPreviewTitle = previewLang === 'en' ? titleEn.trim() : titleZh.trim()
  const rawPreviewBody = previewLang === 'en' ? bodyEn.trim() : bodyZh.trim()
  const safePreviewTitle = rawPreviewTitle ? sanitizeMerchantNoticePreviewText(rawPreviewTitle) : copy.notices.preview.emptyTitlePlaceholder
  const safePreviewBody = rawPreviewBody ? sanitizeMerchantNoticePreviewText(rawPreviewBody) : copy.notices.preview.emptyBodyPlaceholder

  const queueRows = notices.map((item) => ({
    id: item.noticeCode,
    cells: [
      <span key="code" className="font-mono text-xs font-semibold text-ink">
        {item.noticeCode}
      </span>,
      <div key="cat" className="space-y-1">
        <StatusBadge tone={CATEGORY_BADGE_TONE[item.category]}>{copy.notices.categories[item.category]}</StatusBadge>
        <p className="font-medium text-ink">{isEn ? item.titleEn : item.titleZh}</p>
      </div>,
      <span key="aud" className="text-xs text-ink">
        {formatAudienceSummary(item.audienceScope, item.planTier, item.regionCode)}
      </span>,
      <span key="win" className="font-mono text-xs text-ink">
        {item.effectiveWindowUtc8}
      </span>,
      <span key="status" data-notice-status={item.status}>
        <StatusBadge tone={STATUS_BADGE_TONE[item.status]}>{copy.notices.statuses[item.status]}</StatusBadge>
      </span>,
    ],
  }))

  return (
    <div data-ops-extended-section="notices" className="space-y-5">
      <header className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone="info">{copy.notices.header.badge}</StatusBadge>
              <span className="text-xs text-ink-muted">{copy.common.timezoneNote}</span>
            </div>
            <h2 className="text-base font-semibold text-ink">{copy.notices.header.title}</h2>
            <p className="max-w-3xl text-xs leading-5 text-ink-muted">{copy.notices.header.subtitle}</p>
          </div>
          <Link
            href="/"
            className="ui-interactive ui-press-outline inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.common.backToOverview}
          </Link>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <form
          data-notices-composer-form=""
          method="post"
          aria-labelledby={formHeadingId}
          onSubmit={handleSubmit}
          noValidate
          className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <h3 id={formHeadingId} className="text-sm font-semibold text-ink">
            {copy.notices.composer.heading}
          </h3>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={categoryId} className="block text-xs font-medium text-ink-muted">
                {copy.notices.composer.categoryLabel}
              </label>
              <select
                id={categoryId}
                name="category"
                value={category}
                onChange={(event) => {
                  const val = event.target.value
                  if (val === 'SCHEDULED_MAINTENANCE' || val === 'POLICY_UPDATE' || val === 'SECURITY_ADVISORY') {
                    setCategory(val)
                  }
                }}
                className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                <option value="SCHEDULED_MAINTENANCE">{copy.notices.categories.SCHEDULED_MAINTENANCE}</option>
                <option value="POLICY_UPDATE">{copy.notices.categories.POLICY_UPDATE}</option>
                <option value="SECURITY_ADVISORY">{copy.notices.categories.SECURITY_ADVISORY}</option>
              </select>
            </div>

            <div>
              <label htmlFor={scopeId} className="block text-xs font-medium text-ink-muted">
                {copy.notices.composer.audienceScopeLabel}
              </label>
              <select
                id={scopeId}
                name="audienceScope"
                value={audienceScope}
                onChange={(event) => {
                  const val = event.target.value
                  if (val === 'ALL_TENANTS' || val === 'PLAN_TIER' || val === 'REGION') {
                    setAudienceScope(val)
                    clearFieldError('audienceTarget')
                  }
                }}
                className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                <option value="ALL_TENANTS">{copy.notices.scopes.ALL_TENANTS}</option>
                <option value="PLAN_TIER">{copy.notices.scopes.PLAN_TIER}</option>
                <option value="REGION">{copy.notices.scopes.REGION}</option>
              </select>
            </div>
          </div>

          {audienceScope === 'PLAN_TIER' ? (
            <div>
              <label htmlFor={tierId} className="block text-xs font-medium text-ink-muted">
                {copy.notices.composer.planTierLabel}
              </label>
              <select
                ref={tierRef}
                id={tierId}
                name="planTier"
                value={planTier}
                onChange={(event) => {
                  const val = event.target.value
                  if (val === 'STARTER' || val === 'GROWTH' || val === 'ENTERPRISE') {
                    setPlanTier(val)
                    clearFieldError('audienceTarget')
                  }
                }}
                className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                <option value="STARTER">{copy.notices.planTiers.STARTER}</option>
                <option value="GROWTH">{copy.notices.planTiers.GROWTH}</option>
                <option value="ENTERPRISE">{copy.notices.planTiers.ENTERPRISE}</option>
              </select>
            </div>
          ) : null}

          {audienceScope === 'REGION' ? (
            <div>
              <label htmlFor={regionId} className="block text-xs font-medium text-ink-muted">
                {copy.notices.composer.regionCodeLabel}
              </label>
              <select
                ref={regionRef}
                id={regionId}
                name="regionCode"
                value={regionCode}
                onChange={(event) => {
                  const val = event.target.value
                  if (val === 'SEA_MY_SG' || val === 'EU_EEA' || val === 'NA_US_CA' || val === 'GLOBAL_EDGE') {
                    setRegionCode(val)
                    clearFieldError('audienceTarget')
                  }
                }}
                className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                <option value="SEA_MY_SG">{copy.notices.regions.SEA_MY_SG}</option>
                <option value="EU_EEA">{copy.notices.regions.EU_EEA}</option>
                <option value="NA_US_CA">{copy.notices.regions.NA_US_CA}</option>
                <option value="GLOBAL_EDGE">{copy.notices.regions.GLOBAL_EDGE}</option>
              </select>
            </div>
          ) : null}

          <div>
            <label htmlFor={deliveryId} className="block text-xs font-medium text-ink-muted">
              {copy.notices.composer.deliveryModeLabel}
            </label>
            <select
              id={deliveryId}
              name="deliveryMode"
              value={deliveryMode}
              onChange={(event) => {
                const val = event.target.value
                if (val === 'SCHEDULE_WINDOW' || val === 'PUBLISH_NOW') {
                  setDeliveryMode(val)
                  clearFieldError('effectiveStart')
                }
              }}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              <option value="SCHEDULE_WINDOW">{copy.notices.deliveryModes.SCHEDULE_WINDOW}</option>
              <option value="PUBLISH_NOW">{copy.notices.deliveryModes.PUBLISH_NOW}</option>
            </select>
          </div>

          <div className="space-y-2">
            <p id={windowHintId} className="text-xs text-ink-muted">
              {copy.notices.composer.effectiveHint}
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor={startId} className="block text-xs font-medium text-ink-muted">
                  {copy.notices.composer.effectiveStartLabel}
                </label>
                <input
                  ref={startRef}
                  id={startId}
                  name="effectiveStart"
                  type="datetime-local"
                  required
                  aria-invalid={errorState?.field === 'effectiveStart' ? 'true' : 'false'}
                  aria-describedby={errorState?.field === 'effectiveStart' ? `${windowHintId} ${errorAlertId}` : windowHintId}
                  value={effectiveStartInput}
                  onChange={(event) => {
                    setEffectiveStartInput(event.target.value)
                    clearFieldError('effectiveStart')
                  }}
                  className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
                />
              </div>
              <div>
                <label htmlFor={endId} className="block text-xs font-medium text-ink-muted">
                  {copy.notices.composer.effectiveEndLabel}
                </label>
                <input
                  ref={endRef}
                  id={endId}
                  name="effectiveEnd"
                  type="datetime-local"
                  required
                  aria-invalid={errorState?.field === 'effectiveEnd' ? 'true' : 'false'}
                  aria-describedby={errorState?.field === 'effectiveEnd' ? `${windowHintId} ${errorAlertId}` : windowHintId}
                  value={effectiveEndInput}
                  onChange={(event) => {
                    setEffectiveEndInput(event.target.value)
                    clearFieldError('effectiveEnd')
                  }}
                  className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
                />
              </div>
            </div>
          </div>

          <div>
            <label htmlFor={titleZhId} className="block text-xs font-medium text-ink-muted">
              {copy.notices.composer.titleZhLabel}
            </label>
            <input
              ref={titleZhRef}
              id={titleZhId}
              name="titleZh"
              type="text"
              required
              aria-invalid={errorState?.field === 'titleZh' ? 'true' : 'false'}
              aria-describedby={errorState?.field === 'titleZh' ? errorAlertId : undefined}
              value={titleZh}
              onChange={(event) => {
                setTitleZh(event.target.value)
                clearFieldError('titleZh')
              }}
              placeholder={copy.notices.composer.titleZhPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>

          <div>
            <label htmlFor={bodyZhId} className="block text-xs font-medium text-ink-muted">
              {copy.notices.composer.bodyZhLabel}
            </label>
            <textarea
              ref={bodyZhRef}
              id={bodyZhId}
              name="bodyZh"
              rows={3}
              required
              aria-invalid={errorState?.field === 'bodyZh' ? 'true' : 'false'}
              aria-describedby={errorState?.field === 'bodyZh' ? errorAlertId : undefined}
              value={bodyZh}
              onChange={(event) => {
                setBodyZh(event.target.value)
                clearFieldError('bodyZh')
              }}
              placeholder={copy.notices.composer.bodyZhPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>

          <div>
            <label htmlFor={titleEnId} className="block text-xs font-medium text-ink-muted">
              {copy.notices.composer.titleEnLabel}
            </label>
            <input
              ref={titleEnRef}
              id={titleEnId}
              name="titleEn"
              type="text"
              required
              aria-invalid={errorState?.field === 'titleEn' ? 'true' : 'false'}
              aria-describedby={errorState?.field === 'titleEn' ? errorAlertId : undefined}
              value={titleEn}
              onChange={(event) => {
                setTitleEn(event.target.value)
                clearFieldError('titleEn')
              }}
              placeholder={copy.notices.composer.titleEnPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>

          <div>
            <label htmlFor={bodyEnId} className="block text-xs font-medium text-ink-muted">
              {copy.notices.composer.bodyEnLabel}
            </label>
            <textarea
              ref={bodyEnRef}
              id={bodyEnId}
              name="bodyEn"
              rows={3}
              required
              aria-invalid={errorState?.field === 'bodyEn' ? 'true' : 'false'}
              aria-describedby={errorState?.field === 'bodyEn' ? errorAlertId : undefined}
              value={bodyEn}
              onChange={(event) => {
                setBodyEn(event.target.value)
                clearFieldError('bodyEn')
              }}
              placeholder={copy.notices.composer.bodyEnPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>

          {errorState ? (
            <p
              id={errorAlertId}
              role="alert"
              data-notices-error={errorState.code}
              className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-2.5 text-xs text-danger"
            >
              {copy.notices.errors[errorState.code]}
            </p>
          ) : null}

          <div className="flex justify-end pt-1">
            <button
              type="submit"
              data-notices-action="submit"
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-5 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {deliveryMode === 'SCHEDULE_WINDOW' ? copy.notices.composer.submitScheduleCta : copy.notices.composer.submitPublishCta}
            </button>
          </div>
        </form>

        <section
          data-notices-preview-card=""
          className="flex flex-col justify-between space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
              <h3 className="text-sm font-semibold text-ink">{copy.notices.preview.heading}</h3>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-notice-preview-lang="zh-CN"
                  aria-pressed={previewLang === 'zh-CN'}
                  onClick={() => setPreviewLang('zh-CN')}
                  className={`ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border px-3 text-xs font-medium ${
                    previewLang === 'zh-CN'
                      ? 'border-brand bg-brand-soft text-ink'
                      : 'ui-press-outline border-line bg-surface text-ink-muted hover:bg-surface-hover'
                  }`}
                >
                  {copy.notices.preview.switchZh}
                </button>
                <button
                  type="button"
                  data-notice-preview-lang="en"
                  aria-pressed={previewLang === 'en'}
                  onClick={() => setPreviewLang('en')}
                  className={`ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border px-3 text-xs font-medium ${
                    previewLang === 'en'
                      ? 'border-brand bg-brand-soft text-ink'
                      : 'ui-press-outline border-line bg-surface text-ink-muted hover:bg-surface-hover'
                  }`}
                >
                  {copy.notices.preview.switchEn}
                </button>
              </div>
            </div>

            <article
              lang={previewLang}
              data-notice-preview-active-lang={previewLang}
              className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <StatusBadge tone={CATEGORY_BADGE_TONE[category]}>{copy.notices.categories[category]}</StatusBadge>
                <StatusBadge tone="pending">{copy.notices.statuses.DRAFT_PREVIEW}</StatusBadge>
              </div>
              <h4 className="text-base font-semibold text-ink">{safePreviewTitle}</h4>
              <p className="text-sm leading-6 text-ink-muted">{safePreviewBody}</p>
              <dl className="grid grid-cols-1 gap-2 border-t border-line pt-3 text-xs">
                <div>
                  <dt className="text-ink-muted">{copy.notices.preview.audienceLabel}</dt>
                  <dd data-notice-preview-audience="" className="mt-0.5 font-medium text-ink">
                    {formatAudienceSummary(audienceScope, audienceScope === 'PLAN_TIER' ? planTier : null, audienceScope === 'REGION' ? regionCode : null)}
                  </dd>
                </div>
                <div>
                  <dt className="text-ink-muted">{copy.notices.preview.windowLabel}</dt>
                  <dd data-notice-preview-window="" className="mt-0.5 font-mono font-medium text-ink">
                    {previewWindowUtc8}
                  </dd>
                </div>
              </dl>
            </article>
          </div>
        </section>
      </div>

      <ResponsiveTable
        caption={copy.notices.queue.caption}
        columns={[
          copy.notices.queue.colCode,
          copy.notices.queue.colCategory,
          copy.notices.queue.colAudience,
          copy.notices.queue.colWindow,
          copy.notices.queue.colStatus,
        ]}
        emptyMessage={copy.notices.queue.empty}
        rows={queueRows}
      />
    </div>
  )
}
