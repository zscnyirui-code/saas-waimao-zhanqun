'use client'

// UI-CT-04a (CT-BRAND-PROFILE-VISIBILITY) 企业与品牌档案、公开范围与变更复核工作台：
// - 遵循现代 Web 指南（mwg: forms / contrast-color / color / accessibility）：
//   语义化 <form> + <fieldset>/<legend> 单选公开范围、显式 <label htmlFor>、全交互控件 min-h-11（>=44px）、
//   低对比度（< 4.5:1）禁用提交并关联 aria-describedby + role="alert"、单接口失败独立降级与重试、
//   PATCH /api/company/profile 404 时诚实呈现 write_unconnected 并保留全部用户输入。

import { FONT_FAMILIES } from '@platform/sitespec'
import Link from 'next/link'
import { type CSSProperties, type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { lockedPagesText } from '@/lib/locked-pages'
import {
  type BrandFieldVisibility,
  type BrandFontFamily,
  type BrandLogoPreflightSummary,
  type BrandProfileDraft,
  type BrandProfileFieldKey,
  type BrandReviewState,
  type BrandVisibilityMap,
  buildBrandProfilePatchPayload,
  buildPublicBrandPreview,
  type ConfirmedNumericFactsMap,
  createDefaultBrandVisibility,
  createInitialBrandDraft,
  evaluateBrandColorContrast,
  evaluateBrandPreviewSync,
  NUMERIC_FACT_KEYS,
  type NumericFactKey,
  type PublishedBrandSnapshot,
  resolveBrandReviewFromPatch,
  type StoredContrastPair,
} from './brand-visibility-model'
import en from './messages/brand.en.json'
import zhCN from './messages/brand.zh-CN.json'

export type BrandWorkbenchLocale = 'zh-CN' | 'en'

// Choices are all stored; the company story also needs confirming, adding to the company page and publishing.
const NOT_ON_SITE_YET: readonly BrandProfileFieldKey[] = ['companyStory']

export interface BrandProfileWorkbenchProps {
  readonly locale: BrandWorkbenchLocale
  readonly initialDraft?: Partial<BrandProfileDraft>
  readonly initialVisibility?: Partial<BrandVisibilityMap>
  readonly initialReviewState?: BrandReviewState
  readonly publishedSnapshot?: PublishedBrandSnapshot | null
  readonly canWrite?: boolean
  /** false: the workspace has no stored brand, so there are no stored colours to check yet */
  readonly hasStoredBrand?: boolean
}

const colorContrastResponseSchema = z.object({
  required: z.number(),
  pairs: z.array(
    z.object({
      pair: z.string(),
      status: z.enum(['pass', 'fail', 'unavailable']),
      ratio: z.number().nullable(),
    }),
  ),
})

const logoPreflightResponseSchema = z.object({
  logo: z
    .object({
      width: z.number().int().nullable(),
      height: z.number().int().nullable(),
      resolution: z.enum(['MEETS_MINIMUM', 'BELOW_MINIMUM', 'UNKNOWN', 'NOT_APPLICABLE']),
      recordedVariants: z.object({
        light: z.boolean(),
        dark: z.boolean(),
        favicon: z.boolean(),
      }),
    })
    .nullable(),
})

const numericFactValueSchema = z.object({
  t: z.literal('number'),
  n: z.number(),
  unit: z.string().optional(),
})

const numericFactsResponseSchema = z.object({
  numericFacts: z.record(z.string(), numericFactValueSchema),
})

const storyBaselineResponseSchema = z.object({
  expectedStory: z.record(z.string(), z.string().optional()),
  expectedRevision: z.string(),
})

type ContrastApiState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly required: number; readonly pairs: readonly StoredContrastPair[] }
  | { readonly status: 'empty' }
  | { readonly status: 'degraded' }

type LogoApiState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly logo: BrandLogoPreflightSummary | null }
  | { readonly status: 'degraded' }

type NumericFactsApiState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly facts: ConfirmedNumericFactsMap }
  | { readonly status: 'degraded' }

type StoryBaselineApiState =
  | { readonly status: 'loading' }
  | { readonly status: 'loaded'; readonly revision: string }
  | { readonly status: 'empty'; readonly revision: string }
  | { readonly status: 'missing' }
  | { readonly status: 'degraded' }

type FontsSaveState =
  | { readonly status: 'idle' }
  | { readonly status: 'saving' }
  | { readonly status: 'saved'; readonly changed: boolean }
  | { readonly status: 'not_found' }
  | { readonly status: 'conflict' }
  | { readonly status: 'degraded' }

function formatFactNumber(key: NumericFactKey, n: number, locale: BrandWorkbenchLocale, unit?: string): string {
  const formatted = key === 'founded_year' ? String(n) : new Intl.NumberFormat(locale).format(n)
  return unit ? `${formatted} ${unit}` : formatted
}

export function BrandProfileWorkbench({
  locale,
  initialDraft,
  initialVisibility,
  initialReviewState,
  publishedSnapshot,
  canWrite = true,
  hasStoredBrand,
}: BrandProfileWorkbenchProps) {
  const copy = locale === 'en' ? en : zhCN
  const baseId = useId()

  const [draft, setDraft] = useState<BrandProfileDraft>(() => createInitialBrandDraft(initialDraft))
  const [visibility, setVisibility] = useState<BrandVisibilityMap>(() => createDefaultBrandVisibility(initialVisibility))
  const [reviewState, setReviewState] = useState<BrandReviewState>(initialReviewState ?? { status: 'idle' })

  const [colorEditedByUser, setColorEditedByUser] = useState<boolean>(Boolean(initialDraft?.primaryColor || initialDraft?.onPrimaryColor))
  const storyEditedByUserRef = useRef<boolean>(Boolean(initialDraft?.companyStory))
  const [storyRevision, setStoryRevision] = useState<string | null>(null)
  const [savedExpectedFonts, setSavedExpectedFonts] = useState<{ heading: BrandFontFamily; body: BrandFontFamily } | null>(
    initialDraft?.headingFont && initialDraft.bodyFont ? { heading: initialDraft.headingFont, body: initialDraft.bodyFont } : null,
  )

  const [contrastApi, setContrastApi] = useState<ContrastApiState>({ status: 'loading' })
  const [logoApi, setLogoApi] = useState<LogoApiState>({ status: 'loading' })
  const [factsApi, setFactsApi] = useState<NumericFactsApiState>({ status: 'loading' })
  const [storyApi, setStoryApi] = useState<StoryBaselineApiState>({ status: 'loading' })
  const [fontsSave, setFontsSave] = useState<FontsSaveState>({ status: 'idle' })

  const legalNameRef = useRef<HTMLInputElement>(null)
  const primaryColorInputRef = useRef<HTMLInputElement>(null)
  const onPrimaryColorInputRef = useRef<HTMLInputElement>(null)
  const mountedRef = useRef<boolean>(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    const primaryEl = primaryColorInputRef.current
    const onPrimaryEl = onPrimaryColorInputRef.current
    const onPrimaryInput = (event: Event) => {
      const target = event.currentTarget as HTMLInputElement | null
      if (!target) return
      setColorEditedByUser(true)
      setDraft((prev) => (prev.primaryColor === target.value ? prev : { ...prev, primaryColor: target.value }))
    }
    const onForegroundInput = (event: Event) => {
      const target = event.currentTarget as HTMLInputElement | null
      if (!target) return
      setColorEditedByUser(true)
      setDraft((prev) => (prev.onPrimaryColor === target.value ? prev : { ...prev, onPrimaryColor: target.value }))
    }
    primaryEl?.addEventListener('input', onPrimaryInput)
    onPrimaryEl?.addEventListener('input', onForegroundInput)
    return () => {
      primaryEl?.removeEventListener('input', onPrimaryInput)
      onPrimaryEl?.removeEventListener('input', onForegroundInput)
    }
  }, [])

  const loadColorContrast = useCallback(async () => {
    setContrastApi({ status: 'loading' })
    try {
      const res = await fetch('/api/company/brand/color-contrast', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (!mountedRef.current) return
      if (res.status === 404) {
        setContrastApi({ status: 'empty' })
        return
      }
      if (!res.ok) {
        setContrastApi({ status: 'degraded' })
        return
      }
      const parsed = colorContrastResponseSchema.safeParse(await res.json())
      if (!mountedRef.current) return
      if (!parsed.success) {
        setContrastApi({ status: 'degraded' })
        return
      }
      setContrastApi({
        status: 'ready',
        required: parsed.data.required,
        pairs: parsed.data.pairs,
      })
    } catch {
      if (mountedRef.current) setContrastApi({ status: 'degraded' })
    }
  }, [])

  const loadLogoPreflight = useCallback(async () => {
    setLogoApi({ status: 'loading' })
    try {
      const res = await fetch('/api/company/logo-preflight', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (!mountedRef.current) return
      if (!res.ok) {
        setLogoApi({ status: 'degraded' })
        return
      }
      const parsed = logoPreflightResponseSchema.safeParse(await res.json())
      if (!mountedRef.current) return
      if (!parsed.success) {
        setLogoApi({ status: 'degraded' })
        return
      }
      setLogoApi({ status: 'ready', logo: parsed.data.logo })
    } catch {
      if (mountedRef.current) setLogoApi({ status: 'degraded' })
    }
  }, [])

  const loadNumericFacts = useCallback(async () => {
    setFactsApi({ status: 'loading' })
    try {
      const res = await fetch('/api/company/numeric-facts', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (!mountedRef.current) return
      if (!res.ok) {
        setFactsApi({ status: 'degraded' })
        return
      }
      const parsed = numericFactsResponseSchema.safeParse(await res.json())
      if (!mountedRef.current) return
      if (!parsed.success) {
        setFactsApi({ status: 'degraded' })
        return
      }
      const mapped: Partial<Record<NumericFactKey, { n: number; unit?: string }>> = {}
      for (const key of NUMERIC_FACT_KEYS) {
        const raw = parsed.data.numericFacts[key]
        if (raw) {
          mapped[key] = { n: raw.n, unit: raw.unit }
        }
      }
      setFactsApi({ status: 'ready', facts: mapped })
    } catch {
      if (mountedRef.current) setFactsApi({ status: 'degraded' })
    }
  }, [])

  const loadStoryBaseline = useCallback(async () => {
    setStoryApi({ status: 'loading' })
    try {
      const res = await fetch('/api/company/story/edit-baseline', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (!mountedRef.current) return
      if (res.status === 404) {
        setStoryApi({ status: 'missing' })
        return
      }
      if (!res.ok) {
        setStoryApi({ status: 'degraded' })
        return
      }
      const parsed = storyBaselineResponseSchema.safeParse(await res.json())
      if (!mountedRef.current) return
      if (!parsed.success) {
        setStoryApi({ status: 'degraded' })
        return
      }
      const localeStory = parsed.data.expectedStory[locale]
      setStoryRevision(parsed.data.expectedRevision)
      if (typeof localeStory === 'string' && localeStory.trim().length > 0) {
        if (!storyEditedByUserRef.current) {
          setDraft((prev) => ({ ...prev, companyStory: localeStory }))
        }
        setStoryApi({ status: 'loaded', revision: parsed.data.expectedRevision })
      } else {
        setStoryApi({ status: 'empty', revision: parsed.data.expectedRevision })
      }
    } catch {
      if (mountedRef.current) setStoryApi({ status: 'degraded' })
    }
  }, [locale])

  useEffect(() => {
    if (hasStoredBrand === false) setContrastApi({ status: 'empty' })
    void Promise.allSettled([hasStoredBrand === false ? null : loadColorContrast(), loadLogoPreflight(), loadNumericFacts(), loadStoryBaseline()])
  }, [hasStoredBrand, loadColorContrast, loadLogoPreflight, loadNumericFacts, loadStoryBaseline])

  const updateDraftField = <K extends keyof BrandProfileDraft>(field: K, value: BrandProfileDraft[K]) => {
    if (field === 'companyStory') {
      storyEditedByUserRef.current = true
    }
    if (field === 'primaryColor' || field === 'onPrimaryColor') {
      setColorEditedByUser(true)
    }
    setDraft((prev) => ({ ...prev, [field]: value }))
  }

  const updateFieldVisibility = (field: BrandProfileFieldKey, next: BrandFieldVisibility) => {
    setVisibility((prev) => ({ ...prev, [field]: next }))
  }

  const contrastEvaluation = evaluateBrandColorContrast({
    primaryColor: draft.primaryColor,
    onPrimaryColor: draft.onPrimaryColor,
    storedPairs: contrastApi.status === 'ready' ? contrastApi.pairs : undefined,
    required: contrastApi.status === 'ready' ? contrastApi.required : undefined,
    useLivePrimaryPair: colorEditedByUser || contrastApi.status !== 'ready',
  })

  const confirmedFacts: ConfirmedNumericFactsMap = factsApi.status === 'ready' ? factsApi.facts : {}
  const activeLogo: BrandLogoPreflightSummary | null = logoApi.status === 'ready' ? logoApi.logo : null
  const publicPreview = buildPublicBrandPreview({
    draft,
    visibility,
    confirmedFacts,
    logo: activeLogo,
  })

  async function handleSaveFonts() {
    if (fontsSave.status === 'saving') return
    setFontsSave({ status: 'saving' })
    try {
      const res = await fetch('/api/company/brand/fonts', {
        method: 'PUT',
        mode: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedFonts: savedExpectedFonts,
          fonts: {
            heading: draft.headingFont,
            body: draft.bodyFont,
          },
        }),
      })
      if (!mountedRef.current) return
      if (res.status === 404) {
        setFontsSave({ status: 'not_found' })
        return
      }
      if (res.status === 409) {
        setFontsSave({ status: 'conflict' })
        return
      }
      if (!res.ok) {
        setFontsSave({ status: 'degraded' })
        return
      }
      const body = (await res.json().catch(() => null)) as { changed?: boolean } | null
      if (!mountedRef.current) return
      setSavedExpectedFonts({ heading: draft.headingFont, body: draft.bodyFont })
      setFontsSave({ status: 'saved', changed: body?.changed !== false })
    } catch {
      if (mountedRef.current) setFontsSave({ status: 'degraded' })
    }
  }

  async function handleSubmitReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!contrastEvaluation.passesAa || reviewState.status === 'submitting') return

    setReviewState({ status: 'submitting' })
    const payload = buildBrandProfilePatchPayload(draft, visibility, storyRevision)
    try {
      const res = await fetch('/api/company/profile', {
        method: 'PATCH',
        mode: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, locale }),
      })
      const responseJson: unknown = await res.json().catch(() => null)
      if (!mountedRef.current) return
      if (res.ok) {
        setSavedExpectedFonts({ heading: draft.headingFont, body: draft.bodyFont })
        const saved = z.object({ storyRevision: z.string() }).safeParse(responseJson)
        if (saved.success) setStoryRevision(saved.data.storyRevision)
      }
      setReviewState(resolveBrandReviewFromPatch(res.status, responseJson))
    } catch {
      if (mountedRef.current) {
        setReviewState({ status: 'submit_failed', errorKind: 'unavailable' })
      }
    }
  }

  const formHeadingId = `${baseId}-form-heading`
  const fontsHeadingId = `${baseId}-fonts-heading`
  const previewHeadingId = `${baseId}-preview-heading`
  const reviewHeadingId = `${baseId}-review-heading`
  const contrastBoxId = `${baseId}-contrast-status`

  const legalNameId = `${baseId}-legal-name`
  const displayNameId = `${baseId}-display-name`
  const storyId = `${baseId}-company-story`
  const storyHintId = `${baseId}-company-story-hint`
  const phoneId = `${baseId}-contact-phone`
  const emailId = `${baseId}-contact-email`
  const addressId = `${baseId}-factory-address`
  const primaryColorId = `${baseId}-primary-color`
  const primaryColorHintId = `${baseId}-primary-color-hint`
  const onPrimaryColorId = `${baseId}-on-primary-color`
  const onPrimaryColorHintId = `${baseId}-on-primary-color-hint`
  const headingFontId = `${baseId}-heading-font`
  const bodyFontId = `${baseId}-body-font`

  const renderVisibilityFieldset = (fieldKey: BrandProfileFieldKey) => {
    const publicRadioId = `${baseId}-vis-${fieldKey}-public`
    const privateRadioId = `${baseId}-vis-${fieldKey}-private`
    const current = visibility[fieldKey]

    return (
      <fieldset
        key={fieldKey}
        data-visibility-fieldset={fieldKey}
        className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface-muted/60 p-3"
      >
        <legend className="px-1 text-xs font-medium text-ink-muted">{copy.visibility.legends[fieldKey]}</legend>
        {NOT_ON_SITE_YET.includes(fieldKey) ? <p className="px-1 text-xs text-ink-muted">{copy.visibility.previewOnly}</p> : null}
        <div className="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {(['public', 'private'] as const).map((mode) => {
            const radioId = mode === 'public' ? publicRadioId : privateRadioId
            const checked = current === mode
            const optionLabel = mode === 'public' ? copy.visibility.publicOption : copy.visibility.privateOption
            return (
              <label
                key={mode}
                htmlFor={radioId}
                data-visibility-option={`${fieldKey}:${mode}`}
                className={
                  checked
                    ? 'ui-interactive flex min-h-11 min-w-0 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-brand bg-surface px-3 py-2 text-sm font-medium text-ink shadow-[var(--shadow-card)]'
                    : 'ui-interactive flex min-h-11 min-w-0 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink-muted hover:border-line-strong hover:text-ink'
                }
              >
                <input
                  id={radioId}
                  type="radio"
                  name={`visibility-${fieldKey}`}
                  value={mode}
                  checked={checked}
                  data-visibility-radio={`${fieldKey}:${mode}`}
                  onChange={() => updateFieldVisibility(fieldKey, mode)}
                  className="size-4 shrink-0 accent-[var(--color-brand)]"
                />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{optionLabel}</span>
              </label>
            )
          })}
        </div>
      </fieldset>
    )
  }

  const inputClassName =
    'ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger motion-reduce:transition-none'

  const brandPreviewSwatchStyle: CSSProperties | undefined = publicPreview.aboutPage.brandColors
    ? {
        backgroundColor: publicPreview.aboutPage.brandColors.primary,
        color: publicPreview.aboutPage.brandColors.onPrimary,
      }
    : undefined

  return (
    <div data-brand-profile-workbench="" className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-1.5">
          <h1 className="type-h1 text-ink">{copy.title}</h1>
          <p className="type-body text-ink-muted">{copy.subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/content"
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.backToContent}
          </Link>
          <Link
            href="/facts"
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-sm font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            {copy.openFactsLink}
          </Link>
          <Link
            href="/site/theme"
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-sm font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            {copy.openThemeLink}
          </Link>
        </div>
      </header>

      {/* 品牌变更复核状态横幅（idle / submitting / review_pending / brand_saved / brand_denied / write_unconnected / submit_failed） */}
      <section aria-labelledby={reviewHeadingId} className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <h2 id={reviewHeadingId} className="type-h3 text-ink">
          {copy.review.heading}
        </h2>

        {reviewState.status === 'idle' ? (
          <div data-review-status="idle" className="mt-3 rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3 text-sm text-ink-muted">
            <p className="font-medium text-ink">{copy.review.idleTitle}</p>
            <p className="mt-1">{copy.review.idleBody}</p>
          </div>
        ) : null}

        {reviewState.status === 'submitting' ? (
          <div
            data-review-status="submitting"
            role="status"
            className="mt-3 rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3 text-sm text-ink-muted"
          >
            {copy.formSection.submittingAction}
          </div>
        ) : null}

        {reviewState.status === 'review_pending' ? (
          <div
            data-review-status="review_pending"
            role="status"
            className="mt-3 space-y-1.5 rounded-[var(--radius-control)] border border-info/30 bg-info-soft px-4 py-3 text-sm text-ink"
          >
            <p className="font-semibold text-info">{copy.review.pendingTitle}</p>
            <p className="text-ink-muted">{copy.review.pendingBody}</p>
            {reviewState.submissionId ? (
              <p className="font-mono text-xs text-ink">
                {copy.review.submissionIdPrefix}
                {reviewState.submissionId}
              </p>
            ) : null}
          </div>
        ) : null}

        {reviewState.status === 'brand_saved' ? (
          <div
            data-review-status="brand_saved"
            role="status"
            className="mt-3 space-y-1.5 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-4 py-3 text-sm text-ink"
          >
            <p className="font-semibold text-ok">{copy.review.savedTitle}</p>
            <p className="text-ink-muted">{copy.review.savedBody}</p>
            {reviewState.storyWaiting ? (
              <p data-story-waiting="">
                {copy.review.storyWaiting}{' '}
                <Link href="/content/company#company-story" className="inline-flex min-h-11 items-center text-brand underline">
                  {copy.review.storyWaitingLink}
                </Link>
              </p>
            ) : null}
            {reviewState.updatedDraftTexts ? (
              <p data-draft-names-updated="">{copy.review.draftNamesUpdated.replace('{n}', String(reviewState.updatedDraftTexts))}</p>
            ) : null}
            {reviewState.lockedPages ? <p data-locked-pages="">{lockedPagesText(reviewState.lockedPages, locale)}</p> : null}
            {reviewState.receiptId ? (
              <p className="font-mono text-xs text-ink">
                {copy.review.receiptIdPrefix}
                {reviewState.receiptId}
              </p>
            ) : null}
          </div>
        ) : null}

        {reviewState.status === 'brand_denied' ? (
          <div
            data-review-status="brand_denied"
            role="alert"
            className="mt-3 space-y-2.5 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft px-4 py-3.5 text-sm text-ink"
          >
            <p className="font-semibold text-danger">{copy.review.deniedTitle}</p>
            <p className="[overflow-wrap:anywhere]">
              <span className="font-medium">{copy.review.deniedReasonPrefix}</span>
              {reviewState.reason.length > 0 ? reviewState.reason : copy.review.deniedFallbackReason}
            </p>
            <p className="text-xs text-ink-muted">{copy.review.deniedKeepInputNote}</p>
            <div>
              <Button type="button" variant="outline" data-action="edit-after-denial" className="min-h-11" onClick={() => legalNameRef.current?.focus()}>
                {copy.review.editAfterDenialAction}
              </Button>
            </div>
          </div>
        ) : null}

        {reviewState.status === 'write_unconnected' ? (
          <div
            data-review-status="write_unconnected"
            role="status"
            className="mt-3 space-y-1.5 rounded-[var(--radius-control)] border border-warn/35 bg-warn-soft px-4 py-3.5 text-sm text-ink"
          >
            <p className="font-semibold text-warn">{copy.review.unconnectedTitle}</p>
            <p className="text-ink-muted">{copy.review.unconnectedBody}</p>
          </div>
        ) : null}

        {reviewState.status === 'submit_failed' ? (
          <div
            data-review-status="submit_failed"
            role="alert"
            className="mt-3 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft px-4 py-3 text-sm text-danger"
          >
            {reviewState.errorKind === 'invalid'
              ? copy.review.failedInvalid
              : reviewState.errorKind === 'conflict'
                ? copy.review.failedConflict
                : reviewState.errorKind === 'login'
                  ? copy.review.failedLogin
                  : reviewState.errorKind === 'forbidden'
                    ? copy.review.failedForbidden
                    : copy.review.failedUnavailable}
          </div>
        ) : null}
      </section>

      <div className="grid min-w-0 grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        {/* 左栏：主表单（字段编辑 + 字段级公开范围 + 对比度校验）+ 品牌字体独立保存面板 */}
        <div className="min-w-0 space-y-6">
          <form
            data-brand-profile-form=""
            method="post"
            action="/api/company/profile"
            aria-labelledby={formHeadingId}
            noValidate
            onSubmit={(event) => void handleSubmitReview(event)}
            className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="space-y-1">
              <h2 id={formHeadingId} className="type-h2 text-ink">
                {copy.formSection.heading}
              </h2>
              <p className="type-body text-ink-muted">{copy.formSection.description}</p>
            </div>

            {/* 1. 企业法定名称与品牌展示名称 + 公开范围 */}
            <div className="space-y-3 rounded-[var(--radius-control)] border border-line p-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <label htmlFor={legalNameId} className="type-body-strong text-ink">
                    {copy.formSection.legalNameLabel}
                  </label>
                  <input
                    ref={legalNameRef}
                    id={legalNameId}
                    name="legalName"
                    type="text"
                    autoComplete="organization"
                    value={draft.legalName}
                    placeholder={copy.formSection.legalNamePlaceholder}
                    onChange={(event) => updateDraftField('legalName', event.target.value)}
                    className={inputClassName}
                  />
                  <p className="type-caption text-ink-muted">{copy.formSection.legalNameHint}</p>
                </div>

                <div id="company-display-name" className="flex min-w-0 scroll-mt-24 flex-col gap-1.5">
                  <label htmlFor={displayNameId} className="type-body-strong text-ink">
                    {copy.formSection.displayNameLabel}
                  </label>
                  <input
                    id={displayNameId}
                    name="displayName"
                    type="text"
                    autoComplete="organization"
                    value={draft.displayName}
                    placeholder={copy.formSection.displayNamePlaceholder}
                    onChange={(event) => updateDraftField('displayName', event.target.value)}
                    className={inputClassName}
                  />
                </div>
              </div>
              {renderVisibilityFieldset('companyName')}
            </div>

            {/* 2. 已确认企业数字事实（只读真实账本，未确认项诚实显示 —）+ 公开范围 */}
            <div data-api-panel="numericFacts" className="space-y-3 rounded-[var(--radius-control)] border border-line p-4">
              <div className="space-y-1">
                <h3 className="type-h3 text-ink">{copy.numericFacts.heading}</h3>
                <p className="type-caption text-ink-muted">{copy.numericFacts.description}</p>
              </div>

              {factsApi.status === 'loading' ? (
                <p role="status" className="text-sm text-ink-muted">
                  {copy.common.loading}
                </p>
              ) : factsApi.status === 'degraded' ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm">
                  <p role="alert" className="text-danger">
                    {copy.numericFacts.degraded}
                  </p>
                  <Button type="button" variant="outline" data-retry-source="numericFacts" className="min-h-11" onClick={() => void loadNumericFacts()}>
                    {copy.common.retry}
                  </Button>
                </div>
              ) : (
                <dl className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {NUMERIC_FACT_KEYS.map((key) => {
                    const entry = factsApi.facts[key]
                    return (
                      <div key={key} className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface-muted/50 px-3 py-2.5">
                        <dt className="flex items-center justify-between gap-1 text-xs text-ink-muted">
                          <span>{copy.numericFacts.labels[key]}</span>
                          <span className={entry ? 'font-medium text-ok' : 'text-ink-subtle'}>
                            {entry ? copy.numericFacts.confirmedTag : copy.numericFacts.unconfirmedTag}
                          </span>
                        </dt>
                        {entry ? (
                          <dd data-confirmed-fact={key} className="mt-1 font-semibold tabular-nums text-ink">
                            {formatFactNumber(key, entry.n, locale, entry.unit)}
                          </dd>
                        ) : (
                          <dd data-unconfirmed-fact={key} className="mt-1 font-semibold tabular-nums text-ink-subtle">
                            —
                          </dd>
                        )}
                      </div>
                    )
                  })}
                </dl>
              )}

              {renderVisibilityFieldset('numericFacts')}
            </div>

            {/* 3. 公司简介故事（联动服务端 edit-baseline）+ 公开范围 */}
            <div data-api-panel="storyBaseline" className="space-y-3 rounded-[var(--radius-control)] border border-line p-4">
              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor={storyId} className="type-body-strong text-ink">
                  {copy.formSection.companyStoryLabel}
                </label>
                <p id={storyHintId} className="type-caption text-ink-muted">
                  {copy.formSection.companyStoryHint}
                </p>
                <textarea
                  id={storyId}
                  name="companyStory"
                  rows={3}
                  aria-describedby={storyHintId}
                  value={draft.companyStory}
                  placeholder={copy.formSection.companyStoryPlaceholder}
                  onChange={(event) => updateDraftField('companyStory', event.target.value)}
                  className={`${inputClassName} resize-y`}
                />
              </div>

              {storyApi.status === 'degraded' ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-warn/35 bg-warn-soft px-3.5 py-2.5 text-xs">
                  <span role="alert" className="text-warn">
                    {copy.storyBaseline.degraded}
                  </span>
                  <Button type="button" variant="outline" data-retry-source="storyBaseline" className="min-h-11" onClick={() => void loadStoryBaseline()}>
                    {copy.common.retry}
                  </Button>
                </div>
              ) : (
                <p className="type-caption text-ink-muted">
                  {storyApi.status === 'loading'
                    ? copy.common.loading
                    : storyApi.status === 'loaded'
                      ? copy.storyBaseline.loaded
                      : storyApi.status === 'missing'
                        ? copy.storyBaseline.missing
                        : copy.storyBaseline.empty}
                </p>
              )}

              {renderVisibilityFieldset('companyStory')}
            </div>

            {/* 4 & 5. 业务联系电话 + 联系邮箱及各自公开范围 */}
            <div className="grid grid-cols-1 gap-4">
              <div className="space-y-3 rounded-[var(--radius-control)] border border-line p-4">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <label htmlFor={phoneId} className="type-body-strong text-ink">
                    {copy.formSection.contactPhoneLabel}
                  </label>
                  <input
                    id={phoneId}
                    name="contactPhone"
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    value={draft.contactPhone}
                    placeholder={copy.formSection.contactPhonePlaceholder}
                    onChange={(event) => updateDraftField('contactPhone', event.target.value)}
                    className={inputClassName}
                  />
                </div>
                {renderVisibilityFieldset('contactPhone')}
              </div>

              <div className="space-y-3 rounded-[var(--radius-control)] border border-line p-4">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <label htmlFor={emailId} className="type-body-strong text-ink">
                    {copy.formSection.contactEmailLabel}
                  </label>
                  <input
                    id={emailId}
                    name="contactEmail"
                    type="email"
                    autoComplete="email"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={draft.contactEmail}
                    placeholder={copy.formSection.contactEmailPlaceholder}
                    onChange={(event) => updateDraftField('contactEmail', event.target.value)}
                    className={inputClassName}
                  />
                </div>
                {renderVisibilityFieldset('contactEmail')}
              </div>
            </div>

            {/* 6. 工厂与办公地址（MWG forms 第 9 节：跨国地址使用 textarea + street-address） */}
            <div className="space-y-3 rounded-[var(--radius-control)] border border-line p-4">
              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor={addressId} className="type-body-strong text-ink">
                  {copy.formSection.factoryAddressLabel}
                </label>
                <textarea
                  id={addressId}
                  name="factoryAddress"
                  rows={2}
                  autoComplete="street-address"
                  value={draft.factoryAddress}
                  placeholder={copy.formSection.factoryAddressPlaceholder}
                  onChange={(event) => updateDraftField('factoryAddress', event.target.value)}
                  className={`${inputClassName} resize-y`}
                />
              </div>
              {renderVisibilityFieldset('factoryAddress')}
            </div>

            {/* 7. 品牌标志预检与品牌主色对比度校验 + 公开范围 */}
            <div className="space-y-4 rounded-[var(--radius-control)] border border-line p-4">
              <div data-api-panel="logoPreflight" className="space-y-2.5">
                <h3 className="type-h3 text-ink">{copy.logoPreflight.heading}</h3>
                {logoApi.status === 'loading' ? (
                  <p role="status" className="text-sm text-ink-muted">
                    {copy.common.loading}
                  </p>
                ) : logoApi.status === 'degraded' ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm">
                    <p role="alert" className="text-danger">
                      {copy.logoPreflight.degraded}
                    </p>
                    <Button type="button" variant="outline" data-retry-source="logoPreflight" className="min-h-11" onClick={() => void loadLogoPreflight()}>
                      {copy.common.retry}
                    </Button>
                  </div>
                ) : logoApi.logo === null ? (
                  <p className="text-sm text-ink-muted">{copy.logoPreflight.empty}</p>
                ) : (
                  <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted/50 px-3 py-2">
                      <dt className="text-xs text-ink-muted">{copy.logoPreflight.dimensionsLabel}</dt>
                      <dd className="mt-0.5 font-medium tabular-nums text-ink">
                        {logoApi.logo.width !== null && logoApi.logo.height !== null
                          ? `${logoApi.logo.width} × ${logoApi.logo.height}${copy.logoPreflight.pixelUnit}`
                          : copy.logoPreflight.missingDimension}
                      </dd>
                    </div>
                    <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted/50 px-3 py-2">
                      <dt className="text-xs text-ink-muted">{copy.logoPreflight.resolutionLabel}</dt>
                      <dd className="mt-0.5 font-medium text-ink">{copy.logoPreflight.resolutions[logoApi.logo.resolution]}</dd>
                    </div>
                    <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted/50 px-3 py-2">
                      <dt className="text-xs text-ink-muted">{copy.logoPreflight.variantsLabel}</dt>
                      <dd className="mt-0.5 text-xs text-ink">
                        {copy.logoPreflight.lightVariant}:{' '}
                        {logoApi.logo.recordedVariants.light ? copy.logoPreflight.variantRecorded : copy.logoPreflight.variantAbsent} ·{' '}
                        {copy.logoPreflight.darkVariant}:{' '}
                        {logoApi.logo.recordedVariants.dark ? copy.logoPreflight.variantRecorded : copy.logoPreflight.variantAbsent} ·{' '}
                        {copy.logoPreflight.faviconVariant}:{' '}
                        {logoApi.logo.recordedVariants.favicon ? copy.logoPreflight.variantRecorded : copy.logoPreflight.variantAbsent}
                      </dd>
                    </div>
                  </dl>
                )}
              </div>

              <div data-api-panel="colorContrast" className="space-y-3 border-t border-line pt-3">
                <h3 className="type-h3 text-ink">{copy.contrast.heading}</h3>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <label htmlFor={primaryColorId} className="type-body-strong text-ink">
                      {copy.formSection.primaryColorLabel}
                    </label>
                    <p id={primaryColorHintId} className="type-caption text-ink-muted">
                      {copy.formSection.primaryColorHint}
                    </p>
                    <input
                      ref={primaryColorInputRef}
                      id={primaryColorId}
                      name="primaryColor"
                      type="text"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={draft.primaryColor}
                      aria-invalid={!contrastEvaluation.passesAa ? 'true' : undefined}
                      aria-describedby={`${primaryColorHintId} ${contrastBoxId}`}
                      onChange={(event) => updateDraftField('primaryColor', event.target.value)}
                      className={`${inputClassName} font-mono`}
                    />
                  </div>

                  <div className="flex min-w-0 flex-col gap-1.5">
                    <label htmlFor={onPrimaryColorId} className="type-body-strong text-ink">
                      {copy.formSection.onPrimaryColorLabel}
                    </label>
                    <p id={onPrimaryColorHintId} className="type-caption text-ink-muted">
                      {copy.formSection.onPrimaryColorHint}
                    </p>
                    <input
                      ref={onPrimaryColorInputRef}
                      id={onPrimaryColorId}
                      name="onPrimaryColor"
                      type="text"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={draft.onPrimaryColor}
                      aria-invalid={!contrastEvaluation.passesAa ? 'true' : undefined}
                      aria-describedby={`${onPrimaryColorHintId} ${contrastBoxId}`}
                      onChange={(event) => updateDraftField('onPrimaryColor', event.target.value)}
                      className={`${inputClassName} font-mono`}
                    />
                  </div>
                </div>

                {contrastEvaluation.passesAa ? (
                  <div
                    id={contrastBoxId}
                    data-brand-contrast-status="pass"
                    role="status"
                    className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 text-sm text-ink"
                  >
                    <p className="font-medium text-ok">{copy.contrast.passTitle}</p>
                    <p className="mt-0.5 tabular-nums text-ink-muted">
                      {copy.contrast.measuredPrefix}
                      {contrastEvaluation.primaryRatio}:1
                      {copy.contrast.requiredPrefix}
                      {contrastEvaluation.required}:1
                    </p>
                  </div>
                ) : (
                  <div
                    id={contrastBoxId}
                    data-brand-contrast-status="fail"
                    role="alert"
                    className="space-y-1 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft px-3.5 py-2.5 text-sm text-ink"
                  >
                    <p className="font-semibold text-danger">{copy.contrast.failTitle}</p>
                    <p className="tabular-nums">
                      {contrastEvaluation.primaryRatio !== null
                        ? `${copy.contrast.measuredPrefix}${contrastEvaluation.primaryRatio}:1${copy.contrast.requiredPrefix}${contrastEvaluation.required}:1`
                        : `${copy.contrast.invalidHex}${contrastEvaluation.required}:1`}
                    </p>
                    <p className="text-xs text-ink-muted">{copy.contrast.fixAdvice}</p>
                  </div>
                )}

                {contrastApi.status === 'degraded' ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-warn/35 bg-warn-soft px-3 py-2 text-xs">
                    <span className="text-warn">{copy.contrast.apiDegraded}</span>
                    <Button type="button" variant="outline" data-retry-source="colorContrast" className="min-h-11" onClick={() => void loadColorContrast()}>
                      {copy.common.retry}
                    </Button>
                  </div>
                ) : contrastApi.status === 'empty' ? (
                  <p className="type-caption text-ink-muted">{copy.contrast.apiEmpty}</p>
                ) : null}
              </div>

              {renderVisibilityFieldset('brandIdentity')}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-4">
              {canWrite ? (
                <Button
                  type="submit"
                  data-action="submit-brand-review"
                  disabled={!contrastEvaluation.passesAa || reviewState.status === 'submitting'}
                  aria-busy={reviewState.status === 'submitting' ? 'true' : undefined}
                  aria-describedby={!contrastEvaluation.passesAa ? contrastBoxId : undefined}
                  className="min-h-11 px-5"
                >
                  {reviewState.status === 'submitting' ? copy.formSection.submittingAction : copy.formSection.submitAction}
                </Button>
              ) : (
                <p data-role-note="" className="type-body text-ink-muted">
                  {locale === 'en'
                    ? 'Only a workspace owner, admin or editor can change the brand profile.'
                    : '只有工作区所有者、管理员或编辑可以修改品牌资料。'}
                </p>
              )}
            </div>
          </form>

          {/* 独立品牌字体选择面板（严禁嵌套 <form>，对接 PUT /api/company/brand/fonts） */}
          <section
            data-api-panel="brandFonts"
            aria-labelledby={fontsHeadingId}
            className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="space-y-1">
              <h2 id={fontsHeadingId} className="type-h3 text-ink">
                {copy.fonts.heading}
              </h2>
              <p className="type-caption text-ink-muted">{copy.fonts.description}</p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor={headingFontId} className="type-body-strong text-ink">
                  {copy.fonts.headingFontLabel}
                </label>
                <select
                  id={headingFontId}
                  name="headingFont"
                  value={draft.headingFont}
                  onChange={(event) => updateDraftField('headingFont', event.target.value as BrandFontFamily)}
                  className={inputClassName}
                >
                  {FONT_FAMILIES.map((family) => (
                    <option key={family} value={family}>
                      {copy.fonts.families[family]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor={bodyFontId} className="type-body-strong text-ink">
                  {copy.fonts.bodyFontLabel}
                </label>
                <select
                  id={bodyFontId}
                  name="bodyFont"
                  value={draft.bodyFont}
                  onChange={(event) => updateDraftField('bodyFont', event.target.value as BrandFontFamily)}
                  className={inputClassName}
                >
                  {FONT_FAMILIES.map((family) => (
                    <option key={family} value={family}>
                      {copy.fonts.families[family]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              {canWrite ? (
                <Button
                  type="button"
                  variant="outline"
                  data-action="save-brand-fonts"
                  disabled={fontsSave.status === 'saving'}
                  aria-busy={fontsSave.status === 'saving' ? 'true' : undefined}
                  className="min-h-11"
                  onClick={() => void handleSaveFonts()}
                >
                  {fontsSave.status === 'saving' ? copy.fonts.savingAction : copy.fonts.saveAction}
                </Button>
              ) : (
                <p data-role-note="" className="type-body text-ink-muted">
                  {locale === 'en'
                    ? 'Only a workspace owner, admin or editor can change the brand profile.'
                    : '只有工作区所有者、管理员或编辑可以修改品牌资料。'}
                </p>
              )}

              {fontsSave.status === 'saved' ? (
                <p role="status" className="text-sm text-ok">
                  {fontsSave.changed ? copy.fonts.savedStatus : copy.fonts.unchangedStatus}
                </p>
              ) : null}

              {fontsSave.status === 'not_found' ? (
                <p role="alert" className="text-sm text-warn">
                  {copy.fonts.notFoundError}
                </p>
              ) : null}

              {fontsSave.status === 'conflict' ? (
                <p role="alert" className="text-sm text-danger">
                  {copy.fonts.conflictError}
                </p>
              ) : null}

              {fontsSave.status === 'degraded' ? (
                <div className="flex flex-wrap items-center gap-2">
                  <p role="alert" className="text-sm text-danger">
                    {copy.fonts.degradedError}
                  </p>
                  <Button type="button" variant="outline" data-retry-source="brandFonts" className="min-h-11" onClick={() => void handleSaveFonts()}>
                    {copy.common.retry}
                  </Button>
                </div>
              ) : null}
            </div>
          </section>
        </div>

        {/* 右栏：买家站公开品牌实时预览（严格按公开范围过滤，private 字段绝不出现在此区域） */}
        <aside
          data-brand-public-preview=""
          aria-labelledby={previewHeadingId}
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] xl:sticky xl:top-6 xl:self-start"
        >
          <div className="space-y-1.5">
            <h2 id={previewHeadingId} className="type-h2 text-ink">
              {copy.preview.heading}
            </h2>
            <p className="type-caption text-ink-muted">{copy.preview.description}</p>
          </div>

          {publishedSnapshot !== undefined
            ? (() => {
                const syncState = evaluateBrandPreviewSync({
                  draft,
                  visibility,
                  publishedSnapshot,
                })
                return (
                  <section
                    data-brand-published-snapshot=""
                    data-brand-preview-sync={syncState}
                    className={
                      syncState === 'draft_differs'
                        ? 'space-y-3 rounded-[var(--radius-card)] border border-warn/35 bg-warn-soft/50 p-4 text-xs'
                        : syncState === 'in_sync'
                          ? 'space-y-3 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft/40 p-4 text-xs'
                          : 'space-y-2.5 rounded-[var(--radius-card)] border border-line bg-surface-muted p-4 text-xs'
                    }
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-ink">{copy.preview.publishedSync.heading}</h3>
                      <span
                        className={
                          syncState === 'draft_differs'
                            ? 'inline-flex items-center rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-0.5 font-medium text-warn'
                            : syncState === 'in_sync'
                              ? 'inline-flex items-center rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-0.5 font-medium text-ok'
                              : 'inline-flex items-center rounded-[var(--radius-pill)] bg-surface px-2.5 py-0.5 font-medium text-ink-muted'
                        }
                      >
                        {syncState === 'draft_differs'
                          ? copy.preview.publishedSync.differsBadge
                          : syncState === 'in_sync'
                            ? copy.preview.publishedSync.inSyncBadge
                            : copy.preview.publishedSync.unpublishedBadge}
                      </span>
                    </div>

                    <p className="text-ink-muted">
                      {syncState === 'draft_differs'
                        ? copy.preview.publishedSync.differsNote
                        : syncState === 'in_sync'
                          ? copy.preview.publishedSync.inSyncNote
                          : copy.preview.publishedSync.unpublishedNote}
                    </p>

                    {publishedSnapshot ? (
                      <dl className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-surface p-3 text-ink">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <dt className="text-ink-muted">{copy.preview.publishedSync.brandLabel}</dt>
                          <dd className="font-medium [overflow-wrap:anywhere]">{publishedSnapshot.brandName ?? copy.preview.unnamedBrand}</dd>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <dt className="text-ink-muted">{copy.preview.publishedSync.primaryColorLabel}</dt>
                          <dd className="inline-flex items-center gap-1.5 font-mono">
                            <span
                              aria-hidden="true"
                              style={{ backgroundColor: publishedSnapshot.primaryColor }}
                              className="inline-block size-3.5 rounded-sm border border-line forced-color-adjust-none"
                            />
                            {publishedSnapshot.primaryColor.toLowerCase()}
                          </dd>
                        </div>
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <dt className="text-ink-muted">{copy.preview.publishedSync.fontsLabel}</dt>
                          <dd className="font-medium">
                            {copy.fonts.families[publishedSnapshot.headingFont]} / {copy.fonts.families[publishedSnapshot.bodyFont]}
                          </dd>
                        </div>
                      </dl>
                    ) : null}

                    {syncState === 'draft_differs' ? (
                      <div>
                        <Link href="/site/releases" className="inline-flex min-h-11 items-center text-xs font-medium text-brand underline">
                          {copy.preview.publishedSync.publishLink}
                        </Link>
                      </div>
                    ) : null}
                  </section>
                )
              })()
            : null}

          <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-2.5 text-xs text-ink-muted">
            {publicPreview.hiddenFields.length > 0 ? (
              <p className="[overflow-wrap:anywhere]">
                <span className="font-medium text-ink">{copy.preview.hiddenCountPrefix}</span>
                {publicPreview.hiddenFields.map((key) => copy.visibility.fieldNames[key]).join(' · ')}
              </p>
            ) : (
              <p>{copy.preview.allPublicNote}</p>
            )}
          </div>

          {/* 买家站 About 页预览卡 */}
          <article data-preview-about="" className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2.5">
              <h3 className="type-h3 text-ink">{copy.preview.aboutCardTitle}</h3>
              {publicPreview.aboutPage.logo ? (
                <span className="inline-flex items-center rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">
                  {copy.preview.logoReadyBadge}
                </span>
              ) : null}
            </div>

            <div className="min-w-0 space-y-1">
              <p className="text-base font-semibold text-ink [overflow-wrap:anywhere]">{publicPreview.aboutPage.displayName ?? copy.preview.unnamedBrand}</p>
              {publicPreview.aboutPage.legalName ? (
                <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                  {copy.preview.legalNamePrefix}
                  {publicPreview.aboutPage.legalName}
                </p>
              ) : null}
            </div>

            {publicPreview.aboutPage.story ? (
              <p className="text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">{publicPreview.aboutPage.story}</p>
            ) : (
              <p className="text-xs text-ink-subtle">{copy.preview.noPublicStory}</p>
            )}

            {visibility.numericFacts === 'public' ? (
              publicPreview.aboutPage.confirmedFacts.length > 0 ? (
                <div className="space-y-2">
                  <dl className="grid grid-cols-2 gap-2">
                    {publicPreview.aboutPage.confirmedFacts.map((fact) => (
                      <div key={fact.key} className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
                        <dt className="text-xs text-ink-muted">{copy.numericFacts.labels[fact.key]}</dt>
                        <dd className="mt-0.5 font-semibold tabular-nums text-ink">{formatFactNumber(fact.key, fact.n, locale, fact.unit)}</dd>
                      </div>
                    ))}
                  </dl>
                  {publicPreview.aboutPage.unconfirmedFactKeys.length > 0 ? (
                    <p className="text-xs text-ink-subtle">{copy.preview.unconfirmedFactsNotice}</p>
                  ) : null}
                </div>
              ) : (
                <p className="text-xs text-ink-subtle">{copy.preview.noPublicFacts}</p>
              )
            ) : null}

            {publicPreview.aboutPage.brandColors ? (
              <div className="pt-1">
                <span
                  style={brandPreviewSwatchStyle}
                  className="inline-flex min-h-9 items-center rounded-[var(--radius-control)] border border-line px-3.5 py-1.5 text-xs font-medium forced-color-adjust-none"
                >
                  {copy.preview.primarySwatchLabel}
                </span>
              </div>
            ) : null}
          </article>

          {/* 买家站页脚 Footer 预览卡 */}
          <article data-preview-footer="" className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
            <div className="border-b border-line pb-2.5">
              <h3 className="type-h3 text-ink">{copy.preview.footerCardTitle}</h3>
            </div>

            <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{publicPreview.footer.brandName ?? copy.preview.unnamedBrand}</p>

            <div className="space-y-1.5 text-xs">
              <p className="font-medium text-ink-muted">{copy.preview.footerContactHeading}</p>
              {publicPreview.footer.contactPhone || publicPreview.footer.contactEmail || publicPreview.footer.factoryAddress ? (
                <dl className="space-y-1 text-ink">
                  {publicPreview.footer.contactPhone ? (
                    <div className="flex flex-wrap gap-1.5 [overflow-wrap:anywhere]">
                      <dt className="text-ink-muted">{copy.formSection.contactPhoneLabel}:</dt>
                      <dd>{publicPreview.footer.contactPhone}</dd>
                    </div>
                  ) : null}
                  {publicPreview.footer.contactEmail ? (
                    <div className="flex flex-wrap gap-1.5 [overflow-wrap:anywhere]">
                      <dt className="text-ink-muted">{copy.formSection.contactEmailLabel}:</dt>
                      <dd>{publicPreview.footer.contactEmail}</dd>
                    </div>
                  ) : null}
                  {publicPreview.footer.factoryAddress ? (
                    <div className="flex flex-wrap gap-1.5 [overflow-wrap:anywhere]">
                      <dt className="text-ink-muted">{copy.formSection.factoryAddressLabel}:</dt>
                      <dd>{publicPreview.footer.factoryAddress}</dd>
                    </div>
                  ) : null}
                </dl>
              ) : (
                <p className="text-ink-subtle">{copy.preview.noFooterContacts}</p>
              )}
            </div>
          </article>
        </aside>
      </div>
    </div>
  )
}
