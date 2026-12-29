// UI-CT-04a (CT-BRAND-PROFILE-VISIBILITY) 纯逻辑模型：
// 严守 RSC 边界（不声明 'use client'），零硬编码色值，负责字段级公开范围过滤、
// 买家站 About 页与页脚公开预览投影、WCAG AA（4.5:1）对比度核算与品牌变更复核状态映射。

import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { contrastRatio, type FONT_FAMILIES } from '@platform/sitespec'
import { type LockedPage, readLockedPages } from '@/lib/locked-pages'

export type BrandFieldVisibility = 'public' | 'private'

export const BRAND_PROFILE_FIELD_KEYS = [
  'companyName',
  'numericFacts',
  'companyStory',
  'contactPhone',
  'contactEmail',
  'factoryAddress',
  'brandIdentity',
] as const

export type BrandProfileFieldKey = (typeof BRAND_PROFILE_FIELD_KEYS)[number]

export type BrandVisibilityMap = Record<BrandProfileFieldKey, BrandFieldVisibility>

export const NUMERIC_FACT_KEYS = ['founded_year', 'employee_count', 'factory_area_sqm', 'production_lines', 'annual_capacity'] as const

export type NumericFactKey = (typeof NUMERIC_FACT_KEYS)[number]

export interface ConfirmedNumericFact {
  readonly n: number
  readonly unit?: string
}

export type ConfirmedNumericFactsMap = Partial<Record<NumericFactKey, ConfirmedNumericFact>>

export type BrandFontFamily = (typeof FONT_FAMILIES)[number]

export type BrandLogoResolution = 'MEETS_MINIMUM' | 'BELOW_MINIMUM' | 'UNKNOWN' | 'NOT_APPLICABLE'

export interface BrandLogoPreflightSummary {
  readonly width: number | null
  readonly height: number | null
  readonly resolution: BrandLogoResolution
  readonly recordedVariants: {
    readonly light: boolean
    readonly dark: boolean
    readonly favicon: boolean
  }
}

export interface StoredContrastPair {
  readonly pair: string
  readonly status: 'pass' | 'fail' | 'unavailable'
  readonly ratio: number | null
}

export interface BrandProfileDraft {
  readonly legalName: string
  readonly displayName: string
  readonly companyStory: string
  readonly contactPhone: string
  readonly contactEmail: string
  readonly factoryAddress: string
  readonly primaryColor: string
  readonly onPrimaryColor: string
  readonly headingFont: BrandFontFamily
  readonly bodyFont: BrandFontFamily
}

export interface PublishedBrandSnapshot {
  readonly brandName: string | null
  readonly primaryColor: string
  readonly onPrimaryColor: string
  readonly headingFont: BrandFontFamily
  readonly bodyFont: BrandFontFamily
  readonly hasLogo: boolean
}

export type BrandPreviewSyncState = 'in_sync' | 'draft_differs' | 'unpublished'

export const WCAG_AA_CONTRAST_THRESHOLD = 4.5

const HEX6_PATTERN = /^[\x23][0-9a-fA-F]{6}$/

export function isValidHex6(value: string): boolean {
  return HEX6_PATTERN.test(value.trim())
}

export function createDefaultBrandVisibility(overrides?: Partial<BrandVisibilityMap>): BrandVisibilityMap {
  return {
    companyName: overrides?.companyName ?? 'public',
    numericFacts: overrides?.numericFacts ?? 'public',
    companyStory: overrides?.companyStory ?? 'public',
    contactPhone: overrides?.contactPhone ?? 'public',
    contactEmail: overrides?.contactEmail ?? 'public',
    factoryAddress: overrides?.factoryAddress ?? 'public',
    brandIdentity: overrides?.brandIdentity ?? 'public',
  }
}

export function createInitialBrandDraft(overrides?: Partial<BrandProfileDraft>): BrandProfileDraft {
  const baseTokens = ALL_BUILTIN_THEMES[0]?.tokens
  return {
    legalName: overrides?.legalName ?? '',
    displayName: overrides?.displayName ?? '',
    companyStory: overrides?.companyStory ?? '',
    contactPhone: overrides?.contactPhone ?? '',
    contactEmail: overrides?.contactEmail ?? '',
    factoryAddress: overrides?.factoryAddress ?? '',
    primaryColor: overrides?.primaryColor ?? baseTokens?.color.primary ?? '',
    onPrimaryColor: overrides?.onPrimaryColor ?? baseTokens?.color.onPrimary ?? '',
    headingFont: overrides?.headingFont ?? baseTokens?.font.heading ?? 'inter',
    bodyFont: overrides?.bodyFont ?? baseTokens?.font.body ?? 'system',
  }
}

export function evaluateBrandPreviewSync(input: {
  readonly draft: BrandProfileDraft
  readonly visibility: BrandVisibilityMap
  readonly publishedSnapshot: PublishedBrandSnapshot | null
}): BrandPreviewSyncState {
  const { draft, visibility, publishedSnapshot } = input
  if (!publishedSnapshot) {
    return 'unpublished'
  }
  const legal = draft.legalName.trim()
  const display = draft.displayName.trim()
  const draftPublicBrand = visibility.companyName === 'public' ? display || legal : ''
  const publishedBrand = (publishedSnapshot.brandName ?? '').trim()

  const draftPrimary = visibility.brandIdentity === 'public' ? draft.primaryColor.trim().toLowerCase() : ''
  const publishedPrimary = publishedSnapshot.primaryColor.trim().toLowerCase()

  const draftOnPrimary = draft.onPrimaryColor.trim().toLowerCase()
  const publishedOnPrimary = publishedSnapshot.onPrimaryColor.trim().toLowerCase()

  if (
    draftPublicBrand !== publishedBrand ||
    draftPrimary !== publishedPrimary ||
    draftOnPrimary !== publishedOnPrimary ||
    draft.headingFont !== publishedSnapshot.headingFont ||
    draft.bodyFont !== publishedSnapshot.bodyFont
  ) {
    return 'draft_differs'
  }

  return 'in_sync'
}

function truncateTwoDecimals(value: number): number {
  return Math.floor(value * 100) / 100
}

export interface BrandContrastEvaluation {
  readonly required: number
  readonly validHex: boolean
  readonly primaryRatio: number | null
  readonly failingPairs: readonly { readonly pair: string; readonly ratio: number | null }[]
  readonly passesAa: boolean
}

export function evaluateBrandColorContrast(input: {
  readonly primaryColor: string
  readonly onPrimaryColor: string
  readonly storedPairs?: readonly StoredContrastPair[]
  readonly required?: number
  readonly useLivePrimaryPair?: boolean
}): BrandContrastEvaluation {
  const required = input.required ?? WCAG_AA_CONTRAST_THRESHOLD
  const primary = input.primaryColor.trim()
  const onPrimary = input.onPrimaryColor.trim()
  const validHex = isValidHex6(primary) && isValidHex6(onPrimary)

  const storedPrimaryPair = input.storedPairs?.find((item) => item.pair === 'onPrimary/primary' && typeof item.ratio === 'number')
  const shouldUseStoredPrimary = input.useLivePrimaryPair === false && storedPrimaryPair !== undefined

  let primaryRatio: number | null = null
  if (shouldUseStoredPrimary && typeof storedPrimaryPair.ratio === 'number') {
    primaryRatio = truncateTwoDecimals(storedPrimaryPair.ratio)
  } else if (validHex) {
    const rawRatio = contrastRatio(onPrimary, primary)
    primaryRatio = Number.isNaN(rawRatio) ? null : truncateTwoDecimals(rawRatio)
  }

  const failingPairs: { readonly pair: string; readonly ratio: number | null }[] = []
  if (primaryRatio === null || primaryRatio < required) {
    failingPairs.push({ pair: 'onPrimary/primary', ratio: primaryRatio })
  }

  if (input.storedPairs) {
    for (const stored of input.storedPairs) {
      if (stored.pair === 'onPrimary/primary') continue
      if (stored.status === 'fail' || (typeof stored.ratio === 'number' && stored.ratio < required)) {
        failingPairs.push({ pair: stored.pair, ratio: stored.ratio })
      }
    }
  }

  return {
    required,
    validHex,
    primaryRatio,
    failingPairs,
    passesAa: validHex && failingPairs.length === 0,
  }
}

export interface PublicConfirmedFactEntry {
  readonly key: NumericFactKey
  readonly n: number
  readonly unit?: string
}

export interface PublicBrandPreview {
  readonly aboutPage: {
    readonly displayName: string | null
    readonly legalName: string | null
    readonly story: string | null
    readonly confirmedFacts: readonly PublicConfirmedFactEntry[]
    readonly unconfirmedFactKeys: readonly NumericFactKey[]
    readonly factoryAddress: string | null
    readonly contactEmail: string | null
    readonly contactPhone: string | null
    readonly brandColors: { readonly primary: string; readonly onPrimary: string } | null
    readonly logo: BrandLogoPreflightSummary | null
  }
  readonly footer: {
    readonly brandName: string | null
    readonly contactPhone: string | null
    readonly contactEmail: string | null
    readonly factoryAddress: string | null
    readonly brandPrimaryColor: string | null
    readonly hasLogoMark: boolean
  }
  readonly hiddenFields: readonly BrandProfileFieldKey[]
}

function nonEmptyOrNull(raw: string): string | null {
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
}

export function buildPublicBrandPreview(input: {
  readonly draft: BrandProfileDraft
  readonly visibility: BrandVisibilityMap
  readonly confirmedFacts: ConfirmedNumericFactsMap
  readonly logo: BrandLogoPreflightSummary | null
}): PublicBrandPreview {
  const { draft, visibility, confirmedFacts, logo } = input
  const hiddenFields = BRAND_PROFILE_FIELD_KEYS.filter((key) => visibility[key] === 'private')

  const legalName = visibility.companyName === 'public' ? nonEmptyOrNull(draft.legalName) : null
  const displayName = visibility.companyName === 'public' ? (nonEmptyOrNull(draft.displayName) ?? legalName) : null
  const story = visibility.companyStory === 'public' ? nonEmptyOrNull(draft.companyStory) : null
  const contactPhone = visibility.contactPhone === 'public' ? nonEmptyOrNull(draft.contactPhone) : null
  const contactEmail = visibility.contactEmail === 'public' ? nonEmptyOrNull(draft.contactEmail) : null
  const factoryAddress = visibility.factoryAddress === 'public' ? nonEmptyOrNull(draft.factoryAddress) : null

  const confirmedList: PublicConfirmedFactEntry[] = []
  const unconfirmedList: NumericFactKey[] = []
  if (visibility.numericFacts === 'public') {
    for (const key of NUMERIC_FACT_KEYS) {
      const entry = confirmedFacts[key]
      if (entry && typeof entry.n === 'number' && Number.isFinite(entry.n)) {
        confirmedList.push({ key, n: entry.n, unit: entry.unit })
      } else {
        unconfirmedList.push(key)
      }
    }
  }

  const validBrandColors =
    visibility.brandIdentity === 'public' && isValidHex6(draft.primaryColor) && isValidHex6(draft.onPrimaryColor)
      ? { primary: draft.primaryColor.trim(), onPrimary: draft.onPrimaryColor.trim() }
      : null

  const publicLogo = visibility.brandIdentity === 'public' ? logo : null

  return {
    aboutPage: {
      displayName,
      legalName,
      story,
      confirmedFacts: confirmedList,
      unconfirmedFactKeys: unconfirmedList,
      factoryAddress,
      contactEmail,
      contactPhone,
      brandColors: validBrandColors,
      logo: publicLogo,
    },
    footer: {
      brandName: displayName,
      contactPhone,
      contactEmail,
      factoryAddress,
      brandPrimaryColor: validBrandColors?.primary ?? null,
      hasLogoMark: Boolean(publicLogo),
    },
    hiddenFields,
  }
}

export function buildBrandProfilePatchPayload(draft: BrandProfileDraft, visibility: BrandVisibilityMap, expectedStoryRevision?: string | null) {
  return {
    profile: {
      legalName: draft.legalName.trim(),
      displayName: draft.displayName.trim(),
      companyStory: draft.companyStory.trim(),
      contactPhone: draft.contactPhone.trim(),
      contactEmail: draft.contactEmail.trim(),
      factoryAddress: draft.factoryAddress.trim(),
      primaryColor: draft.primaryColor.trim(),
      onPrimaryColor: draft.onPrimaryColor.trim(),
      fonts: {
        heading: draft.headingFont,
        body: draft.bodyFont,
      },
    },
    visibility: { ...visibility },
    expectedStoryRevision: expectedStoryRevision ?? null,
  }
}

export type BrandReviewState =
  | { readonly status: 'idle' }
  | { readonly status: 'submitting' }
  | { readonly status: 'review_pending'; readonly submissionId?: string }
  | {
      readonly status: 'brand_saved'
      readonly receiptId?: string
      readonly updatedDraftTexts?: number
      readonly lockedPages?: readonly LockedPage[]
      readonly storyWaiting?: boolean
    }
  | { readonly status: 'brand_denied'; readonly reason: string }
  | { readonly status: 'write_unconnected'; readonly httpStatus: number }
  | { readonly status: 'submit_failed'; readonly errorKind: 'login' | 'forbidden' | 'invalid' | 'conflict' | 'unavailable' }

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

export function resolveBrandReviewFromPatch(httpStatus: number, payload: unknown): BrandReviewState {
  const obj = asRecord(payload)

  if (httpStatus === 404 || httpStatus === 405 || httpStatus === 501 || obj?.code === 'not_connected') {
    return { status: 'write_unconnected', httpStatus }
  }

  const rawStatus = typeof obj?.status === 'string' ? obj.status : typeof obj?.reviewStatus === 'string' ? obj.reviewStatus : ''
  if (rawStatus === 'brand_denied' || rawStatus === 'denied' || rawStatus === 'rejected' || obj?.code === 'brand_denied') {
    const reason = typeof obj?.reason === 'string' ? obj.reason.trim() : ''
    return { status: 'brand_denied', reason }
  }

  if (httpStatus === 202 || rawStatus === 'review_pending' || rawStatus === 'pending') {
    const submissionId = typeof obj?.submissionId === 'string' && obj.submissionId.trim().length > 0 ? obj.submissionId.trim() : undefined
    return { status: 'review_pending', submissionId }
  }

  if (httpStatus >= 200 && httpStatus < 300) {
    const receiptId = typeof obj?.receiptId === 'string' && obj.receiptId.trim().length > 0 ? obj.receiptId.trim() : undefined
    const updatedDraftTexts = typeof obj?.updatedDraftTexts === 'number' && obj.updatedDraftTexts > 0 ? obj.updatedDraftTexts : undefined
    const lockedPages = readLockedPages(obj?.lockedPages)
    return {
      status: 'brand_saved',
      receiptId,
      updatedDraftTexts,
      ...(lockedPages.length ? { lockedPages } : {}),
      ...(obj?.storyWaiting === true ? { storyWaiting: true } : {}),
    }
  }

  if (httpStatus === 400) {
    return { status: 'submit_failed', errorKind: 'invalid' }
  }
  if (httpStatus === 409) {
    return { status: 'submit_failed', errorKind: 'conflict' }
  }
  if (httpStatus === 401) {
    return { status: 'submit_failed', errorKind: 'login' }
  }
  if (httpStatus === 403) {
    return { status: 'submit_failed', errorKind: 'forbidden' }
  }
  return { status: 'submit_failed', errorKind: 'unavailable' }
}
