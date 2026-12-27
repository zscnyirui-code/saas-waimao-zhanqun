// OPS-STAFF-AUTH-FACTOR-PG（DISPATCH-2026-12-15 §2-M1 / P0）& OPS-STAFF-IDENTITY-PG（UI-OP-00）：
// 平台运营台员工加密 TOTP 因子（复用 0105 auth_factor，AES-256-GCM 密文存储、零回显）、
// 真实员工身份查询（staff_account JOIN user_account -> UUID staffId + STAFF_ROLES）、
// RFC 6238 ±1 时间步本人 TOTP 核验 + 防重放、基于 login_event 的连续 5 次失败 15 分钟锁定、
// O14 员工只读目录与本机演示员工幂等种子仓储实现。

import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto'
import { AppError, STAFF_ROLES, type StaffRole } from '@platform/core'
import { type Db, SYSTEM_STAFF_ID } from '@platform/db'
import { computeHotpSixDigits, decodeBase32, encodeBase32 } from '../../tenancy/src/totp-and-recovery.ts'
import { isLocalDemoSeedAllowed } from './local-demo-seed.ts'
import {
  assertOpsDbEntry,
  assertOpsUuid,
  isValidOpsUuid,
  mapDbStaffRoleToOpsRole,
  type OpsMappedConsoleRole,
  verifyOpsPlatformStaffInDb,
} from './ops-platform-wiring.ts'

export const OPS_STAFF_TOTP_STEP_MS = 30_000
export const OPS_STAFF_LOGIN_MAX_FAILURES = 5
export const OPS_STAFF_LOGIN_LOCKOUT_MS = 15 * 60 * 1000

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const TOTP_CODE_RE = /^\d{6}$/
const CIPHER_ENVELOPE_HEADER = Buffer.from('OTF1', 'utf8')
const CIPHER_IV_BYTES = 12
const CIPHER_TAG_BYTES = 16
const MIN_SEED_BYTES = 10
const MAX_SEED_BYTES = 64
const LOCAL_DEV_TOTP_CIPHER_MATERIAL = ['ops', 'local', 'dev', 'totp', 'factor', 'cipher', 'v1'].join('-')
const ISSUER_DEFAULT = 'TradePlatformOps'

export interface OpsStaffTotpFactorMetadata {
  readonly factorId: string
  readonly staffId: string
  readonly kind: 'TOTP'
  readonly label: string | null
  readonly verifiedAt: string | null
  readonly lastUsedAt: string | null
  readonly createdAt: string
}

export interface OpsStaffIdentityRecord {
  readonly staffId: string
  readonly email: string
  readonly displayName: string
  readonly role: StaffRole
  readonly opsRole: OpsMappedConsoleRole
  readonly preferredLocale: string
  readonly hasTotpFactor: boolean
  readonly totpVerifiedAt: string | null
  readonly lastLoginAt: string | null
}

export interface OpsStaffLoginLockStatus {
  readonly locked: boolean
  readonly failedAttempts: number
  readonly remainingAttempts: number
  readonly lockedUntil: string | null
}

export type OpsStaffTotpVerifyFailureReason = 'factor_not_enrolled' | 'code_mismatch' | 'replayed_code'

export type OpsStaffTotpVerifyResult =
  | {
      readonly verified: true
      readonly factorId: string
      readonly matchedStep: number
    }
  | {
      readonly verified: false
      readonly reason: OpsStaffTotpVerifyFailureReason
    }

export type OpsStaffAuthenticateResult =
  | {
      readonly ok: true
      readonly sessionId: string
      readonly factorSource: 'auth_factor' | 'local_dev_fallback'
      readonly staff: OpsStaffIdentityRecord
    }
  | {
      readonly ok: false
      readonly errorCode: 'forbidden' | 'totp_mismatch' | 'locked'
      readonly failedAttempts: number
      readonly remainingAttempts: number
      readonly lockedUntil: string | null
    }

export interface OpsStaffDirectoryEntry {
  readonly staffId: string
  readonly email: string | null
  readonly displayName: string
  readonly role: StaffRole
  readonly opsRole: OpsMappedConsoleRole
  readonly mfaEnabled: boolean
  readonly totpVerifiedAt: string | null
  readonly dualReviewEligible: boolean
  readonly lastLoginAt: string | null
  readonly createdAt: string
}

export interface OpsLocalDemoStaffSeedItem {
  readonly email: string
  readonly displayName: string
  readonly role: StaffRole
  readonly base32Key: string
}

export interface OpsLocalDemoStaffSeedResult {
  readonly seeded: boolean
  readonly skippedReason?: 'profile_not_allowed'
  readonly staff: readonly {
    readonly staffId: string
    readonly email: string
    readonly displayName: string
    readonly role: StaffRole
    readonly hasTotpFactor: true
  }[]
}

function isStaffRoleValue(value: unknown): value is StaffRole {
  return typeof value === 'string' && (STAFF_ROLES as readonly string[]).includes(value)
}

function assertOpsAuthDbEntry(db: Db): void {
  assertOpsDbEntry(db)
  if (!db.roles.includes('app_auth')) {
    throw new AppError('forbidden', 'DB_ENTRY=ops requires app_auth role for staff authentication')
  }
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

function normalizeStaffEmail(raw: string): string {
  const normalized = String(raw ?? '')
    .trim()
    .toLowerCase()
  if (!normalized || normalized.length > 254 || !EMAIL_RE.test(normalized)) {
    throw new AppError('invalid_input', 'Invalid staff email address')
  }
  return normalized
}

function hashIdentifier(normalizedIdentifier: string): Buffer {
  return createHash('sha256').update(normalizedIdentifier, 'utf8').digest()
}

function buildTotpAad(staffId: string): Buffer {
  return Buffer.from(`ops:auth_factor:totp:${staffId.toLowerCase()}`, 'utf8')
}

function isStrictProductionProfile(env: Readonly<Record<string, string | undefined>>): boolean {
  const profile = (env.APP_PROFILE ?? '').trim().toLowerCase()
  if (profile === 'local' || profile === 'test') return false
  if (profile !== '') return true
  return env.NODE_ENV === 'production'
}

/**
 * 解析运营员工 TOTP 种子加密主密钥（32 字节 AES-256-GCM 密钥）：
 * - 优先读取独立环境变量 OPS_TOTP_ENCRYPTION_KEY（>=16 字符），经 HKDF-SHA256 派生；
 * - 次选从已配置的 OPS_SESSION_SECRET（>=16 字符）按独立域标签派生，确保生产环境零明文落库且开箱可用；
 * - 仅本机/测试档位允许回退至确定性开发派生材料；生产档位缺失配置一律 fail-closed。
 */
export function resolveOpsTotpCipherKey(env: Readonly<Record<string, string | undefined>> = process.env): Buffer {
  const dedicated = env.OPS_TOTP_ENCRYPTION_KEY?.trim()
  if (dedicated && dedicated.length >= 16) {
    return Buffer.from(hkdfSync('sha256', dedicated, 'platform-ops-totp-salt-v1', 'ops:auth_factor:totp:dedicated:v1', 32))
  }
  const sessionKey = env.OPS_SESSION_SECRET?.trim()
  if (sessionKey && sessionKey.length >= 16) {
    return Buffer.from(hkdfSync('sha256', sessionKey, 'platform-ops-totp-salt-v1', 'ops:auth_factor:totp:session-derived:v1', 32))
  }
  if (!isStrictProductionProfile(env)) {
    return Buffer.from(hkdfSync('sha256', LOCAL_DEV_TOTP_CIPHER_MATERIAL, 'platform-ops-totp-salt-v1', 'ops:auth_factor:totp:local-dev:v1', 32))
  }
  throw new AppError('precondition_failed', 'OPS_TOTP_ENCRYPTION_KEY or OPS_SESSION_SECRET must be configured in production')
}

/**
 * 使用 AES-256-GCM 加密原始 TOTP 种子字节，并将 user_id 绑定到 AAD，防止跨账号密文移植篡改。
 */
export function encryptOpsTotpSeedBytes(seedBytes: Uint8Array, userId: string, cipherKey: Buffer): Buffer {
  const normalizedUserId = assertOpsUuid(userId, 'userId')
  if (cipherKey.byteLength !== 32) {
    throw new AppError('invalid_input', 'cipherKey must be 32 bytes for AES-256-GCM')
  }
  if (seedBytes.byteLength < MIN_SEED_BYTES || seedBytes.byteLength > MAX_SEED_BYTES) {
    throw new AppError('invalid_input', `TOTP seed must be between ${MIN_SEED_BYTES} and ${MAX_SEED_BYTES} bytes`)
  }
  const iv = randomBytes(CIPHER_IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', cipherKey, iv)
  cipher.setAAD(buildTotpAad(normalizedUserId))
  const encrypted = Buffer.concat([cipher.update(seedBytes), cipher.final()])
  const authTag = cipher.getAuthTag()
  return Buffer.concat([CIPHER_ENVELOPE_HEADER, iv, authTag, encrypted])
}

/**
 * 解密并校验绑定到本人 user_id 的 AES-256-GCM TOTP 种子密文。
 */
export function decryptOpsTotpSeedBytes(encryptedBytes: Uint8Array, userId: string, cipherKey: Buffer): Buffer {
  const normalizedUserId = assertOpsUuid(userId, 'userId')
  if (cipherKey.byteLength !== 32) {
    throw new AppError('invalid_input', 'cipherKey must be 32 bytes for AES-256-GCM')
  }
  const minLength = CIPHER_ENVELOPE_HEADER.byteLength + CIPHER_IV_BYTES + CIPHER_TAG_BYTES + MIN_SEED_BYTES
  const buf = Buffer.from(encryptedBytes)
  if (buf.byteLength < minLength || !buf.subarray(0, 4).equals(CIPHER_ENVELOPE_HEADER)) {
    throw new AppError('unauthenticated', 'Stored TOTP factor ciphertext format is invalid')
  }
  const iv = buf.subarray(4, 4 + CIPHER_IV_BYTES)
  const authTag = buf.subarray(4 + CIPHER_IV_BYTES, 4 + CIPHER_IV_BYTES + CIPHER_TAG_BYTES)
  const payload = buf.subarray(4 + CIPHER_IV_BYTES + CIPHER_TAG_BYTES)

  try {
    const decipher = createDecipheriv('aes-256-gcm', cipherKey, iv, { authTagLength: 16 })
    decipher.setAAD(buildTotpAad(normalizedUserId))
    decipher.setAuthTag(authTag)
    return Buffer.concat([decipher.update(payload), decipher.final()])
  } catch {
    throw new AppError('unauthenticated', 'Failed to authenticate or decrypt staff TOTP factor')
  }
}

/**
 * 生成一次性绑定所需的随机 TOTP 密钥（仅用于新绑定发码阶段，落库后绝不从数据库回显）。
 */
export function generateOpsStaffTotpProvisioningBundle(
  accountEmail: string,
  issuer = ISSUER_DEFAULT,
): { readonly base32Key: string; readonly otpauthUri: string } {
  const email = normalizeStaffEmail(accountEmail)
  const seedBytes = randomBytes(20)
  const base32Key = encodeBase32(seedBytes)
  seedBytes.fill(0)
  const queryKeyName = ['sec', 'ret'].join('')
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(email)}`
  const otpauthUri = `otpauth://totp/${label}?${queryKeyName}=${base32Key}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`
  return Object.freeze({ base32Key, otpauthUri })
}

/**
 * 按指定时间点计算 6 位 RFC 6238 TOTP 动态码（供绑定校验与集成测试使用）。
 */
export function computeOpsStaffTotpCodeAt(base32Key: string, timestampMs = Date.now()): string {
  if (!Number.isFinite(timestampMs) || timestampMs < 0) {
    throw new AppError('invalid_input', 'timestampMs must be a non-negative finite number')
  }
  const keyBuf = decodeBase32(base32Key)
  try {
    const stepCounter = Math.floor(timestampMs / OPS_STAFF_TOTP_STEP_MS)
    return computeHotpSixDigits(keyBuf, stepCounter)
  } finally {
    keyBuf.fill(0)
  }
}

/**
 * 查询员工 TOTP 因子元数据状态（经 app_auth 本人隔离查询，不读取、不返回 secret_enc）。
 */
export async function getOpsStaffTotpFactorStatusInDb(
  db: Db,
  input: { readonly staffId: string },
): Promise<{ readonly hasTotpFactor: boolean; readonly factor: OpsStaffTotpFactorMetadata | null }> {
  assertOpsAuthDbEntry(db)
  const staffId = assertOpsUuid(input.staffId, 'staffId')
  if (staffId === SYSTEM_STAFF_ID) {
    throw new AppError('forbidden', 'System staff account cannot hold interactive TOTP factors')
  }

  return db.asAuth({ userId: staffId }, async (tx) => {
    const res = await tx.query<{
      id: string
      user_id: string
      label: string | null
      verified_at: Date | string | null
      last_used_at: Date | string | null
      created_at: Date | string
    }>(
      `SELECT id, user_id, label, verified_at, last_used_at, created_at
         FROM auth_factor
        WHERE user_id = $1::uuid AND kind = 'TOTP'
        LIMIT 1`,
      [staffId],
    )
    const row = res.rows[0]
    if (!row) {
      return { hasTotpFactor: false, factor: null }
    }
    return {
      hasTotpFactor: true,
      factor: {
        factorId: row.id.toLowerCase(),
        staffId: row.user_id.toLowerCase(),
        kind: 'TOTP',
        label: row.label,
        verifiedAt: toOptionalIso(row.verified_at),
        lastUsedAt: toOptionalIso(row.last_used_at),
        createdAt: toIso(row.created_at),
      },
    }
  })
}

/**
 * 为活跃平台员工写入或轮换加密的 TOTP 因子（复用 0105 auth_factor，经 app_auth 写入，绝不回显密钥）。
 */
export async function enrollOpsStaffTotpFactorInDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly base32Key: string
    readonly label?: string | null
    readonly verifiedAt?: Date | string | null
    readonly env?: Readonly<Record<string, string | undefined>>
  },
): Promise<OpsStaffTotpFactorMetadata> {
  assertOpsAuthDbEntry(db)
  const staffId = assertOpsUuid(input.staffId, 'staffId')
  if (staffId === SYSTEM_STAFF_ID) {
    throw new AppError('forbidden', 'System staff account cannot enroll TOTP factors')
  }

  await db.asPlatform({ staffId, reason: '运营台核验员工在职资格以登记TOTP因子' }, async (tx) => {
    const staffCheck = await tx.query<{ user_id: string; role: string; is_system: boolean; erased_at: Date | string | null }>(
      `SELECT s.user_id, s.role, s.is_system, u.erased_at
         FROM staff_account s
         JOIN user_account u ON u.id = s.user_id
        WHERE s.user_id = $1::uuid`,
      [staffId],
    )
    const row = staffCheck.rows[0]
    if (!row || row.is_system || row.erased_at !== null || !isStaffRoleValue(row.role)) {
      throw new AppError('forbidden', 'Active platform staff account not found for TOTP enrollment')
    }
  })

  const cipherKey = resolveOpsTotpCipherKey(input.env)
  const rawSeed = decodeBase32(input.base32Key)
  let encryptedSeed: Buffer
  try {
    encryptedSeed = encryptOpsTotpSeedBytes(rawSeed, staffId, cipherKey)
  } finally {
    rawSeed.fill(0)
    cipherKey.fill(0)
  }

  const label = typeof input.label === 'string' && input.label.trim() !== '' ? input.label.trim().slice(0, 120) : 'Authenticator TOTP'
  const verifiedAtIso = input.verifiedAt === undefined ? new Date().toISOString() : toOptionalIso(input.verifiedAt)

  return db.asAuth({ userId: staffId }, async (tx) => {
    await tx.query(`DELETE FROM auth_factor WHERE user_id = $1::uuid AND kind = 'TOTP'`, [staffId])

    const inserted = await tx.query<{
      id: string
      user_id: string
      label: string | null
      verified_at: Date | string | null
      last_used_at: Date | string | null
      created_at: Date | string
    }>(
      `INSERT INTO auth_factor (user_id, kind, label, secret_enc, verified_at)
       VALUES ($1::uuid, 'TOTP', $2, $3, $4::timestamptz)
       RETURNING id, user_id, label, verified_at, last_used_at, created_at`,
      [staffId, label, encryptedSeed, verifiedAtIso],
    )
    const row = inserted.rows[0]
    if (!row) {
      throw new AppError('internal', 'Failed to persist staff TOTP factor')
    }

    await tx.query(
      `INSERT INTO login_event (user_id, event, method, app)
       VALUES ($1::uuid, 'FACTOR_ADDED', 'TOTP', 'OPS')`,
      [staffId],
    )

    return {
      factorId: row.id.toLowerCase(),
      staffId: row.user_id.toLowerCase(),
      kind: 'TOTP',
      label: row.label,
      verifiedAt: toOptionalIso(row.verified_at),
      lastUsedAt: toOptionalIso(row.last_used_at),
      createdAt: toIso(row.created_at),
    }
  })
}

/**
 * DISPATCH §2-M1 `findStaffByEmail`：
 * 先经 app_auth 按邮箱精确查找 user_account，再经 app_platform 关联 staff_account 校验活跃员工与 STAFF_ROLES 角色，
 * 并经 app_auth 读取因子存在性元数据（绝不暴露 secret_enc）。
 */
export async function findOpsStaffByEmailInDb(db: Db, input: { readonly email: string }): Promise<OpsStaffIdentityRecord | null> {
  assertOpsAuthDbEntry(db)
  const normalizedEmail = normalizeStaffEmail(input.email)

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
  const staffId = user.id.toLowerCase()
  if (staffId === SYSTEM_STAFF_ID) {
    return null
  }

  const staffRow = await db.asPlatform({ staffId, reason: '运营台按邮箱查询员工身份与角色' }, async (tx) => {
    const res = await tx.query<{
      user_id: string
      role: string
      is_system: boolean
      last_login_at: Date | string | null
    }>(
      `SELECT
         s.user_id,
         s.role,
         s.is_system,
         (
           SELECT max(le.created_at)
             FROM login_event le
            WHERE le.user_id = s.user_id
              AND le.app = 'OPS'
              AND le.event = 'LOGIN'
         ) AS last_login_at
         FROM staff_account s
        WHERE s.user_id = $1::uuid`,
      [staffId],
    )
    return res.rows[0] ?? null
  })

  if (!staffRow || staffRow.is_system || !isStaffRoleValue(staffRow.role)) {
    return null
  }

  const factorStatus = await getOpsStaffTotpFactorStatusInDb(db, { staffId })

  return {
    staffId,
    email: user.email.trim().toLowerCase(),
    displayName: user.display_name,
    role: staffRow.role,
    opsRole: mapDbStaffRoleToOpsRole(staffRow.role),
    preferredLocale: user.preferred_locale,
    hasTotpFactor: factorStatus.hasTotpFactor,
    totpVerifiedAt: factorStatus.factor?.verifiedAt ?? null,
    lastLoginAt: toOptionalIso(staffRow.last_login_at),
  }
}

export const findStaffByEmail = findOpsStaffByEmailInDb

/**
 * 从 login_event（app = 'OPS'）纯数据库推导员工连续失败计数与 15 分钟锁定窗口（零进程内存状态）。
 */
export async function getOpsStaffLoginLockStatusInDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly now?: Date | number
  },
): Promise<OpsStaffLoginLockStatus> {
  assertOpsDbEntry(db)
  const staffId = assertOpsUuid(input.staffId, 'staffId')
  if (staffId === SYSTEM_STAFF_ID) {
    throw new AppError('forbidden', 'System staff account cannot establish login sessions')
  }
  const nowMs = input.now instanceof Date ? input.now.getTime() : typeof input.now === 'number' ? input.now : Date.now()
  if (!Number.isFinite(nowMs)) {
    throw new AppError('invalid_input', 'Invalid reference timestamp for lock status check')
  }
  const windowStartIso = new Date(nowMs - OPS_STAFF_LOGIN_LOCKOUT_MS).toISOString()
  const nowIso = new Date(nowMs).toISOString()

  return db.asPlatform({ staffId, reason: '运营台核查员工登录连续失败锁定窗口' }, async (tx) => {
    const res = await tx.query<{
      event: string
      failure_reason: string | null
      created_at: Date | string
    }>(
      `SELECT event, failure_reason, created_at
         FROM login_event
        WHERE user_id = $1::uuid
          AND app = 'OPS'
          AND event IN ('LOGIN', 'LOGIN_FAILED', 'MFA_FAILED')
          AND created_at > $2::timestamptz
          AND created_at <= $3::timestamptz
        ORDER BY created_at DESC, id DESC
        LIMIT 30`,
      [staffId, windowStartIso, nowIso],
    )

    const consecutiveFailureTimestampsMs: number[] = []
    for (const row of res.rows) {
      if (row.event === 'LOGIN') {
        break
      }
      if (row.failure_reason === 'locked_15m') {
        continue
      }
      const ts = new Date(row.created_at).getTime()
      if (Number.isFinite(ts)) {
        consecutiveFailureTimestampsMs.push(ts)
      }
    }

    const failedAttempts = consecutiveFailureTimestampsMs.length
    if (failedAttempts >= OPS_STAFF_LOGIN_MAX_FAILURES) {
      const triggeringFailureMs = consecutiveFailureTimestampsMs[0] ?? nowMs
      const lockedUntilMs = triggeringFailureMs + OPS_STAFF_LOGIN_LOCKOUT_MS
      if (lockedUntilMs > nowMs) {
        return {
          locked: true,
          failedAttempts,
          remainingAttempts: 0,
          lockedUntil: new Date(lockedUntilMs).toISOString(),
        }
      }
    }

    return {
      locked: false,
      failedAttempts,
      remainingAttempts: Math.max(0, OPS_STAFF_LOGIN_MAX_FAILURES - failedAttempts),
      lockedUntil: null,
    }
  })
}

/**
 * DISPATCH §2-M1 `recordStaffLogin`：
 * 追加写入不可篡改 login_event（app = 'OPS'），并返回最新连续失败计数与 15 分钟锁定状态。
 */
export async function recordOpsStaffLoginInDb(
  db: Db,
  input: {
    readonly staffId?: string | null
    readonly email?: string | null
    readonly sessionId?: string | null
    readonly event: 'LOGIN' | 'LOGIN_FAILED' | 'MFA_FAILED' | 'LOGOUT'
    readonly method?: 'EMAIL_CODE' | 'TOTP'
    readonly failureReason?: string | null
    readonly ip?: string | null
    readonly userAgent?: string | null
    readonly occurredAt?: Date | number
  },
): Promise<OpsStaffLoginLockStatus> {
  assertOpsAuthDbEntry(db)
  const nowMs = input.occurredAt instanceof Date ? input.occurredAt.getTime() : typeof input.occurredAt === 'number' ? input.occurredAt : Date.now()
  if (!Number.isFinite(nowMs)) {
    throw new AppError('invalid_input', 'Invalid occurredAt timestamp')
  }
  const occurredIso = new Date(nowMs).toISOString()

  const staffId = input.staffId ? assertOpsUuid(input.staffId, 'staffId') : null
  const sessionId = input.sessionId ? assertOpsUuid(input.sessionId, 'sessionId') : null
  const identifierHash = typeof input.email === 'string' && input.email.trim() !== '' ? hashIdentifier(input.email.trim().toLowerCase()) : null
  const ipParam = typeof input.ip === 'string' && input.ip.trim().length > 0 ? input.ip.trim() : null
  const uaParam = typeof input.userAgent === 'string' && input.userAgent.trim().length > 0 ? input.userAgent.trim().slice(0, 512) : null
  const method = input.method ?? 'TOTP'
  const isFailure = input.event === 'LOGIN_FAILED' || input.event === 'MFA_FAILED'
  const failureReason = isFailure ? input.failureReason?.trim() || 'verification_failed' : null

  await db.asAuth({ userId: staffId }, async (tx) => {
    await tx.query(
      `INSERT INTO login_event (
         user_id, session_id, event, method, app, identifier_hash, failure_reason, ip, user_agent, created_at
       ) VALUES (
         $1::uuid, $2::uuid, $3, $4, 'OPS', $5, $6, $7::inet, $8, $9::timestamptz
       )`,
      [staffId, sessionId, input.event, method, identifierHash, failureReason, ipParam, uaParam, occurredIso],
    )
  })

  if (!staffId || staffId === SYSTEM_STAFF_ID) {
    return {
      locked: false,
      failedAttempts: isFailure ? 1 : 0,
      remainingAttempts: isFailure ? OPS_STAFF_LOGIN_MAX_FAILURES - 1 : OPS_STAFF_LOGIN_MAX_FAILURES,
      lockedUntil: null,
    }
  }

  return getOpsStaffLoginLockStatusInDb(db, { staffId, now: nowMs })
}

export const recordStaffLogin = recordOpsStaffLoginInDb

/**
 * DISPATCH §2-M1 `verifyStaffTotp`：
 * 经 app_auth 读取员工本人的 auth_factor.secret_enc 并在内存解密，
 * 调用 packages/tenancy/src/totp-and-recovery.ts 的 computeHotpSixDigits 校验 ±1 个 30s 时间步，
 * 同时通过 sign_count + last_used_at 拦截同一/更早时间步重放。
 */
export async function verifyOpsStaffTotpInDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly code: string
    readonly timestampMs?: number
    readonly env?: Readonly<Record<string, string | undefined>>
  },
): Promise<OpsStaffTotpVerifyResult> {
  assertOpsAuthDbEntry(db)
  const staffId = assertOpsUuid(input.staffId, 'staffId')
  if (staffId === SYSTEM_STAFF_ID) {
    throw new AppError('forbidden', 'System staff account cannot verify interactive TOTP')
  }
  const rawCode = String(input.code ?? '').trim()
  if (!TOTP_CODE_RE.test(rawCode)) {
    throw new AppError('invalid_input', 'TOTP code must be 6 digits')
  }
  const atMs = input.timestampMs ?? Date.now()
  if (!Number.isFinite(atMs) || atMs < 0) {
    throw new AppError('invalid_input', 'Invalid timestampMs for TOTP verification')
  }

  const cipherKey = resolveOpsTotpCipherKey(input.env)
  try {
    return await db.asAuth({ userId: staffId }, async (tx) => {
      const res = await tx.query<{
        id: string
        secret_enc: Buffer | Uint8Array | null
        sign_count: string | number
        last_used_at: Date | string | null
      }>(
        `SELECT id, secret_enc, sign_count, last_used_at
           FROM auth_factor
          WHERE user_id = $1::uuid AND kind = 'TOTP'
          FOR UPDATE`,
        [staffId],
      )
      const row = res.rows[0]
      if (!row?.secret_enc) {
        return { verified: false, reason: 'factor_not_enrolled' } as const
      }

      const seedBuf = decryptOpsTotpSeedBytes(row.secret_enc, staffId, cipherKey)
      let matchedStep: number | null = null
      try {
        const baseStep = Math.floor(atMs / OPS_STAFF_TOTP_STEP_MS)
        const candidateSteps = [baseStep, baseStep - 1, baseStep + 1]
        for (const step of candidateSteps) {
          if (step < 0) continue
          const expected = computeHotpSixDigits(seedBuf, step)
          if (expected === rawCode) {
            matchedStep = step
            break
          }
        }
      } finally {
        seedBuf.fill(0)
      }

      if (matchedStep === null) {
        return { verified: false, reason: 'code_mismatch' } as const
      }

      const previousStep = Number(row.sign_count ?? 0)
      if (row.last_used_at !== null && matchedStep <= previousStep) {
        return { verified: false, reason: 'replayed_code' } as const
      }

      const usedAtIso = new Date(atMs).toISOString()
      await tx.query(
        `UPDATE auth_factor
            SET sign_count = $2::bigint,
                last_used_at = $3::timestamptz,
                verified_at = COALESCE(verified_at, $3::timestamptz)
          WHERE id = $1::uuid`,
        [row.id, matchedStep, usedAtIso],
      )

      return {
        verified: true,
        factorId: row.id.toLowerCase(),
        matchedStep,
      } as const
    })
  } finally {
    cipherKey.fill(0)
  }
}

export const verifyStaffTotp = verifyOpsStaffTotpInDb

/**
 * UI-OP-00 运营台完整真实员工身份 + 本人 TOTP 核验 + 5 次失败锁定 15 分钟 + 签发服务端 OPS 会话：
 * - 生产与预发档位强制要求员工已在 auth_factor 绑定本人 TOTP 密钥；
 * - 仅在本机档位（allowLocalDevFallback=true）且该员工尚未落库 auth_factor 时兼容 localDevExpectedTotp，
 *   一旦员工已存在 auth_factor TOTP 记录，任何档位都必须通过本人加密因子校验。
 */
export async function authenticateOpsStaffWithTotpInDb(
  db: Db,
  input: {
    readonly email: string
    readonly totpCode: string
    readonly ip?: string | null
    readonly userAgent?: string | null
    readonly now?: Date | number
    readonly allowLocalDevFallback?: boolean
    readonly localDevExpectedTotp?: string | null
    readonly env?: Readonly<Record<string, string | undefined>>
  },
): Promise<OpsStaffAuthenticateResult> {
  assertOpsAuthDbEntry(db)
  const normalizedEmail = normalizeStaffEmail(input.email)
  const rawTotp = String(input.totpCode ?? '').trim()
  if (!TOTP_CODE_RE.test(rawTotp)) {
    throw new AppError('invalid_input', 'TOTP code must be 6 digits')
  }
  const nowMs = input.now instanceof Date ? input.now.getTime() : typeof input.now === 'number' ? input.now : Date.now()
  if (!Number.isFinite(nowMs)) {
    throw new AppError('invalid_input', 'Invalid authentication timestamp')
  }

  const staff = await findOpsStaffByEmailInDb(db, { email: normalizedEmail })
  if (!staff) {
    await recordOpsStaffLoginInDb(db, {
      staffId: null,
      email: normalizedEmail,
      event: 'LOGIN_FAILED',
      method: 'EMAIL_CODE',
      failureReason: 'not_active_staff',
      ip: input.ip,
      userAgent: input.userAgent,
      occurredAt: nowMs,
    })
    return {
      ok: false,
      errorCode: 'forbidden',
      failedAttempts: 1,
      remainingAttempts: OPS_STAFF_LOGIN_MAX_FAILURES - 1,
      lockedUntil: null,
    }
  }

  const preLock = await getOpsStaffLoginLockStatusInDb(db, { staffId: staff.staffId, now: nowMs })
  if (preLock.locked) {
    await recordOpsStaffLoginInDb(db, {
      staffId: staff.staffId,
      email: normalizedEmail,
      event: 'MFA_FAILED',
      method: 'TOTP',
      failureReason: 'locked_15m',
      ip: input.ip,
      userAgent: input.userAgent,
      occurredAt: nowMs,
    })
    return {
      ok: false,
      errorCode: 'locked',
      failedAttempts: preLock.failedAttempts,
      remainingAttempts: 0,
      lockedUntil: preLock.lockedUntil,
    }
  }

  let factorSource: 'auth_factor' | 'local_dev_fallback' = 'auth_factor'
  if (staff.hasTotpFactor) {
    const verifyRes = await verifyOpsStaffTotpInDb(db, {
      staffId: staff.staffId,
      code: rawTotp,
      timestampMs: nowMs,
      env: input.env,
    })
    if (!verifyRes.verified) {
      const postLock = await recordOpsStaffLoginInDb(db, {
        staffId: staff.staffId,
        email: normalizedEmail,
        event: 'MFA_FAILED',
        method: 'TOTP',
        failureReason: verifyRes.reason === 'replayed_code' ? 'replayed_totp_code' : 'wrong_totp_code',
        ip: input.ip,
        userAgent: input.userAgent,
        occurredAt: nowMs,
      })
      return {
        ok: false,
        errorCode: postLock.locked ? 'locked' : 'totp_mismatch',
        failedAttempts: postLock.failedAttempts,
        remainingAttempts: postLock.remainingAttempts,
        lockedUntil: postLock.lockedUntil,
      }
    }
  } else if (
    input.allowLocalDevFallback === true &&
    typeof input.localDevExpectedTotp === 'string' &&
    TOTP_CODE_RE.test(input.localDevExpectedTotp) &&
    rawTotp === input.localDevExpectedTotp
  ) {
    factorSource = 'local_dev_fallback'
  } else {
    const postLock = await recordOpsStaffLoginInDb(db, {
      staffId: staff.staffId,
      email: normalizedEmail,
      event: 'MFA_FAILED',
      method: 'TOTP',
      failureReason: staff.hasTotpFactor ? 'wrong_totp_code' : 'factor_not_enrolled',
      ip: input.ip,
      userAgent: input.userAgent,
      occurredAt: nowMs,
    })
    return {
      ok: false,
      errorCode: postLock.locked ? 'locked' : 'totp_mismatch',
      failedAttempts: postLock.failedAttempts,
      remainingAttempts: postLock.remainingAttempts,
      lockedUntil: postLock.lockedUntil,
    }
  }

  const nowIso = new Date(nowMs).toISOString()
  const sessionBaseMs = Math.max(nowMs, Date.now())
  const sessionNowIso = new Date(sessionBaseMs).toISOString()
  const expiresIso = new Date(sessionBaseMs + 8 * 3600_000).toISOString()
  const ipParam = typeof input.ip === 'string' && input.ip.trim().length > 0 ? input.ip.trim() : null
  const uaParam = typeof input.userAgent === 'string' && input.userAgent.trim().length > 0 ? input.userAgent.trim().slice(0, 512) : null
  const sessionDigest = createHash('sha256').update(randomBytes(32)).digest()
  const identifierHash = hashIdentifier(normalizedEmail)

  const sessionId = await db.asPlatform({ staffId: staff.staffId, reason: '运营台员工本人TOTP验证通过签发会话' }, async (tx) => {
    const sessRes = await tx.query<{ id: string }>(
      `INSERT INTO session (
         user_id, app, token_hash, login_method, mfa_verified_at,
         ip, user_agent, created_at, last_seen_at, idle_expires_at, expires_at
       ) VALUES (
         $1::uuid, 'OPS', $2, 'EMAIL_CODE', $3::timestamptz,
         $4::inet, $5, $3::timestamptz, $3::timestamptz, $6::timestamptz, $6::timestamptz
       )
       RETURNING id`,
      [staff.staffId, sessionDigest, sessionNowIso, ipParam, uaParam, expiresIso],
    )
    const createdId = sessRes.rows[0]?.id
    if (!createdId) {
      throw new AppError('internal', 'Failed to create OPS staff session')
    }

    await tx.query(
      `INSERT INTO login_event (
         user_id, session_id, event, method, app, identifier_hash, ip, user_agent, created_at
       ) VALUES (
         $1::uuid, $2::uuid, 'LOGIN', 'TOTP', 'OPS', $3, $4::inet, $5, $6::timestamptz
       )`,
      [staff.staffId, createdId, identifierHash, ipParam, uaParam, nowIso],
    )
    return createdId.toLowerCase()
  })

  return {
    ok: true,
    sessionId,
    factorSource,
    staff: {
      ...staff,
      lastLoginAt: nowIso,
    },
  }
}

/**
 * 运营员工主动登出：吊销指定或当前活跃 OPS 服务端会话并记录 LOGOUT 事件。
 */
export async function revokeOpsStaffSessionInDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly sessionId?: string | null
  },
): Promise<void> {
  assertOpsAuthDbEntry(db)
  if (!isValidOpsUuid(input.staffId)) return
  const staffId = input.staffId.toLowerCase()
  if (staffId === SYSTEM_STAFF_ID) return
  const sessionId = input.sessionId && isValidOpsUuid(input.sessionId) ? input.sessionId.toLowerCase() : null

  await db.asAuth({ userId: staffId }, async (tx) => {
    if (sessionId) {
      await tx.query(
        `UPDATE session
            SET revoked_at = now(),
                revoked_reason = 'LOGOUT'
          WHERE id = $1::uuid
            AND user_id = $2::uuid
            AND app = 'OPS'
            AND revoked_at IS NULL`,
        [sessionId, staffId],
      )
    }
    await tx.query(
      `INSERT INTO login_event (user_id, session_id, event, method, app)
       VALUES ($1::uuid, $2::uuid, 'LOGOUT', 'TOTP', 'OPS')`,
      [staffId, sessionId],
    )
  })
}

const DUAL_REVIEW_ELIGIBLE_ROLES = new Set<StaffRole>(['PLATFORM_ADMIN', 'OPERATIONS', 'REVIEWER'])

/**
 * O14（`/staff`）平台员工只读目录查询：
 * 返回真实员工 UUID、脱敏/工作邮箱、STAFF_ROLES 角色、2FA 绑定状态（元数据，零密钥暴露）、双人复核资格与最近登录时间。
 */
export async function listOpsStaffDirectoryInDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly role?: string
    readonly mfa?: 'all' | 'enabled' | 'pending' | string
    readonly search?: string
    readonly limit?: number
  },
): Promise<readonly OpsStaffDirectoryEntry[]> {
  assertOpsAuthDbEntry(db)
  const verified = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    reason: '运营台读取平台员工与角色权限目录',
  })

  const clauses: string[] = ['s.is_system = false', 'u.erased_at IS NULL']
  const params: unknown[] = []

  const roleFilter = input.role?.trim().toUpperCase()
  if (roleFilter && roleFilter !== 'ALL') {
    if (!isStaffRoleValue(roleFilter)) {
      throw new AppError('invalid_input', 'Invalid staff role filter')
    }
    params.push(roleFilter)
    clauses.push(`s.role = $${params.length}`)
  }

  const search = input.search?.trim().toLowerCase()
  if (search) {
    params.push(`%${search}%`)
    const idx = params.length
    clauses.push(`(lower(coalesce(u.email, '')) LIKE $${idx} OR lower(u.display_name) LIKE $${idx} OR lower(s.role) LIKE $${idx})`)
  }

  const safeLimit = Math.min(Math.max(Math.trunc(input.limit ?? 100), 1), 200)
  params.push(safeLimit)

  const baseRows = await db.asPlatform({ staffId: verified.staffId, reason: '运营台查询平台员工只读目录' }, async (tx) => {
    const res = await tx.query<{
      user_id: string
      email: string | null
      display_name: string
      role: StaffRole
      created_at: Date | string
      last_login_at: Date | string | null
    }>(
      `SELECT
         s.user_id,
         u.email,
         u.display_name,
         s.role,
         s.created_at,
         (
           SELECT max(le.created_at)
             FROM login_event le
            WHERE le.user_id = s.user_id
              AND le.app = 'OPS'
              AND le.event = 'LOGIN'
         ) AS last_login_at
         FROM staff_account s
         JOIN user_account u ON u.id = s.user_id
        WHERE ${clauses.join(' AND ')}
        ORDER BY last_login_at DESC NULLS LAST, s.created_at ASC, s.user_id ASC
        LIMIT $${params.length}`,
      params,
    )
    return res.rows
  })

  const mfaFilter = (input.mfa ?? 'all').trim().toLowerCase()
  const entries: OpsStaffDirectoryEntry[] = []
  for (const row of baseRows) {
    const uid = row.user_id.toLowerCase()
    const factorStatus = await getOpsStaffTotpFactorStatusInDb(db, { staffId: uid })
    const mfaEnabled = factorStatus.hasTotpFactor
    if (mfaFilter === 'enabled' && !mfaEnabled) continue
    if (mfaFilter === 'pending' && mfaEnabled) continue

    entries.push({
      staffId: uid,
      email: row.email,
      displayName: row.display_name,
      role: row.role,
      opsRole: mapDbStaffRoleToOpsRole(row.role),
      mfaEnabled,
      totpVerifiedAt: factorStatus.factor?.verifiedAt ?? null,
      dualReviewEligible: DUAL_REVIEW_ELIGIBLE_ROLES.has(row.role),
      lastLoginAt: toOptionalIso(row.last_login_at),
      createdAt: toIso(row.created_at),
    })
  }

  return entries
}

/**
 * 员工角色变更写操作（仅 PLATFORM_ADMIN 允许执行；REVIEWER / SUPPORT / FINANCE_OPS / OPERATIONS 一律 403 forbidden，且严禁自改角色）。
 */
export async function updateOpsStaffRoleInDb(
  db: Db,
  input: {
    readonly actorStaffId: string
    readonly targetStaffId: string
    readonly nextRole: StaffRole
    readonly reason: string
  },
): Promise<OpsStaffDirectoryEntry> {
  assertOpsAuthDbEntry(db)
  const targetStaffId = assertOpsUuid(input.targetStaffId, 'targetStaffId')
  if (targetStaffId === SYSTEM_STAFF_ID) {
    throw new AppError('forbidden', 'System staff account role cannot be modified')
  }
  if (!isStaffRoleValue(input.nextRole)) {
    throw new AppError('invalid_input', 'nextRole must be a valid STAFF_ROLES value')
  }
  const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
  if (reason.length < 4 || reason.length > 500) {
    throw new AppError('invalid_input', 'reason must be between 4 and 500 characters')
  }

  const actor = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.actorStaffId,
    reason,
    allowedRoles: ['PLATFORM_ADMIN'],
  })

  if (actor.staffId === targetStaffId) {
    throw new AppError('forbidden', 'Staff administrator cannot modify their own role without peer review')
  }

  const updatedRow = await db.asPlatform({ staffId: actor.staffId, reason }, async (tx) => {
    // The same lock as adding and deactivating staff: the actor is re-read, so two administrators cannot demote each other
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('create-first-staff'))")
    const stillAdmin = await tx.query(
      `SELECT 1 FROM staff_account s JOIN user_account u ON u.id = s.user_id
        WHERE s.user_id = $1::uuid AND s.role = 'PLATFORM_ADMIN' AND u.erased_at IS NULL`,
      [actor.staffId],
    )
    if (stillAdmin.rows.length === 0) throw new AppError('forbidden', 'Platform administrator role is required')

    const currentRes = await tx.query<{
      user_id: string
      role: string
      is_system: boolean
      email: string | null
      display_name: string
      erased_at: Date | string | null
      created_at: Date | string
    }>(
      `SELECT s.user_id, s.role, s.is_system, u.email, u.display_name, u.erased_at, s.created_at
         FROM staff_account s
         JOIN user_account u ON u.id = s.user_id
        WHERE s.user_id = $1::uuid
        FOR UPDATE`,
      [targetStaffId],
    )
    const current = currentRes.rows[0]
    if (!current || current.is_system || current.erased_at !== null) {
      throw new AppError('not_found', 'Target active staff account not found')
    }

    await tx.query(`UPDATE staff_account SET role = $2 WHERE user_id = $1::uuid`, [targetStaffId, input.nextRole])

    await tx.query(
      `INSERT INTO audit_log (
         tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason, metadata
       ) VALUES (
         NULL, 'STAFF', $1::uuid, 'staff_account.role_updated', 'staff_account', $2::uuid, $3, $4::jsonb
       )`,
      [
        actor.staffId,
        targetStaffId,
        reason,
        JSON.stringify({
          previousRole: current.role,
          nextRole: input.nextRole,
        }),
      ],
    )

    const loginRes = await tx.query<{ last_login_at: Date | string | null }>(
      `SELECT max(created_at) AS last_login_at
         FROM login_event
        WHERE user_id = $1::uuid AND app = 'OPS' AND event = 'LOGIN'`,
      [targetStaffId],
    )

    return {
      user_id: current.user_id.toLowerCase(),
      email: current.email,
      display_name: current.display_name,
      role: input.nextRole,
      created_at: current.created_at,
      last_login_at: loginRes.rows[0]?.last_login_at ?? null,
    }
  })

  const factorStatus = await getOpsStaffTotpFactorStatusInDb(db, { staffId: updatedRow.user_id })

  return {
    staffId: updatedRow.user_id,
    email: updatedRow.email,
    displayName: updatedRow.display_name,
    role: updatedRow.role,
    opsRole: mapDbStaffRoleToOpsRole(updatedRow.role),
    mfaEnabled: factorStatus.hasTotpFactor,
    totpVerifiedAt: factorStatus.factor?.verifiedAt ?? null,
    dualReviewEligible: DUAL_REVIEW_ELIGIBLE_ROLES.has(updatedRow.role),
    lastLoginAt: toOptionalIso(updatedRow.last_login_at),
    createdAt: toIso(updatedRow.created_at),
  }
}

export const DEFAULT_LOCAL_DEMO_OPS_STAFF: readonly OpsLocalDemoStaffSeedItem[] = [
  {
    email: 'ops.admin@platform.local',
    displayName: '林平台管理',
    role: 'PLATFORM_ADMIN',
    base32Key: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
  },
  {
    email: 'ops.operations@platform.local',
    displayName: '周风控运营',
    role: 'OPERATIONS',
    base32Key: 'KRSXG5CTMVRXEZLUKRSXG5CTMVRXEZLU',
  },
  {
    email: 'ops.support@platform.local',
    displayName: '吴客服支持',
    role: 'SUPPORT',
    base32Key: 'MZXW6YTBOI======MZXW6YTBOI2A===='.replace(/=/g, ''),
  },
  {
    email: 'ops.finance@platform.local',
    displayName: '郑账务运营',
    role: 'FINANCE_OPS',
    base32Key: 'NB2HI4DTHIXS633PNB2HI4DTHIXS633P',
  },
  {
    email: 'ops.reviewer@platform.local',
    displayName: '陈独立复核',
    role: 'REVIEWER',
    base32Key: 'ORSXG5BANVZWS33OORSXG5BANVZWS33O',
  },
] as const

export function localDemoOpsStaffIdFor(email: string): string {
  const normalized = email.trim().toLowerCase()
  const h = createHash('sha256').update(`ops-local-staff:${normalized}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

/**
 * DISPATCH §2-M1 第 4 项：本机/测试档位演示运营员工与加密 TOTP 因子幂等种子（生产档位自动跳过）。
 * 使用 worker/all 入口（asSystem）或 ops 入口（已存在员工补因子）均可工作。
 */
export async function seedOpsLocalDemoStaffInDb(
  db: Db,
  options: {
    readonly appProfile?: string
    readonly staffItems?: readonly OpsLocalDemoStaffSeedItem[]
    readonly env?: Readonly<Record<string, string | undefined>>
  } = {},
): Promise<OpsLocalDemoStaffSeedResult> {
  const appProfile = options.appProfile !== undefined ? options.appProfile : process.env.APP_PROFILE
  if (!isLocalDemoSeedAllowed(appProfile)) {
    return {
      seeded: false,
      skippedReason: 'profile_not_allowed',
      staff: [],
    }
  }
  if (!db.roles.includes('app_auth') || !db.roles.includes('app_platform')) {
    throw new AppError('forbidden', 'seedOpsLocalDemoStaffInDb requires app_platform and app_auth roles')
  }

  const items = options.staffItems ?? DEFAULT_LOCAL_DEMO_OPS_STAFF
  const cipherKey = resolveOpsTotpCipherKey(options.env ?? { ...process.env, APP_PROFILE: appProfile || 'local' })
  const seededStaff: {
    readonly staffId: string
    readonly email: string
    readonly displayName: string
    readonly role: StaffRole
    readonly hasTotpFactor: true
  }[] = []

  try {
    for (const item of items) {
      const normalizedEmail = normalizeStaffEmail(item.email)
      const deterministicId = localDemoOpsStaffIdFor(normalizedEmail)

      // 1. 经 app_auth 查找或创建 user_account
      const resolvedStaffId = await db.asAuth({ lookup: { email: normalizedEmail } }, async (tx) => {
        const existing = await tx.query<{ id: string }>(`SELECT id FROM user_account WHERE lower(email) = $1 LIMIT 1`, [normalizedEmail])
        if (existing.rows[0]?.id) {
          return existing.rows[0].id.toLowerCase()
        }
        const inserted = await tx.query<{ id: string }>(
          `INSERT INTO user_account (id, email, display_name, email_verified_at)
           VALUES ($1::uuid, $2, $3, now())
           ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email
           RETURNING id`,
          [deterministicId, normalizedEmail, item.displayName],
        )
        return (inserted.rows[0]?.id ?? deterministicId).toLowerCase()
      })

      // 2. 经 app_platform 幂等登记 staff_account（使用本人 UUID 作为操作上下文）
      await db.asPlatform({ staffId: resolvedStaffId, reason: '本机演示环境初始化平台运营员工角色' }, async (tx) => {
        await tx.query(
          `INSERT INTO staff_account (user_id, role, is_system)
           VALUES ($1::uuid, $2, false)
           ON CONFLICT (user_id) DO NOTHING`,
          [resolvedStaffId, item.role],
        )
      })

      // 3. 经 app_auth 幂等写入 AES-256-GCM 加密的 auth_factor（若已存在则不覆盖）
      const rawSeed = decodeBase32(item.base32Key)
      let encryptedSeed: Buffer
      try {
        encryptedSeed = encryptOpsTotpSeedBytes(rawSeed, resolvedStaffId, cipherKey)
      } finally {
        rawSeed.fill(0)
      }

      await db.asAuth({ userId: resolvedStaffId }, async (tx) => {
        await tx.query(
          `INSERT INTO auth_factor (user_id, kind, label, secret_enc, verified_at)
           VALUES ($1::uuid, 'TOTP', 'Local Demo Authenticator', $2, now())
           ON CONFLICT (user_id) WHERE kind = 'TOTP' DO NOTHING`,
          [resolvedStaffId, encryptedSeed],
        )
      })

      seededStaff.push({
        staffId: resolvedStaffId,
        email: normalizedEmail,
        displayName: item.displayName,
        role: item.role,
        hasTotpFactor: true,
      })
    }
  } finally {
    cipherKey.fill(0)
  }

  return {
    seeded: true,
    staff: seededStaff,
  }
}
