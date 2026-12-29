// 企业资料、通知偏好矩阵与品牌档案纯同构领域模型及 WCAG 2.2 相对亮度对比度计算器。
// 保持纯同构无副作用设计，零硬编码十六进制色值，前后端与单测环境行为完全一致。

import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { FONT_FAMILIES } from '@platform/sitespec'
import { z } from 'zod'
import type zhMessages from './messages.zh-CN.json'

export type ProfileBrandMessages = typeof zhMessages
export type ProfileBrandLocale = 'zh-CN' | 'en'
export type SaveLifecycleState = 'idle' | 'saving' | 'saved' | 'error'
export type ProfileBrandAccessMode = 'editable' | 'forbidden'
export type ProfileBrandRefPrefix = 'ORG' | 'MBR' | 'PRF' | 'FNT' | 'REF'

export const WCAG_AA_MIN_CONTRAST = 4.5
export const SELF_HOSTED_FONT_MAX_BYTES = 5 * 1024 * 1024
export const MAX_BANNED_TERMS = 50
export const MAX_BANNED_TERM_LENGTH = 64

export const PROFILE_BRAND_ENDPOINTS = {
  companyProfile: '/api/company/profile',
  numericFacts: '/api/company/numeric-facts',
  notificationPreferences: '/api/notifications/preferences',
  notificationEffective: '/api/notifications/preferences/effective',
  quietHours: '/api/notifications/quiet-hours',
  brandColorContrast: '/api/company/brand/color-contrast',
  brandFonts: '/api/company/brand/fonts',
} as const

export const PROFILE_BRAND_FONT_FAMILIES = FONT_FAMILIES
export type ProfileBrandFontFamily = (typeof PROFILE_BRAND_FONT_FAMILIES)[number]

export const PROFILE_NOTIFY_EVENTS = [
  'inquiry.received',
  'inquiry.unattended',
  'quote.accepted',
  'payment.slip_uploaded',
  'site.published',
  'site.publish_failed',
  'wallet.low_balance',
  'payment.failed',
  'security.alert',
] as const

export type ProfileNotifyEventKey = (typeof PROFILE_NOTIFY_EVENTS)[number]

export const PROFILE_NOTIFY_CHANNELS = ['IN_APP', 'WEB_PUSH', 'EMAIL'] as const
export type ProfileNotifyChannel = (typeof PROFILE_NOTIFY_CHANNELS)[number]

export const PROFILE_IANA_TIMEZONES = [
  'Asia/Shanghai',
  'Asia/Hong_Kong',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Los_Angeles',
  'UTC',
] as const

export interface ProfileBrandWorkspaceSummary {
  readonly workspaceShortRef: string
  readonly memberShortRef: string
  readonly scopeKey: string
}

export interface CompanyProfileDraft {
  readonly companyName: string
  /** undefined while nothing was loaded or typed: the save then leaves the stored English name alone */
  readonly companyNameEn?: string
  readonly registeredAddress: string
  readonly employeeCount: string
  readonly foundedYear: string
}

export type CompanyProfileFieldErrorCode = 'required' | 'too_long' | 'invalid_employee_count' | 'invalid_founded_year'

export type CompanyProfileValidation =
  | {
      readonly ok: true
      readonly payload: {
        readonly companyName: string
        readonly companyNameEn?: string
        readonly registeredAddress: string
        readonly employeeCount: number | null
        readonly foundedYear: number | null
      }
    }
  | {
      readonly ok: false
      readonly fieldErrors: Partial<Record<keyof CompanyProfileDraft, CompanyProfileFieldErrorCode>>
    }

export interface NotifyMatrixRowDraft {
  readonly eventType: ProfileNotifyEventKey
  readonly inApp: boolean
  readonly webPush: boolean
  readonly email: boolean
  readonly digest: boolean
}

export interface EffectiveNotificationSnapshot {
  readonly channels: readonly string[] | null
  readonly digest: boolean | null
  readonly quietStartMinute: number | null
  readonly quietEndMinute: number | null
  readonly timeZone: string | null
}

export interface QuietHoursDraft {
  readonly startHour: number
  readonly endHour: number
  readonly timeZone: string
}

export type QuietHoursValidation =
  | { readonly ok: true; readonly overnight: boolean; readonly durationHours: number }
  | { readonly ok: false; readonly reason: 'same_hour' | 'out_of_range' | 'invalid_timezone' }

export interface StoredBrandContrastPair {
  readonly pair: string
  readonly status: 'pass' | 'fail' | 'unavailable'
  readonly ratio: number | null
}

export interface BrandContrastPairCheck {
  readonly pair: string
  readonly ratio: number | null
  readonly formattedRatio: string
  readonly meetsThreshold: boolean
  readonly invalidHex: boolean
}

export interface BrandContrastGateEvaluation {
  readonly required: number
  readonly validHex: boolean
  readonly onPrimaryRatio: number | null
  readonly textBackgroundRatio: number | null
  readonly lowestRatio: number | null
  readonly formattedLowestRatio: string
  readonly pairs: readonly BrandContrastPairCheck[]
  readonly failingPairs: readonly BrandContrastPairCheck[]
  readonly passesAa: boolean
}

export interface SelfHostedFontAsset {
  readonly shortRef: string
  readonly fileName: string
  readonly format: 'woff2'
  readonly byteLength: number
}

export interface BrandArchiveDraft {
  readonly primaryColor: string
  readonly onPrimaryColor: string
  readonly backgroundColor: string
  readonly textColor: string
  readonly headingFont: ProfileBrandFontFamily
  readonly bodyFont: ProfileBrandFontFamily
  readonly bannedTerms: readonly string[]
  readonly uploadedFonts: readonly SelfHostedFontAsset[]
}

const UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SIX_DIGIT_HEX_RE = /^[\x23][0-9a-fA-F]{6}$/
const IANA_TIMEZONE_RE = /^(?:UTC|[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+){1,2})$/
const EXTERNAL_URL_RE = /^(?:https?:\/\/|\/\/)/i

function fnv1aHex8(seed: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).toUpperCase().padStart(8, '0')
}

export function containsRawUuid(value: string): boolean {
  if (typeof value !== 'string') return false
  return UUID_SINGLE_RE.test(value)
}

export function toShortProfileRef(rawId: string, prefix: ProfileBrandRefPrefix = 'REF'): string {
  const trimmed = String(rawId ?? '').trim()
  if (!trimmed) return `${prefix}-00000000`
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) {
    return `${prefix}-${fnv1aHex8(trimmed.toLowerCase())}`
  }
  const cleaned = trimmed.replace(UUID_GLOBAL_RE, (matched) => fnv1aHex8(matched.toLowerCase()))
  const alphaNum = cleaned.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  if (alphaNum.length >= 6 && alphaNum.length <= 10) {
    return `${prefix}-${alphaNum}`
  }
  return `${prefix}-${fnv1aHex8(trimmed)}`
}

export function redactRawUuids(value: string, prefix: ProfileBrandRefPrefix = 'REF'): string {
  if (!value) return ''
  return value.replace(UUID_GLOBAL_RE, (matched) => toShortProfileRef(matched, prefix))
}

export function buildProfileBrandWorkspaceSummary(input: {
  readonly rawTenantId: string
  readonly rawUserId: string
  readonly locale?: string
}): ProfileBrandWorkspaceSummary {
  const workspaceShortRef = toShortProfileRef(input.rawTenantId, 'ORG')
  const memberShortRef = toShortProfileRef(input.rawUserId, 'MBR')
  const safeLocale = input.locale === 'en' ? 'en' : 'zh-CN'
  return {
    workspaceShortRef,
    memberShortRef,
    scopeKey: `${workspaceShortRef}:${memberShortRef}:${safeLocale}`,
  }
}

export function createInitialCompanyProfileDraft(overrides?: Partial<CompanyProfileDraft>): CompanyProfileDraft {
  return {
    companyName: overrides?.companyName ?? '',
    ...(overrides?.companyNameEn !== undefined ? { companyNameEn: overrides.companyNameEn } : {}),
    registeredAddress: overrides?.registeredAddress ?? '',
    employeeCount: overrides?.employeeCount ?? '',
    foundedYear: overrides?.foundedYear ?? '',
  }
}

export function validateCompanyProfileDraft(draft: CompanyProfileDraft, maxYear = new Date().getUTCFullYear()): CompanyProfileValidation {
  const fieldErrors: Partial<Record<keyof CompanyProfileDraft, CompanyProfileFieldErrorCode>> = {}
  const companyName = draft.companyName.trim()
  const companyNameEn = draft.companyNameEn?.trim()
  const registeredAddress = draft.registeredAddress.trim()
  const empRaw = draft.employeeCount.trim()
  const yearRaw = draft.foundedYear.trim()

  if (companyName.length === 0 || companyName.length > 160) {
    fieldErrors.companyName = 'required'
  }
  if (companyNameEn && companyNameEn.length > 160) {
    fieldErrors.companyNameEn = 'too_long'
  }
  if (registeredAddress.length === 0 || registeredAddress.length > 300) {
    fieldErrors.registeredAddress = 'required'
  }

  const parsedEmployees = /^\d+$/.test(empRaw) ? Number.parseInt(empRaw, 10) : Number.NaN
  if (empRaw && (!Number.isInteger(parsedEmployees) || parsedEmployees < 1 || parsedEmployees > 2_000_000)) {
    fieldErrors.employeeCount = 'invalid_employee_count'
  }

  const parsedYear = /^\d{4}$/.test(yearRaw) ? Number.parseInt(yearRaw, 10) : Number.NaN
  if (yearRaw && (!Number.isInteger(parsedYear) || parsedYear < 1800 || parsedYear > maxYear)) {
    fieldErrors.foundedYear = 'invalid_founded_year'
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors }
  }

  return {
    ok: true,
    payload: {
      companyName,
      ...(companyNameEn !== undefined ? { companyNameEn } : {}),
      registeredAddress,
      employeeCount: empRaw ? parsedEmployees : null,
      foundedYear: yearRaw ? parsedYear : null,
    },
  }
}

const effectivePreferenceSchema = z.strictObject({
  preference: z.strictObject({
    channels: z.array(z.string()).nullable(),
    digest: z.boolean().nullable(),
    quietStartMinute: z.number().int().min(0).max(1439).nullable(),
    quietEndMinute: z.number().int().min(0).max(1439).nullable(),
    timeZone: z.string().nullable(),
  }),
})

export function parseEffectivePreferencePayload(raw: unknown): { ok: true; value: EffectiveNotificationSnapshot } | { ok: false } {
  const parsed = effectivePreferenceSchema.safeParse(raw)
  if (!parsed.success) return { ok: false }
  return { ok: true, value: parsed.data.preference }
}

export function deriveNotifyRowFromEffective(
  eventType: ProfileNotifyEventKey,
  effective: Pick<EffectiveNotificationSnapshot, 'channels' | 'digest'> | null,
): NotifyMatrixRowDraft {
  if (!effective || effective.channels === null) {
    return {
      eventType,
      inApp: true,
      webPush: false,
      email: true,
      digest: effective?.digest ?? false,
    }
  }
  const set = new Set(effective.channels.map((ch) => ch.trim().toUpperCase()))
  return {
    eventType,
    inApp: set.has('IN_APP'),
    webPush: set.has('WEB_PUSH'),
    email: set.has('EMAIL'),
    digest: effective.digest ?? false,
  }
}

export function createInitialNotifyMatrixRows(overrides?: readonly NotifyMatrixRowDraft[]): NotifyMatrixRowDraft[] {
  if (overrides && overrides.length > 0) {
    return overrides.map((row) => ({ ...row }))
  }
  return PROFILE_NOTIFY_EVENTS.map((eventType) => deriveNotifyRowFromEffective(eventType, null))
}

export function toggleNotifyMatrixChannel(
  rows: readonly NotifyMatrixRowDraft[],
  eventType: ProfileNotifyEventKey,
  channel: ProfileNotifyChannel,
): NotifyMatrixRowDraft[] {
  return rows.map((row) => {
    if (row.eventType !== eventType) return row
    if (channel === 'IN_APP') return { ...row, inApp: !row.inApp }
    if (channel === 'WEB_PUSH') return { ...row, webPush: !row.webPush }
    return { ...row, email: !row.email }
  })
}

export function buildNotificationPreferencesPayload(rows: readonly NotifyMatrixRowDraft[], timeZone: string) {
  return {
    timeZone,
    preferences: rows.map((row) => {
      const channels: ProfileNotifyChannel[] = []
      if (row.inApp) channels.push('IN_APP')
      if (row.webPush) channels.push('WEB_PUSH')
      if (row.email) channels.push('EMAIL')
      return {
        eventType: row.eventType,
        channels,
        digest: row.digest,
      }
    }),
  }
}

export function isValidIanaTimeZone(tz: string): boolean {
  const trimmed = tz.trim()
  if (!IANA_TIMEZONE_RE.test(trimmed)) return false
  try {
    Intl.DateTimeFormat(undefined, { timeZone: trimmed })
    return true
  } catch {
    return false
  }
}

export function validateQuietHoursWindow(draft: QuietHoursDraft): QuietHoursValidation {
  if (
    !Number.isInteger(draft.startHour) ||
    !Number.isInteger(draft.endHour) ||
    draft.startHour < 0 ||
    draft.startHour > 23 ||
    draft.endHour < 0 ||
    draft.endHour > 23
  ) {
    return { ok: false, reason: 'out_of_range' }
  }
  if (!isValidIanaTimeZone(draft.timeZone)) {
    return { ok: false, reason: 'invalid_timezone' }
  }
  if (draft.startHour === draft.endHour) {
    return { ok: false, reason: 'same_hour' }
  }
  const overnight = draft.startHour > draft.endHour
  const durationHours = (draft.endHour - draft.startHour + 24) % 24
  return { ok: true, overnight, durationHours }
}

export function formatHourLabel(hour: number): string {
  const normalized = Math.max(0, Math.min(23, Math.trunc(hour)))
  return `${String(normalized).padStart(2, '0')}:00`
}

export function isValidSixDigitHex(value: string): boolean {
  if (typeof value !== 'string') return false
  return SIX_DIGIT_HEX_RE.test(value.trim())
}

export function computeRelativeLuminance(hexColor: string): number {
  const trimmed = typeof hexColor === 'string' ? hexColor.trim() : ''
  if (!SIX_DIGIT_HEX_RE.test(trimmed)) return Number.NaN
  const channel = (offset: number): number => {
    const srgb = Number.parseInt(trimmed.slice(offset, offset + 2), 16) / 255
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

export function computeWcagContrastRatio(fgHex: string, bgHex: string): number {
  const lumA = computeRelativeLuminance(fgHex)
  const lumB = computeRelativeLuminance(bgHex)
  if (Number.isNaN(lumA) || Number.isNaN(lumB)) return Number.NaN
  return (Math.max(lumA, lumB) + 0.05) / (Math.min(lumA, lumB) + 0.05)
}

export function truncateContrastRatio(rawRatio: number): number {
  if (!Number.isFinite(rawRatio) || rawRatio <= 0) return Number.NaN
  return Math.floor(rawRatio * 100) / 100
}

export function formatContrastRatio(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return '--'
  return `${(Math.floor(ratio * 100) / 100).toFixed(2)}:1`
}

export function evaluateBrandContrastGate(input: {
  readonly primaryColor: string
  readonly onPrimaryColor: string
  readonly backgroundColor?: string
  readonly textColor?: string
  readonly storedPairs?: readonly StoredBrandContrastPair[]
  readonly required?: number
}): BrandContrastGateEvaluation {
  const baseTokens = ALL_BUILTIN_THEMES[0]?.tokens
  const required = input.required ?? WCAG_AA_MIN_CONTRAST
  const primary = input.primaryColor.trim()
  const onPrimary = input.onPrimaryColor.trim()
  const background = (input.backgroundColor ?? baseTokens?.color.background ?? '').trim()
  const text = (input.textColor ?? baseTokens?.color.text ?? '').trim()

  const primaryValid = isValidSixDigitHex(primary) && isValidSixDigitHex(onPrimary)
  const textBgValid = isValidSixDigitHex(background) && isValidSixDigitHex(text)
  const validHex = primaryValid && textBgValid

  const rawOnPrimary = primaryValid ? computeWcagContrastRatio(onPrimary, primary) : Number.NaN
  const onPrimaryRatio = Number.isNaN(rawOnPrimary) ? null : truncateContrastRatio(rawOnPrimary)

  const rawTextBg = textBgValid ? computeWcagContrastRatio(text, background) : Number.NaN
  const textBackgroundRatio = Number.isNaN(rawTextBg) ? null : truncateContrastRatio(rawTextBg)

  const primaryOk = onPrimaryRatio !== null && onPrimaryRatio >= required
  const textBgOk = textBackgroundRatio !== null && textBackgroundRatio >= required

  const pairs: BrandContrastPairCheck[] = [
    {
      pair: 'onPrimary/primary',
      ratio: onPrimaryRatio,
      formattedRatio: formatContrastRatio(onPrimaryRatio),
      meetsThreshold: primaryOk,
      invalidHex: !primaryValid,
    },
    {
      pair: 'text/background',
      ratio: textBackgroundRatio,
      formattedRatio: formatContrastRatio(textBackgroundRatio),
      meetsThreshold: textBgOk,
      invalidHex: !textBgValid,
    },
  ]

  if (input.storedPairs) {
    for (const stored of input.storedPairs) {
      if (stored.pair === 'onPrimary/primary' || stored.pair === 'text/background') continue
      if (stored.status === 'fail' || (typeof stored.ratio === 'number' && stored.ratio < required)) {
        const truncated = typeof stored.ratio === 'number' ? truncateContrastRatio(stored.ratio) : null
        pairs.push({
          pair: stored.pair,
          ratio: truncated,
          formattedRatio: formatContrastRatio(truncated),
          meetsThreshold: false,
          invalidHex: false,
        })
      }
    }
  }

  const failingPairs = pairs.filter((item) => !item.meetsThreshold)
  const numericRatios = pairs.map((item) => item.ratio).filter((val): val is number => typeof val === 'number' && Number.isFinite(val))
  const lowestRatio = numericRatios.length > 0 ? Math.min(...numericRatios) : null

  return {
    required,
    validHex,
    onPrimaryRatio,
    textBackgroundRatio,
    lowestRatio,
    formattedLowestRatio: formatContrastRatio(lowestRatio),
    pairs,
    failingPairs,
    passesAa: validHex && failingPairs.length === 0,
  }
}

export function createInitialBrandArchiveDraft(overrides?: Partial<BrandArchiveDraft>): BrandArchiveDraft {
  const baseTokens = ALL_BUILTIN_THEMES[0]?.tokens
  return {
    primaryColor: overrides?.primaryColor ?? baseTokens?.color.primary ?? '',
    onPrimaryColor: overrides?.onPrimaryColor ?? baseTokens?.color.onPrimary ?? '',
    backgroundColor: overrides?.backgroundColor ?? baseTokens?.color.background ?? '',
    textColor: overrides?.textColor ?? baseTokens?.color.text ?? '',
    headingFont: overrides?.headingFont ?? baseTokens?.font.heading ?? 'inter',
    bodyFont: overrides?.bodyFont ?? baseTokens?.font.body ?? 'system',
    bannedTerms: overrides?.bannedTerms ? [...overrides.bannedTerms] : [],
    uploadedFonts: overrides?.uploadedFonts ? [...overrides.uploadedFonts] : [],
  }
}

export function validateAndAddBannedTerm(
  existing: readonly string[],
  candidate: string,
):
  | { readonly ok: true; readonly nextTerms: string[]; readonly addedTerm: string }
  | { readonly ok: false; readonly reason: 'empty' | 'too_long' | 'duplicate' | 'limit_reached' } {
  const normalized = candidate.trim().replace(/\s+/g, ' ')
  if (!normalized) {
    return { ok: false, reason: 'empty' }
  }
  if (normalized.length > MAX_BANNED_TERM_LENGTH) {
    return { ok: false, reason: 'too_long' }
  }
  if (existing.length >= MAX_BANNED_TERMS) {
    return { ok: false, reason: 'limit_reached' }
  }
  const lower = normalized.toLowerCase()
  if (existing.some((term) => term.trim().toLowerCase() === lower)) {
    return { ok: false, reason: 'duplicate' }
  }
  return {
    ok: true,
    nextTerms: [...existing, normalized],
    addedTerm: normalized,
  }
}

export function removeBannedTerm(existing: readonly string[], targetTerm: string): string[] {
  return existing.filter((term) => term !== targetTerm)
}

export function validateSelfHostedFontFile(input: {
  readonly fileName: string
  readonly byteLength: number
  readonly mimeType?: string
}):
  | { readonly ok: true; readonly cleanFileName: string }
  | { readonly ok: false; readonly reason: 'external_url_forbidden' | 'not_woff2' | 'empty_file' | 'too_large' } {
  const rawName = String(input.fileName ?? '').trim()
  if (EXTERNAL_URL_RE.test(rawName) || rawName.includes('://')) {
    return { ok: false, reason: 'external_url_forbidden' }
  }
  const baseName = rawName.split(/[\\/]/).pop()?.trim() ?? ''
  if (!baseName || !/\.woff2$/i.test(baseName)) {
    return { ok: false, reason: 'not_woff2' }
  }
  if (!Number.isFinite(input.byteLength) || input.byteLength <= 0) {
    return { ok: false, reason: 'empty_file' }
  }
  if (input.byteLength > SELF_HOSTED_FONT_MAX_BYTES) {
    return { ok: false, reason: 'too_large' }
  }
  const cleanFileName = redactRawUuids(baseName, 'FNT')
  return { ok: true, cleanFileName }
}
