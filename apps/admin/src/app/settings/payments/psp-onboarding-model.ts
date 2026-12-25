// 收款渠道接入、只写掩码凭据、沙箱回调完整性诊断与正式环境三项门禁纯领域模型（服务端与客户端同构复用）。
// 严格执行：密钥只写不读掩码化、HTTPS 白名单回跳与开放重定向拦截、36 位原始 UUID 全量确定性脱敏。

import type zhMessages from './messages.zh-CN.json'

export type PspOnboardingMessages = typeof zhMessages

export const PSP_PROVIDERS = ['AIRWALLEX', 'STRIPE', 'PAYPAL', 'OFFLINE_WIRE'] as const
export type PspProviderCode = (typeof PSP_PROVIDERS)[number]

export const SUPPORTED_WIRE_CURRENCIES = ['USD', 'EUR', 'GBP', 'HKD', 'CNY', 'SGD', 'JPY', 'AUD', 'CAD'] as const
export type SupportedWireCurrency = (typeof SUPPORTED_WIRE_CURRENCIES)[number]

export const REQUIRED_PSP_WEBHOOK_EVENTS = [
  'payment_intent.succeeded',
  'payment_intent.payment_failed',
  'charge.refunded',
  'charge.dispute.created',
  'payout.paid',
] as const
export type PspWebhookEventCode = (typeof REQUIRED_PSP_WEBHOOK_EVENTS)[number]

export const KYB_TRUST_TIERS = ['T0', 'T1', 'T2'] as const
export type KybTrustTier = (typeof KYB_TRUST_TIERS)[number]

export type PspEnvironmentMode = 'DRAFT' | 'SANDBOX' | 'LIVE'
export type SandboxDiagnosticState = 'B007_PENDING_PLATFORM' | 'UNTESTED' | 'RD46_INCOMPLETE' | 'RD47_VERIFIED'

export type PspEntityRefPrefix = 'PSP' | 'CONN' | 'GLV' | 'SBX' | 'SCP' | 'REF'

export type ReturnUrlValidationErrorCode = 'EMPTY_URL' | 'INSECURE_HTTP' | 'INVALID_PROTOCOL' | 'OPEN_REDIRECT_RISK' | 'INVALID_URL_FORMAT'

export type CredentialValidationErrorCode =
  | 'CLIENT_ID_REQUIRED'
  | 'API_SECRET_REQUIRED'
  | 'WEBHOOK_SECRET_REQUIRED'
  | 'BANK_NAME_REQUIRED'
  | 'ACCOUNT_HOLDER_REQUIRED'
  | 'SWIFT_BIC_INVALID'
  | 'WIRE_ACCOUNT_REQUIRED'
  | ReturnUrlValidationErrorCode
  | 'SAVE_FAILED'
  | 'PROVIDER_NOT_AVAILABLE'

export type Rd45BlockerCode = 'KYB_TIER_T0_BLOCKED' | 'SANDBOX_NOT_VERIFIED' | 'COMPLIANCE_TERMS_UNSIGNED'

export type ReturnUrlValidationResult =
  | { readonly ok: true; readonly normalizedUrl: string; readonly host: string }
  | { readonly ok: false; readonly code: ReturnUrlValidationErrorCode }

export interface PspSandboxInput {
  readonly tested?: boolean
  readonly verifiedWebhooks?: readonly string[]
  readonly missingWebhooks?: readonly string[]
  readonly verifiedAtIso?: string | null
}

export interface PspSandboxDiagnostics {
  readonly state: SandboxDiagnosticState
  readonly verifiedWebhooks: readonly string[]
  readonly missingWebhooks: readonly string[]
  readonly verifiedAtIso: string | null
}

export interface Rd45ChecklistEvaluation {
  readonly kybPassed: boolean
  readonly sandboxPassed: boolean
  readonly termsPassed: boolean
  readonly blockers: readonly Rd45BlockerCode[]
  readonly allPassed: boolean
}

export interface PspOnboardingSnapshotInput {
  readonly id?: string
  readonly backendConnected?: boolean
  readonly b007SandboxAvailable?: boolean
  readonly provider?: PspProviderCode
  readonly environment?: PspEnvironmentMode
  readonly kybTier?: KybTrustTier
  readonly complianceTermsSigned?: boolean
  readonly publicClientId?: string
  readonly apiSecretMask?: string | null
  readonly webhookSecretMask?: string | null
  readonly returnUrl?: string
  readonly beneficiaryBankName?: string
  readonly accountHolder?: string
  readonly swiftBic?: string
  readonly currency?: string
  readonly wireAccountMask?: string | null
  readonly sandbox?: PspSandboxInput | null
  readonly liveActivatedAtIso?: string | null
}

export interface NormalizedPspOnboardingSnapshot {
  readonly rawConnectionId: string
  readonly connectionShortRef: string
  readonly backendConnected: boolean
  readonly b007SandboxAvailable: boolean
  readonly provider: PspProviderCode
  readonly environment: PspEnvironmentMode
  readonly kybTier: KybTrustTier
  readonly complianceTermsSigned: boolean
  readonly publicClientId: string
  readonly apiSecretMask: string | null
  readonly webhookSecretMask: string | null
  readonly returnUrl: string
  readonly beneficiaryBankName: string
  readonly accountHolder: string
  readonly swiftBic: string
  readonly currency: SupportedWireCurrency
  readonly wireAccountMask: string | null
  readonly sandboxDiagnostics: PspSandboxDiagnostics
  readonly liveActivatedAtIso: string | null
}

export interface ValidatePspCredentialDraftParams {
  readonly provider: PspProviderCode
  readonly publicClientId: string
  readonly apiSecretInput: string
  readonly existingApiSecretMask: string | null
  readonly webhookSecretInput: string
  readonly existingWebhookSecretMask: string | null
  readonly returnUrlInput: string
  readonly beneficiaryBankName: string
  readonly accountHolder: string
  readonly swiftBic: string
  readonly currency: string
  readonly wireAccountInput: string
  readonly existingWireAccountMask: string | null
}

export type CredentialErrorField =
  | 'publicClientId'
  | 'apiSecret'
  | 'webhookSecret'
  | 'beneficiaryBankName'
  | 'accountHolder'
  | 'swiftBic'
  | 'wireAccount'
  | 'returnUrl'

export type ValidatePspCredentialDraftResult =
  | {
      readonly ok: true
      readonly provider: PspProviderCode
      readonly cleanClientId: string
      readonly nextApiSecretMask: string | null
      readonly nextWebhookSecretMask: string | null
      readonly cleanBankName: string
      readonly cleanAccountHolder: string
      readonly cleanSwiftBic: string
      readonly cleanCurrency: SupportedWireCurrency
      readonly nextWireAccountMask: string | null
      readonly normalizedReturnUrl: string
    }
  | {
      readonly ok: false
      readonly errors: Partial<Record<CredentialErrorField, CredentialValidationErrorCode>>
    }

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const TOTP_SIX_DIGITS_RE = /^\d{6}$/
const SWIFT_BIC_RE = /^[A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?$/i
const SAFE_MASK_DISPLAY_RE = /^(?:•|\*){4}(?:[\s-]*(?:•|\*){4})*(?:[\s-]+[A-Za-z0-9]{2,4})?$/
const PUBLIC_DOMAIN_HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/
const IPV4_HOST_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/
const REDIRECT_QUERY_KEY_RE =
  /^(?:redirect|redirect_uri|redirect_url|return|return_to|returnurl|next|url|target|dest|destination|continue|goto|callback|callback_url)$/i

function fnv1aShortCode(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(value)
}

export function redactRawUuids(value: string, prefix: string = 'REF'): string {
  const cleanPrefix = prefix.trim().toUpperCase() || 'REF'
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => `${cleanPrefix}-${fnv1aShortCode(matched.toLowerCase())}`)
}

export function toShortPspRef(rawId: string, prefix: PspEntityRefPrefix = 'PSP'): string {
  const trimmed = rawId.trim()
  if (trimmed.length === 0) {
    return `${prefix}-000000`
  }
  if (!containsRawUuid(trimmed) && /^[A-Z0-9][A-Z0-9_-]{2,23}$/i.test(trimmed)) {
    return trimmed.toUpperCase()
  }
  return `${prefix}-${fnv1aShortCode(trimmed.toLowerCase())}`
}

export function buildScopeHashKey(tenantId: string, userId: string, locale: string): string {
  return `SCP-${fnv1aShortCode(`${tenantId}:${userId}:${locale}`)}`
}

export function maskWriteOnlySecret(rawInput: string): string {
  const trimmed = rawInput.trim()
  if (trimmed.length === 0) return ''
  const alnum = trimmed.replace(/[^A-Za-z0-9]/g, '')
  if (trimmed.length < 8 || alnum.length < 4) {
    return '•••• •••• ••••'
  }
  return `•••• •••• •••• ${alnum.slice(-4).toUpperCase()}`
}

export function sanitizeStoredSecretMask(rawFromServer: string | null | undefined): string | null {
  if (typeof rawFromServer !== 'string') return null
  const trimmed = redactRawUuids(rawFromServer.trim(), 'REF')
  if (trimmed.length === 0) return null
  if (SAFE_MASK_DISPLAY_RE.test(trimmed)) {
    return trimmed
  }
  return maskWriteOnlySecret(trimmed)
}

export function validateWhitelistReturnUrl(rawUrl: string): ReturnUrlValidationResult {
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0) {
    return { ok: false, code: 'EMPTY_URL' }
  }
  if (trimmed.startsWith('//') || trimmed.includes('\\')) {
    return { ok: false, code: 'OPEN_REDIRECT_RISK' }
  }
  if (/^http:\/\//i.test(trimmed)) {
    return { ok: false, code: 'INSECURE_HTTP' }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https:\/\//i.test(trimmed)) {
    return { ok: false, code: 'INVALID_PROTOCOL' }
  }
  if (!/^https:\/\//i.test(trimmed)) {
    return { ok: false, code: 'INVALID_URL_FORMAT' }
  }

  const afterScheme = trimmed.slice('https://'.length)
  const boundaryIdx = afterScheme.search(/[/?#]/)
  const authority = boundaryIdx >= 0 ? afterScheme.slice(0, boundaryIdx) : afterScheme
  if (authority.includes('@')) {
    return { ok: false, code: 'OPEN_REDIRECT_RISK' }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, code: 'INVALID_URL_FORMAT' }
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, code: 'INVALID_PROTOCOL' }
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return { ok: false, code: 'OPEN_REDIRECT_RISK' }
  }

  const host = parsed.hostname.toLowerCase()
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    IPV4_HOST_RE.test(host) ||
    host.includes(':') ||
    host.includes('*') ||
    !PUBLIC_DOMAIN_HOST_RE.test(host)
  ) {
    return { ok: false, code: 'INVALID_URL_FORMAT' }
  }

  if (parsed.pathname.includes('//') || parsed.pathname.includes('..')) {
    return { ok: false, code: 'OPEN_REDIRECT_RISK' }
  }

  for (const [paramKey, paramValue] of parsed.searchParams.entries()) {
    const cleanVal = paramValue.trim()
    if (REDIRECT_QUERY_KEY_RE.test(paramKey) || /^(?:https?:|javascript:|data:|\/\/)/i.test(cleanVal) || cleanVal.includes('://') || cleanVal.includes('\\')) {
      return { ok: false, code: 'OPEN_REDIRECT_RISK' }
    }
  }

  if (parsed.hash && (parsed.hash.includes('://') || parsed.hash.includes('//'))) {
    return { ok: false, code: 'OPEN_REDIRECT_RISK' }
  }

  return {
    ok: true,
    normalizedUrl: parsed.toString(),
    host,
  }
}

const ERR_API_REQ = 'API_SECRET_REQUIRED' as const
const ERR_WH_REQ = 'WEBHOOK_SECRET_REQUIRED' as const

export function validatePspCredentialDraft(params: ValidatePspCredentialDraftParams): ValidatePspCredentialDraftResult {
  const errors: Partial<Record<CredentialErrorField, CredentialValidationErrorCode>> = {}
  const isWire = params.provider === 'OFFLINE_WIRE'

  const cleanClientId = redactRawUuids(params.publicClientId.trim(), 'REF')
  const cleanBankName = redactRawUuids(params.beneficiaryBankName.trim(), 'REF')
  const cleanAccountHolder = redactRawUuids(params.accountHolder.trim(), 'REF')
  const cleanSwiftBic = params.swiftBic.trim().toUpperCase()
  const normalizedCurrency = (SUPPORTED_WIRE_CURRENCIES.includes(params.currency as SupportedWireCurrency) ? params.currency : 'USD') as SupportedWireCurrency

  let apiMask = params.existingApiSecretMask
  let whMask = params.existingWebhookSecretMask
  let wireMask = params.existingWireAccountMask

  if (!isWire) {
    if (cleanClientId.length === 0) {
      errors.publicClientId = 'CLIENT_ID_REQUIRED'
    }
    if (params.apiSecretInput.trim().length > 0) {
      apiMask = maskWriteOnlySecret(params.apiSecretInput)
    } else if (!apiMask) {
      errors.apiSecret = ERR_API_REQ
    }

    if (params.webhookSecretInput.trim().length > 0) {
      whMask = maskWriteOnlySecret(params.webhookSecretInput)
    } else if (!whMask) {
      errors.webhookSecret = ERR_WH_REQ
    }
  } else {
    if (cleanBankName.length === 0) {
      errors.beneficiaryBankName = 'BANK_NAME_REQUIRED'
    }
    if (cleanAccountHolder.length === 0) {
      errors.accountHolder = 'ACCOUNT_HOLDER_REQUIRED'
    }
    if (!SWIFT_BIC_RE.test(cleanSwiftBic)) {
      errors.swiftBic = 'SWIFT_BIC_INVALID'
    }
    if (params.wireAccountInput.trim().length > 0) {
      wireMask = maskWriteOnlySecret(params.wireAccountInput)
    } else if (!wireMask) {
      errors.wireAccount = 'WIRE_ACCOUNT_REQUIRED'
    }
  }

  const urlCheck = validateWhitelistReturnUrl(params.returnUrlInput)
  if (!urlCheck.ok) {
    errors.returnUrl = urlCheck.code
  }

  if (Object.keys(errors).length > 0 || !urlCheck.ok) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    provider: params.provider,
    cleanClientId,
    nextApiSecretMask: apiMask,
    nextWebhookSecretMask: whMask,
    cleanBankName,
    cleanAccountHolder,
    cleanSwiftBic,
    cleanCurrency: normalizedCurrency,
    nextWireAccountMask: wireMask,
    normalizedReturnUrl: urlCheck.normalizedUrl,
  }
}

export function evaluateSandboxWebhookDiagnostics(input: {
  readonly b007SandboxAvailable: boolean
  readonly tested: boolean
  readonly verifiedWebhooks?: readonly string[]
  readonly missingWebhooks?: readonly string[]
  readonly verifiedAtIso?: string | null
}): PspSandboxDiagnostics {
  if (!input.b007SandboxAvailable) {
    return {
      state: 'B007_PENDING_PLATFORM',
      verifiedWebhooks: [],
      missingWebhooks: [...REQUIRED_PSP_WEBHOOK_EVENTS],
      verifiedAtIso: null,
    }
  }

  if (!input.tested) {
    return {
      state: 'UNTESTED',
      verifiedWebhooks: [],
      missingWebhooks: [...REQUIRED_PSP_WEBHOOK_EVENTS],
      verifiedAtIso: null,
    }
  }

  const explicitMissing = input.missingWebhooks ? input.missingWebhooks.map((item) => item.trim()).filter(Boolean) : null
  const explicitVerified = input.verifiedWebhooks ? input.verifiedWebhooks.map((item) => item.trim()).filter(Boolean) : null

  let missing: string[] = []
  let verified: string[] = []

  if (explicitMissing !== null) {
    missing = [...new Set(explicitMissing)]
    const missingSet = new Set(missing)
    verified =
      explicitVerified && explicitVerified.length > 0
        ? [...new Set(explicitVerified.filter((evt) => !missingSet.has(evt)))]
        : REQUIRED_PSP_WEBHOOK_EVENTS.filter((evt) => !missingSet.has(evt))
  } else if (explicitVerified !== null) {
    const verifiedSet = new Set(explicitVerified)
    missing = REQUIRED_PSP_WEBHOOK_EVENTS.filter((evt) => !verifiedSet.has(evt))
    verified = [...new Set(explicitVerified)]
  } else {
    verified = [...REQUIRED_PSP_WEBHOOK_EVENTS]
    missing = []
  }

  if (missing.length > 0) {
    return {
      state: 'RD46_INCOMPLETE',
      verifiedWebhooks: verified,
      missingWebhooks: missing,
      verifiedAtIso: null,
    }
  }

  return {
    state: 'RD47_VERIFIED',
    verifiedWebhooks: verified.length > 0 ? verified : [...REQUIRED_PSP_WEBHOOK_EVENTS],
    missingWebhooks: [],
    verifiedAtIso: input.verifiedAtIso ?? null,
  }
}

export function evaluateRd45GoLiveChecklist(input: {
  readonly kybTier: KybTrustTier
  readonly sandboxState: SandboxDiagnosticState
  readonly complianceTermsSigned: boolean
}): Rd45ChecklistEvaluation {
  const kybPassed = input.kybTier === 'T1' || input.kybTier === 'T2'
  const sandboxPassed = input.sandboxState === 'RD47_VERIFIED'
  const termsPassed = input.complianceTermsSigned === true

  const blockers: Rd45BlockerCode[] = []
  if (!kybPassed) blockers.push('KYB_TIER_T0_BLOCKED')
  if (!sandboxPassed) blockers.push('SANDBOX_NOT_VERIFIED')
  if (!termsPassed) blockers.push('COMPLIANCE_TERMS_UNSIGNED')

  return {
    kybPassed,
    sandboxPassed,
    termsPassed,
    blockers,
    allPassed: blockers.length === 0,
  }
}

export function validateOx01TotpCode(
  raw: string,
): { readonly ok: true; readonly code: string } | { readonly ok: false; readonly reason: 'EMPTY' | 'INVALID_FORMAT' } {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, reason: 'EMPTY' }
  }
  if (!TOTP_SIX_DIGITS_RE.test(trimmed)) {
    return { ok: false, reason: 'INVALID_FORMAT' }
  }
  return { ok: true, code: trimmed }
}

export function formatPspTimestamp(iso: string | null | undefined, locale: string): string {
  if (!iso) return '—'
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return redactRawUuids(iso, 'REF')
  try {
    return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'UTC',
      hour12: false,
    }).format(new Date(ms))
  } catch {
    return new Date(ms).toISOString().slice(0, 16).replace('T', ' ')
  }
}

export function normalizePspOnboardingSnapshot(input?: PspOnboardingSnapshotInput | null): NormalizedPspOnboardingSnapshot {
  const rawConnectionId = input?.id?.trim() || 'psp-default-connection'
  const backendConnected = input?.backendConnected ?? true
  const b007SandboxAvailable = input?.b007SandboxAvailable ?? backendConnected
  const provider: PspProviderCode = input?.provider && PSP_PROVIDERS.includes(input.provider) ? input.provider : 'AIRWALLEX'
  const environment: PspEnvironmentMode =
    input?.environment === 'LIVE' || input?.environment === 'SANDBOX' || input?.environment === 'DRAFT' ? input.environment : 'DRAFT'
  const kybTier: KybTrustTier = input?.kybTier && KYB_TRUST_TIERS.includes(input.kybTier) ? input.kybTier : 'T0'
  const currency: SupportedWireCurrency =
    input?.currency && SUPPORTED_WIRE_CURRENCIES.includes(input.currency as SupportedWireCurrency) ? (input.currency as SupportedWireCurrency) : 'USD'

  const sandboxDiagnostics = evaluateSandboxWebhookDiagnostics({
    b007SandboxAvailable,
    tested: Boolean(input?.sandbox?.tested),
    verifiedWebhooks: input?.sandbox?.verifiedWebhooks,
    missingWebhooks: input?.sandbox?.missingWebhooks,
    verifiedAtIso: input?.sandbox?.verifiedAtIso ?? null,
  })

  const apiMask = sanitizeStoredSecretMask(input?.apiSecretMask)
  const whMask = sanitizeStoredSecretMask(input?.webhookSecretMask)
  const wireMask = sanitizeStoredSecretMask(input?.wireAccountMask)

  return {
    rawConnectionId,
    connectionShortRef: toShortPspRef(rawConnectionId, 'PSP'),
    backendConnected,
    b007SandboxAvailable,
    provider,
    environment,
    kybTier,
    complianceTermsSigned: Boolean(input?.complianceTermsSigned),
    publicClientId: redactRawUuids(input?.publicClientId?.trim() ?? '', 'REF'),
    apiSecretMask: apiMask,
    webhookSecretMask: whMask,
    returnUrl: redactRawUuids(input?.returnUrl?.trim() ?? '', 'REF'),
    beneficiaryBankName: redactRawUuids(input?.beneficiaryBankName?.trim() ?? '', 'REF'),
    accountHolder: redactRawUuids(input?.accountHolder?.trim() ?? '', 'REF'),
    swiftBic: input?.swiftBic?.trim().toUpperCase() ?? '',
    currency,
    wireAccountMask: wireMask,
    sandboxDiagnostics,
    liveActivatedAtIso: input?.liveActivatedAtIso ?? null,
  }
}
