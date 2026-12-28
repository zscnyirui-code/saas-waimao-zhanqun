// 平台运营台租户目录与租户 360 只读巡检纯同构领域模型（纯净 RSC 边界，严禁声明 use client）：
// - 总览 KPI 诚实解析：仅保留真实非负安全整数，任何 null / undefined / 缺失一律保留为 null（诚实展示待接入，严禁伪造为 0）；
// - 无损 BigInt 整数分多币种钱包余额解析与格式化（零 Number 浮点截断误差）；
// - 严格白名单裁剪与自由文本敏感信息擦除：彻底丢弃 email、phone、联系人与业务正文，36 位原始 UUID 确定性脱敏为短码；
// - 租户 360 巡检理由强校验（reason.trim().length >= 4 且 <= 2000 且禁止原始 UUID）与审计回执格式化。

import { currencyExponent } from '@platform/core'
import { asTenantRefQuery, isRefUuid, toMerchantRef } from '@/app/merchant-ref'
import { formatMicrosAmount } from '@/components/workbench/money'
import type zhMessages from './messages.zh-CN.json'

export type TenantDirectoryMessages = typeof zhMessages

export const TENANT_OVERVIEW_ENDPOINT = '/api/ops/tenants/overview'
export const TENANT_DIRECTORY_ENDPOINT = '/api/ops/tenants'

export const TENANT_ACCOUNT_STATUSES = ['ONBOARDING', 'ACTIVE', 'SUSPENDED', 'FROZEN', 'CLOSED'] as const
export type TenantAccountStatus = (typeof TENANT_ACCOUNT_STATUSES)[number]

export const TENANT_SITE_STATUSES = ['NORMAL', 'SUBDOMAIN_ONLY', 'FROZEN', 'OFFLINE'] as const
export type TenantSiteStatus = (typeof TENANT_SITE_STATUSES)[number]

export const TENANT_TRUST_TIERS = ['T0', 'T1', 'T2'] as const
export type TenantTrustTier = (typeof TENANT_TRUST_TIERS)[number]

export const TENANT_RISK_FLAGS = ['NONE', 'OPEN_ABUSE_REPORT', 'PAYMENT_DISPUTE', 'WORKFLOW_FAILURE_SPIKE', 'SITE_FROZEN', 'KYB_RECHECK'] as const
export type TenantRiskFlag = (typeof TENANT_RISK_FLAGS)[number]

export const TENANT_360_DIMENSIONS = ['account_status', 'wallet_balance', 'trust_tier', 'model_eligibility', 'recent_workflow_failures'] as const
export type Tenant360DimensionKey = (typeof TENANT_360_DIMENSIONS)[number]

export const INSPECTION_REASON_PRESET_KEYS = [
  'ROUTINE_INSPECTION',
  'QUEUE_TRIAGE_FOLLOWUP',
  'WORKFLOW_FAILURE_DIAGNOSIS',
  'WALLET_METADATA_RECHECK',
  'CUSTOM',
] as const
export type InspectionReasonPresetKey = (typeof INSPECTION_REASON_PRESET_KEYS)[number]

export type OpsDirectoryViewState = 'loading' | 'empty' | 'forbidden' | 'not_found' | 'error'
export type Tenant360ViewState = 'idle' | 'loading' | 'ready' | 'not_found' | 'forbidden' | 'error'
export type ShortEntityPrefix = 'TNT' | 'AUD' | 'WFL' | 'STF'

export type InspectionReasonErrorCode = 'REASON_TOO_SHORT' | 'REASON_TOO_LONG' | 'RAW_UUID_FORBIDDEN'

export type VerificationSummaryStatus = 'VERIFIED' | 'PENDING' | 'RESTRICTED' | 'NOT_CONNECTED'
export type ModelEligibilityStatus = 'ELIGIBLE' | 'RESTRICTED' | 'SUSPENDED' | 'NOT_CONNECTED'

export const MIN_INSPECTION_REASON_LENGTH = 4
export const MAX_INSPECTION_REASON_LENGTH = 2000
export const KUALA_LUMPUR_OFFSET_MS = 8 * 60 * 60 * 1000

const RAW_UUID_SINGLE_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const RAW_UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const EMAIL_GLOBAL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const INTL_PHONE_GLOBAL_RE = /\+\d{1,4}(?:[\s.-]?\d{1,8}){1,5}/g
const GROUPED_PHONE_GLOBAL_RE = /(?:\(?\d{2,4}\)?[\s.-])\d{3,4}[\s.-]\d{4}\b/g
const CONTINUOUS_PHONE_GLOBAL_RE = /\b\d{10,15}\b/g
const URL_QUERY_SECRET_RE = /\?[^\s)'"<>\]]+/g
const SIGNED_INTEGER_RE = /^-?\d+$/
const UNSIGNED_INTEGER_RE = /^\d+$/
const ISO_CURRENCY_RE = /^[A-Z]{3}$/

export interface TenantOverviewKpis {
  readonly totalTenants: number | null
  readonly pendingQueueCount: number | null
  readonly failedWorkflowsToday: number | null
  readonly externalTelemetryRate: number | null
}

export interface TenantDirectoryFilterParams {
  readonly q: string
  readonly status: string
  readonly tier: string
}

export interface TenantWalletBalance {
  readonly currency: string
  readonly balanceMinor: bigint
  readonly formatted: string
}

export interface TenantDirectoryItem {
  readonly safeKey: string
  readonly shortRef: string
  readonly lookupId: string
  readonly merchantName: string
  readonly primaryDomain: string
  readonly accountStatus: TenantAccountStatus
  readonly siteStatus: TenantSiteStatus
  readonly trustTier: TenantTrustTier
  readonly wallets: readonly TenantWalletBalance[]
  readonly riskFlags: readonly TenantRiskFlag[]
  readonly updatedAtUtc8: string
  /** the bank transfer code the merchant reads out */
  readonly remittanceCode?: string
}

export interface SanitizedWorkflowFailureItem {
  readonly workflowShortRef: string
  readonly workflowCode: string
  readonly failureCode: string
  readonly failedAtUtc8: string
}

export interface Tenant360AuditReceipt {
  readonly auditReceiptRef: string
  readonly tenantShortRef: string
  readonly merchantName: string
  readonly primaryDomain: string
  readonly reason: string
  readonly inspectedAtUtc8: string
}

export interface Tenant360Summary {
  readonly safeKey: string
  readonly tenantShortRef: string
  readonly merchantName: string
  readonly primaryDomain: string
  readonly auditReceipt: Tenant360AuditReceipt
  readonly accountStatusCard: {
    readonly accountStatus: TenantAccountStatus
    readonly siteStatus: TenantSiteStatus
    readonly countryCode: string
    readonly riskFlags: readonly TenantRiskFlag[]
    readonly updatedAtUtc8: string
  }
  readonly walletBalanceCard: {
    readonly walletConnected: boolean
    readonly creditHoldActive: boolean
    readonly wallets: readonly TenantWalletBalance[]
  }
  readonly trustTierCard: {
    readonly trustTier: TenantTrustTier
    readonly verificationStatus: VerificationSummaryStatus
    readonly openAbuseReports: number | null
  }
  readonly modelEligibilityCard: {
    readonly eligibilityStatus: ModelEligibilityStatus
    readonly profileCode: string
    readonly dailyQuotaUsedUnits: bigint | null
    readonly dailyQuotaCapUnits: bigint | null
  }
  readonly recentWorkflowFailuresCard: {
    readonly failedCount24h: number | null
    readonly recentFailures: readonly SanitizedWorkflowFailureItem[]
  }
}

let auditSeq = 0

function pad2(num: number): string {
  return String(num).padStart(2, '0')
}

function isPlainObject(val: unknown): val is Readonly<Record<string, unknown>> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function fnv1aHash36(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(-6)
}

function nextAuditReceiptRef(nowMs: number): string {
  auditSeq = (auditSeq + 1) % 10_000
  const shifted = new Date(nowMs + KUALA_LUMPUR_OFFSET_MS)
  const ymd = `${shifted.getUTCFullYear()}${pad2(shifted.getUTCMonth() + 1)}${pad2(shifted.getUTCDate())}`
  return `AUD-${ymd}-${String(auditSeq).padStart(4, '0')}`
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_SINGLE_RE.test(value)
}

export function toShortEntityRef(rawId: string, prefix: ShortEntityPrefix = 'TNT'): string {
  const normalized = rawId.trim()
  if (prefix === 'TNT' && isRefUuid(normalized)) return toMerchantRef(normalized, 'TNT')
  if (!normalized) return `${prefix}-000000`
  if (/^(?:TNT|AUD|WFL|STF)-[A-Z0-9-]{4,20}$/.test(normalized) && !containsRawUuid(normalized)) {
    return normalized
  }
  return `${prefix}-${fnv1aHash36(normalized)}`
}

export function toDomSafeKey(rawId: string, prefix = 'td'): string {
  return `${prefix}-${fnv1aHash36(rawId.trim()).toLowerCase()}`
}

export function scrubRawUuids(value: string, prefix: ShortEntityPrefix = 'TNT'): string {
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => toShortEntityRef(matched, prefix))
}

/**
 * 自由文本敏感隐私防泄露擦除：剥离任何嵌入的电子邮箱、国际/本地电话号码、查询串签名参数与 36 位原始 UUID。
 */
export function scrubSensitivePiiText(value: string): string {
  if (!value) return ''
  return scrubRawUuids(value, 'TNT')
    .replace(URL_QUERY_SECRET_RE, '')
    .replace(EMAIL_GLOBAL_RE, '[redacted]')
    .replace(INTL_PHONE_GLOBAL_RE, '[redacted]')
    .replace(GROUPED_PHONE_GLOBAL_RE, '[redacted]')
    .replace(CONTINUOUS_PHONE_GLOBAL_RE, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
}

export function formatMalaysiaDateTime(isoOrMs: string | number | null | undefined): string {
  if (isoOrMs === null || isoOrMs === undefined || isoOrMs === '') return '—'
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs)
  if (!Number.isFinite(ms)) return '—'
  const shifted = new Date(ms + KUALA_LUMPUR_OFFSET_MS)
  const datePart = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
  const timePart = `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${pad2(shifted.getUTCSeconds())}`
  return `${datePart} ${timePart} UTC+8`
}

/**
 * 无损解析最小货币整数分（或整数配额）：支持 bigint、安全整数与任意精度十进制整数字符串。
 * 遇到 null / undefined / 非整数一律返回 null，严禁伪造为 0n。
 */
export function parseMinorUnitsBigInt(raw: unknown): bigint | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'bigint') return raw
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw)) return null
    return BigInt(raw)
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!SIGNED_INTEGER_RE.test(trimmed)) return null
    return BigInt(trimmed)
  }
  return null
}

export function formatIntegerBigInt(value: bigint): string {
  const isNeg = value < 0n
  const absStr = (isNeg ? -value : value).toString()
  const grouped = absStr.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return isNeg ? `-${grouped}` : grouped
}

export function normalizeCurrencyCode(raw: unknown): string {
  if (typeof raw !== 'string') return 'USD'
  const upper = raw.trim().toUpperCase()
  return ISO_CURRENCY_RE.test(upper) ? upper : 'USD'
}

/**
 * 无损 BigInt 整数分多币种格式化（100n 整数分 = 1.00 主单位，零浮点运算）。
 */
export function formatWalletMinorBalance(minor: bigint, currency: string): string {
  const code = normalizeCurrencyCode(currency)
  const isNeg = minor < 0n
  const abs = isNeg ? -minor : minor
  const whole = abs / 100n
  const cents = abs % 100n
  const sign = isNeg ? '-' : ''
  // The input is hundredths for every currency; one without decimals is shown without them
  const fraction = currencyExponent(code) === 0 ? '' : `.${cents.toString().padStart(2, '0')}`
  return `${sign}${code} ${formatIntegerBigInt(whole)}${fraction}`
}

export function buildTenantsOverviewUrl(): string {
  return TENANT_OVERVIEW_ENDPOINT
}

export function buildTenantsDirectoryUrl(filters: TenantDirectoryFilterParams): string {
  const params = new URLSearchParams()
  const q = filters.q.trim()
  const status = filters.status.trim()
  const tier = filters.tier.trim()
  if (q) params.set('q', q)
  if (status && status !== 'ALL') params.set('status', status)
  if (tier && tier !== 'ALL') params.set('tier', tier)
  const qs = params.toString()
  return qs ? `${TENANT_DIRECTORY_ENDPOINT}?${qs}` : TENANT_DIRECTORY_ENDPOINT
}

export function buildTenant360Url(tenantIdentifier: string, reason: string): string {
  const cleanTenant = tenantIdentifier.trim()
  const validated = validateInspectionReason(reason)
  if (!cleanTenant || !validated.ok) {
    throw new Error('Inspection reason with at least 4 valid characters and target tenant identifier are required')
  }
  return `${TENANT_DIRECTORY_ENDPOINT}/${encodeURIComponent(cleanTenant)}/360?reason=${encodeURIComponent(validated.trimmed)}`
}

function parseHonestCountMetric(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'number') {
    if (Number.isSafeInteger(raw) && raw >= 0) return raw
    return null
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!UNSIGNED_INTEGER_RE.test(trimmed)) return null
    const parsed = Number(trimmed)
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
  }
  return null
}

export function createUnconnectedOverviewKpis(): TenantOverviewKpis {
  return {
    totalTenants: null,
    pendingQueueCount: null,
    failedWorkflowsToday: null,
    externalTelemetryRate: null,
  }
}

/**
 * 解析 GET /api/ops/tenants/overview：
 * 仅展示真实可算非负整数（含真实 0）；任何返回 null / undefined / 未接入字段一律保持为 null，绝不伪造为 0。
 */
export function parseTenantOverviewPayload(payload: unknown): TenantOverviewKpis {
  if (!isPlainObject(payload)) {
    return createUnconnectedOverviewKpis()
  }
  const source = isPlainObject(payload.overview) ? payload.overview : payload
  return {
    totalTenants: parseHonestCountMetric(source.totalTenants),
    pendingQueueCount: parseHonestCountMetric(source.pendingQueueCount),
    failedWorkflowsToday: parseHonestCountMetric(source.failedWorkflowsToday),
    externalTelemetryRate: parseHonestCountMetric(source.externalTelemetryRate),
  }
}

export function formatKpiMetricValue(value: number | null, notConnectedLabel: string): { readonly display: string; readonly connected: boolean } {
  if (value === null) {
    return { display: notConnectedLabel, connected: false }
  }
  return { display: formatIntegerBigInt(BigInt(value)), connected: true }
}

function normalizeAccountStatus(raw: unknown): TenantAccountStatus {
  if (typeof raw === 'string') {
    const upper = raw.trim().toUpperCase()
    if ((TENANT_ACCOUNT_STATUSES as readonly string[]).includes(upper)) {
      return upper as TenantAccountStatus
    }
  }
  return 'ACTIVE'
}

function normalizeSiteStatus(raw: unknown): TenantSiteStatus {
  if (typeof raw === 'string') {
    const upper = raw.trim().toUpperCase()
    if ((TENANT_SITE_STATUSES as readonly string[]).includes(upper)) {
      return upper as TenantSiteStatus
    }
    if (upper === 'ONLINE') return 'NORMAL'
    if (upper === 'TERMINATED') return 'OFFLINE'
  }
  return 'NORMAL'
}

function normalizeTrustTier(raw: unknown): TenantTrustTier {
  if (typeof raw === 'string') {
    const upper = raw.trim().toUpperCase()
    if ((TENANT_TRUST_TIERS as readonly string[]).includes(upper)) {
      return upper as TenantTrustTier
    }
  }
  return 'T0'
}

function normalizeRiskFlags(raw: unknown, siteStatus: TenantSiteStatus): readonly TenantRiskFlag[] {
  const out: TenantRiskFlag[] = []
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') {
        const upper = item.trim().toUpperCase()
        if ((TENANT_RISK_FLAGS as readonly string[]).includes(upper) && upper !== 'NONE' && !out.includes(upper as TenantRiskFlag)) {
          out.push(upper as TenantRiskFlag)
        }
      }
    }
  }
  if (siteStatus === 'FROZEN' && !out.includes('SITE_FROZEN')) {
    out.push('SITE_FROZEN')
  }
  return out.length > 0 ? out : ['NONE']
}

function parseWalletBalancesFromRecord(record: Readonly<Record<string, unknown>>): readonly TenantWalletBalance[] {
  const out: TenantWalletBalance[] = []
  if (Array.isArray(record.wallets)) {
    for (const entry of record.wallets) {
      if (!isPlainObject(entry)) continue
      const minor = parseMinorUnitsBigInt(entry.balanceMinor ?? entry.walletBalanceMinor ?? entry.balanceCents)
      if (minor === null) continue
      const currency = normalizeCurrencyCode(entry.currency)
      out.push({
        currency,
        balanceMinor: minor,
        formatted:
          typeof entry.balanceMicros === 'string' ? `${currency} ${formatMicrosAmount(entry.balanceMicros)}` : formatWalletMinorBalance(minor, currency),
      })
    }
  }
  if (out.length === 0) {
    const singleMinor = parseMinorUnitsBigInt(record.walletBalanceMinor ?? record.balanceMinor ?? record.balanceCents)
    if (singleMinor !== null) {
      const currency = normalizeCurrencyCode(record.currency)
      out.push({
        currency,
        balanceMinor: singleMinor,
        formatted: formatWalletMinorBalance(singleMinor, currency),
      })
    }
  }
  return out
}

/**
 * 白名单解析租户目录列表：彻底丢弃 email / phone / 联系人等一切非白名单隐私字段。
 */
export function parseTenantDirectoryPayload(
  payload: unknown,
): { readonly ok: true; readonly tenants: readonly TenantDirectoryItem[] } | { readonly ok: false } {
  const listRaw = Array.isArray(payload) ? payload : isPlainObject(payload) && Array.isArray(payload.tenants) ? payload.tenants : null
  if (!listRaw) {
    return { ok: false }
  }

  const tenants: TenantDirectoryItem[] = []
  for (const item of listRaw) {
    if (!isPlainObject(item)) continue
    const rawIdCandidate = typeof item.tenantId === 'string' ? item.tenantId : typeof item.id === 'string' ? item.id : ''
    const rawId = rawIdCandidate.trim()
    if (!rawId) continue

    const rawName =
      typeof item.merchantName === 'string'
        ? item.merchantName
        : typeof item.legalName === 'string'
          ? item.legalName
          : typeof item.displayNameZh === 'string'
            ? item.displayNameZh
            : ''
    const merchantName = scrubSensitivePiiText(rawName) || toShortEntityRef(rawId, 'TNT')
    const rawDomain = typeof item.primaryDomain === 'string' ? item.primaryDomain : ''
    const primaryDomain = scrubSensitivePiiText(rawDomain) || '—'
    const accountStatus = normalizeAccountStatus(item.accountStatus ?? item.status)
    const siteStatus = normalizeSiteStatus(item.siteStatus)
    const trustTier = normalizeTrustTier(item.trustTier ?? item.trustLevel)
    const wallets = parseWalletBalancesFromRecord(item)
    const riskFlags = normalizeRiskFlags(item.riskFlags, siteStatus)
    const updatedAtRaw = typeof item.updatedAt === 'string' ? item.updatedAt : typeof item.createdAt === 'string' ? item.createdAt : null

    tenants.push({
      safeKey: toDomSafeKey(rawId, 'td'),
      shortRef: toShortEntityRef(rawId, 'TNT'),
      lookupId: rawId,
      merchantName,
      primaryDomain,
      accountStatus,
      siteStatus,
      trustTier,
      wallets,
      riskFlags,
      updatedAtUtc8: formatMalaysiaDateTime(updatedAtRaw),
      ...(typeof item.remittanceCode === 'string' ? { remittanceCode: item.remittanceCode } : {}),
    })
  }

  return { ok: true, tenants }
}

export function filterTenantDirectoryItems(items: readonly TenantDirectoryItem[], filters: TenantDirectoryFilterParams): readonly TenantDirectoryItem[] {
  const qLower = asTenantRefQuery(filters.q).toLowerCase()
  const statusFilter = filters.status.trim().toUpperCase()
  const tierFilter = filters.tier.trim().toUpperCase()

  return items.filter((item) => {
    // "Site frozen" is a site state, not an account state
    if (statusFilter && statusFilter !== 'ALL' && (statusFilter === 'FROZEN' ? item.siteStatus : item.accountStatus) !== statusFilter) {
      return false
    }
    if (tierFilter && tierFilter !== 'ALL' && item.trustTier !== tierFilter) {
      return false
    }
    if (qLower) {
      const haystacks = [item.merchantName, item.primaryDomain, item.shortRef, item.remittanceCode ?? ''].map((text) => text.toLowerCase())
      if (!haystacks.some((text) => text.includes(qLower))) {
        return false
      }
    }
    return true
  })
}

export function validateInspectionReason(
  reason: string,
): { readonly ok: true; readonly trimmed: string } | { readonly ok: false; readonly errorCode: InspectionReasonErrorCode } {
  const trimmed = reason.trim()
  if (trimmed.length < MIN_INSPECTION_REASON_LENGTH) {
    return { ok: false, errorCode: 'REASON_TOO_SHORT' }
  }
  if (trimmed.length > MAX_INSPECTION_REASON_LENGTH) {
    return { ok: false, errorCode: 'REASON_TOO_LONG' }
  }
  if (containsRawUuid(trimmed)) {
    return { ok: false, errorCode: 'RAW_UUID_FORBIDDEN' }
  }
  return { ok: true, trimmed }
}

function normalizeVerificationStatus(raw: unknown): VerificationSummaryStatus {
  if (typeof raw === 'string') {
    const upper = raw.trim().toUpperCase()
    if (upper === 'VERIFIED' || upper === 'PENDING' || upper === 'RESTRICTED' || upper === 'NOT_CONNECTED') {
      return upper
    }
  }
  return 'NOT_CONNECTED'
}

function normalizeModelEligibilityStatus(raw: unknown): ModelEligibilityStatus {
  if (typeof raw === 'string') {
    const upper = raw.trim().toUpperCase()
    if (upper === 'ELIGIBLE' || upper === 'RESTRICTED' || upper === 'SUSPENDED' || upper === 'NOT_CONNECTED') {
      return upper
    }
  }
  return 'NOT_CONNECTED'
}

function normalizeSafeCodeLabel(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const cleaned = scrubSensitivePiiText(raw)
  return cleaned || fallback
}

/**
 * 白名单解析租户 360 五维只读巡检摘要：
 * - 严格剥离 email、phone、询盘正文、企业认证附件 URL 等敏感资料；
 * - 将全部 36 位原始 UUID（tenantId、auditReceiptRef、workflowRunId）转换为确定性脱敏短码。
 */
export function parseTenant360Payload(
  payload: unknown,
  options: {
    readonly fallbackTenant?: TenantDirectoryItem
    readonly reason: string
    readonly nowMs?: number
  },
): { readonly ok: true; readonly summary: Tenant360Summary } | { readonly ok: false } {
  if (!isPlainObject(payload)) {
    return { ok: false }
  }
  const root = isPlainObject(payload.summary) ? payload.summary : isPlainObject(payload.detail) ? payload.detail : payload
  const validatedReason = validateInspectionReason(options.reason)
  if (!validatedReason.ok) {
    return { ok: false }
  }

  const nowMs = options.nowMs ?? Date.now()
  const rawTenantId =
    typeof root.tenantId === 'string' && root.tenantId.trim()
      ? root.tenantId.trim()
      : (options.fallbackTenant?.lookupId ?? options.fallbackTenant?.shortRef ?? '')
  if (!rawTenantId) {
    return { ok: false }
  }

  const tenantShortRef = toShortEntityRef(rawTenantId, 'TNT')
  const safeKey = toDomSafeKey(rawTenantId, 'td')
  const merchantName = normalizeSafeCodeLabel(root.merchantName ?? root.legalName, '') || options.fallbackTenant?.merchantName || tenantShortRef
  const primaryDomain = normalizeSafeCodeLabel(root.primaryDomain, '') || options.fallbackTenant?.primaryDomain || '—'

  const rawAuditRef =
    typeof root.auditReceiptRef === 'string' && root.auditReceiptRef.trim()
      ? root.auditReceiptRef.trim()
      : typeof root.auditRef === 'string' && root.auditRef.trim()
        ? root.auditRef.trim()
        : ''
  const auditReceiptRef = rawAuditRef
    ? containsRawUuid(rawAuditRef)
      ? toShortEntityRef(rawAuditRef, 'AUD')
      : scrubSensitivePiiText(rawAuditRef)
    : nextAuditReceiptRef(nowMs)

  const inspectedAtUtc8 =
    typeof root.inspectedAt === 'string' && root.inspectedAt.trim() ? formatMalaysiaDateTime(root.inspectedAt) : formatMalaysiaDateTime(nowMs)

  const accountObj = isPlainObject(root.accountStatusCard) ? root.accountStatusCard : root
  const accountStatus = normalizeAccountStatus(accountObj.accountStatus ?? accountObj.status ?? options.fallbackTenant?.accountStatus)
  const siteStatus = normalizeSiteStatus(accountObj.siteStatus ?? options.fallbackTenant?.siteStatus)
  const countryCode = normalizeSafeCodeLabel(accountObj.countryCode ?? accountObj.country, '—').slice(0, 12)
  const riskFlags = normalizeRiskFlags(accountObj.riskFlags ?? options.fallbackTenant?.riskFlags, siteStatus)
  const updatedAtUtc8 = typeof accountObj.updatedAt === 'string' ? formatMalaysiaDateTime(accountObj.updatedAt) : (options.fallbackTenant?.updatedAtUtc8 ?? '—')

  const walletObj = isPlainObject(root.walletBalanceCard) ? root.walletBalanceCard : root
  const parsedWallets = parseWalletBalancesFromRecord(walletObj)
  const wallets = parsedWallets.length > 0 ? parsedWallets : (options.fallbackTenant?.wallets ?? [])
  const walletConnected = typeof walletObj.walletConnected === 'boolean' ? walletObj.walletConnected : wallets.length > 0
  const creditHoldActive = Boolean(walletObj.creditHoldActive)

  const trustObj = isPlainObject(root.trustTierCard) ? root.trustTierCard : root
  const trustTier = normalizeTrustTier(trustObj.trustTier ?? trustObj.trustLevel ?? options.fallbackTenant?.trustTier)
  const verificationStatus = normalizeVerificationStatus(trustObj.verificationStatus)
  const openAbuseReports = parseHonestCountMetric(trustObj.openAbuseReports ?? trustObj.openAbuseReportCount)

  const modelObj = isPlainObject(root.modelEligibilityCard) ? root.modelEligibilityCard : {}
  const eligibilityStatus = normalizeModelEligibilityStatus(modelObj.eligibilityStatus)
  const profileCode = normalizeSafeCodeLabel(modelObj.profileCode, '—')
  const dailyQuotaUsedRaw = parseMinorUnitsBigInt(modelObj.dailyQuotaUsedUnits)
  const dailyQuotaCapRaw = parseMinorUnitsBigInt(modelObj.dailyQuotaCapUnits)
  const dailyQuotaUsedUnits = dailyQuotaUsedRaw !== null && dailyQuotaUsedRaw >= 0n ? dailyQuotaUsedRaw : null
  const dailyQuotaCapUnits = dailyQuotaCapRaw !== null && dailyQuotaCapRaw >= 0n ? dailyQuotaCapRaw : null

  const workflowObj = isPlainObject(root.recentWorkflowFailuresCard) ? root.recentWorkflowFailuresCard : {}
  const failedCount24h = parseHonestCountMetric(workflowObj.failedCount24h)
  const recentFailures: SanitizedWorkflowFailureItem[] = []
  if (Array.isArray(workflowObj.recentFailures)) {
    for (const entry of workflowObj.recentFailures.slice(0, 5)) {
      if (!isPlainObject(entry)) continue
      const rawRunId = typeof entry.workflowRunId === 'string' ? entry.workflowRunId : typeof entry.id === 'string' ? entry.id : ''
      recentFailures.push({
        workflowShortRef: rawRunId ? toShortEntityRef(rawRunId, 'WFL') : 'WFL-000000',
        workflowCode: normalizeSafeCodeLabel(entry.workflowCode, 'WORKFLOW_JOB'),
        failureCode: normalizeSafeCodeLabel(entry.failureCode, 'EXECUTION_FAILED'),
        failedAtUtc8: typeof entry.failedAt === 'string' ? formatMalaysiaDateTime(entry.failedAt) : '—',
      })
    }
  }

  return {
    ok: true,
    summary: {
      safeKey,
      tenantShortRef,
      merchantName,
      primaryDomain,
      auditReceipt: {
        auditReceiptRef,
        tenantShortRef,
        merchantName,
        primaryDomain,
        reason: validatedReason.trimmed,
        inspectedAtUtc8,
      },
      accountStatusCard: {
        accountStatus,
        siteStatus,
        countryCode,
        riskFlags,
        updatedAtUtc8,
      },
      walletBalanceCard: {
        walletConnected,
        creditHoldActive,
        wallets,
      },
      trustTierCard: {
        trustTier,
        verificationStatus,
        openAbuseReports,
      },
      modelEligibilityCard: {
        eligibilityStatus,
        profileCode,
        dailyQuotaUsedUnits,
        dailyQuotaCapUnits,
      },
      recentWorkflowFailuresCard: {
        failedCount24h,
        recentFailures,
      },
    },
  }
}

export function parseExplicitDirectoryViewState(raw?: string | string[]): OpsDirectoryViewState | null {
  const val = Array.isArray(raw) ? raw[0] : raw
  if (val === 'loading' || val === 'empty' || val === 'forbidden' || val === 'not_found' || val === 'error') {
    return val
  }
  return null
}

export function classifyDirectoryHttpFailure(status: number): {
  readonly state: 'forbidden' | 'not_found' | 'error'
  readonly httpStatus: number
} {
  if (status === 403) return { state: 'forbidden', httpStatus: 403 }
  if (status === 404) return { state: 'not_found', httpStatus: 404 }
  return { state: 'error', httpStatus: status }
}

export function classifyTenant360HttpFailure(status: number): {
  readonly state: 'not_found' | 'forbidden' | 'error'
  readonly httpStatus: number
} {
  if (status === 404) return { state: 'not_found', httpStatus: 404 }
  if (status === 403) return { state: 'forbidden', httpStatus: 403 }
  return { state: 'error', httpStatus: status }
}
