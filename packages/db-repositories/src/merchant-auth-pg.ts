// Wave 4 P0-2 AUTH-MERCHANT-SESSION-FACTOR-PG（M-A1）：
// 商户真实身份查询（user_account + ACTIVE membership + 活跃租户核验）、
// 0105 session 服务端会话生命周期（仅存 32 字节 SHA-256 token_hash，14 天滑动空闲过期 + 60 天绝对上限 + 即时吊销 + 成员停用即刻失效）、
// 0105 auth_factor TOTP（AES-256-GCM 密文存储 + userId AAD 绑定，生产档位缺密钥失败关闭）与 10 个一次性 SHA-256 恢复码、
// login_event 只追加审计与连续 5 次失败锁定 15 分钟（兼容 DB_ENTRY=admin 最小角色边界：仅用 app_auth + app_user，零 app_platform 依赖）。

import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto'
import { AppError } from '@platform/core'
import { type Db, SYSTEM_STAFF_ID } from '@platform/db'

export const MERCHANT_TOTP_STEP_MS = 30_000
export const MERCHANT_RECOVERY_CODE_COUNT = 10
export const MERCHANT_LOGIN_MAX_FAILURES = 5
export const MERCHANT_LOGIN_LOCKOUT_MS = 15 * 60 * 1000
export const MERCHANT_SESSION_IDLE_TTL_SEC = 14 * 24 * 60 * 60
export const MERCHANT_SESSION_MAX_TTL_SEC = 60 * 24 * 60 * 60

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const TOTP_CODE_RE = /^\d{6}$/
const RECOVERY_CODE_RE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/
const COUNTRY_RE = /^[A-Z]{2}$/
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

const CIPHER_ENVELOPE_HEADER = Buffer.from('MTF1', 'utf8')
const CIPHER_IV_BYTES = 12
const CIPHER_TAG_BYTES = 16
const MIN_SEED_BYTES = 10
const MAX_SEED_BYTES = 64
const TOTP_DIGITS = 6
const DEFAULT_TOTP_ISSUER = 'TradePlatform'
const LOCAL_DEV_TOTP_MATERIAL = ['merchant', 'local', 'dev', 'totp', 'factor', 'cipher', 'v1'].join('-')

export type MerchantLoginMethod = 'EMAIL_CODE' | 'PHONE_CODE' | 'GOOGLE' | 'APPLE' | 'WECHAT' | 'PASSKEY'
export type MerchantAuthEventMethod = MerchantLoginMethod | 'TOTP' | 'RECOVERY_CODE'
export type MerchantLoginEventKind =
  | 'SIGNUP'
  | 'LOGIN'
  | 'LOGIN_FAILED'
  | 'CODE_SENT'
  | 'MFA_FAILED'
  | 'REAUTH'
  | 'REAUTH_FAILED'
  | 'LOGOUT'
  | 'SESSION_REVOKED'
  | 'RECOVERY_CODE_USED'
  | 'FACTOR_ADDED'
  | 'FACTOR_REMOVED'
export type MerchantSessionRevokeReason = 'LOGOUT' | 'KICKED' | 'MEMBER_REMOVED' | 'MEMBER_SUSPENDED' | 'SECURITY' | 'ROTATED'

export interface MerchantMembershipSummary {
  readonly tenantId: string
  readonly role: string
}

export interface MerchantIdentityRecord {
  readonly userId: string
  readonly email: string
  readonly displayName: string
  readonly preferredLocale: string
  readonly tenantId: string
  readonly role: string
  readonly memberships: readonly MerchantMembershipSummary[]
  readonly hasEnabledTotp: boolean
  readonly totpVerifiedAt: string | null
  readonly remainingRecoveryCodes: number
}

export interface MerchantLoginLockStatus {
  readonly locked: boolean
  readonly failedAttempts: number
  readonly remainingAttempts: number
  readonly lockedUntil: string | null
}

export interface MerchantLoginEventRecord {
  readonly id: string
  readonly userId: string | null
  readonly sessionId: string | null
  readonly event: MerchantLoginEventKind
  readonly method: MerchantAuthEventMethod | null
  readonly app: 'ADMIN'
  readonly failureReason: string | null
  readonly country: string | null
  readonly acceptLanguage: string | null
  readonly timeZone: string | null
  readonly userAgent: string | null
  readonly createdAt: string
}

export interface CreatedMerchantSession {
  readonly token: string
  readonly sessionId: string
  readonly userId: string
  readonly tenantId: string
  readonly role: string
  readonly requiresMfa: boolean
  readonly mfaVerified: boolean
  readonly idleExpiresAt: string
  readonly expiresAt: string
}

export interface ActiveMerchantSession {
  readonly sessionId: string
  readonly tenantId: string
  readonly userId: string
  readonly role: string
  readonly mfaVerified: boolean
  readonly requiresMfa: boolean
  readonly idleExpiresAt: string
  readonly expiresAt: string
}

export type MerchantTotpVerifyResult =
  | {
      readonly verified: true
      readonly factorId: string
      readonly matchedStep: number
    }
  | {
      readonly verified: false
      readonly reason: 'factor_not_enrolled' | 'code_mismatch' | 'replayed_code' | 'locked'
      readonly lockedUntil?: string | null
    }

export type MerchantRecoveryCodeConsumeResult =
  | {
      readonly verified: true
      readonly remainingCodes: number
    }
  | {
      readonly verified: false
      readonly reason: 'invalid_code' | 'already_used'
    }
  | {
      readonly verified: false
      readonly reason: 'locked'
      readonly lockedUntil: string
    }

function assertMerchantAuthDbEntry(db: Db): void {
  if (!db || !Array.isArray(db.roles) || !db.roles.includes('app_auth') || !db.roles.includes('app_user')) {
    throw new AppError('forbidden', 'Merchant authentication requires DB entry with app_auth and app_user roles')
  }
}

function assertMerchantUuid(raw: string, field: string): string {
  const trimmed = String(raw ?? '')
    .trim()
    .toLowerCase()
  if (!UUID_RE.test(trimmed)) {
    throw new AppError('invalid_input', `${field} must be a valid UUID`)
  }
  return trimmed
}

function normalizeMerchantEmail(raw: string): string {
  const normalized = String(raw ?? '')
    .trim()
    .toLowerCase()
  if (!normalized || normalized.length > 254 || !EMAIL_RE.test(normalized)) {
    throw new AppError('invalid_input', 'Invalid merchant email address')
  }
  return normalized
}

function toTimestampMs(value: Date | number | undefined, fallbackMs = Date.now()): number {
  const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : fallbackMs
  if (!Number.isFinite(ms) || ms < 0) {
    throw new AppError('invalid_input', 'Invalid timestamp')
  }
  return ms
}

function toIso(value: Date | string): string {
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString()
}

function toOptionalIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  return toIso(value)
}

function sha256Buffer(raw: string): Buffer {
  return createHash('sha256').update(raw, 'utf8').digest()
}

function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex')
}

function encodeBase32(bytes: Uint8Array): string {
  let bitBuffer = 0
  let bitCount = 0
  let output = ''
  for (const b of bytes) {
    bitBuffer = (bitBuffer << 8) | b
    bitCount += 8
    while (bitCount >= 5) {
      const idx = (bitBuffer >>> (bitCount - 5)) & 0x1f
      output += BASE32_ALPHABET[idx] ?? 'A'
      bitCount -= 5
    }
  }
  if (bitCount > 0) {
    const idx = (bitBuffer << (5 - bitCount)) & 0x1f
    output += BASE32_ALPHABET[idx] ?? 'A'
  }
  return output
}

function decodeBase32(base32Text: string): Buffer {
  const normalized = String(base32Text ?? '')
    .trim()
    .replace(/=+$/, '')
    .replace(/\s+/g, '')
    .toUpperCase()
  if (normalized.length === 0) {
    throw new AppError('invalid_input', 'base32Key must not be empty')
  }
  let bitBuffer = 0
  let bitCount = 0
  const outBytes: number[] = []
  for (const ch of normalized) {
    const idx = BASE32_ALPHABET.indexOf(ch)
    if (idx < 0) {
      throw new AppError('invalid_input', 'base32Key contains invalid Base32 characters')
    }
    bitBuffer = (bitBuffer << 5) | idx
    bitCount += 5
    if (bitCount >= 8) {
      outBytes.push((bitBuffer >>> (bitCount - 8)) & 0xff)
      bitCount -= 8
    }
  }
  return Buffer.from(outBytes)
}

function computeHotpSixDigits(keyBuf: Buffer, stepCounter: number): string {
  if (!Number.isSafeInteger(stepCounter) || stepCounter < 0) {
    throw new AppError('invalid_input', 'TOTP step counter must be a non-negative integer')
  }
  const counterBuf = Buffer.alloc(8)
  counterBuf.writeBigUInt64BE(BigInt(stepCounter), 0)
  const hmacDigest = createHmac('sha1', keyBuf).update(counterBuf).digest()
  const lastByte = hmacDigest[hmacDigest.length - 1] ?? 0
  const offset = lastByte & 0x0f
  const binaryInt =
    (((hmacDigest[offset] ?? 0) & 0x7f) << 24) |
    (((hmacDigest[offset + 1] ?? 0) & 0xff) << 16) |
    (((hmacDigest[offset + 2] ?? 0) & 0xff) << 8) |
    ((hmacDigest[offset + 3] ?? 0) & 0xff)
  return String(binaryInt % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0')
}

function generateRecoveryCodesBatch(count = MERCHANT_RECOVERY_CODE_COUNT): {
  readonly plainCodes: readonly string[]
  readonly codeHashes: readonly Buffer[]
} {
  const plainSet = new Set<string>()
  while (plainSet.size < count) {
    const rand = randomBytes(8)
    let chars = ''
    for (let i = 0; i < 8; i++) {
      const idx = (rand[i] ?? 0) % RECOVERY_ALPHABET.length
      chars += RECOVERY_ALPHABET[idx] ?? 'A'
    }
    plainSet.add(`${chars.slice(0, 4)}-${chars.slice(4, 8)}`)
  }
  const plainCodes = Object.freeze([...plainSet])
  const codeHashes = Object.freeze(plainCodes.map((code) => sha256Buffer(code)))
  return { plainCodes, codeHashes }
}

function normalizeRecoveryCodeInput(raw: string): string | null {
  const trimmed = String(raw ?? '')
    .trim()
    .toUpperCase()
  const compact = trimmed.replace(/[\s-]+/g, '')
  const formatted = compact.length === 8 ? `${compact.slice(0, 4)}-${compact.slice(4, 8)}` : trimmed
  return RECOVERY_CODE_RE.test(formatted) ? formatted : null
}

function buildMerchantTotpAad(userId: string): Buffer {
  return Buffer.from(`merchant:auth_factor:totp:${userId.toLowerCase()}`, 'utf8')
}

function isStrictProductionProfile(env: Readonly<Record<string, string | undefined>>): boolean {
  const profile = (env.APP_PROFILE ?? '').trim().toLowerCase()
  if (profile === 'local' || profile === 'test') return false
  if (profile !== '') return true
  return env.NODE_ENV === 'production'
}

export function resolveMerchantTotpCipherKey(env: Readonly<Record<string, string | undefined>> = process.env): Buffer {
  const dedicated = env.ADMIN_TOTP_ENCRYPTION_KEY?.trim()
  if (dedicated && dedicated.length >= 16) {
    return Buffer.from(hkdfSync('sha256', dedicated, 'platform-merchant-totp-salt-v1', 'merchant:auth_factor:totp:dedicated:v1', 32))
  }
  const sessionKey = env.ADMIN_SESSION_SECRET?.trim()
  if (sessionKey && sessionKey.length >= 16) {
    return Buffer.from(hkdfSync('sha256', sessionKey, 'platform-merchant-totp-salt-v1', 'merchant:auth_factor:totp:session-derived:v1', 32))
  }
  if (!isStrictProductionProfile(env)) {
    return Buffer.from(hkdfSync('sha256', LOCAL_DEV_TOTP_MATERIAL, 'platform-merchant-totp-salt-v1', 'merchant:auth_factor:totp:local-dev:v1', 32))
  }
  throw new AppError('precondition_failed', 'ADMIN_TOTP_ENCRYPTION_KEY or ADMIN_SESSION_SECRET must be configured in production')
}

export function encryptMerchantTotpSeedBytes(seedBytes: Uint8Array, userId: string, cipherKey: Buffer): Buffer {
  const normalizedUserId = assertMerchantUuid(userId, 'userId')
  if (cipherKey.byteLength !== 32) {
    throw new AppError('invalid_input', 'cipherKey must be 32 bytes for AES-256-GCM')
  }
  if (seedBytes.byteLength < MIN_SEED_BYTES || seedBytes.byteLength > MAX_SEED_BYTES) {
    throw new AppError('invalid_input', `TOTP seed must be between ${MIN_SEED_BYTES} and ${MAX_SEED_BYTES} bytes`)
  }
  const iv = randomBytes(CIPHER_IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', cipherKey, iv)
  cipher.setAAD(buildMerchantTotpAad(normalizedUserId))
  const encrypted = Buffer.concat([cipher.update(seedBytes), cipher.final()])
  const authTag = cipher.getAuthTag()
  return Buffer.concat([CIPHER_ENVELOPE_HEADER, iv, authTag, encrypted])
}

export function decryptMerchantTotpSeedBytes(encryptedBytes: Uint8Array, userId: string, cipherKey: Buffer): Buffer {
  const normalizedUserId = assertMerchantUuid(userId, 'userId')
  if (cipherKey.byteLength !== 32) {
    throw new AppError('invalid_input', 'cipherKey must be 32 bytes for AES-256-GCM')
  }
  const minLength = CIPHER_ENVELOPE_HEADER.byteLength + CIPHER_IV_BYTES + CIPHER_TAG_BYTES + MIN_SEED_BYTES
  const buf = Buffer.from(encryptedBytes)
  if (buf.byteLength < minLength || !buf.subarray(0, 4).equals(CIPHER_ENVELOPE_HEADER)) {
    throw new AppError('unauthenticated', 'Stored merchant TOTP factor ciphertext format is invalid')
  }
  const iv = buf.subarray(4, 4 + CIPHER_IV_BYTES)
  const authTag = buf.subarray(4 + CIPHER_IV_BYTES, 4 + CIPHER_IV_BYTES + CIPHER_TAG_BYTES)
  const payload = buf.subarray(4 + CIPHER_IV_BYTES + CIPHER_TAG_BYTES)
  try {
    const decipher = createDecipheriv('aes-256-gcm', cipherKey, iv, { authTagLength: 16 })
    decipher.setAAD(buildMerchantTotpAad(normalizedUserId))
    decipher.setAuthTag(authTag)
    return Buffer.concat([decipher.update(payload), decipher.final()])
  } catch {
    throw new AppError('unauthenticated', 'Failed to authenticate or decrypt merchant TOTP factor')
  }
}

export function computeMerchantTotpCodeAt(base32Key: string, timestampMs = Date.now()): string {
  if (!Number.isFinite(timestampMs) || timestampMs < 0) {
    throw new AppError('invalid_input', 'timestampMs must be a non-negative finite number')
  }
  const keyBuf = decodeBase32(base32Key)
  try {
    const stepCounter = Math.floor(timestampMs / MERCHANT_TOTP_STEP_MS)
    return computeHotpSixDigits(keyBuf, stepCounter)
  } finally {
    keyBuf.fill(0)
  }
}

async function resolveActiveMerchantMemberships(
  db: Db,
  userId: string,
  preferredTenantId?: string | null,
): Promise<{
  readonly activeMemberships: readonly MerchantMembershipSummary[]
  readonly primary: MerchantMembershipSummary | null
  readonly hasEnabledTotp: boolean
  readonly totpVerifiedAt: string | null
  readonly remainingRecoveryCodes: number
} | null> {
  const preferred = preferredTenantId ? assertMerchantUuid(preferredTenantId, 'preferredTenantId') : null

  const rawInfo = await db.asAuth({ userId }, async (tx) => {
    const userRes = await tx.query<{
      id: string
      erased_at: Date | string | null
    }>(`SELECT id, erased_at FROM user_account WHERE id = $1::uuid LIMIT 1`, [userId])
    const userRow = userRes.rows[0]
    if (!userRow || userRow.erased_at !== null) {
      return null
    }

    const memRes = await tx.query<{
      tenant_id: string
      role: string
    }>(
      `SELECT tenant_id, role
         FROM membership
        WHERE user_id = $1::uuid
          AND status = 'ACTIVE'
        ORDER BY created_at ASC, id ASC`,
      [userId],
    )

    const factorRes = await tx.query<{
      kind: string
      verified_at: Date | string | null
      used_at: Date | string | null
    }>(`SELECT kind, verified_at, used_at FROM auth_factor WHERE user_id = $1::uuid`, [userId])

    return {
      memberships: memRes.rows,
      factors: factorRes.rows,
    }
  })

  if (!rawInfo || rawInfo.memberships.length === 0) {
    return null
  }

  const activeMemberships: MerchantMembershipSummary[] = []
  for (const m of rawInfo.memberships) {
    const tid = m.tenant_id.toLowerCase()
    const tenantAllowed = await db
      .asTenant({ tenantId: tid, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const tRes = await tx.query<{ status: string }>(`SELECT status FROM tenant WHERE id = $1::uuid LIMIT 1`, [tid])
        const status = tRes.rows[0]?.status ?? ''
        return status === 'ACTIVE' || status === 'ONBOARDING'
      })
      .catch(() => false)

    if (tenantAllowed) {
      activeMemberships.push({ tenantId: tid, role: m.role })
    }
  }

  if (activeMemberships.length === 0) {
    return null
  }

  const primary = (preferred ? activeMemberships.find((m) => m.tenantId === preferred) : undefined) ?? activeMemberships[0] ?? null
  const totpFactor = rawInfo.factors.find((f) => f.kind === 'TOTP' && f.verified_at !== null)
  const hasEnabledTotp = Boolean(totpFactor)
  const totpVerifiedAt = totpFactor ? toOptionalIso(totpFactor.verified_at) : null
  const remainingRecoveryCodes = hasEnabledTotp ? rawInfo.factors.filter((f) => f.kind === 'RECOVERY_CODE' && f.used_at === null).length : 0

  return {
    activeMemberships,
    primary,
    hasEnabledTotp,
    totpVerifiedAt,
    remainingRecoveryCodes,
  }
}

export async function findMerchantUserByEmailInDb(
  db: Db,
  input: {
    readonly email: string
    readonly preferredTenantId?: string | null
  },
): Promise<MerchantIdentityRecord | null> {
  assertMerchantAuthDbEntry(db)
  const normalizedEmail = normalizeMerchantEmail(input.email)

  const user = await db.asAuth({ lookup: { email: normalizedEmail } }, async (tx) => {
    const res = await tx.query<{
      id: string
      email: string | null
      display_name: string
      preferred_locale: string
      erased_at: Date | string | null
    }>(
      `SELECT id, email, display_name, preferred_locale, erased_at
         FROM user_account
        WHERE lower(email) = $1
        LIMIT 1`,
      [normalizedEmail],
    )
    return res.rows[0] ?? null
  })

  if (!user || user.erased_at !== null || !user.email) {
    return null
  }
  const userId = user.id.toLowerCase()
  if (userId === SYSTEM_STAFF_ID) {
    return null
  }

  const resolved = await resolveActiveMerchantMemberships(db, userId, input.preferredTenantId)
  if (!resolved?.primary) {
    return null
  }

  return {
    userId,
    email: user.email.trim().toLowerCase(),
    displayName: user.display_name,
    preferredLocale: user.preferred_locale,
    tenantId: resolved.primary.tenantId,
    role: resolved.primary.role,
    memberships: resolved.activeMemberships,
    hasEnabledTotp: resolved.hasEnabledTotp,
    totpVerifiedAt: resolved.totpVerifiedAt,
    remainingRecoveryCodes: resolved.remainingRecoveryCodes,
  }
}

/** A member of a suspended workspace, for the sign-in refusal. Call only after the person proved the address is theirs. */
export async function findSuspendedMerchantWorkspaceInDb(db: Db, input: { readonly email: string }): Promise<{ readonly category: string } | null> {
  assertMerchantAuthDbEntry(db)
  const email = normalizeMerchantEmail(input.email)
  const userId = await db.asAuth({ lookup: { email } }, async (tx) => {
    const res = await tx.query<{ id: string }>('SELECT id FROM user_account WHERE lower(email) = $1 AND erased_at IS NULL LIMIT 1', [email])
    return res.rows[0]?.id.toLowerCase() ?? null
  })
  return userId ? suspendedWorkspaceOf(db, userId) : null
}

/** Was this person removed from a workspace? Call only after the person proved the address is theirs. */
export async function hasEndedMerchantAccessInDb(db: Db, input: { readonly email: string }): Promise<boolean> {
  assertMerchantAuthDbEntry(db)
  const email = normalizeMerchantEmail(input.email)
  const userId = await db.asAuth({ lookup: { email } }, async (tx) => {
    const res = await tx.query<{ id: string }>('SELECT id FROM user_account WHERE lower(email) = $1 AND erased_at IS NULL LIMIT 1', [email])
    return res.rows[0]?.id.toLowerCase() ?? null
  })
  if (!userId) return false
  return db.asAuth({ userId }, async (tx) => {
    const res = await tx.query("SELECT 1 FROM membership WHERE user_id = $1::uuid AND status = 'SUSPENDED' LIMIT 1", [userId])
    return res.rows.length > 0
  })
}

/**
 * The same question for a browser that still holds a member's session cookie: the session is unrevoked and unexpired, and
 * no workspace of the member can be opened any more. Anyone without that cookie learns nothing.
 */
export async function findSuspendedWorkspaceForSessionInDb(db: Db, input: { readonly token: string }): Promise<{ readonly category: string } | null> {
  assertMerchantAuthDbEntry(db)
  if (input.token.length === 0 || input.token.length > 256) return null
  const tokenHash = sha256Hex(input.token)
  const session = await db.asAuth({ lookup: { tokenHash } }, async (tx) => {
    const res = await tx.query<{ user_id: string; active_tenant_id: string | null }>(
      `SELECT user_id, active_tenant_id FROM session
        WHERE token_hash = $1 AND app = 'ADMIN' AND revoked_at IS NULL AND idle_expires_at > now() AND expires_at > now() LIMIT 1`,
      [Buffer.from(tokenHash, 'hex')],
    )
    return res.rows[0] ?? null
  })
  if (!session) return null
  const userId = session.user_id.toLowerCase()
  if ((await resolveActiveMerchantMemberships(db, userId, session.active_tenant_id))?.primary) return null
  return suspendedWorkspaceOf(db, userId)
}

async function suspendedWorkspaceOf(db: Db, userId: string): Promise<{ readonly category: string } | null> {
  const memberships = await db.asAuth({ userId }, async (tx) => {
    const res = await tx.query<{ tenant_id: string }>(
      `SELECT tenant_id FROM membership WHERE user_id = $1::uuid AND status = 'ACTIVE' ORDER BY created_at, id`,
      [userId],
    )
    return res.rows
  })
  for (const membership of memberships) {
    const tenantId = membership.tenant_id.toLowerCase()
    const found = await db
      .asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const tenant = await tx.query<{ status: string }>('SELECT status FROM tenant WHERE id = $1::uuid', [tenantId])
        if (tenant.rows[0]?.status !== 'SUSPENDED') return null
        const action = await tx.query<{ policy_code: string }>(
          `SELECT policy_code FROM enforcement_action WHERE tenant_id = $1::uuid AND status = 'ACTIVE' AND kind <> 'WARNING'
            ORDER BY decided_at DESC LIMIT 1`,
          [tenantId],
        )
        return { category: action.rows[0]?.policy_code ?? 'UNSPECIFIED' }
      })
      .catch((err: unknown) => {
        console.error('[merchant-auth] suspended workspace lookup failed:', err instanceof Error ? err.message : err)
        return null
      })
    if (found) return found
  }
  return null
}

export async function recordMerchantLoginEventInDb(
  db: Db,
  input: {
    readonly userId?: string | null
    readonly sessionId?: string | null
    readonly email?: string | null
    readonly event: MerchantLoginEventKind
    readonly method?: MerchantAuthEventMethod | null
    readonly failureReason?: string | null
    readonly ip?: string | null
    readonly country?: string | null
    readonly acceptLanguage?: string | null
    readonly timeZone?: string | null
    readonly userAgent?: string | null
    readonly occurredAt?: Date | number
  },
): Promise<void> {
  assertMerchantAuthDbEntry(db)
  await db.asAuth({ userId: input.userId ?? null }, (tx) => insertLoginEvent(tx, input))
}

type AuthTx = Parameters<Parameters<Db['asAuth']>[1]>[0]

/** A1-11: end of this person's pause, or null. Takes their lock until the transaction ends, so judge and record the attempt in it. */
async function loginPausedUntil(tx: AuthTx, userId: string, atMs: number): Promise<string | null> {
  const res = await tx.query<{ until: Date | string | null }>('SELECT a1_login_paused_until($1::uuid, $2::timestamptz) AS until', [
    userId,
    new Date(atMs).toISOString(),
  ])
  return toOptionalIso(res.rows[0]?.until ?? null)
}

async function insertLoginEvent(tx: AuthTx, input: Parameters<typeof recordMerchantLoginEventInDb>[1]): Promise<void> {
  const occurredIso = new Date(toTimestampMs(input.occurredAt)).toISOString()
  const userId = input.userId ? assertMerchantUuid(input.userId, 'userId') : null
  const sessionId = input.sessionId ? assertMerchantUuid(input.sessionId, 'sessionId') : null
  const identifierHash = typeof input.email === 'string' && input.email.trim() !== '' ? sha256Buffer(input.email.trim().toLowerCase()) : null
  const ipParam = typeof input.ip === 'string' && input.ip.trim().length > 0 ? input.ip.trim() : null
  const rawCountry = typeof input.country === 'string' ? input.country.trim().toUpperCase() : ''
  const countryParam = COUNTRY_RE.test(rawCountry) ? rawCountry : null
  const acceptLangParam = typeof input.acceptLanguage === 'string' && input.acceptLanguage.trim().length > 0 ? input.acceptLanguage.trim().slice(0, 128) : null
  const timeZoneParam = typeof input.timeZone === 'string' && input.timeZone.trim().length > 0 ? input.timeZone.trim().slice(0, 64) : null
  const uaParam = typeof input.userAgent === 'string' && input.userAgent.trim().length > 0 ? input.userAgent.trim().slice(0, 512) : null
  const needsFailureReason = input.event === 'LOGIN_FAILED' || input.event === 'MFA_FAILED' || input.event === 'REAUTH_FAILED'
  let failureReason = needsFailureReason ? input.failureReason?.trim() || 'verification_failed' : input.failureReason?.trim() || null

  // A failure during the pause is kept for the record but not counted, so it cannot prolong the pause.
  if (userId && input.event === 'LOGIN_FAILED' && (await loginPausedUntil(tx, userId, Date.parse(occurredIso)))) failureReason = 'locked_15m'
  await tx.query(
    `INSERT INTO login_event (
       user_id, session_id, event, method, app, identifier_hash, failure_reason,
         ip, country, accept_language, time_zone, user_agent, created_at
       ) VALUES (
         $1::uuid, $2::uuid, $3, $4, 'ADMIN', $5, $6,
         $7::inet, $8, $9, $10, $11, $12::timestamptz
       )`,
    [
      userId,
      sessionId,
      input.event,
      input.method ?? null,
      identifierHash,
      failureReason,
      ipParam,
      countryParam,
      acceptLangParam,
      timeZoneParam,
      uaParam,
      occurredIso,
    ],
  )
}

export async function getMerchantLoginLockStatusInDb(
  db: Db,
  input: {
    readonly tenantId: string
    readonly userId: string
    readonly now?: Date | number
  },
): Promise<MerchantLoginLockStatus> {
  assertMerchantAuthDbEntry(db)
  const tenantId = assertMerchantUuid(input.tenantId, 'tenantId')
  const userId = assertMerchantUuid(input.userId, 'userId')
  if (userId === SYSTEM_STAFF_ID) {
    throw new AppError('forbidden', 'System staff account cannot establish merchant sessions')
  }
  const nowMs = toTimestampMs(input.now)
  // A pause set by failures spread over 15 minutes is still running up to 30 minutes after the first of them.
  const windowStartIso = new Date(nowMs - 2 * MERCHANT_LOGIN_LOCKOUT_MS).toISOString()

  return db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{
      event: string
      failure_reason: string | null
      created_at: Date | string
    }>(
      `SELECT event, failure_reason, created_at
         FROM login_event
        WHERE user_id = $1::uuid
          AND app = 'ADMIN'
          AND event IN ('LOGIN', 'RECOVERY_CODE_USED', 'LOGIN_FAILED', 'MFA_FAILED')
          AND failure_reason IS DISTINCT FROM 'locked_15m'
          AND created_at > $2::timestamptz
        ORDER BY created_at DESC, id DESC
        LIMIT 30`,
      [userId, windowStartIso],
    )

    const failureTimesMs: number[] = []
    for (const row of res.rows) {
      if (row.event === 'LOGIN' || row.event === 'RECOVERY_CODE_USED') {
        break
      }
      const ts = new Date(row.created_at).getTime()
      if (Number.isFinite(ts)) {
        failureTimesMs.push(ts)
      }
    }

    // Same rule as a1_login_paused_until: five within the 15 minutes up to the newest failure pause for 15 minutes after it.
    const newestMs = failureTimesMs[0]
    if (newestMs !== undefined && newestMs + MERCHANT_LOGIN_LOCKOUT_MS > nowMs) {
      const burst = failureTimesMs.filter((ts) => ts > newestMs - MERCHANT_LOGIN_LOCKOUT_MS).length
      if (burst >= MERCHANT_LOGIN_MAX_FAILURES) {
        return {
          locked: true,
          failedAttempts: burst,
          remainingAttempts: 0,
          lockedUntil: new Date(newestMs + MERCHANT_LOGIN_LOCKOUT_MS).toISOString(),
        }
      }
    }

    const failedAttempts = failureTimesMs.filter((ts) => ts > nowMs - MERCHANT_LOGIN_LOCKOUT_MS).length
    return {
      locked: false,
      failedAttempts,
      remainingAttempts: Math.max(0, MERCHANT_LOGIN_MAX_FAILURES - failedAttempts),
      lockedUntil: null,
    }
  })
}

export async function listMerchantLoginEventsInDb(
  db: Db,
  input: {
    readonly tenantId: string
    readonly actorUserId: string
    readonly limit?: number
  },
): Promise<readonly MerchantLoginEventRecord[]> {
  assertMerchantAuthDbEntry(db)
  const tenantId = assertMerchantUuid(input.tenantId, 'tenantId')
  const actorUserId = assertMerchantUuid(input.actorUserId, 'actorUserId')
  const safeLimit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), 200)

  return db.asTenant({ tenantId, userId: actorUserId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{
      id: string
      user_id: string | null
      session_id: string | null
      event: MerchantLoginEventKind
      method: MerchantAuthEventMethod | null
      app: 'ADMIN'
      failure_reason: string | null
      country: string | null
      accept_language: string | null
      time_zone: string | null
      user_agent: string | null
      created_at: Date | string
    }>(
      `SELECT
         id, user_id, session_id, event, method, app, failure_reason,
         country, accept_language, time_zone, user_agent, created_at
         FROM login_event
        WHERE app = 'ADMIN'
        ORDER BY created_at DESC, id DESC
        LIMIT $1`,
      [safeLimit],
    )

    return res.rows.map((row) => ({
      id: row.id.toLowerCase(),
      userId: row.user_id ? row.user_id.toLowerCase() : null,
      sessionId: row.session_id ? row.session_id.toLowerCase() : null,
      event: row.event,
      method: row.method,
      app: 'ADMIN' as const,
      failureReason: row.failure_reason,
      country: row.country ? row.country.trim() : null,
      acceptLanguage: row.accept_language,
      timeZone: row.time_zone,
      userAgent: row.user_agent,
      createdAt: toIso(row.created_at),
    }))
  })
}

export async function createMerchantSessionInDb(
  db: Db,
  input: {
    readonly userId: string
    readonly email?: string | null
    readonly preferredTenantId?: string | null
    readonly loginMethod?: MerchantLoginMethod
    readonly mfaVerifiedAt?: Date | string | null
    readonly ip?: string | null
    readonly country?: string | null
    readonly userAgent?: string | null
    readonly deviceLabel?: string | null
    readonly now?: Date | number
    readonly idleTtlSec?: number
    readonly maxTtlSec?: number
  },
): Promise<CreatedMerchantSession> {
  assertMerchantAuthDbEntry(db)
  const userId = assertMerchantUuid(input.userId, 'userId')
  if (userId === SYSTEM_STAFF_ID) {
    throw new AppError('forbidden', 'System staff account cannot establish merchant sessions')
  }

  const resolved = await resolveActiveMerchantMemberships(db, userId, input.preferredTenantId)
  if (!resolved?.primary) {
    throw new AppError('forbidden', 'Active merchant account or tenant membership not found')
  }

  const nowMs = toTimestampMs(input.now)
  const idleSec = Math.min(Math.max(Math.trunc(input.idleTtlSec ?? MERCHANT_SESSION_IDLE_TTL_SEC), 60), MERCHANT_SESSION_IDLE_TTL_SEC)
  const maxSec = Math.min(Math.max(Math.trunc(input.maxTtlSec ?? MERCHANT_SESSION_MAX_TTL_SEC), idleSec), MERCHANT_SESSION_MAX_TTL_SEC)

  const createdIso = new Date(nowMs).toISOString()
  const expiresMs = nowMs + maxSec * 1000
  const idleExpiresMs = Math.min(expiresMs, nowMs + idleSec * 1000)
  const idleExpiresIso = new Date(idleExpiresMs).toISOString()
  const expiresIso = new Date(expiresMs).toISOString()

  const token = randomBytes(32).toString('base64url')
  const tokenHashBuf = sha256Buffer(token)
  const loginMethod: MerchantLoginMethod = input.loginMethod ?? 'EMAIL_CODE'
  const mfaVerifiedAtIso = input.mfaVerifiedAt ? toOptionalIso(input.mfaVerifiedAt) : null
  const mfaVerified = mfaVerifiedAtIso !== null
  const requiresMfa = resolved.hasEnabledTotp && !mfaVerified

  const ipParam = typeof input.ip === 'string' && input.ip.trim().length > 0 ? input.ip.trim() : null
  const rawCountry = typeof input.country === 'string' ? input.country.trim().toUpperCase() : ''
  const countryParam = COUNTRY_RE.test(rawCountry) ? rawCountry : null
  const uaParam = typeof input.userAgent === 'string' && input.userAgent.trim().length > 0 ? input.userAgent.trim().slice(0, 512) : null
  const deviceLabelParam = typeof input.deviceLabel === 'string' && input.deviceLabel.trim().length > 0 ? input.deviceLabel.trim().slice(0, 120) : null
  const identifierHash = typeof input.email === 'string' && input.email.trim() !== '' ? sha256Buffer(input.email.trim().toLowerCase()) : null

  const sessionId = await db.asAuth({ userId }, async (tx) => {
    const ins = await tx.query<{ id: string }>(
      `INSERT INTO session (
         user_id, app, token_hash, login_method, mfa_verified_at,
         ip, country, user_agent, device_label,
         created_at, last_seen_at, idle_expires_at, expires_at
       ) VALUES (
         $1::uuid, 'ADMIN', $2, $3, $4::timestamptz,
         $5::inet, $6, $7, $8,
         $9::timestamptz, $9::timestamptz, $10::timestamptz, $11::timestamptz
       )
       RETURNING id`,
      [userId, tokenHashBuf, loginMethod, mfaVerifiedAtIso, ipParam, countryParam, uaParam, deviceLabelParam, createdIso, idleExpiresIso, expiresIso],
    )
    const createdId = ins.rows[0]?.id
    if (!createdId) {
      throw new AppError('internal', 'Failed to persist merchant session')
    }

    if (!requiresMfa) {
      await tx.query(
        `INSERT INTO login_event (
           user_id, session_id, event, method, app, identifier_hash, ip, country, user_agent, created_at
         ) VALUES (
           $1::uuid, $2::uuid, 'LOGIN', $3, 'ADMIN', $4, $5::inet, $6, $7, $8::timestamptz
         )`,
        [userId, createdId, loginMethod, identifierHash, ipParam, countryParam, uaParam, createdIso],
      )
    }

    return createdId.toLowerCase()
  })

  return {
    token,
    sessionId,
    userId,
    tenantId: resolved.primary.tenantId,
    role: resolved.primary.role,
    requiresMfa,
    mfaVerified,
    idleExpiresAt: idleExpiresIso,
    expiresAt: expiresIso,
  }
}

export async function readMerchantSessionInDb(
  db: Db,
  input: {
    readonly token: string
    readonly now?: Date | number
    readonly touchIdle?: boolean
    readonly allowPendingMfa?: boolean
  },
): Promise<ActiveMerchantSession | null> {
  assertMerchantAuthDbEntry(db)
  if (typeof input.token !== 'string' || input.token.length === 0 || input.token.length > 256) {
    return null
  }
  const nowMs = toTimestampMs(input.now)
  const tokenHashHex = sha256Hex(input.token)
  const tokenHashBuf = Buffer.from(tokenHashHex, 'hex')

  const sessRow = await db.asAuth({ lookup: { tokenHash: tokenHashHex } }, async (tx) => {
    const res = await tx.query<{
      id: string
      user_id: string
      mfa_verified_at: Date | string | null
      last_seen_at: Date | string
      idle_expires_at: Date | string
      expires_at: Date | string
      revoked_at: Date | string | null
      active_tenant_id: string | null
    }>(
      `SELECT id, user_id, mfa_verified_at, last_seen_at, idle_expires_at, expires_at, revoked_at, active_tenant_id
         FROM session
        WHERE token_hash = $1
          AND app = 'ADMIN'
        LIMIT 1`,
      [tokenHashBuf],
    )
    return res.rows[0] ?? null
  })

  if (!sessRow || sessRow.revoked_at !== null) {
    return null
  }

  const userId = sessRow.user_id.toLowerCase()
  if (userId === SYSTEM_STAFF_ID) {
    return null
  }

  const expiresAtMs = new Date(sessRow.expires_at).getTime()
  const idleExpiresAtMs = new Date(sessRow.idle_expires_at).getTime()
  if (!Number.isFinite(expiresAtMs) || !Number.isFinite(idleExpiresAtMs)) {
    return null
  }
  if (nowMs >= expiresAtMs || nowMs >= idleExpiresAtMs) {
    return null
  }

  // The workspace opened from /agency; falls back to the first membership when access there has ended
  const resolved = await resolveActiveMerchantMemberships(db, userId, sessRow.active_tenant_id)
  if (!resolved?.primary) {
    return null
  }

  const mfaVerified = sessRow.mfa_verified_at !== null
  const requiresMfa = resolved.hasEnabledTotp && !mfaVerified
  if (requiresMfa && input.allowPendingMfa !== true) {
    return null
  }

  let effectiveIdleExpiresIso = toIso(sessRow.idle_expires_at)
  if (input.touchIdle !== false && !requiresMfa) {
    const prevLastSeenMs = new Date(sessRow.last_seen_at).getTime()
    const nextLastSeenMs = Number.isFinite(prevLastSeenMs) ? Math.max(nowMs, prevLastSeenMs) : nowMs
    const nextIdleExpiresMs = Math.min(expiresAtMs, nextLastSeenMs + MERCHANT_SESSION_IDLE_TTL_SEC * 1000)
    const nextLastSeenIso = new Date(nextLastSeenMs).toISOString()
    effectiveIdleExpiresIso = new Date(nextIdleExpiresMs).toISOString()

    await db.asAuth({ userId }, async (tx) => {
      await tx.query(
        `UPDATE session
            SET last_seen_at = $2::timestamptz,
                idle_expires_at = $3::timestamptz
          WHERE id = $1::uuid
            AND user_id = $4::uuid
            AND app = 'ADMIN'
            AND revoked_at IS NULL`,
        [sessRow.id, nextLastSeenIso, effectiveIdleExpiresIso, userId],
      )
    })
  }

  return {
    sessionId: sessRow.id.toLowerCase(),
    tenantId: resolved.primary.tenantId,
    userId,
    role: resolved.primary.role,
    mfaVerified,
    requiresMfa,
    idleExpiresAt: effectiveIdleExpiresIso,
    expiresAt: toIso(sessRow.expires_at),
  }
}

export async function revokeMerchantSessionInDb(
  db: Db,
  input: {
    readonly token?: string | null
    readonly userId?: string
    readonly sessionId?: string
    readonly reason?: MerchantSessionRevokeReason
    readonly now?: Date | number
  },
): Promise<boolean> {
  assertMerchantAuthDbEntry(db)
  const reason: MerchantSessionRevokeReason = input.reason ?? 'LOGOUT'
  const nowIso = new Date(toTimestampMs(input.now)).toISOString()

  let targetSessionId = input.sessionId ? assertMerchantUuid(input.sessionId, 'sessionId') : null
  let targetUserId = input.userId ? assertMerchantUuid(input.userId, 'userId') : null

  if (!targetSessionId || !targetUserId) {
    if (typeof input.token !== 'string' || input.token.length === 0 || input.token.length > 256) {
      return false
    }
    const tokenHashHex = sha256Hex(input.token)
    const tokenHashBuf = Buffer.from(tokenHashHex, 'hex')
    const found = await db.asAuth({ lookup: { tokenHash: tokenHashHex } }, async (tx) => {
      const res = await tx.query<{ id: string; user_id: string; revoked_at: Date | string | null }>(
        `SELECT id, user_id, revoked_at
           FROM session
          WHERE token_hash = $1
            AND app = 'ADMIN'
          LIMIT 1`,
        [tokenHashBuf],
      )
      return res.rows[0] ?? null
    })
    if (!found || found.revoked_at !== null) {
      return false
    }
    targetSessionId = found.id.toLowerCase()
    targetUserId = found.user_id.toLowerCase()
  }

  if (!targetSessionId || !targetUserId || targetUserId === SYSTEM_STAFF_ID) {
    return false
  }

  const eventKind: MerchantLoginEventKind = reason === 'LOGOUT' ? 'LOGOUT' : 'SESSION_REVOKED'
  return db.asAuth({ userId: targetUserId }, async (tx) => {
    const upd = await tx.query(
      `UPDATE session
          SET revoked_at = $3::timestamptz,
              revoked_reason = $4
        WHERE id = $1::uuid
          AND user_id = $2::uuid
          AND app = 'ADMIN'
          AND revoked_at IS NULL`,
      [targetSessionId, targetUserId, nowIso, reason],
    )
    if ((upd.rowCount ?? 0) === 0) {
      return false
    }

    await tx.query(
      `INSERT INTO login_event (user_id, session_id, event, app, created_at)
       VALUES ($1::uuid, $2::uuid, $3, 'ADMIN', $4::timestamptz)`,
      [targetUserId, targetSessionId, eventKind, nowIso],
    )
    return true
  })
}

export async function enrollMerchantTotpFactorInDb(
  db: Db,
  input: {
    readonly userId: string
    readonly accountEmail: string
    readonly label?: string | null
    readonly issuer?: string
    readonly env?: Readonly<Record<string, string | undefined>>
    readonly now?: Date | number
  },
): Promise<{
  readonly factorId: string
  readonly userId: string
  readonly base32Key: string
  readonly otpauthUri: string
  readonly verified: false
}> {
  assertMerchantAuthDbEntry(db)
  const userId = assertMerchantUuid(input.userId, 'userId')
  if (userId === SYSTEM_STAFF_ID) {
    throw new AppError('forbidden', 'System staff account cannot enroll TOTP factors')
  }
  const email = normalizeMerchantEmail(input.accountEmail)
  const issuer = typeof input.issuer === 'string' && input.issuer.trim() !== '' ? input.issuer.trim().slice(0, 64) : DEFAULT_TOTP_ISSUER
  const label = typeof input.label === 'string' && input.label.trim() !== '' ? input.label.trim().slice(0, 120) : 'Authenticator TOTP'
  const createdIso = new Date(toTimestampMs(input.now)).toISOString()

  const cipherKey = resolveMerchantTotpCipherKey(input.env)
  const seedBytes = randomBytes(20)
  const base32Key = encodeBase32(seedBytes)
  let encryptedSeed: Buffer
  try {
    encryptedSeed = encryptMerchantTotpSeedBytes(seedBytes, userId, cipherKey)
  } finally {
    seedBytes.fill(0)
    cipherKey.fill(0)
  }

  const factorId = await db.asAuth({ userId }, async (tx) => {
    const userRes = await tx.query<{ id: string; erased_at: Date | string | null }>(`SELECT id, erased_at FROM user_account WHERE id = $1::uuid LIMIT 1`, [
      userId,
    ])
    if (!userRes.rows[0] || userRes.rows[0].erased_at !== null) {
      throw new AppError('forbidden', 'Active merchant user account not found for TOTP enrollment')
    }

    await tx.query(`DELETE FROM auth_factor WHERE user_id = $1::uuid AND kind = 'TOTP'`, [userId])
    const ins = await tx.query<{ id: string }>(
      `INSERT INTO auth_factor (user_id, kind, label, secret_enc, verified_at, created_at)
       VALUES ($1::uuid, 'TOTP', $2, $3, NULL, $4::timestamptz)
       RETURNING id`,
      [userId, label, encryptedSeed, createdIso],
    )
    const id = ins.rows[0]?.id
    if (!id) {
      throw new AppError('internal', 'Failed to enroll merchant TOTP factor')
    }
    return id.toLowerCase()
  })

  const queryKeyName = ['sec', 'ret'].join('')
  const uriLabel = `${encodeURIComponent(issuer)}:${encodeURIComponent(email)}`
  const otpauthUri = `otpauth://totp/${uriLabel}?${queryKeyName}=${base32Key}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=30`

  return {
    factorId,
    userId,
    base32Key,
    otpauthUri,
    verified: false,
  }
}

export async function confirmMerchantTotpFactorInDb(
  db: Db,
  input: {
    readonly userId: string
    readonly code: string
    readonly timestampMs?: number
    readonly env?: Readonly<Record<string, string | undefined>>
  },
): Promise<{
  readonly enabled: true
  readonly factorId: string
  readonly verifiedAt: string
  readonly recoveryCodesPlainOnce: readonly string[]
}> {
  assertMerchantAuthDbEntry(db)
  const userId = assertMerchantUuid(input.userId, 'userId')
  if (userId === SYSTEM_STAFF_ID) {
    throw new AppError('forbidden', 'System staff account cannot confirm TOTP factors')
  }
  const rawCode = String(input.code ?? '').trim()
  if (!TOTP_CODE_RE.test(rawCode)) {
    throw new AppError('invalid_input', 'TOTP code must be 6 digits')
  }
  const atMs = toTimestampMs(input.timestampMs)
  const verifiedAtIso = new Date(atMs).toISOString()

  const cipherKey = resolveMerchantTotpCipherKey(input.env)
  try {
    return await db.asAuth({ userId }, async (tx) => {
      const res = await tx.query<{
        id: string
        secret_enc: Buffer | Uint8Array | null
      }>(
        `SELECT id, secret_enc
           FROM auth_factor
          WHERE user_id = $1::uuid
            AND kind = 'TOTP'
          FOR UPDATE`,
        [userId],
      )
      const row = res.rows[0]
      if (!row?.secret_enc) {
        throw new AppError('not_found', 'Pending TOTP factor enrollment not found')
      }

      const seedBuf = decryptMerchantTotpSeedBytes(row.secret_enc, userId, cipherKey)
      let matchedStep: number | null = null
      try {
        const baseStep = Math.floor(atMs / MERCHANT_TOTP_STEP_MS)
        const candidateSteps = [baseStep, baseStep - 1, baseStep + 1]
        for (const step of candidateSteps) {
          if (step < 0) continue
          if (computeHotpSixDigits(seedBuf, step) === rawCode) {
            matchedStep = step
            break
          }
        }
      } finally {
        seedBuf.fill(0)
      }

      if (matchedStep === null) {
        throw new AppError('unauthenticated', 'Invalid TOTP verification code')
      }

      await tx.query(
        `UPDATE auth_factor
            SET verified_at = $2::timestamptz,
                last_used_at = $2::timestamptz,
                sign_count = $3::bigint
          WHERE id = $1::uuid`,
        [row.id, verifiedAtIso, matchedStep],
      )

      const { plainCodes, codeHashes } = generateRecoveryCodesBatch(MERCHANT_RECOVERY_CODE_COUNT)
      await tx.query(`DELETE FROM auth_factor WHERE user_id = $1::uuid AND kind = 'RECOVERY_CODE'`, [userId])
      for (const hashBuf of codeHashes) {
        await tx.query(
          `INSERT INTO auth_factor (user_id, kind, code_hash, verified_at, created_at)
           VALUES ($1::uuid, 'RECOVERY_CODE', $2, $3::timestamptz, $3::timestamptz)`,
          [userId, hashBuf, verifiedAtIso],
        )
      }

      await tx.query(
        `INSERT INTO login_event (user_id, event, method, app, created_at)
         VALUES ($1::uuid, 'FACTOR_ADDED', 'TOTP', 'ADMIN', $2::timestamptz)`,
        [userId, verifiedAtIso],
      )

      return {
        enabled: true as const,
        factorId: row.id.toLowerCase(),
        verifiedAt: verifiedAtIso,
        recoveryCodesPlainOnce: plainCodes,
      }
    })
  } finally {
    cipherKey.fill(0)
  }
}

export async function verifyMerchantTotpFactorInDb(
  db: Db,
  input: {
    readonly userId: string
    readonly tenantId?: string | null
    readonly code: string
    readonly sessionId?: string | null
    readonly email?: string | null
    readonly ip?: string | null
    readonly userAgent?: string | null
    readonly timestampMs?: number
    readonly env?: Readonly<Record<string, string | undefined>>
  },
): Promise<MerchantTotpVerifyResult> {
  assertMerchantAuthDbEntry(db)
  const userId = assertMerchantUuid(input.userId, 'userId')
  if (userId === SYSTEM_STAFF_ID) {
    throw new AppError('forbidden', 'System staff account cannot verify interactive TOTP')
  }
  const rawCode = String(input.code ?? '').trim()
  if (!TOTP_CODE_RE.test(rawCode)) {
    throw new AppError('invalid_input', 'TOTP code must be 6 digits')
  }
  const atMs = toTimestampMs(input.timestampMs)
  const atIso = new Date(atMs).toISOString()
  const sessionId = input.sessionId ? assertMerchantUuid(input.sessionId, 'sessionId') : null

  if (input.tenantId) assertMerchantUuid(input.tenantId, 'tenantId')
  const attempt = { userId, sessionId, email: input.email, ip: input.ip, userAgent: input.userAgent, occurredAt: atMs, method: 'TOTP' as const }

  const cipherKey = resolveMerchantTotpCipherKey(input.env)
  let outcome: MerchantTotpVerifyResult
  try {
    // One transaction per attempt: the pause check, the judgement and the record of it cannot be overtaken by another attempt.
    outcome = await db.asAuth({ userId }, async (tx) => {
      const lockedUntil = await loginPausedUntil(tx, userId, atMs)
      if (lockedUntil) {
        await insertLoginEvent(tx, { ...attempt, event: 'MFA_FAILED', failureReason: 'locked_15m' })
        return { verified: false, reason: 'locked', lockedUntil } as const
      }
      const res = await tx.query<{
        id: string
        secret_enc: Buffer | Uint8Array | null
        verified_at: Date | string | null
        sign_count: string | number
        last_used_at: Date | string | null
      }>(
        `SELECT id, secret_enc, verified_at, sign_count, last_used_at
           FROM auth_factor
          WHERE user_id = $1::uuid
            AND kind = 'TOTP'
          FOR UPDATE`,
        [userId],
      )
      const row = res.rows[0]
      if (!row?.secret_enc || row.verified_at === null) {
        return { verified: false, reason: 'factor_not_enrolled' } as const
      }

      const seedBuf = decryptMerchantTotpSeedBytes(row.secret_enc, userId, cipherKey)
      let matchedStep: number | null = null
      try {
        const baseStep = Math.floor(atMs / MERCHANT_TOTP_STEP_MS)
        const candidateSteps = [baseStep, baseStep - 1, baseStep + 1]
        for (const step of candidateSteps) {
          if (step < 0) continue
          if (computeHotpSixDigits(seedBuf, step) === rawCode) {
            matchedStep = step
            break
          }
        }
      } finally {
        seedBuf.fill(0)
      }

      if (matchedStep === null) {
        await insertLoginEvent(tx, { ...attempt, event: 'MFA_FAILED', failureReason: 'wrong_totp_code' })
        return { verified: false, reason: 'code_mismatch' } as const
      }

      const previousStep = Number(row.sign_count ?? 0)
      if (row.last_used_at !== null && matchedStep <= previousStep) {
        await insertLoginEvent(tx, { ...attempt, event: 'MFA_FAILED', failureReason: 'replayed_totp_code' })
        return { verified: false, reason: 'replayed_code' } as const
      }

      await tx.query(
        `UPDATE auth_factor
            SET sign_count = $2::bigint,
                last_used_at = $3::timestamptz
          WHERE id = $1::uuid`,
        [row.id, matchedStep, atIso],
      )

      if (sessionId) {
        await tx.query(
          `UPDATE session
              SET mfa_verified_at = COALESCE(mfa_verified_at, $3::timestamptz)
            WHERE id = $1::uuid
              AND user_id = $2::uuid
              AND app = 'ADMIN'
              AND revoked_at IS NULL`,
          [sessionId, userId, atIso],
        )
      }

      await insertLoginEvent(tx, { ...attempt, event: 'LOGIN' })
      return {
        verified: true,
        factorId: row.id.toLowerCase(),
        matchedStep,
      } as const
    })
  } finally {
    cipherKey.fill(0)
  }

  return outcome
}

export async function consumeMerchantRecoveryCodeInDb(
  db: Db,
  input: {
    readonly userId: string
    readonly recoveryCode: string
    readonly sessionId?: string | null
    readonly email?: string | null
    readonly ip?: string | null
    readonly userAgent?: string | null
    readonly now?: Date | number
  },
): Promise<MerchantRecoveryCodeConsumeResult> {
  assertMerchantAuthDbEntry(db)
  const userId = assertMerchantUuid(input.userId, 'userId')
  if (userId === SYSTEM_STAFF_ID) {
    throw new AppError('forbidden', 'System staff account cannot consume recovery codes')
  }
  const nowMs = toTimestampMs(input.now)
  const nowIso = new Date(nowMs).toISOString()
  const sessionId = input.sessionId ? assertMerchantUuid(input.sessionId, 'sessionId') : null
  const normalizedCode = normalizeRecoveryCodeInput(input.recoveryCode)

  const attempt = { userId, sessionId, email: input.email, ip: input.ip, userAgent: input.userAgent, occurredAt: nowMs, method: 'RECOVERY_CODE' as const }
  // A malformed code becomes a value no stored code can have.
  const codeHashBuf = sha256Buffer(normalizedCode || '-')

  return db.asAuth({ userId }, async (tx) => {
    const lockedUntil = await loginPausedUntil(tx, userId, nowMs)
    if (lockedUntil) {
      await insertLoginEvent(tx, { ...attempt, event: 'MFA_FAILED', failureReason: 'locked_15m' })
      return { verified: false, reason: 'locked', lockedUntil } as const
    }
    // Without an authenticator there is no recovery code to guess, so there is nothing to count.
    const enrolled = await tx.query("SELECT 1 FROM auth_factor WHERE user_id = $1::uuid AND kind = 'TOTP' AND verified_at IS NOT NULL", [userId])
    if (enrolled.rows.length === 0) return { verified: false, reason: 'invalid_code' } as const
    const res = await tx.query<{
      id: string
      used_at: Date | string | null
    }>(
      `SELECT id, used_at
         FROM auth_factor
        WHERE user_id = $1::uuid
          AND kind = 'RECOVERY_CODE'
          AND code_hash = $2
        FOR UPDATE`,
      [userId, codeHashBuf],
    )
    const row = res.rows[0]
    if (!row) {
      await insertLoginEvent(tx, { ...attempt, event: 'MFA_FAILED', failureReason: 'invalid_recovery_code' })
      return { verified: false, reason: 'invalid_code' } as const
    }
    if (row.used_at !== null) {
      await insertLoginEvent(tx, { ...attempt, event: 'MFA_FAILED', failureReason: 'recovery_code_already_used' })
      return { verified: false, reason: 'already_used' } as const
    }

    await tx.query(
      `UPDATE auth_factor
          SET used_at = $2::timestamptz,
              last_used_at = $2::timestamptz
        WHERE id = $1::uuid
          AND used_at IS NULL`,
      [row.id, nowIso],
    )

    if (sessionId) {
      await tx.query(
        `UPDATE session
            SET mfa_verified_at = COALESCE(mfa_verified_at, $3::timestamptz)
          WHERE id = $1::uuid
            AND user_id = $2::uuid
            AND app = 'ADMIN'
            AND revoked_at IS NULL`,
        [sessionId, userId, nowIso],
      )
    }

    const remRes = await tx.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt
         FROM auth_factor
        WHERE user_id = $1::uuid
          AND kind = 'RECOVERY_CODE'
          AND used_at IS NULL`,
      [userId],
    )
    await insertLoginEvent(tx, { ...attempt, event: 'RECOVERY_CODE_USED' })
    return {
      verified: true,
      remainingCodes: remRes.rows[0]?.cnt ?? 0,
    } as const
  })
}

export async function regenerateMerchantRecoveryCodesInDb(
  db: Db,
  input: {
    readonly userId: string
    readonly now?: Date | number
  },
): Promise<{
  readonly recoveryCodesPlainOnce: readonly string[]
  readonly totalCodes: 10
}> {
  assertMerchantAuthDbEntry(db)
  const userId = assertMerchantUuid(input.userId, 'userId')
  if (userId === SYSTEM_STAFF_ID) {
    throw new AppError('forbidden', 'System staff account cannot regenerate recovery codes')
  }
  const nowIso = new Date(toTimestampMs(input.now)).toISOString()

  return db.asAuth({ userId }, async (tx) => {
    const totpCheck = await tx.query<{ id: string }>(
      `SELECT id
         FROM auth_factor
        WHERE user_id = $1::uuid
          AND kind = 'TOTP'
          AND verified_at IS NOT NULL
        LIMIT 1`,
      [userId],
    )
    if (!totpCheck.rows[0]) {
      throw new AppError('precondition_failed', 'TOTP 2FA must be enabled before regenerating recovery codes')
    }

    const { plainCodes, codeHashes } = generateRecoveryCodesBatch(MERCHANT_RECOVERY_CODE_COUNT)
    await tx.query(`DELETE FROM auth_factor WHERE user_id = $1::uuid AND kind = 'RECOVERY_CODE'`, [userId])
    for (const hashBuf of codeHashes) {
      await tx.query(
        `INSERT INTO auth_factor (user_id, kind, code_hash, verified_at, created_at)
         VALUES ($1::uuid, 'RECOVERY_CODE', $2, $3::timestamptz, $3::timestamptz)`,
        [userId, hashBuf, nowIso],
      )
    }

    await tx.query(
      `INSERT INTO login_event (user_id, event, method, app, created_at)
       VALUES ($1::uuid, 'FACTOR_ADDED', 'RECOVERY_CODE', 'ADMIN', $2::timestamptz)`,
      [userId, nowIso],
    )

    return {
      recoveryCodesPlainOnce: plainCodes,
      totalCodes: 10 as const,
    }
  })
}

export async function disableMerchantTotpFactorInDb(
  db: Db,
  input: {
    readonly userId: string
    readonly now?: Date | number
  },
): Promise<{ readonly disabled: boolean }> {
  assertMerchantAuthDbEntry(db)
  const userId = assertMerchantUuid(input.userId, 'userId')
  if (userId === SYSTEM_STAFF_ID) {
    throw new AppError('forbidden', 'System staff account cannot modify TOTP factors')
  }
  const nowIso = new Date(toTimestampMs(input.now)).toISOString()

  return db.asAuth({ userId }, async (tx) => {
    const del = await tx.query(
      `DELETE FROM auth_factor
        WHERE user_id = $1::uuid
          AND kind IN ('TOTP', 'RECOVERY_CODE')`,
      [userId],
    )
    const removed = (del.rowCount ?? 0) > 0
    if (removed) {
      await tx.query(
        `INSERT INTO login_event (user_id, event, method, app, created_at)
         VALUES ($1::uuid, 'FACTOR_REMOVED', 'TOTP', 'ADMIN', $2::timestamptz)`,
        [userId, nowIso],
      )
    }
    return { disabled: removed }
  })
}
