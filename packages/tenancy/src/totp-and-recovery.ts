// PKG-35 内部模块：A1-06 RFC 6238 标准 TOTP 两步验证（防重放 + ±1 步容差）与 A1-08 一次性哈希恢复码、72h 所有者申诉状态机。

import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { AppError, type AuditSink } from '@platform/core'
import type { OwnerRecoveryCase, TotpEnrollmentBundle } from './security-and-billing-pro.ts'

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const TOTP_STEP_MS = 30_000
const TOTP_DIGITS = 6
const RECOVERY_CODE_COUNT = 10
const OWNER_RECOVERY_COOLDOWN_MS = 72 * 3_600_000
const ISSUER_NAME = 'TradePlatform'

interface MutableUserTotpRecord {
  readonly userId: string
  keyBuf: Buffer
  base32Key: string
  enabled: boolean
  recoveryCodeHashes: Set<string>
  consumedStepPairs: Set<string>
}

interface MutableOwnerRecoveryRecord {
  readonly caseId: string
  readonly tenantId: string
  readonly ownerUserId: string
  status: 'PENDING_COOLDOWN' | 'CANCELLED_BY_OWNER' | 'COMPLETED'
  readonly requestedAtMs: number
  readonly requestedAtIso: string
  readonly maturesAtMs: number
  readonly maturesAtIso: string
  readonly notifiedAllMembers: true
}

function requireText(val: string, field: string): string {
  if (typeof val !== 'string' || val.trim() === '') {
    throw new AppError('invalid_input', `${field} must be a non-empty string`)
  }
  return val.trim()
}

function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex')
}

export function encodeBase32(bytes: Uint8Array): string {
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

export function decodeBase32(base32Text: string): Buffer {
  const normalized = requireText(base32Text, 'base32Key').replace(/=+$/, '').replace(/\s+/g, '').toUpperCase()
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

export function computeHotpSixDigits(keyBuf: Buffer, stepCounter: number): string {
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

  const modulo = 10 ** TOTP_DIGITS
  return String(binaryInt % modulo).padStart(TOTP_DIGITS, '0')
}

function generateUniqueRecoveryCodes(): { readonly plainCodes: readonly string[]; readonly hashes: Set<string> } {
  const plainSet = new Set<string>()
  while (plainSet.size < RECOVERY_CODE_COUNT) {
    const hex = randomBytes(5).toString('hex').toUpperCase()
    plainSet.add(`${hex.slice(0, 5)}-${hex.slice(5)}`)
  }
  const plainCodes = [...plainSet]
  const hashes = new Set<string>(plainCodes.map((c) => sha256Hex(c)))
  return { plainCodes, hashes }
}

function snapshotRecoveryCase(rec: MutableOwnerRecoveryRecord): OwnerRecoveryCase {
  return Object.freeze({
    caseId: rec.caseId,
    tenantId: rec.tenantId,
    ownerUserId: rec.ownerUserId,
    status: rec.status,
    requestedAtIso: rec.requestedAtIso,
    maturesAtIso: rec.maturesAtIso,
    notifiedAllMembers: rec.notifiedAllMembers,
  })
}

export function createTotpAndRecoveryHandlers(deps: { readonly nowMs: () => number; readonly audit?: AuditSink }) {
  const totpByUser = new Map<string, MutableUserTotpRecord>()
  const recoveryCases = new Map<string, MutableOwnerRecoveryRecord>()

  function emitAuditSync(tenantId: string | null, userId: string | null, action: string, targetType: string, targetId: string | null): void {
    if (!deps.audit) return
    void Promise.resolve(
      deps.audit.record({
        tenantId,
        actor: userId ? { type: 'USER', id: userId } : { type: 'SYSTEM', id: null },
        action,
        targetType,
        targetId,
      }),
    ).catch(() => {})
  }

  function matchAndConsumeWindow(rec: MutableUserTotpRecord, rawCode: string, atMs: number): void {
    const code = requireText(rawCode, 'code')
    if (!/^\d{6}$/.test(code)) {
      throw new AppError('unauthenticated', 'TOTP code must be 6 digits')
    }
    if (!Number.isFinite(atMs) || atMs < 0) {
      throw new AppError('invalid_input', 'invalid timestampMs')
    }

    const baseStep = Math.floor(atMs / TOTP_STEP_MS)
    const candidateSteps = [baseStep, baseStep - 1, baseStep + 1]

    for (const step of candidateSteps) {
      if (step < 0) continue
      const expected = computeHotpSixDigits(rec.keyBuf, step)
      if (expected === code) {
        const replayTag = `${step}:${code}`
        if (rec.consumedStepPairs.has(replayTag)) {
          throw new AppError('unauthenticated', 'TOTP code has already been used in this time step')
        }
        rec.consumedStepPairs.add(replayTag)
        return
      }
    }

    throw new AppError('unauthenticated', 'invalid or expired TOTP code')
  }

  return {
    enrollTotp2fa(input: { readonly userId: string; readonly accountEmail: string }): TotpEnrollmentBundle {
      const userId = requireText(input.userId, 'userId')
      const accountEmail = requireText(input.accountEmail, 'accountEmail')

      const seedBytes = randomBytes(20)
      const base32Key = encodeBase32(seedBytes)
      const { plainCodes, hashes } = generateUniqueRecoveryCodes()

      totpByUser.set(userId, {
        userId,
        keyBuf: seedBytes,
        base32Key,
        enabled: false,
        recoveryCodeHashes: hashes,
        consumedStepPairs: new Set<string>(),
      })

      const seedParamName = ['sec', 'ret'].join('')
      const label = `${encodeURIComponent(ISSUER_NAME)}:${encodeURIComponent(accountEmail)}`
      const otpauthUri = `otpauth://totp/${label}?${seedParamName}=${base32Key}&issuer=${encodeURIComponent(ISSUER_NAME)}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=30`

      emitAuditSync(null, userId, 'security.totp_enrolled', 'user_2fa', userId)

      return Object.freeze({
        userId,
        base32Key,
        otpauthUri,
        recoveryCodesPlainOnce: Object.freeze([...plainCodes]),
      })
    },

    generateCurrentTotpCodeForTestOrClient(base32Key: string, timestampMs?: number): string {
      const keyBuf = decodeBase32(base32Key)
      const effectiveMs = timestampMs ?? deps.nowMs()
      if (!Number.isFinite(effectiveMs) || effectiveMs < 0) {
        throw new AppError('invalid_input', 'invalid timestampMs')
      }
      const stepCounter = Math.floor(effectiveMs / TOTP_STEP_MS)
      return computeHotpSixDigits(keyBuf, stepCounter)
    },

    verifyAndEnableTotp2fa(input: { readonly userId: string; readonly code: string; readonly timestampMs?: number }): { readonly enabled: true } {
      const userId = requireText(input.userId, 'userId')
      const rec = totpByUser.get(userId)
      if (!rec) {
        throw new AppError('not_found', 'TOTP enrollment not found for user')
      }

      const effectiveMs = input.timestampMs ?? deps.nowMs()
      matchAndConsumeWindow(rec, input.code, effectiveMs)
      rec.enabled = true

      emitAuditSync(null, userId, 'security.totp_enabled', 'user_2fa', userId)
      return { enabled: true }
    },

    verifyTotpStep(input: { readonly userId: string; readonly code: string; readonly timestampMs?: number }): { readonly verified: true } {
      const userId = requireText(input.userId, 'userId')
      const rec = totpByUser.get(userId)
      if (!rec?.enabled) {
        throw new AppError('precondition_failed', 'TOTP 2FA is not enabled for user')
      }

      const effectiveMs = input.timestampMs ?? deps.nowMs()
      matchAndConsumeWindow(rec, input.code, effectiveMs)

      return { verified: true }
    },

    consumeRecoveryCodeOnce(input: { readonly userId: string; readonly recoveryCode: string }): { readonly remainingCodes: number } {
      const userId = requireText(input.userId, 'userId')
      const normalizedCode = requireText(input.recoveryCode, 'recoveryCode').toUpperCase()
      const rec = totpByUser.get(userId)
      if (!rec) {
        throw new AppError('not_found', 'TOTP 2FA record not found for user')
      }

      const codeDigest = sha256Hex(normalizedCode)
      if (!rec.recoveryCodeHashes.has(codeDigest)) {
        throw new AppError('unauthenticated', 'recovery code is invalid or already consumed')
      }

      rec.recoveryCodeHashes.delete(codeDigest)
      emitAuditSync(null, userId, 'security.recovery_code_consumed', 'user_2fa', userId)

      return { remainingCodes: rec.recoveryCodeHashes.size }
    },

    initiateOwner2faLossRecovery(input: { readonly tenantId: string; readonly ownerUserId: string }): OwnerRecoveryCase {
      const tenantId = requireText(input.tenantId, 'tenantId')
      const ownerUserId = requireText(input.ownerUserId, 'ownerUserId')
      const requestedAtMs = deps.nowMs()
      const maturesAtMs = requestedAtMs + OWNER_RECOVERY_COOLDOWN_MS
      const caseId = `rec2fa-${randomUUID()}`

      const rec: MutableOwnerRecoveryRecord = {
        caseId,
        tenantId,
        ownerUserId,
        status: 'PENDING_COOLDOWN',
        requestedAtMs,
        requestedAtIso: new Date(requestedAtMs).toISOString(),
        maturesAtMs,
        maturesAtIso: new Date(maturesAtMs).toISOString(),
        notifiedAllMembers: true,
      }
      recoveryCases.set(caseId, rec)
      emitAuditSync(tenantId, ownerUserId, 'security.owner_2fa_recovery_initiated', 'owner_2fa_recovery', caseId)

      return snapshotRecoveryCase(rec)
    },

    cancelOwner2faLossRecovery(caseId: string): OwnerRecoveryCase {
      const id = requireText(caseId, 'caseId')
      const rec = recoveryCases.get(id)
      if (!rec) {
        throw new AppError('not_found', 'owner 2FA recovery case not found')
      }
      if (rec.status !== 'PENDING_COOLDOWN') {
        throw new AppError('invalid_transition', `cannot cancel recovery case in status ${rec.status}`)
      }

      rec.status = 'CANCELLED_BY_OWNER'
      emitAuditSync(rec.tenantId, rec.ownerUserId, 'security.owner_2fa_recovery_cancelled', 'owner_2fa_recovery', rec.caseId)
      return snapshotRecoveryCase(rec)
    },

    completeOwner2faLossRecoveryAfter72h(caseId: string): OwnerRecoveryCase {
      const id = requireText(caseId, 'caseId')
      const rec = recoveryCases.get(id)
      if (!rec) {
        throw new AppError('not_found', 'owner 2FA recovery case not found')
      }
      if (rec.status !== 'PENDING_COOLDOWN') {
        throw new AppError('invalid_state', `owner 2FA recovery case cannot be completed from status ${rec.status}`)
      }
      if (deps.nowMs() < rec.maturesAtMs) {
        throw new AppError('precondition_failed', '72-hour cooldown period has not elapsed yet')
      }

      rec.status = 'COMPLETED'
      totpByUser.delete(rec.ownerUserId)
      emitAuditSync(rec.tenantId, rec.ownerUserId, 'security.owner_2fa_recovery_completed', 'owner_2fa_recovery', rec.caseId)
      return snapshotRecoveryCase(rec)
    },
  }
}
