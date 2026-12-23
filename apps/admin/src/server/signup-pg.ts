import { createHash, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { createMerchantSessionInDb } from '@platform/db-repositories/merchant-auth-pg'
import {
  DEFAULT_SIGNUP_LEGAL_LEDGER,
  normalizeReferralCodeInput,
  type SignupLegalDocKind,
  type SignupLegalDocVersion,
  validateWorkspaceSlug,
} from '@/app/signup/signup-model'
import { SESSION_TTL_SEC } from './auth'
import { getDb } from './db'
import { isLocalProfile } from './profile'

interface SignupChallengeRecord {
  readonly email: string
  readonly codeHash: string
  readonly expiresAtMs: number
  attempts: number
  consumed: boolean
}

export interface AcceptedLegalVersionInput {
  readonly kind: string
  readonly version: string
}

const CHALLENGE_TTL_SEC = 600
const COOLDOWN_SEC = 5
const MAX_CHALLENGES = 5000

const DB_DOC_TYPE_BY_SIGNUP_KIND: Readonly<Record<SignupLegalDocKind, string>> = {
  TERMS: 'TERMS',
  PRIVACY: 'PRIVACY',
  ACCEPTABLE_USE: 'AUP',
  DPA: 'DPA',
}

const SIGNUP_KIND_BY_DB_DOC_TYPE: Readonly<Record<string, SignupLegalDocKind>> = {
  TERMS: 'TERMS',
  PRIVACY: 'PRIVACY',
  AUP: 'ACCEPTABLE_USE',
  DPA: 'DPA',
}

const REQUIRED_SIGNUP_LEGAL_KINDS: readonly SignupLegalDocKind[] = DEFAULT_SIGNUP_LEGAL_LEDGER.filter((doc) => doc.required).map((doc) => doc.kind)

const globalForSignup = globalThis as unknown as {
  __adminSignupChallenges?: Map<string, SignupChallengeRecord>
}

function challengeStore(): Map<string, SignupChallengeRecord> {
  if (!globalForSignup.__adminSignupChallenges) {
    globalForSignup.__adminSignupChallenges = new Map()
  }
  return globalForSignup.__adminSignupChallenges
}

const sha256Hex = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex')

function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex')
  const bufB = Buffer.from(b, 'hex')
  if (bufA.byteLength !== bufB.byteLength) return false
  return timingSafeEqual(bufA, bufB)
}

function getConfiguredMailProvider(): { readonly kind: 'resend'; readonly apiKey: string; readonly from: string } | null {
  const resendKey = process.env.RESEND_API_KEY?.trim()
  if (resendKey) {
    const from = process.env.RESEND_FROM_EMAIL?.trim() || process.env.MAIL_FROM?.trim() || 'no-reply@residential-agent.com'
    return { kind: 'resend', apiKey: resendKey, from }
  }
  return null
}

async function sendSignupVerificationEmail(email: string, code: string, expiresInSec: number): Promise<boolean> {
  const provider = getConfiguredMailProvider()
  if (!provider) return false
  const ttlMinutes = Math.max(1, Math.round(expiresInSec / 60))
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${provider.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: provider.from,
        to: [email],
        subject: `Your verification code: ${code}`,
        text: `Your workspace signup verification code is ${code}. It expires in ${ttlMinutes} minutes.`,
      }),
      signal: AbortSignal.timeout(8000),
    })
    return res.ok
  } catch {
    return false
  }
}

export function issueSignupEmailChallenge(rawEmail: string): {
  readonly challengeId: string
  readonly devCode: string | null
  readonly expiresInSec: number
  readonly cooldownSec: number
  readonly legalDocs: readonly SignupLegalDocVersion[]
} {
  const email = rawEmail.trim().toLowerCase()
  const store = challengeStore()
  const now = Date.now()
  for (const [key, item] of store) {
    if (item.consumed || now > item.expiresAtMs) store.delete(key)
  }
  while (store.size >= MAX_CHALLENGES) {
    const oldest = store.keys().next().value
    if (!oldest) break
    store.delete(oldest)
  }
  const challengeId = `sgn_${randomUUID().replace(/-/g, '')}`
  const code = String(randomInt(100000, 1000000))
  store.set(challengeId, {
    email,
    codeHash: sha256Hex(code),
    expiresAtMs: now + CHALLENGE_TTL_SEC * 1000,
    attempts: 0,
    consumed: false,
  })
  return {
    challengeId,
    devCode: isLocalProfile() ? code : null,
    expiresInSec: CHALLENGE_TTL_SEC,
    cooldownSec: COOLDOWN_SEC,
    legalDocs: DEFAULT_SIGNUP_LEGAL_LEDGER,
  }
}

export type IssueSignupChallengeResult =
  | {
      readonly ok: true
      readonly status: 200
      readonly payload: {
        readonly challengeId: string
        readonly devCode: string | null
        readonly expiresInSec: number
        readonly cooldownSec: number
        readonly legalDocs: readonly SignupLegalDocVersion[]
        readonly deliveryChannel: 'local_dev' | 'email'
      }
    }
  | {
      readonly ok: false
      readonly status: 503
      readonly payload: { readonly code: 'mail_unavailable' }
    }

async function loadEffectiveLegalDocsFromDb(): Promise<readonly SignupLegalDocVersion[] | null> {
  try {
    const db = await getDb()
    const rows = await db.asAuth({}, async (tx) => {
      const res = await tx.query<{ doc_type: string; version: string }>(
        `SELECT DISTINCT ON (doc_type) doc_type, version
           FROM legal_document_version
          WHERE doc_type IN ('TERMS', 'PRIVACY', 'AUP', 'DPA')
            AND effective_at <= now()
          ORDER BY doc_type, effective_at DESC, created_at DESC`,
      )
      return res.rows
    })
    const byDbType = new Map<string, string>()
    for (const row of rows) {
      byDbType.set(row.doc_type, row.version)
    }
    if (byDbType.size === 0) return null
    const ledger: SignupLegalDocVersion[] = []
    for (const [dbType, version] of byDbType.entries()) {
      const kind = SIGNUP_KIND_BY_DB_DOC_TYPE[dbType]
      if (!kind) continue
      ledger.push({
        kind,
        version,
        required: true,
        finalized: true,
        documentUrl: `/legal/${kind === 'ACCEPTABLE_USE' ? 'aup' : kind.toLowerCase()}`,
      })
    }
    return ledger.length > 0 ? ledger : null
  } catch {
    return null
  }
}

export async function issueSignupEmailChallengeWithDelivery(rawEmail: string): Promise<IssueSignupChallengeResult> {
  const email = rawEmail.trim().toLowerCase()
  const local = isLocalProfile()
  if (!local && !getConfiguredMailProvider()) {
    return { ok: false, status: 503, payload: { code: 'mail_unavailable' } }
  }

  const store = challengeStore()
  const now = Date.now()
  for (const [key, item] of store) {
    if (item.consumed || now > item.expiresAtMs) store.delete(key)
  }
  while (store.size >= MAX_CHALLENGES) {
    const oldest = store.keys().next().value
    if (!oldest) break
    store.delete(oldest)
  }

  const challengeId = `sgn_${randomUUID().replace(/-/g, '')}`
  const code = String(randomInt(100000, 1000000))
  store.set(challengeId, {
    email,
    codeHash: sha256Hex(code),
    expiresAtMs: now + CHALLENGE_TTL_SEC * 1000,
    attempts: 0,
    consumed: false,
  })

  if (!local) {
    const sent = await sendSignupVerificationEmail(email, code, CHALLENGE_TTL_SEC)
    if (!sent) {
      store.delete(challengeId)
      return { ok: false, status: 503, payload: { code: 'mail_unavailable' } }
    }
  }

  const dbLegalDocs = await loadEffectiveLegalDocsFromDb()
  return {
    ok: true,
    status: 200,
    payload: {
      challengeId,
      devCode: local ? code : null,
      expiresInSec: CHALLENGE_TTL_SEC,
      cooldownSec: COOLDOWN_SEC,
      legalDocs: dbLegalDocs ?? DEFAULT_SIGNUP_LEGAL_LEDGER,
      deliveryChannel: local ? 'local_dev' : 'email',
    },
  }
}

function extractAcceptedLegalVersions(raw: readonly AcceptedLegalVersionInput[] | undefined): Map<string, string> | null {
  if (!Array.isArray(raw) || raw.length === 0) {
    return null
  }
  const byDbDocType = new Map<string, string>()
  for (const item of raw) {
    if (!item || typeof item.kind !== 'string' || typeof item.version !== 'string') continue
    const kind = item.kind.trim().toUpperCase() as SignupLegalDocKind
    const dbDocType = DB_DOC_TYPE_BY_SIGNUP_KIND[kind]
    const version = item.version.trim()
    if (!dbDocType || !version) continue
    byDbDocType.set(dbDocType, version)
  }
  const requiredDbDocTypes = REQUIRED_SIGNUP_LEGAL_KINDS.map((k) => DB_DOC_TYPE_BY_SIGNUP_KIND[k])
  if (!requiredDbDocTypes.every((t) => byDbDocType.has(t))) {
    return null
  }
  return byDbDocType
}

export type CompleteSignupResult =
  | {
      readonly ok: true
      readonly status: 200
      readonly sessionToken: string
      readonly payload: {
        readonly tenantId: string
        readonly workspaceName: string
        readonly workspaceSlug: string
        readonly onboardingPath: string
        readonly legalAcceptedCount: number
        readonly referralOutcome?: { readonly bound: boolean; readonly code?: string; readonly reason?: string }
      }
    }
  | {
      readonly ok: false
      readonly status: number
      readonly payload: Readonly<Record<string, unknown>>
    }

class ReferralValidationAbort extends Error {
  constructor(public readonly reason: string) {
    super(reason)
  }
}

class LegalVersionsUnavailableAbort extends Error {}

class LegalVersionChangedAbort extends Error {
  constructor(public readonly effectiveVersions: readonly { readonly docType: string; readonly version: string }[]) {
    super('Submitted legal document version does not match current effective version')
  }
}

export async function completeSelfServiceSignupInPg(input: {
  readonly email: string
  readonly challengeId: string
  readonly code: string
  readonly workspaceName: string
  readonly workspaceSlug: string
  readonly acceptedLegalVersions?: readonly AcceptedLegalVersionInput[]
  readonly acceptedIp?: string | null
  readonly referralCode?: string | null
  readonly preferredLocale?: string
}): Promise<CompleteSignupResult> {
  const email = input.email.trim().toLowerCase()
  const slugRes = validateWorkspaceSlug(input.workspaceSlug)
  if (!slugRes.ok) {
    return { ok: false, status: 400, payload: { code: 'invalid_input', reason: slugRes.reason } }
  }

  const acceptedByDbDocType = extractAcceptedLegalVersions(input.acceptedLegalVersions)
  if (!acceptedByDbDocType) {
    return { ok: false, status: 400, payload: { code: 'legal_acceptance_required' } }
  }

  let normalizedReferral: string | null = null
  if (typeof input.referralCode === 'string' && input.referralCode.trim().length > 0) {
    normalizedReferral = normalizeReferralCodeInput(input.referralCode)
    if (!normalizedReferral) {
      return { ok: false, status: 400, payload: { code: 'referral_invalid', reason: 'INVALID_CODE' } }
    }
  }

  const store = challengeStore()
  const rec = store.get(input.challengeId)
  if (!rec || rec.consumed || rec.email !== email) {
    return { ok: false, status: 401, payload: { code: 'invalid_code' } }
  }
  if (Date.now() > rec.expiresAtMs) {
    store.delete(input.challengeId)
    return { ok: false, status: 410, payload: { code: 'code_expired' } }
  }
  rec.attempts += 1
  if (!safeEqualHex(rec.codeHash, sha256Hex(input.code.trim()))) {
    if (rec.attempts >= 5) store.delete(input.challengeId)
    return { ok: false, status: 401, payload: { code: 'invalid_code' } }
  }

  const db = await getDb()
  try {
    const provisioned = await db.asAuth({}, async (tx) => {
      // 始终从 legal_document_version 读取已生效的真实版本，杜绝硬编码版本号触发 FK 违规
      const legalRes = await tx.query<{ doc_type: string; version: string }>(
        `SELECT DISTINCT ON (doc_type) doc_type, version
           FROM legal_document_version
          WHERE doc_type IN ('TERMS', 'PRIVACY', 'AUP', 'DPA')
            AND effective_at <= now()
          ORDER BY doc_type, effective_at DESC, created_at DESC`,
      )
      const effectiveByDocType = new Map<string, string>()
      for (const lr of legalRes.rows) {
        effectiveByDocType.set(lr.doc_type, lr.version)
      }
      const requiredDbDocTypes = REQUIRED_SIGNUP_LEGAL_KINDS.map((k) => DB_DOC_TYPE_BY_SIGNUP_KIND[k])
      if (!requiredDbDocTypes.every((t) => effectiveByDocType.has(t))) {
        throw new LegalVersionsUnavailableAbort('Missing effective legal_document_version rows')
      }
      // 严禁静默绑定用户未曾确认的新版本：客户端展示并提交的版本号必须与库中当前生效版本完全一致
      const mismatched = requiredDbDocTypes.some((t) => acceptedByDbDocType.get(t) !== effectiveByDocType.get(t))
      if (mismatched) {
        throw new LegalVersionChangedAbort(requiredDbDocTypes.map((docType) => ({ docType, version: effectiveByDocType.get(docType) as string })))
      }

      const res = await tx.query<{
        out_tenant_id: string
        out_user_id: string
        out_workspace_slug: string
        out_workspace_name: string
        out_referral_bound: boolean
        out_referral_reason: string | null
      }>('SELECT * FROM a1_self_service_provision_workspace($1, $2, $3, $4, $5, $6)', [
        email,
        input.workspaceName.trim(),
        slugRes.slug,
        'lighting',
        input.preferredLocale === 'en' ? 'en' : 'zh-CN',
        normalizedReferral,
      ])
      const row = res.rows[0]
      if (!row) return null

      if (normalizedReferral && !row.out_referral_bound && row.out_referral_reason) {
        throw new ReferralValidationAbort(row.out_referral_reason)
      }

      for (const dbDocType of requiredDbDocTypes) {
        const acceptedVersion = acceptedByDbDocType.get(dbDocType) as string
        await tx.query(
          `INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by, ip)
           VALUES ($1::uuid, $2, $3, $4::uuid, $5::inet)
           ON CONFLICT (tenant_id, doc_type, doc_version) DO NOTHING`,
          [row.out_tenant_id, dbDocType, acceptedVersion, row.out_user_id, input.acceptedIp ?? null],
        )
      }

      return { row, legalAcceptedCount: requiredDbDocTypes.length }
    })

    if (!provisioned) {
      return { ok: false, status: 500, payload: { code: 'provision_failed' } }
    }

    rec.consumed = true
    store.delete(input.challengeId)

    const session = await createMerchantSessionInDb(db, {
      userId: provisioned.row.out_user_id,
      email,
      loginMethod: 'EMAIL_CODE',
      idleTtlSec: SESSION_TTL_SEC,
    })

    return {
      ok: true,
      status: 200,
      sessionToken: session.token,
      payload: {
        tenantId: provisioned.row.out_tenant_id,
        workspaceName: provisioned.row.out_workspace_name,
        workspaceSlug: provisioned.row.out_workspace_slug,
        onboardingPath: '/onboarding',
        legalAcceptedCount: provisioned.legalAcceptedCount,
        ...(normalizedReferral ? { referralOutcome: { bound: provisioned.row.out_referral_bound, code: normalizedReferral } } : {}),
      },
    }
  } catch (err) {
    if (err instanceof LegalVersionsUnavailableAbort) {
      return { ok: false, status: 503, payload: { code: 'legal_versions_unavailable' } }
    }
    if (err instanceof LegalVersionChangedAbort) {
      return {
        ok: false,
        status: 409,
        payload: { code: 'legal_version_changed', effectiveVersions: err.effectiveVersions },
      }
    }
    if (err instanceof ReferralValidationAbort) {
      return {
        ok: false,
        status: 400,
        payload: { code: 'referral_invalid', reason: err.reason },
      }
    }
    const pgCode = (err as { code?: string } | null)?.code
    if (pgCode === '23505') {
      return { ok: false, status: 409, payload: { code: 'slug_conflict' } }
    }
    return { ok: false, status: 500, payload: { code: 'external_unavailable' } }
  }
}
