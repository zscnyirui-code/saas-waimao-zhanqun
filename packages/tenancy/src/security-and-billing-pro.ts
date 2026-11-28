// PKG-35：A1-04/06/08/09/10/11/15 身份安全加强（地区信号与异地登录提醒、RFC6238 TOTP 两步验证、10个哈希恢复码与72h所有者申诉冷静期、协议重大版本重签、内测邀请码、短信OTP钱包扣费回退）+ A5-04/07/19 价目表提前30天涨价守卫、自动充值熔断与 MY/US 税务收据发票。

import { createHash, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import {
  ADMIN_LOCALES,
  type AdminLocale,
  AppError,
  type AuditSink,
  DEFAULT_ADMIN_LOCALE,
  pickLocale,
  safeInt,
  type WalletCurrency,
  type WalletGate,
} from '@platform/core'
import { createBillingAndTaxGuardHandlers } from './billing-and-tax-guards.ts'
import { createTotpAndRecoveryHandlers } from './totp-and-recovery.ts'

export type LegalDocKind = 'TERMS' | 'DPA' | 'PRIVACY' | 'AI_NOTICE' | 'ACCEPTABLE_USE'

export interface TotpEnrollmentBundle {
  readonly userId: string
  readonly base32Key: string
  readonly otpauthUri: string
  readonly recoveryCodesPlainOnce: readonly string[]
}

export interface OwnerRecoveryCase {
  readonly caseId: string
  readonly tenantId: string
  readonly ownerUserId: string
  readonly status: 'PENDING_COOLDOWN' | 'CANCELLED_BY_OWNER' | 'COMPLETED'
  readonly requestedAtIso: string
  readonly maturesAtIso: string
  readonly notifiedAllMembers: true
}

export interface PriceSheetVersion {
  readonly versionId: string
  readonly publishedAtIso: string
  readonly effectiveFromIso: string
  readonly ratesMicrosUsd: Readonly<Record<string, number>>
}

export interface AutoTopupConfig {
  readonly tenantId: string
  readonly enabled: boolean
  readonly triggerBelowMicros: number
  readonly topupAmountMinor: number
  readonly currency: WalletCurrency
  readonly maxAutoTopupsPerMonth: number
}

export interface FormalRechargeInvoice {
  readonly invoiceNumber: string
  readonly tenantId: string
  readonly billingEntity: 'MY_SDN_BHD' | 'US_INC'
  readonly legalIssuerName: string
  readonly issuerTaxRegNo: string
  readonly buyerLegalName: string
  readonly buyerTaxId: string | null
  readonly currency: WalletCurrency
  readonly subtotalMinor: number
  readonly taxRateBps: number
  readonly taxMinor: number
  readonly totalMinor: number
  readonly myInvoisStructuredPayload: Readonly<Record<string, unknown>> | null
  readonly issuedAtIso: string
}

export interface SecurityAndBillingGuardSuite {
  // A1-04 / A1-11 浏览器地区信号初始化与新国家登录提醒
  initializePreferenceFromRegionSignal(input: { readonly acceptLanguageHeader: string; readonly browserTimeZone: string }): {
    readonly preferredLocale: AdminLocale
    readonly timeZone: string
    readonly inferredCountry: string
  }
  recordLoginGeoAndEvaluateAlert(input: { readonly tenantId: string; readonly userId: string; readonly countryCode: string; readonly deviceLabel: string }): {
    readonly isNewCountryAlert: boolean
    readonly previousCountries: readonly string[]
  }

  // A1-06 / A1-08 RFC 6238 TOTP 两步验证、防重放、10 个一次性哈希恢复码与 72h 所有者申诉冷却
  enrollTotp2fa(input: { readonly userId: string; readonly accountEmail: string }): TotpEnrollmentBundle
  generateCurrentTotpCodeForTestOrClient(base32Key: string, timestampMs?: number): string
  verifyAndEnableTotp2fa(input: { readonly userId: string; readonly code: string; readonly timestampMs?: number }): { readonly enabled: true }
  verifyTotpStep(input: { readonly userId: string; readonly code: string; readonly timestampMs?: number }): { readonly verified: true }
  consumeRecoveryCodeOnce(input: { readonly userId: string; readonly recoveryCode: string }): { readonly remainingCodes: number }
  initiateOwner2faLossRecovery(input: { readonly tenantId: string; readonly ownerUserId: string }): OwnerRecoveryCase
  cancelOwner2faLossRecovery(caseId: string): OwnerRecoveryCase
  completeOwner2faLossRecoveryAfter72h(caseId: string): OwnerRecoveryCase

  // A1-09 必签协议版本台账与重大更新重签拦截
  publishLegalDocRequirement(input: { readonly docKind: LegalDocKind; readonly version: string; readonly requiresReconsent: boolean }): void
  acceptLegalDocumentVersion(input: { readonly tenantId: string; readonly userId: string; readonly docKind: LegalDocKind; readonly version: string }): void
  assertAllRequiredLegalDocsAccepted(tenantId: string): { readonly compliant: true; readonly acceptedVersions: Readonly<Record<string, string>> }

  // A1-10 内测邀请码门禁（全局开关 + 使用上限 + 到期时间）
  setBetaInviteGateEnabled(enabled: boolean): void
  createBetaInviteCode(input: { readonly code: string; readonly maxUses: number; readonly expiresAtIso: string }): void
  redeemBetaInviteIfRequired(code?: string): { readonly allowed: true; readonly remainingUses: number | null }

  // A1-15 手机号短信验证码登录与钱包按次扣费回退
  requestPhoneSmsOtp(input: {
    readonly phoneE164: string
    readonly tenantIdForBilling?: string
    readonly walletGate?: WalletGate
  }): Promise<{ readonly challengeId: string; readonly devCode: string; readonly chargedSmsMicrosUsd: number }>
  verifyPhoneSmsOtp(input: { readonly challengeId: string; readonly code: string }): { readonly phoneE164: string }

  // A5-04 公开价目表版本与上调价格提前 30 天通知硬守卫
  publishPriceSheetVersion(input: {
    readonly versionId: string
    readonly publishedAtIso: string
    readonly effectiveFromIso: string
    readonly ratesMicrosUsd: Readonly<Record<string, number>>
  }): PriceSheetVersion
  getActivePriceSheet(atIso: string): PriceSheetVersion | null

  // A5-07 自动充值阈值、月次数上限与连续失败自动退回手动充值
  configureAutoTopup(config: AutoTopupConfig): void
  evaluateAndRunAutoTopup(input: {
    readonly tenantId: string
    readonly currentAvailableMicros: number
    readonly chargeCardFn: (amountMinor: number, currency: WalletCurrency) => Promise<{ readonly succeeded: boolean }>
  }): Promise<{
    readonly triggered: boolean
    readonly charged: boolean
    readonly autoDisabledToManual: boolean
    readonly monthlyUsedCount: number
  }>

  // A5-19 正式充值收据与马来西亚/美国主体税务电子发票（含 MyInvois 结构化载荷）
  issueFormalRechargeInvoice(input: {
    readonly tenantId: string
    readonly billingEntity: 'MY_SDN_BHD' | 'US_INC'
    readonly buyerLegalName: string
    readonly buyerCountry: string
    readonly buyerTaxId?: string | null
    readonly currency: WalletCurrency
    readonly paidTotalMinor: number
  }): FormalRechargeInvoice
}

const REQUIRED_LEGAL_DOC_KINDS: readonly LegalDocKind[] = ['TERMS', 'DPA', 'PRIVACY', 'AI_NOTICE', 'ACCEPTABLE_USE']
const E164_PHONE_RE = /^\+[1-9]\d{6,14}$/
const DEFAULT_SMS_OTP_COST_MICROS_USD = 50_000
const SMS_OTP_TTL_MS = 5 * 60_000
const SMS_OTP_MAX_FAILURES = 5

const TIMEZONE_TO_COUNTRY: Readonly<Record<string, string>> = {
  'Asia/Kuala_Lumpur': 'MY',
  'Asia/Kuching': 'MY',
  'Asia/Ho_Chi_Minh': 'VN',
  'Asia/Saigon': 'VN',
  'Asia/Singapore': 'SG',
  'Asia/Shanghai': 'CN',
  'Asia/Chongqing': 'CN',
  'Asia/Hong_Kong': 'HK',
  'Asia/Taipei': 'TW',
  'Asia/Bangkok': 'TH',
  'Asia/Jakarta': 'ID',
  'Asia/Manila': 'PH',
  'Asia/Tokyo': 'JP',
  'Asia/Seoul': 'KR',
  'America/New_York': 'US',
  'America/Chicago': 'US',
  'America/Denver': 'US',
  'America/Los_Angeles': 'US',
  'Europe/London': 'GB',
}

interface LegalRequirementEntry {
  latestVersion: string
  validVersions: Set<string>
}

interface BetaInviteEntry {
  readonly code: string
  remainingUses: number
  readonly expiresAtMs: number
}

interface SmsOtpChallengeEntry {
  readonly challengeId: string
  readonly phoneE164: string
  readonly codeDigestBuf: Buffer
  readonly expiresAtMs: number
  consumed: boolean
  failedAttempts: number
}

function requireText(val: string, field: string): string {
  if (typeof val !== 'string' || val.trim() === '') {
    throw new AppError('invalid_input', `${field} must be a non-empty string`)
  }
  return val.trim()
}

function parseAcceptLanguageTags(header: string): string[] {
  if (typeof header !== 'string' || header.trim() === '') return []
  const weighted: Array<{ tag: string; q: number; idx: number }> = []

  header.split(',').forEach((segment, idx) => {
    const parts = segment
      .trim()
      .split(';')
      .map((s) => s.trim())
    const tag = parts[0] ?? ''
    if (!tag) return
    let q = 1
    for (let i = 1; i < parts.length; i++) {
      const param = parts[i] ?? ''
      const m = /^q=([0-9.]+)$/i.exec(param)
      if (m?.[1]) {
        const parsed = Number(m[1])
        if (Number.isFinite(parsed)) q = parsed
      }
    }
    if (q > 0) weighted.push({ tag, q, idx })
  })

  weighted.sort((a, b) => (b.q !== a.q ? b.q - a.q : a.idx - b.idx))
  return weighted.map((w) => w.tag)
}

function extractCountryFromLanguageTags(tags: readonly string[]): string | null {
  for (const tag of tags) {
    const subtags = tag.split('-')
    for (let i = 1; i < subtags.length; i++) {
      const sub = subtags[i] ?? ''
      if (/^[A-Za-z]{2}$/.test(sub)) {
        return sub.toUpperCase()
      }
    }
  }
  return null
}

export function createSecurityAndBillingGuardSuite(opts?: { readonly audit?: AuditSink; readonly now?: () => Date }): SecurityAndBillingGuardSuite {
  const nowFn = opts?.now ?? (() => new Date())
  const nowMs = () => nowFn().getTime()

  const loginCountriesByMember = new Map<string, Set<string>>()
  const legalRequirements = new Map<LegalDocKind, LegalRequirementEntry>(
    REQUIRED_LEGAL_DOC_KINDS.map((kind) => [
      kind,
      {
        latestVersion: 'v1.0',
        validVersions: new Set<string>(['v1.0']),
      },
    ]),
  )
  const acceptedLegalByTenant = new Map<string, Map<LegalDocKind, string>>()

  let betaInviteGateEnabled = false
  const betaInvites = new Map<string, BetaInviteEntry>()
  const smsChallenges = new Map<string, SmsOtpChallengeEntry>()

  const totpAndRecovery = createTotpAndRecoveryHandlers({
    nowMs,
    audit: opts?.audit,
  })
  const billingAndTax = createBillingAndTaxGuardHandlers({
    nowFn,
    audit: opts?.audit,
  })

  function emitAuditSync(tenantId: string | null, userId: string | null, action: string, targetType: string, targetId: string | null): void {
    if (!opts?.audit) return
    void Promise.resolve(
      opts.audit.record({
        tenantId,
        actor: userId ? { type: 'USER', id: userId } : { type: 'SYSTEM', id: null },
        action,
        targetType,
        targetId,
      }),
    ).catch(() => {})
  }

  return {
    initializePreferenceFromRegionSignal(input) {
      const tags = parseAcceptLanguageTags(input.acceptLanguageHeader)
      const timeZone = typeof input.browserTimeZone === 'string' && input.browserTimeZone.trim() !== '' ? input.browserTimeZone.trim() : 'UTC'
      const tzCountry = TIMEZONE_TO_COUNTRY[timeZone] ?? null
      const inferredCountry = tzCountry ?? extractCountryFromLanguageTags(tags) ?? 'SG'

      const fallbackLocale: AdminLocale = inferredCountry === 'VN' ? 'vi' : inferredCountry === 'MY' ? 'en' : DEFAULT_ADMIN_LOCALE
      const preferredLocale = pickLocale(tags, ADMIN_LOCALES, fallbackLocale)

      return Object.freeze({
        preferredLocale,
        timeZone,
        inferredCountry,
      })
    },

    recordLoginGeoAndEvaluateAlert(input) {
      const tenantId = requireText(input.tenantId, 'tenantId')
      const userId = requireText(input.userId, 'userId')
      const countryCode = requireText(input.countryCode, 'countryCode').toUpperCase()
      requireText(input.deviceLabel, 'deviceLabel')

      const memberKey = `${tenantId}::${userId}`
      let history = loginCountriesByMember.get(memberKey)
      if (!history) {
        history = new Set<string>()
        loginCountriesByMember.set(memberKey, history)
      }

      const previousCountries = Object.freeze([...history])
      const isNewCountryAlert = history.size > 0 && !history.has(countryCode)
      history.add(countryCode)

      if (isNewCountryAlert) {
        emitAuditSync(tenantId, userId, 'security.new_country_login_alert', 'member_session', userId)
      }

      return Object.freeze({
        isNewCountryAlert,
        previousCountries,
      })
    },

    ...totpAndRecovery,

    publishLegalDocRequirement(input) {
      if (!REQUIRED_LEGAL_DOC_KINDS.includes(input.docKind)) {
        throw new AppError('invalid_input', `unsupported legal document kind: ${String(input.docKind)}`)
      }
      const version = requireText(input.version, 'version')
      const existing = legalRequirements.get(input.docKind)

      if (input.requiresReconsent || !existing) {
        legalRequirements.set(input.docKind, {
          latestVersion: version,
          validVersions: new Set<string>([version]),
        })
      } else {
        existing.latestVersion = version
        existing.validVersions.add(version)
      }
    },

    acceptLegalDocumentVersion(input) {
      const tenantId = requireText(input.tenantId, 'tenantId')
      const userId = requireText(input.userId, 'userId')
      if (!REQUIRED_LEGAL_DOC_KINDS.includes(input.docKind)) {
        throw new AppError('invalid_input', `unsupported legal document kind: ${String(input.docKind)}`)
      }
      const version = requireText(input.version, 'version')

      let tenantDocs = acceptedLegalByTenant.get(tenantId)
      if (!tenantDocs) {
        tenantDocs = new Map<LegalDocKind, string>()
        acceptedLegalByTenant.set(tenantId, tenantDocs)
      }
      tenantDocs.set(input.docKind, version)
      emitAuditSync(tenantId, userId, 'legal.document_accepted', 'legal_consent', `${input.docKind}:${version}`)
    },

    assertAllRequiredLegalDocsAccepted(tenantId) {
      const tid = requireText(tenantId, 'tenantId')
      const tenantDocs = acceptedLegalByTenant.get(tid)
      const acceptedSnapshot: Record<string, string> = {}

      for (const docKind of REQUIRED_LEGAL_DOC_KINDS) {
        const req = legalRequirements.get(docKind)
        const signedVer = tenantDocs?.get(docKind)
        if (!req || !signedVer || !req.validVersions.has(signedVer)) {
          throw new AppError('consent_required', `tenant ${tid} must accept required legal document ${docKind} (${req?.latestVersion ?? 'v1.0'})`)
        }
        acceptedSnapshot[docKind] = signedVer
      }

      return Object.freeze({
        compliant: true as const,
        acceptedVersions: Object.freeze(acceptedSnapshot),
      })
    },

    setBetaInviteGateEnabled(enabled) {
      betaInviteGateEnabled = Boolean(enabled)
    },

    createBetaInviteCode(input) {
      const code = requireText(input.code, 'code')
      const maxUses = safeInt(input.maxUses, 'maxUses')
      if (maxUses <= 0) {
        throw new AppError('invalid_input', 'maxUses must be at least 1')
      }
      const expiresAtMs = Date.parse(input.expiresAtIso)
      if (!Number.isFinite(expiresAtMs)) {
        throw new AppError('invalid_input', 'expiresAtIso must be a valid ISO-8601 timestamp')
      }
      betaInvites.set(code, {
        code,
        remainingUses: maxUses,
        expiresAtMs,
      })
    },

    redeemBetaInviteIfRequired(code) {
      if (!betaInviteGateEnabled) {
        return { allowed: true, remainingUses: null }
      }
      if (typeof code !== 'string' || code.trim() === '') {
        throw new AppError('forbidden', 'beta invite code is required during closed beta')
      }
      const normalized = code.trim()
      const invite = betaInvites.get(normalized)
      if (!invite) {
        throw new AppError('not_found', 'beta invite code does not exist')
      }
      if (nowMs() >= invite.expiresAtMs) {
        throw new AppError('validation_failed', 'beta invite code has expired')
      }
      if (invite.remainingUses <= 0) {
        throw new AppError('conflict', 'beta invite code has no remaining uses')
      }

      invite.remainingUses -= 1
      return { allowed: true, remainingUses: invite.remainingUses }
    },

    async requestPhoneSmsOtp(input) {
      const phone = typeof input.phoneE164 === 'string' ? input.phoneE164.trim() : ''
      if (!E164_PHONE_RE.test(phone)) {
        throw new AppError('invalid_input', 'phoneE164 must strictly follow ITU-T E.164 format (+[1-9]...)')
      }

      const challengeId = `sms-${randomUUID()}`
      const activeSheet = billingAndTax.getActivePriceSheet(nowFn().toISOString())
      const smsUnitPrice = activeSheet?.ratesMicrosUsd['sms.otp'] ?? DEFAULT_SMS_OTP_COST_MICROS_USD

      let chargedSmsMicrosUsd = 0
      if (input.walletGate) {
        await input.walletGate.charge({
          taskKey: 'auth.sms_otp',
          costMicrosUsd: smsUnitPrice,
          idempotencyKey: `sms-otp:${challengeId}`,
          meta: input.tenantIdForBilling ? { tenantId: input.tenantIdForBilling } : undefined,
        })
        chargedSmsMicrosUsd = smsUnitPrice
      }

      const devCode = String(randomInt(0, 1_000_000)).padStart(6, '0')
      const codeDigestBuf = createHash('sha256').update(devCode, 'utf8').digest()
      smsChallenges.set(challengeId, {
        challengeId,
        phoneE164: phone,
        codeDigestBuf,
        expiresAtMs: nowMs() + SMS_OTP_TTL_MS,
        consumed: false,
        failedAttempts: 0,
      })

      return Object.freeze({
        challengeId,
        devCode,
        chargedSmsMicrosUsd,
      })
    },

    verifyPhoneSmsOtp(input) {
      const cid = requireText(input.challengeId, 'challengeId')
      const code = requireText(input.code, 'code')
      const challenge = smsChallenges.get(cid)
      if (!challenge) {
        throw new AppError('not_found', 'SMS OTP challenge not found')
      }
      if (challenge.consumed) {
        throw new AppError('unauthenticated', 'SMS OTP code has already been used')
      }
      if (nowMs() > challenge.expiresAtMs) {
        throw new AppError('unauthenticated', 'SMS OTP code has expired')
      }
      if (challenge.failedAttempts >= SMS_OTP_MAX_FAILURES) {
        throw new AppError('rate_limited', 'too many failed SMS OTP verification attempts')
      }

      const candidateDigest = createHash('sha256').update(code, 'utf8').digest()
      const isMatch = candidateDigest.length === challenge.codeDigestBuf.length && timingSafeEqual(candidateDigest, challenge.codeDigestBuf)

      if (!isMatch) {
        challenge.failedAttempts += 1
        throw new AppError('unauthenticated', 'invalid SMS OTP code')
      }

      challenge.consumed = true
      return Object.freeze({ phoneE164: challenge.phoneE164 })
    },

    ...billingAndTax,
  }
}
