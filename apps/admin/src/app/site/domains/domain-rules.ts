// D07 / F03-C8 自定义域名规范化、合法性校验、确定性 TXT/CNAME 引导与 C8 后端状态映射（客户端与服务端共用，无 Node 专属依赖）。

export type DomainBindingStatus = 'pending_txt' | 'txt_verified' | 'caa_blocked' | 'conflict_occupied' | 'ssl_active'

export type SiteDomainApiStatus = 'PENDING_DNS' | 'VERIFYING' | 'ACTIVE' | 'FAILED' | 'REMOVED'
export type SiteDomainSslStatus = 'PENDING' | 'ISSUING' | 'ACTIVE' | 'FAILED' | 'EXPIRED'
export type SiteDomainFailureReason = 'DNS_RECORD_MISMATCH' | 'CAA_RESTRICTED' | 'HOSTNAME_IN_USE' | 'CERTIFICATE_FAILED' | 'SAFE_BROWSING_FLAGGED' | 'OTHER'
export type SiteDomainVerificationState = 'PENDING_DNS' | 'PENDING_PROBE' | 'VERIFYING' | 'ACTIVE' | 'FAILED'

export type KybCaseStatusCode = 'NOT_SUBMITTED' | 'IN_REVIEW' | 'APPROVED' | 'NEEDS_INFO' | 'REJECTED'
export type KybTierLevel = 'T0' | 'T1' | 'loading' | 'unknown'

export interface DomainHealthEvent {
  readonly id: string
  readonly hostname: string
  readonly kind: 'bind' | 'txt_check' | 'caa_check' | 'unbind'
  readonly level: 'info' | 'warn' | 'error'
  readonly summary: string
  readonly at: string
}

export interface DnsProviderInfo {
  /** null: nameservers found, but not a provider we have steps for */
  readonly id: 'cloudflare' | 'godaddy' | 'namecheap' | 'alidns' | 'dnspod' | 'route53' | 'squarespace' | null
  readonly nameserver: string
}

export interface CustomDomainItem {
  /** undefined: not looked up; null: no NS record could be read */
  readonly dnsProvider?: DnsProviderInfo | null
  readonly id?: string
  readonly hostname: string
  readonly isPrimary?: boolean
  readonly txtRecordName: string
  readonly txtRecordValue: string
  readonly cnameTarget: string
  readonly status: DomainBindingStatus
  readonly apiStatus?: Exclude<SiteDomainApiStatus, 'REMOVED'>
  readonly verificationState?: SiteDomainVerificationState
  readonly sslStatus?: SiteDomainSslStatus | null
  readonly failureReason?: SiteDomainFailureReason | null
  readonly activatedAt?: string | null
  readonly certificateNotAfter?: string | null
  readonly identityConfirmed: boolean
  readonly createdAt: string
}

export interface ApiDomainCheckPayload {
  readonly id: string
  readonly domainId: string
  readonly kind: 'OWNERSHIP_TXT' | 'CNAME' | 'NS_LOOKUP' | 'CERTIFICATE' | 'SAFE_BROWSING' | 'REGISTRATION'
  readonly result: 'PASS' | 'FAIL' | 'ERROR'
  readonly failureReason: SiteDomainFailureReason | null
  readonly checkedAt: string
}

export interface ApiSiteDomainPayload {
  readonly dnsProvider?: DnsProviderInfo | null
  readonly id: string
  readonly siteId?: string
  readonly hostname: string
  readonly isPrimary?: boolean
  readonly status: SiteDomainApiStatus
  readonly sslStatus?: SiteDomainSslStatus | null
  readonly failureReason?: SiteDomainFailureReason | null
  readonly verification?: {
    readonly txtRecordName?: string
    readonly txtRecordValue?: string
    readonly cnameTarget?: string
    readonly cnameTargetConfigured?: boolean
  } | null
  readonly ownershipVerifiedAt?: string | null
  readonly activatedAt?: string | null
  readonly certificateNotAfter?: string | null
  readonly removedAt?: string | null
  readonly createdAt?: string
  readonly updatedAt?: string
}

export interface DetachedDomainReceipt {
  readonly hostname: string
  readonly removedAt: string
  readonly staticRouteRemoved: boolean
}

export type DomainValidationResult =
  | {
      readonly ok: true
      readonly hostname: string
      readonly txtRecordName: string
      readonly txtRecordValue: string
      readonly cnameTarget: string
    }
  | {
      readonly ok: false
      readonly reasonCode: 'empty' | 'ip_not_allowed' | 'reserved_suffix' | 'invalid_format'
    }

const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/
const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const RESERVED_SUFFIXES = ['.local', '.localhost', '.internal', '.invalid', '.pages.dev', '.workers.dev']
const CNAME_TARGET = 'edge.trade-platform.example'

function fnv1aHex16(input: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i)
    h1 ^= ch
    h1 = Math.imul(h1, 0x01000193) >>> 0
    h2 ^= ch ^ (i & 0xff)
    h2 = Math.imul(h2, 0x01000193) >>> 0
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`
}

export function normalizeCandidateHostname(raw: string): string {
  let s = raw.trim().toLowerCase()
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
  const slashIdx = s.search(/[/?#]/)
  if (slashIdx >= 0) s = s.slice(0, slashIdx)
  const colonIdx = s.indexOf(':')
  if (colonIdx >= 0) s = s.slice(0, colonIdx)
  return s.replace(/^\.+|\.+$/g, '')
}

export function validateCustomDomainHostname(raw: string): DomainValidationResult {
  const hostname = normalizeCandidateHostname(raw)
  if (!hostname) return { ok: false, reasonCode: 'empty' }
  if (hostname === 'localhost' || IPV4_RE.test(hostname) || hostname.includes(':')) {
    return { ok: false, reasonCode: 'ip_not_allowed' }
  }
  if (RESERVED_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    return { ok: false, reasonCode: 'reserved_suffix' }
  }
  if (hostname.length > 253 || !hostname.includes('.')) {
    return { ok: false, reasonCode: 'invalid_format' }
  }
  const labels = hostname.split('.')
  if (labels.length < 2 || labels.some((label) => !HOST_LABEL_RE.test(label))) {
    return { ok: false, reasonCode: 'invalid_format' }
  }
  const tld = labels[labels.length - 1] ?? ''
  if (tld.length < 2 || /^\d+$/.test(tld)) {
    return { ok: false, reasonCode: 'invalid_format' }
  }

  return {
    ok: true,
    hostname,
    txtRecordName: `_platform-verify.${hostname}`,
    txtRecordValue: `platform-domain-verify=${fnv1aHex16(`domain:${hostname}`)}`,
    cnameTarget: CNAME_TARGET,
  }
}

export function mapApiStatusToLegacyStatus(status: SiteDomainApiStatus, failureReason?: SiteDomainFailureReason | null): DomainBindingStatus {
  if (status === 'ACTIVE') return 'ssl_active'
  if (status === 'VERIFYING') return 'txt_verified'
  if (status === 'FAILED') {
    if (failureReason === 'CAA_RESTRICTED') return 'caa_blocked'
    if (failureReason === 'HOSTNAME_IN_USE') return 'conflict_occupied'
  }
  return 'pending_txt'
}

/** The server renews about 30 days ahead, so this few days left means renewal keeps failing */
export const CERTIFICATE_WARNING_DAYS = 21

export function certificateDaysLeft(notAfter: string, now: Date): number {
  return Math.floor((Date.parse(notAfter) - now.getTime()) / 86_400_000)
}

export function hydrateCustomDomainItem(record: ApiSiteDomainPayload, verificationStateOverride?: SiteDomainVerificationState): CustomDomainItem | null {
  if (record.status === 'REMOVED') return null
  const normalizedHost = normalizeCandidateHostname(record.hostname)
  const fallback = validateCustomDomainHostname(normalizedHost)
  const defaultTxtName = fallback.ok ? fallback.txtRecordName : `_platform-verify.${normalizedHost}`
  const defaultTxtValue = fallback.ok ? fallback.txtRecordValue : ''
  const defaultCname = fallback.ok ? fallback.cnameTarget : CNAME_TARGET

  const apiStatus: Exclude<SiteDomainApiStatus, 'REMOVED'> = record.status
  const expired = Boolean(record.certificateNotAfter) && certificateDaysLeft(record.certificateNotAfter as string, new Date()) < 0
  const effectiveVerificationState: SiteDomainVerificationState =
    verificationStateOverride ??
    (apiStatus === 'ACTIVE' ? 'ACTIVE' : apiStatus === 'FAILED' ? 'FAILED' : apiStatus === 'VERIFYING' ? 'VERIFYING' : 'PENDING_DNS')

  return {
    id: record.id,
    hostname: normalizedHost,
    isPrimary: Boolean(record.isPrimary),
    txtRecordName: record.verification?.txtRecordName || defaultTxtName,
    txtRecordValue: record.verification?.txtRecordValue || defaultTxtValue,
    // empty: the server has no CNAME target to offer
    cnameTarget: record.verification?.cnameTargetConfigured === false ? '' : record.verification?.cnameTarget || defaultCname,
    status: mapApiStatusToLegacyStatus(apiStatus, record.failureReason),
    apiStatus,
    verificationState: effectiveVerificationState,
    sslStatus: expired ? 'EXPIRED' : (record.sslStatus ?? (apiStatus === 'ACTIVE' ? 'ACTIVE' : 'PENDING')),
    certificateNotAfter: record.certificateNotAfter ?? null,
    failureReason: record.failureReason ?? null,
    activatedAt: record.activatedAt ?? null,
    identityConfirmed: true,
    dnsProvider: record.dnsProvider,
    createdAt: (record.createdAt ?? new Date().toISOString()).slice(0, 10),
  }
}

export function resolveKybState(payload: unknown): {
  readonly tier: 'T0' | 'T1'
  readonly caseStatus: KybCaseStatusCode | null
} {
  if (!payload || typeof payload !== 'object') {
    return { tier: 'T0', caseStatus: null }
  }
  const obj = payload as {
    trustLevel?: unknown
    case?: { status?: unknown } | null
  }
  const rawStatus = obj.case && typeof obj.case === 'object' ? obj.case.status : null
  const caseStatus: KybCaseStatusCode | null =
    rawStatus === 'NOT_SUBMITTED' || rawStatus === 'IN_REVIEW' || rawStatus === 'APPROVED' || rawStatus === 'NEEDS_INFO' || rawStatus === 'REJECTED'
      ? rawStatus
      : null

  if (caseStatus === 'APPROVED' || obj.trustLevel === 'T1' || obj.trustLevel === 'T2') {
    return { tier: 'T1', caseStatus: caseStatus ?? 'APPROVED' }
  }
  return { tier: 'T0', caseStatus }
}

export function formatUtcTimestamp(isoOrRaw: string | null | undefined): string {
  if (!isoOrRaw) return new Date().toISOString().replace('T', ' ').slice(0, 19)
  const parsed = new Date(isoOrRaw)
  if (Number.isNaN(parsed.getTime())) return String(isoOrRaw).slice(0, 19)
  return parsed.toISOString().replace('T', ' ').slice(0, 19)
}
