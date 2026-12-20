// Wave 4 P0-2 AUTH-MERCHANT-SESSION-FACTOR-PG（M-A1）独立 PostgreSQL / PGlite 仓储验收测试：
// 基于全量迁移 PGlite + DB_ENTRY=admin（仅 app_user / app_auth，无 app_platform）验证：
//   1) 商户真实身份查找（findMerchantUserByEmailInDb）：邮箱规范化，拦截未知账号、已注销账号、系统员工、停用成员与已关闭租户；
//   2) 0105 session 生命周期（createMerchantSessionInDb / readMerchantSessionInDb / revokeMerchantSessionInDb）：
//      仅存 32 字节 SHA-256 token_hash，严格执行 14 天空闲过期、60 天最长过期、登出即刻吊销与成员停用即刻失效；
//   3) 0105 auth_factor TOTP（AES-256-GCM 密文 + userId AAD 绑定，生产缺密钥失败关闭）与 10 个一次性 SHA-256 恢复码：
//      绑定确认、±1 时间步容差、防同时间步重放、未过 2FA 会话阻断、恢复码单次核销、重新生成与停用；
//   4) login_event 审计与连续 5 次失败 15 分钟锁定，以及 member_logins 行级安全跨租户隔离。

import { createHash } from 'node:crypto'
import type { Db } from '@platform/db'
import { SYSTEM_STAFF_ID } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { decodeBase32 } from '../../tenancy/src/totp-and-recovery.ts'
import {
  computeMerchantTotpCodeAt,
  confirmMerchantTotpFactorInDb,
  consumeMerchantRecoveryCodeInDb,
  createMerchantSessionInDb,
  decryptMerchantTotpSeedBytes,
  disableMerchantTotpFactorInDb,
  encryptMerchantTotpSeedBytes,
  enrollMerchantTotpFactorInDb,
  findMerchantUserByEmailInDb,
  getMerchantLoginLockStatusInDb,
  listMerchantLoginEventsInDb,
  MERCHANT_LOGIN_LOCKOUT_MS,
  MERCHANT_LOGIN_MAX_FAILURES,
  MERCHANT_RECOVERY_CODE_COUNT,
  MERCHANT_SESSION_IDLE_TTL_SEC,
  MERCHANT_SESSION_MAX_TTL_SEC,
  MERCHANT_TOTP_STEP_MS,
  readMerchantSessionInDb,
  recordMerchantLoginEventInDb,
  regenerateMerchantRecoveryCodesInDb,
  resolveMerchantTotpCipherKey,
  revokeMerchantSessionInDb,
  verifyMerchantTotpFactorInDb,
} from '../src/merchant-auth-pg.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const RECOVERY_CODE_RE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/

const TENANT_A = 'a1f00000-0000-4000-8000-000000000001'
const TENANT_B = 'a1f00000-0000-4000-8000-000000000002'
const TENANT_CLOSED = 'a1f00000-0000-4000-8000-000000000003'

const USER_A_OWNER = 'a1f00000-1111-4000-8000-000000000001'
const USER_A_SALES = 'a1f00000-1111-4000-8000-000000000002'
const USER_A_SUSPENDED = 'a1f00000-1111-4000-8000-000000000003'
const USER_B_OWNER = 'a1f00000-2222-4000-8000-000000000001'
const USER_ERASED = 'a1f00000-3333-4000-8000-000000000001'
const USER_CLOSED_OWNER = 'a1f00000-4444-4000-8000-000000000001'

const PROD_ENV = Object.freeze({
  APP_PROFILE: 'production',
  NODE_ENV: 'production',
  ADMIN_TOTP_ENCRYPTION_KEY: 'merchant-totp-test-cipher-key-2026-32bytes!',
})

describe('AUTH-MERCHANT-SESSION-FACTOR-PG · 商户身份会话、0105 auth_factor 与 login_event PG 仓储验收', () => {
  let fx: TestDb
  let adminDb: Db
  let edgeDb: Db

  beforeAll(async () => {
    const files = loadMigrations()
    fx = await createTestDb({ files })
    adminDb = createEntryDb(fx.appDriver, 'admin')
    edgeDb = createEntryDb(fx.appDriver, 'edge')

    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES
           ($1::uuid, 'a1-alpha-lighting', 'Alpha Lighting Co., Ltd.', '阿尔法照明', 'MY', 'lighting', '1.0', 'ACTIVE'),
           ($2::uuid, 'a1-bravo-tools', 'Bravo Tools Co., Ltd.', '布拉沃工具', 'SG', 'lighting', '1.0', 'ACTIVE'),
           ($3::uuid, 'a1-closed-export', 'Closed Export Ltd.', '已关闭外贸', 'MY', 'lighting', '1.0', 'CLOSED')`,
        [TENANT_A, TENANT_B, TENANT_CLOSED],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name, preferred_locale, email_verified_at, erased_at)
         VALUES
           ($1::uuid, 'owner.alpha@merchant.example', '林老板', 'zh-CN', now(), NULL),
           ($2::uuid, 'sales.alpha@merchant.example', '陈业务', 'en', now(), NULL),
           ($3::uuid, 'suspended.alpha@merchant.example', '停用员工', 'zh-CN', now(), NULL),
           ($4::uuid, 'owner.bravo@merchant.example', 'Bravo Boss', 'en', now(), NULL),
           ($5::uuid, NULL, '已注销商户用户', 'zh-CN', NULL, now()),
           ($6::uuid, 'owner.closed@merchant.example', '已关店老板', 'zh-CN', now(), NULL)`,
        [USER_A_OWNER, USER_A_SALES, USER_A_SUSPENDED, USER_B_OWNER, USER_ERASED, USER_CLOSED_OWNER],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status, suspended_at)
         VALUES
           ($1::uuid, $4::uuid, 'OWNER', 'ACTIVE', NULL),
           ($1::uuid, $5::uuid, 'SALES', 'ACTIVE', NULL),
           ($1::uuid, $6::uuid, 'SALES', 'SUSPENDED', now()),
           ($2::uuid, $7::uuid, 'OWNER', 'ACTIVE', NULL),
           ($1::uuid, $8::uuid, 'VIEWER', 'ACTIVE', NULL),
           ($3::uuid, $9::uuid, 'OWNER', 'ACTIVE', NULL)`,
        [TENANT_A, TENANT_B, TENANT_CLOSED, USER_A_OWNER, USER_A_SALES, USER_A_SUSPENDED, USER_B_OWNER, USER_ERASED, USER_CLOSED_OWNER],
      )
    })
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  it('1. 常量契约与最小权限入口守卫：缺 app_auth 的 edge 入口调用商户认证仓储立即失败关闭', async () => {
    expect(MERCHANT_TOTP_STEP_MS).toBe(30_000)
    expect(MERCHANT_RECOVERY_CODE_COUNT).toBe(10)
    expect(MERCHANT_LOGIN_MAX_FAILURES).toBe(5)
    expect(MERCHANT_LOGIN_LOCKOUT_MS).toBe(15 * 60 * 1000)
    expect(MERCHANT_SESSION_IDLE_TTL_SEC).toBe(14 * 24 * 60 * 60)
    expect(MERCHANT_SESSION_MAX_TTL_SEC).toBe(60 * 24 * 60 * 60)

    await expect(findMerchantUserByEmailInDb(edgeDb, { email: 'owner.alpha@merchant.example' })).rejects.toThrow()
    await expect(createMerchantSessionInDb(edgeDb, { userId: USER_A_OWNER })).rejects.toThrow()
  })

  it('2. findMerchantUserByEmailInDb 返回真实成员身份，严格拦截未知邮箱、系统员工、已注销用户、停用成员与已关闭租户', async () => {
    const found = await findMerchantUserByEmailInDb(adminDb, { email: '  OWNER.ALPHA@MERCHANT.EXAMPLE  ' })
    expect(found).not.toBeNull()
    expect(found?.userId).toBe(USER_A_OWNER)
    expect(found?.userId).toMatch(UUID_RE)
    expect(found?.email).toBe('owner.alpha@merchant.example')
    expect(found?.tenantId).toBe(TENANT_A)
    expect(found?.role).toBe('OWNER')
    expect(found?.hasEnabledTotp).toBe(false)
    expect(found?.totpVerifiedAt).toBeNull()
    expect(found?.remainingRecoveryCodes).toBe(0)

    expect(await findMerchantUserByEmailInDb(adminDb, { email: 'nobody@merchant.example' })).toBeNull()
    expect(await findMerchantUserByEmailInDb(adminDb, { email: 'system@platform.example' })).toBeNull()
    expect(await findMerchantUserByEmailInDb(adminDb, { email: 'suspended.alpha@merchant.example' })).toBeNull()
    expect(await findMerchantUserByEmailInDb(adminDb, { email: 'owner.closed@merchant.example' })).toBeNull()

    await expect(createMerchantSessionInDb(adminDb, { userId: SYSTEM_STAFF_ID })).rejects.toThrow()
    await expect(createMerchantSessionInDb(adminDb, { userId: USER_ERASED })).rejects.toThrow()
  })

  it('3. 0105 session 生命周期：仅存 SHA-256 token_hash、14d 空闲与 60d 最长过期、登出即吊销、成员停用即失效', async () => {
    const t0 = new Date('2026-12-19T08:00:00.000Z')
    const created = await createMerchantSessionInDb(adminDb, {
      userId: USER_A_SALES,
      email: 'sales.alpha@merchant.example',
      loginMethod: 'EMAIL_CODE',
      country: 'MY',
      userAgent: 'Vitest-Merchant-Agent/1.0',
      deviceLabel: 'MacBook · Chrome',
      now: t0,
    })

    expect(created.token.length).toBeGreaterThanOrEqual(32)
    expect(created.sessionId).toMatch(UUID_RE)
    expect(created.userId).toBe(USER_A_SALES)
    expect(created.tenantId).toBe(TENANT_A)
    expect(created.role).toBe('SALES')
    expect(created.requiresMfa).toBe(false)
    expect(created.mfaVerified).toBe(false)

    // 底层 session 表只存 SHA-256 哈希（32 字节），绝不落盘明文 token
    const expectedHashHex = createHash('sha256').update(created.token, 'utf8').digest('hex')
    const rawRow = await adminDb.asAuth({ lookup: { tokenHash: expectedHashHex } }, async (tx) => {
      const r = await tx.query<{ id: string; app: string; hash_hex: string }>(
        `SELECT id, app, encode(token_hash, 'hex') AS hash_hex FROM session WHERE id = $1::uuid`,
        [created.sessionId],
      )
      return r.rows[0]
    })
    expect(rawRow?.id).toBe(created.sessionId)
    expect(rawRow?.app).toBe('ADMIN')
    expect(rawRow?.hash_hex).toBe(expectedHashHex)

    // 活跃期内可读并推进滑动空闲过期时间
    const plusFiveDays = new Date(t0.getTime() + 5 * 24 * 3600 * 1000)
    const activeRead = await readMerchantSessionInDb(adminDb, {
      token: created.token,
      now: plusFiveDays,
      touchIdle: true,
    })
    expect(activeRead).not.toBeNull()
    expect(activeRead?.tenantId).toBe(TENANT_A)
    expect(activeRead?.userId).toBe(USER_A_SALES)
    expect(Date.parse(activeRead?.idleExpiresAt ?? '')).toBeGreaterThan(Date.parse(created.idleExpiresAt))

    // 超过刷新后的 14 天空闲期即失效（不改库时返回 null）
    const pastIdle = new Date(plusFiveDays.getTime() + (MERCHANT_SESSION_IDLE_TTL_SEC + 60) * 1000)
    expect(await readMerchantSessionInDb(adminDb, { token: created.token, now: pastIdle, touchIdle: false })).toBeNull()

    // 超过 60 天绝对上限一律失效
    const pastMax = new Date(t0.getTime() + (MERCHANT_SESSION_MAX_TTL_SEC + 60) * 1000)
    expect(await readMerchantSessionInDb(adminDb, { token: created.token, now: pastMax, touchIdle: false })).toBeNull()

    // 登出吊销后立即失效
    const revoked = await revokeMerchantSessionInDb(adminDb, {
      token: created.token,
      reason: 'LOGOUT',
      now: new Date(plusFiveDays.getTime() + 1000),
    })
    expect(revoked).toBe(true)
    expect(await readMerchantSessionInDb(adminDb, { token: created.token, now: new Date(plusFiveDays.getTime() + 2000) })).toBeNull()

    // A1-13：成员被停用后既有会话立即失效
    const s2 = await createMerchantSessionInDb(adminDb, {
      userId: USER_A_SALES,
      loginMethod: 'EMAIL_CODE',
      now: t0,
    })
    expect((await readMerchantSessionInDb(adminDb, { token: s2.token, now: t0 }))?.userId).toBe(USER_A_SALES)

    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE tenant_id = $1::uuid AND user_id = $2::uuid`, [
        TENANT_A,
        USER_A_SALES,
      ])
    })
    try {
      expect(await readMerchantSessionInDb(adminDb, { token: s2.token, now: t0 })).toBeNull()
    } finally {
      await fx.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        await tx.query(`UPDATE membership SET status = 'ACTIVE', suspended_at = NULL WHERE tenant_id = $1::uuid AND user_id = $2::uuid`, [
          TENANT_A,
          USER_A_SALES,
        ])
      })
    }
  })

  it('4. 0105 auth_factor TOTP 加密绑定、userId AAD 隔离、2FA 会话门禁与 10 个一次性恢复码核销/重生成/停用', async () => {
    // 生产档位缺密钥必须 fail-closed
    expect(() => resolveMerchantTotpCipherKey({ APP_PROFILE: 'production', NODE_ENV: 'production' })).toThrow()

    const enrolled = await enrollMerchantTotpFactorInDb(adminDb, {
      userId: USER_A_OWNER,
      accountEmail: 'owner.alpha@merchant.example',
      label: 'Authenticator App',
      env: PROD_ENV,
    })
    expect(enrolled.factorId).toMatch(UUID_RE)
    expect(enrolled.userId).toBe(USER_A_OWNER)
    expect(enrolled.verified).toBe(false)
    expect(enrolled.base32Key.length).toBeGreaterThanOrEqual(26)
    expect(enrolled.otpauthUri).toContain('otpauth://totp/')

    // 未确认前还不算启用 TOTP
    expect((await findMerchantUserByEmailInDb(adminDb, { email: 'owner.alpha@merchant.example' }))?.hasEnabledTotp).toBe(false)

    // AES-256-GCM AAD 绑定本人 userId：跨用户移植密文解密失败
    const rawSeed = decodeBase32(enrolled.base32Key)
    const cipherKey = resolveMerchantTotpCipherKey(PROD_ENV)
    const enc1 = encryptMerchantTotpSeedBytes(rawSeed, USER_A_OWNER, cipherKey)
    const enc2 = encryptMerchantTotpSeedBytes(rawSeed, USER_A_OWNER, cipherKey)
    expect(enc1.equals(enc2)).toBe(false)
    expect(decryptMerchantTotpSeedBytes(enc1, USER_A_OWNER, cipherKey).equals(rawSeed)).toBe(true)
    expect(() => decryptMerchantTotpSeedBytes(enc1, USER_B_OWNER, cipherKey)).toThrow()

    // 确认启用 TOTP，生成 10 个一次性明文恢复码，库里仅存 32 字节 SHA-256 哈希
    const baseMs = Date.parse('2026-12-19T09:00:00.000Z')
    const enrollCode = computeMerchantTotpCodeAt(enrolled.base32Key, baseMs)
    const confirmed = await confirmMerchantTotpFactorInDb(adminDb, {
      userId: USER_A_OWNER,
      code: enrollCode,
      timestampMs: baseMs,
      env: PROD_ENV,
    })
    expect(confirmed.enabled).toBe(true)
    expect(confirmed.factorId).toBe(enrolled.factorId)
    expect(confirmed.recoveryCodesPlainOnce).toHaveLength(MERCHANT_RECOVERY_CODE_COUNT)
    for (const rc of confirmed.recoveryCodesPlainOnce) {
      expect(rc).toMatch(RECOVERY_CODE_RE)
    }

    // 底层 auth_factor 不含明文 TOTP 种子，也不含明文恢复码；且跨用户 app_auth 读不到本人因子
    const rawFactors = await adminDb.asAuth({ userId: USER_A_OWNER }, async (tx) => {
      const r = await tx.query<{ kind: string; secret_enc: Buffer | null; code_hash: Buffer | null }>(
        `SELECT kind, secret_enc, code_hash FROM auth_factor WHERE user_id = $1::uuid`,
        [USER_A_OWNER],
      )
      return r.rows
    })
    const totpRow = rawFactors.find((r) => r.kind === 'TOTP')
    const recoveryRows = rawFactors.filter((r) => r.kind === 'RECOVERY_CODE')
    expect(Buffer.from(totpRow?.secret_enc ?? []).includes(rawSeed)).toBe(false)
    expect(Buffer.from(totpRow?.secret_enc ?? []).toString('utf8')).not.toContain(enrolled.base32Key)
    expect(recoveryRows).toHaveLength(10)
    for (const row of recoveryRows) {
      expect(Buffer.from(row.code_hash ?? []).byteLength).toBe(32)
    }

    const crossUserFactors = await adminDb.asAuth({ userId: USER_B_OWNER }, async (tx) => {
      return (await tx.query('SELECT id FROM auth_factor')).rows
    })
    expect(crossUserFactors).toHaveLength(0)

    // 已启用 TOTP 的用户新建未验 MFA 会话：默认 readMerchantSessionInDb 必须拒绝（防绕过第二因子），allowPendingMfa 可读待验态
    const pendingSession = await createMerchantSessionInDb(adminDb, {
      userId: USER_A_OWNER,
      email: 'owner.alpha@merchant.example',
      loginMethod: 'EMAIL_CODE',
      now: new Date(baseMs + 30_000),
    })
    expect(pendingSession.requiresMfa).toBe(true)
    expect(pendingSession.mfaVerified).toBe(false)
    expect(await readMerchantSessionInDb(adminDb, { token: pendingSession.token, now: new Date(baseMs + 31_000) })).toBeNull()
    expect((await readMerchantSessionInDb(adminDb, { token: pendingSession.token, now: new Date(baseMs + 31_000), allowPendingMfa: true }))?.mfaVerified).toBe(
      false,
    )

    // 下一个 30s 时间步的 TOTP 通过核验并写 session.mfa_verified_at；同时间步重放被拦截
    const step2Ms = baseMs + 60_000
    const step2Code = computeMerchantTotpCodeAt(enrolled.base32Key, step2Ms)
    const verifiedTotp = await verifyMerchantTotpFactorInDb(adminDb, {
      userId: USER_A_OWNER,
      tenantId: TENANT_A,
      sessionId: pendingSession.sessionId,
      code: step2Code,
      timestampMs: step2Ms,
      env: PROD_ENV,
    })
    expect(verifiedTotp.verified).toBe(true)

    const replayed = await verifyMerchantTotpFactorInDb(adminDb, {
      userId: USER_A_OWNER,
      tenantId: TENANT_A,
      code: step2Code,
      timestampMs: step2Ms,
      env: PROD_ENV,
    })
    expect(replayed).toEqual({ verified: false, reason: 'replayed_code' })

    const unlockedSession = await readMerchantSessionInDb(adminDb, { token: pendingSession.token, now: new Date(step2Ms + 1000) })
    expect(unlockedSession?.mfaVerified).toBe(true)
    expect(unlockedSession?.tenantId).toBe(TENANT_A)

    // 恢复码单次核销：可用于升级另一个待验 MFA 会话，剩余数量减为 9，重复使用同一恢复码报 already_used
    const pendingSession2 = await createMerchantSessionInDb(adminDb, {
      userId: USER_A_OWNER,
      loginMethod: 'EMAIL_CODE',
      now: new Date(step2Ms + 2000),
    })
    const firstRecoveryCode = confirmed.recoveryCodesPlainOnce[0] ?? ''
    const consumedOnce = await consumeMerchantRecoveryCodeInDb(adminDb, {
      userId: USER_A_OWNER,
      recoveryCode: firstRecoveryCode.toLowerCase(),
      sessionId: pendingSession2.sessionId,
      now: new Date(step2Ms + 3000),
    })
    expect(consumedOnce).toEqual({ verified: true, remainingCodes: 9 })
    expect((await readMerchantSessionInDb(adminDb, { token: pendingSession2.token, now: new Date(step2Ms + 4000) }))?.mfaVerified).toBe(true)

    const consumedTwice = await consumeMerchantRecoveryCodeInDb(adminDb, {
      userId: USER_A_OWNER,
      recoveryCode: firstRecoveryCode,
      now: new Date(step2Ms + 5000),
    })
    expect(consumedTwice).toEqual({ verified: false, reason: 'already_used' })

    // 重新生成 10 个恢复码后，旧的未用恢复码立即作废
    const oldSecondCode = confirmed.recoveryCodesPlainOnce[1] ?? ''
    const regenerated = await regenerateMerchantRecoveryCodesInDb(adminDb, { userId: USER_A_OWNER, now: new Date(step2Ms + 6000) })
    expect(regenerated.totalCodes).toBe(10)
    expect(regenerated.recoveryCodesPlainOnce).toHaveLength(10)
    expect(await consumeMerchantRecoveryCodeInDb(adminDb, { userId: USER_A_OWNER, recoveryCode: oldSecondCode })).toEqual({
      verified: false,
      reason: 'invalid_code',
    })

    // 停用两步验证后清理因子与恢复码
    const disabled = await disableMerchantTotpFactorInDb(adminDb, { userId: USER_A_OWNER, now: new Date(step2Ms + 7000) })
    expect(disabled.disabled).toBe(true)
    expect((await findMerchantUserByEmailInDb(adminDb, { email: 'owner.alpha@merchant.example' }))?.hasEnabledTotp).toBe(false)
  })

  it('5. login_event 连续 5 次失败锁定 15 分钟与 member_logins 跨租户行级安全隔离', async () => {
    const enrolledB = await enrollMerchantTotpFactorInDb(adminDb, {
      userId: USER_B_OWNER,
      accountEmail: 'owner.bravo@merchant.example',
      env: PROD_ENV,
    })
    const tStartMs = Date.parse('2026-12-19T10:00:00.000Z')
    await confirmMerchantTotpFactorInDb(adminDb, {
      userId: USER_B_OWNER,
      code: computeMerchantTotpCodeAt(enrolledB.base32Key, tStartMs),
      timestampMs: tStartMs,
      env: PROD_ENV,
    })

    const lockBaseMs = tStartMs + 60_000
    for (let i = 0; i < MERCHANT_LOGIN_MAX_FAILURES; i++) {
      const failRes = await verifyMerchantTotpFactorInDb(adminDb, {
        userId: USER_B_OWNER,
        tenantId: TENANT_B,
        email: 'owner.bravo@merchant.example',
        code: '000000',
        timestampMs: lockBaseMs + i * 1000,
        env: PROD_ENV,
      })
      expect(failRes.verified).toBe(false)
    }

    const lockStatus = await getMerchantLoginLockStatusInDb(adminDb, {
      tenantId: TENANT_B,
      userId: USER_B_OWNER,
      now: new Date(lockBaseMs + 10_000),
    })
    expect(lockStatus.locked).toBe(true)
    expect(lockStatus.failedAttempts).toBeGreaterThanOrEqual(MERCHANT_LOGIN_MAX_FAILURES)
    expect(lockStatus.remainingAttempts).toBe(0)
    expect(lockStatus.lockedUntil).not.toBeNull()

    // 15 分钟锁定窗口内即便输入正确 TOTP 也必须被拒
    const duringLockMs = lockBaseMs + 120_000
    const blockedValid = await verifyMerchantTotpFactorInDb(adminDb, {
      userId: USER_B_OWNER,
      tenantId: TENANT_B,
      code: computeMerchantTotpCodeAt(enrolledB.base32Key, duringLockMs),
      timestampMs: duringLockMs,
      env: PROD_ENV,
    })
    expect(blockedValid.verified).toBe(false)
    if (!blockedValid.verified) {
      expect(blockedValid.reason).toBe('locked')
    }

    // 满 15 分钟后锁定解除，正确 TOTP 恢复通过
    const afterLockMs = lockBaseMs + MERCHANT_LOGIN_LOCKOUT_MS + 60_000
    const recovered = await verifyMerchantTotpFactorInDb(adminDb, {
      userId: USER_B_OWNER,
      tenantId: TENANT_B,
      code: computeMerchantTotpCodeAt(enrolledB.base32Key, afterLockMs),
      timestampMs: afterLockMs,
      env: PROD_ENV,
    })
    expect(recovered.verified).toBe(true)

    // 补记一条显式事件后按租户查询：TENANT_A 绝对看不到 TENANT_B 的登录事件（RLS member_logins）
    await recordMerchantLoginEventInDb(adminDb, {
      userId: USER_A_OWNER,
      email: 'owner.alpha@merchant.example',
      event: 'LOGIN',
      method: 'EMAIL_CODE',
      country: 'MY',
      occurredAt: new Date(afterLockMs + 1000),
    })

    const alphaEvents = await listMerchantLoginEventsInDb(adminDb, {
      tenantId: TENANT_A,
      actorUserId: USER_A_OWNER,
      limit: 50,
    })
    expect(alphaEvents.length).toBeGreaterThan(0)
    expect(alphaEvents.some((e) => e.userId === USER_B_OWNER)).toBe(false)
    expect(alphaEvents.every((e) => e.userId === USER_A_OWNER || e.userId === USER_A_SALES)).toBe(true)
  })
})
