import { createHash, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { createMerchantSessionInDb } from '@platform/db-repositories/merchant-auth-pg'
import { DEFAULT_SIGNUP_LEGAL_LEDGER, normalizeReferralCodeInput, validateWorkspaceSlug } from '@/app/signup/signup-model'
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

const CHALLENGE_TTL_SEC = 600
const COOLDOWN_SEC = 5
const MAX_CHALLENGES = 5000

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
  readonly legalDocs: typeof DEFAULT_SIGNUP_LEGAL_LEDGER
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
        readonly referralOutcome?: { readonly bound: boolean; readonly code?: string; readonly reason?: string }
      }
    }
  | {
      readonly ok: false
      readonly status: number
      readonly payload: Readonly<Record<string, unknown>>
    }

export async function completeSelfServiceSignupInPg(input: {
  readonly email: string
  readonly challengeId: string
  readonly code: string
  readonly workspaceName: string
  readonly workspaceSlug: string
  readonly referralCode?: string | null
  readonly preferredLocale?: string
}): Promise<CompleteSignupResult> {
  const email = input.email.trim().toLowerCase()
  const slugRes = validateWorkspaceSlug(input.workspaceSlug)
  if (!slugRes.ok) {
    return { ok: false, status: 400, payload: { code: 'invalid_input', reason: slugRes.reason } }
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
      return res.rows[0]
    })

    if (!provisioned) {
      return { ok: false, status: 500, payload: { code: 'provision_failed' } }
    }

    if (normalizedReferral && !provisioned.out_referral_bound && provisioned.out_referral_reason) {
      return {
        ok: false,
        status: 400,
        payload: { code: 'referral_invalid', reason: provisioned.out_referral_reason },
      }
    }

    rec.consumed = true
    store.delete(input.challengeId)

    const session = await createMerchantSessionInDb(db, {
      userId: provisioned.out_user_id,
      email,
      loginMethod: 'EMAIL_CODE',
      idleTtlSec: SESSION_TTL_SEC,
    })

    return {
      ok: true,
      status: 200,
      sessionToken: session.token,
      payload: {
        tenantId: provisioned.out_tenant_id,
        workspaceName: provisioned.out_workspace_name,
        workspaceSlug: provisioned.out_workspace_slug,
        onboardingPath: '/onboarding',
        ...(normalizedReferral ? { referralOutcome: { bound: provisioned.out_referral_bound, code: normalizedReferral } } : {}),
      },
    }
  } catch (err) {
    const pgCode = (err as { code?: string } | null)?.code
    if (pgCode === '23505') {
      return { ok: false, status: 409, payload: { code: 'slug_conflict' } }
    }
    return { ok: false, status: 500, payload: { code: 'external_unavailable' } }
  }
}
