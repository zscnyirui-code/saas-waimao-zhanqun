// Passkeys in auth_factor (kind PASSKEY): register, list, delete and sign-in (A1-06).
import { randomBytes, randomUUID } from 'node:crypto'
import { publicUrl } from '@platform/access-gate'
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import {
  createMerchantSessionInDb,
  findMerchantUserByEmailInDb,
  findSuspendedMerchantWorkspaceInDb,
  getMerchantLoginLockStatusInDb,
  hasEndedMerchantAccessInDb,
  recordMerchantLoginEventInDb,
  verifyMerchantTotpFactorInDb,
} from '@platform/db-repositories/merchant-auth-pg'
import { recordSignInProtectionChange } from './audit-events'
import { SESSION_TTL_SEC, totpEnv } from './auth'
import { noticeNewDevice } from './new-device-notice'
import { cookieSecure } from './profile'
import type { AdminSession } from './session'
import type { StepUpResult } from './two-factor-pg'
import { fromBase64Url, type RelyingParty, verifyAssertion, verifyRegistration } from './webauthn'

export const WEBAUTHN_CHALLENGE_COOKIE = 'admin_passkey_challenge'
const CHALLENGE_TTL_SEC = 5 * 60
const MAX_CHALLENGES = 10_000
const ALGORITHMS = [-7, -257]

export const relyingParty = (request: Request): RelyingParty => {
  const url = publicUrl(request)
  return { rpId: url.hostname, origin: url.origin }
}

export const challengeCookie = async () => ({
  httpOnly: true,
  sameSite: 'strict' as const,
  path: '/api/auth/passkeys',
  secure: await cookieSecure(),
  maxAge: CHALLENGE_TTL_SEC,
})

// Kept in the server process like the sign-in code challenges: short-lived and good for one attempt
type Challenge = { readonly challenge: string; readonly userId: string | null; readonly expiresAtMs: number }
const globalForPasskeys = globalThis as unknown as { __adminPasskeyChallenges?: Map<string, Challenge> }
globalForPasskeys.__adminPasskeyChallenges ??= new Map()
const challenges = globalForPasskeys.__adminPasskeyChallenges

/** `userId` binds a registration to the signed-in person; sign-in has no person yet. */
function issueChallenge(userId: string | null): { id: string; challenge: string } {
  const now = Date.now()
  for (const [id, entry] of challenges) if (entry.expiresAtMs < now || challenges.size >= MAX_CHALLENGES) challenges.delete(id)
  const id = randomUUID()
  const challenge = randomBytes(32).toString('base64url')
  challenges.set(id, { challenge, userId, expiresAtMs: now + CHALLENGE_TTL_SEC * 1000 })
  return { id, challenge }
}

function takeChallenge(id: string, userId: string | null): string {
  const entry = challenges.get(id)
  challenges.delete(id)
  if (!entry || entry.expiresAtMs < Date.now() || entry.userId !== userId) {
    throw new AppError('precondition_failed', 'The passkey request expired; start again')
  }
  return entry.challenge
}

// The WebAuthn user handle is the account id, so a discoverable sign-in says whose credential to look up
const userHandle = (userId: string): string => Buffer.from(userId.replace(/-/g, ''), 'hex').toString('base64url')

function userIdFromHandle(handle: unknown): string | null {
  if (typeof handle !== 'string') return null
  const hex = Buffer.from(handle, 'base64url').toString('hex')
  return hex.length === 32 ? hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : null
}

type PasskeyRow = { credential_id: Uint8Array; label: string | null; created_at: Date | string; last_used_at: Date | string | null }

async function readPasskeys(db: Db, userId: string) {
  return db.asAuth({ userId }, async (tx) => {
    const user = await tx.query<{ email: string; totp: boolean }>(
      `SELECT u.email, EXISTS (SELECT 1 FROM auth_factor f WHERE f.user_id = u.id AND f.kind = 'TOTP' AND f.verified_at IS NOT NULL) AS totp
         FROM user_account u WHERE u.id = app_user_id()`,
    )
    const rows = await tx.query<PasskeyRow>(
      `SELECT credential_id, label, created_at, last_used_at FROM auth_factor
        WHERE user_id = app_user_id() AND kind = 'PASSKEY' AND verified_at IS NOT NULL AND credential_id IS NOT NULL
        ORDER BY created_at`,
    )
    const account = user.rows[0]
    if (!account) throw new AppError('forbidden', 'Account not found')
    return { email: account.email, totp: account.totp, rows: rows.rows }
  })
}

const describe = (row: PasskeyRow) => ({
  id: Buffer.from(row.credential_id).toString('base64url'),
  nickname: row.label ?? '',
  registeredAt: new Date(row.created_at).toISOString(),
  lastUsedAt: row.last_used_at ? new Date(row.last_used_at).toISOString() : null,
})

export async function listPasskeys(db: Db, session: AdminSession, rp: RelyingParty) {
  const { totp, rows } = await readPasskeys(db, session.userId)
  return { rpId: rp.rpId, userId: userHandle(session.userId), codeRequired: totp, passkeys: rows.map(describe) }
}

/** With two-step verification on, changing sign-in factors needs an authenticator code. */
async function stepUp(db: Db, session: AdminSession, code: unknown): Promise<StepUpResult> {
  if (!(await readPasskeys(db, session.userId)).totp) return 'ok'
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return 'invalid_code'
  const res = await verifyMerchantTotpFactorInDb(db, { userId: session.userId, tenantId: session.tenantId, code, env: totpEnv() })
  return res.verified ? 'ok' : res.reason === 'locked' ? 'locked' : 'invalid_code'
}

export async function startPasskeyRegistration(db: Db, session: AdminSession, rp: RelyingParty, code: unknown) {
  const step = await stepUp(db, session, code)
  if (step !== 'ok') return step
  const { email, rows } = await readPasskeys(db, session.userId)
  const { id, challenge } = issueChallenge(session.userId)
  return {
    challengeId: id,
    options: {
      challenge,
      rp: { id: rp.rpId, name: 'Merchant Admin' },
      user: { id: userHandle(session.userId), name: email, displayName: email },
      pubKeyCredParams: ALGORITHMS.map((alg) => ({ type: 'public-key', alg })),
      excludeCredentials: rows.map((row) => ({ type: 'public-key', id: describe(row).id })),
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      attestation: 'none',
      timeout: CHALLENGE_TTL_SEC * 1000,
    },
  }
}

export async function finishPasskeyRegistration(
  db: Db,
  session: AdminSession,
  rp: RelyingParty,
  input: { readonly challengeId: string; readonly nickname: unknown; readonly credential: Record<string, unknown> },
) {
  const challenge = takeChallenge(input.challengeId, session.userId)
  const checked = verifyRegistration({
    clientDataJSON: input.credential.clientDataJSON,
    attestationObject: input.credential.attestationObject,
    challenge,
    rp,
  })
  const label = typeof input.nickname === 'string' ? input.nickname.trim().slice(0, 64) || null : null
  // A credential id that is already registered, by anyone, hits auth_factor_passkey_uq (409)
  const added = await db.asAuth({ userId: session.userId }, async (tx) => {
    const inserted = await tx.query<PasskeyRow>(
      `INSERT INTO auth_factor (user_id, kind, label, credential_id, public_key, sign_count, verified_at)
       VALUES (app_user_id(), 'PASSKEY', $1, $2, $3, $4, now())
       RETURNING credential_id, label, created_at, last_used_at`,
      [label, checked.credentialId, checked.publicKey, checked.signCount],
    )
    await tx.query("INSERT INTO login_event (user_id, event, method, app) VALUES (app_user_id(), 'FACTOR_ADDED', 'PASSKEY', 'ADMIN')")
    return describe(inserted.rows[0] as PasskeyRow)
  })
  await recordSignInProtectionChange(db, session, 'auth.passkey_added')
  return added
}

export async function deletePasskey(db: Db, session: AdminSession, credentialId: string, code: unknown): Promise<StepUpResult | 'not_found'> {
  const id = fromBase64Url(credentialId)
  if (!(await readPasskeys(db, session.userId)).rows.some((row) => id.equals(row.credential_id))) return 'not_found'
  const step = await stepUp(db, session, code)
  if (step !== 'ok') return step
  const removed = await db.asAuth({ userId: session.userId }, async (tx) => {
    const gone = await tx.query("DELETE FROM auth_factor WHERE user_id = app_user_id() AND kind = 'PASSKEY' AND credential_id = $1", [id])
    if (!gone.rowCount) return false
    await tx.query("INSERT INTO login_event (user_id, event, method, app) VALUES (app_user_id(), 'FACTOR_REMOVED', 'PASSKEY', 'ADMIN')")
    return true
  })
  if (!removed) return 'not_found'
  await recordSignInProtectionChange(db, session, 'auth.passkey_removed')
  return 'ok'
}

export function startPasskeySignIn(rp: RelyingParty) {
  const { id, challenge } = issueChallenge(null)
  return { challengeId: id, options: { challenge, rpId: rp.rpId, allowCredentials: [], userVerification: 'required', timeout: CHALLENGE_TTL_SEC * 1000 } }
}

/** Null when no account holds this passkey (removed, or never registered here). */
export async function finishPasskeySignIn(
  db: Db,
  rp: RelyingParty,
  input: { readonly challengeId: string; readonly credential: Record<string, unknown> },
  client: { readonly userAgent: string | null; readonly ip: string | null },
) {
  const challenge = takeChallenge(input.challengeId, null)
  const userId = userIdFromHandle(input.credential.userHandle)
  if (!userId) return null
  const rawId = fromBase64Url(input.credential.id)
  const found = await db.asAuth({ userId }, async (tx) => {
    const res = await tx.query<{ id: string; public_key: Uint8Array; sign_count: string | number; email: string }>(
      `SELECT f.id::text AS id, f.public_key, f.sign_count, u.email FROM auth_factor f JOIN user_account u ON u.id = f.user_id
        WHERE f.user_id = app_user_id() AND f.kind = 'PASSKEY' AND f.verified_at IS NOT NULL AND f.credential_id = $1`,
      [rawId],
    )
    return res.rows[0]
  })
  if (!found) return null
  const merchant = await findMerchantUserByEmailInDb(db, { email: found.email })
  // Said only once the assertion below has proved who is asking
  const suspended = merchant ? null : await findSuspendedMerchantWorkspaceInDb(db, { email: found.email })
  const ended = !merchant && !suspended && (await hasEndedMerchantAccessInDb(db, { email: found.email }))
  // The passkey exists: only a missing one may be reported as unknown, or the browser drops it
  if (!suspended && !ended && (!merchant || merchant.userId !== userId)) throw new AppError('forbidden', 'Account access is not active')
  if (merchant && (await getMerchantLoginLockStatusInDb(db, { tenantId: merchant.tenantId, userId })).locked) {
    throw new AppError('forbidden', 'Too many failed sign-ins; try again in 15 minutes')
  }

  try {
    const { signCount } = verifyAssertion({
      clientDataJSON: input.credential.clientDataJSON,
      authenticatorData: input.credential.authenticatorData,
      signature: input.credential.signature,
      publicKey: Buffer.from(found.public_key),
      storedSignCount: Number(found.sign_count),
      challenge,
      rp,
    })
    await db.asAuth({ userId }, (tx) =>
      tx.query('UPDATE auth_factor SET sign_count = $2, last_used_at = now() WHERE id = $1::uuid AND user_id = app_user_id()', [found.id, signCount]),
    )
  } catch (error) {
    await recordMerchantLoginEventInDb(db, { userId, email: found.email, event: 'LOGIN_FAILED', method: 'PASSKEY', failureReason: 'passkey_rejected' })
    throw error
  }
  if (suspended) return { suspendedCategory: suspended.category }
  if (ended) return { accessEnded: true as const }

  // A passkey with user verification is itself the second factor
  const session = await createMerchantSessionInDb(db, {
    userId,
    email: found.email,
    loginMethod: 'PASSKEY',
    mfaVerifiedAt: new Date(),
    idleTtlSec: SESSION_TTL_SEC,
    userAgent: client.userAgent,
    ip: client.ip,
  })
  await noticeNewDevice(db, session.token)
  return session
}
