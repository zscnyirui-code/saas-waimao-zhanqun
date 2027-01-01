import { createHash, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import type { SignupIndustry } from '@platform/core/industries'
import { createMerchantSessionInDb, findMerchantUserByEmailInDb } from '@platform/db-repositories/merchant-auth-pg'
import {
  DEFAULT_SIGNUP_LEGAL_LEDGER,
  normalizeReferralCodeInput,
  type SignupLegalDocKind,
  type SignupLegalDocVersion,
  validateWorkspaceSlug,
} from '@/app/signup/signup-model'
import { openWorkspace } from './agency-pg'
import { SESSION_TTL_SEC } from './auth'
import { getDb } from './db'
import { mayShowCodeOnPage } from './on-page-code'
import { starterHomePage } from './onboarding-generate'
import { createHomeDraft, loadHomeDraft } from './pages'
import { isLocalProfile } from './profile'
import { isVerificationMailConfigured, sendVerificationEmail } from './verification-mail'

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
const REQUIRED_DB_DOC_TYPES: readonly string[] = REQUIRED_SIGNUP_LEGAL_KINDS.map((k) => DB_DOC_TYPE_BY_SIGNUP_KIND[k])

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
      readonly payload: { readonly code: 'mail_unavailable' | 'legal_versions_unavailable' }
    }

export async function loadEffectiveLegalDocsViaRpc(): Promise<readonly SignupLegalDocVersion[] | null> {
  try {
    const db = await getDb()
    const rows = await db.asAuth({}, async (tx) => {
      const res = await tx.query<{ doc_type: string; version: string }>(`SELECT doc_type, version FROM a1_list_effective_public_legal_versions()`)
      return res.rows
    })
    const byDbType = new Map<string, string>()
    for (const row of rows) {
      byDbType.set(row.doc_type, row.version)
    }
    if (!REQUIRED_DB_DOC_TYPES.every((t) => byDbType.has(t))) {
      return null
    }
    const ledger: SignupLegalDocVersion[] = []
    for (const dbType of REQUIRED_DB_DOC_TYPES) {
      const kind = SIGNUP_KIND_BY_DB_DOC_TYPE[dbType]
      const version = byDbType.get(dbType)
      if (!kind || !version) return null
      ledger.push({
        kind,
        version,
        required: true,
        finalized: true,
        documentUrl: `${(process.env.WWW_PUBLIC_URL?.trim() || 'https://residential-agent.com').replace(/\/+$/, '')}/legal/${kind === 'ACCEPTABLE_USE' ? 'aup' : kind.toLowerCase()}`,
      })
    }
    return ledger
  } catch {
    return null
  }
}

export async function issueSignupEmailChallengeWithDelivery(rawEmail: string): Promise<IssueSignupChallengeResult> {
  const email = rawEmail.trim().toLowerCase()
  const local = await mayShowCodeOnPage()
  if (!local && !isVerificationMailConfigured()) {
    return { ok: false, status: 503, payload: { code: 'mail_unavailable' } }
  }

  // 严禁在无生效法务版本时降级返回硬编码版本作为“当前条款”
  const dbLegalDocs = await loadEffectiveLegalDocsViaRpc()
  if (!dbLegalDocs) {
    return { ok: false, status: 503, payload: { code: 'legal_versions_unavailable' } }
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
    const sent = await sendVerificationEmail({ email, code, purpose: 'workspace signup', expiresInSec: CHALLENGE_TTL_SEC })
    if (!sent) {
      store.delete(challengeId)
      return { ok: false, status: 503, payload: { code: 'mail_unavailable' } }
    }
  }

  return {
    ok: true,
    status: 200,
    payload: {
      challengeId,
      devCode: local ? code : null,
      expiresInSec: CHALLENGE_TTL_SEC,
      cooldownSec: COOLDOWN_SEC,
      legalDocs: dbLegalDocs,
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
  if (!REQUIRED_DB_DOC_TYPES.every((t) => byDbDocType.has(t))) {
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
  readonly userAgent?: string | null
  readonly referralCode?: string | null
  readonly preferredLocale?: string
  /** the trade chosen at sign-up */
  readonly industryPack?: SignupIndustry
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
  // Checked only after the email code, so nobody can probe which addresses are registered
  if (await findMerchantUserByEmailInDb(db, { email })) {
    store.delete(input.challengeId)
    return { ok: false, status: 409, payload: { code: 'already_member' } }
  }
  try {
    const provisioned = await db.asAuth({}, async (tx) => {
      // 通过最小权限 SECURITY DEFINER RPC 读取当前生效版本（不直接访问 legal_document_version 表）
      const legalRes = await tx.query<{ doc_type: string; version: string }>(`SELECT doc_type, version FROM a1_list_effective_public_legal_versions()`)
      const effectiveByDocType = new Map<string, string>()
      for (const lr of legalRes.rows) {
        effectiveByDocType.set(lr.doc_type, lr.version)
      }
      if (!REQUIRED_DB_DOC_TYPES.every((t) => effectiveByDocType.has(t))) {
        throw new LegalVersionsUnavailableAbort('Missing effective legal_document_version rows')
      }
      // 严禁静默绑定用户未曾确认的新版本：客户端展示并提交的版本号必须与库中当前生效版本完全一致
      const mismatched = REQUIRED_DB_DOC_TYPES.some((t) => acceptedByDbDocType.get(t) !== effectiveByDocType.get(t))
      if (mismatched) {
        throw new LegalVersionChangedAbort(REQUIRED_DB_DOC_TYPES.map((docType) => ({ docType, version: effectiveByDocType.get(docType) as string })))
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
        // null: no trade was named; the database then opens a lighting workspace
        input.industryPack ?? null,
        input.preferredLocale === 'en' ? 'en' : 'zh-CN',
        normalizedReferral,
      ])
      const row = res.rows[0]
      if (!row) return null

      if (normalizedReferral && !row.out_referral_bound && row.out_referral_reason) {
        throw new ReferralValidationAbort(row.out_referral_reason)
      }

      for (const dbDocType of REQUIRED_DB_DOC_TYPES) {
        const acceptedVersion = acceptedByDbDocType.get(dbDocType) as string
        await tx.query(`SELECT a1_record_signup_legal_acceptance($1::uuid, $2::uuid, $3, $4, $5::inet)`, [
          row.out_tenant_id,
          row.out_user_id,
          dbDocType,
          acceptedVersion,
          input.acceptedIp ?? null,
        ])
      }

      return { row, legalAcceptedCount: REQUIRED_DB_DOC_TYPES.length }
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
      userAgent: input.userAgent ?? null,
      ip: input.acceptedIp ?? null,
    })

    const owner = { tenantId: provisioned.row.out_tenant_id, userId: provisioned.row.out_user_id }
    // Without this an email that already had a session preference would not land in the workspace just created
    await openWorkspace(db, owner.userId, session.token, owner.tenantId)

    // The workspace already exists here, so a failure leaves the editor's "Create home page" button instead of failing the signup
    await loadHomeDraft(db, owner, 'en')
      .then((home) => (home.status === 'no_page' ? createHomeDraft(db, owner, home.siteId, 'en', starterHomePage(provisioned.row.out_workspace_name)) : null))
      .catch((err) => console.error('signup: starter home page was not created', err))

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
    if (pgCode === 'IND01') {
      return { ok: false, status: 409, payload: { code: 'industry_unavailable' } }
    }
    if (pgCode === '23505') {
      return { ok: false, status: 409, payload: { code: 'slug_conflict' } }
    }
    return { ok: false, status: 500, payload: { code: 'external_unavailable' } }
  }
}
