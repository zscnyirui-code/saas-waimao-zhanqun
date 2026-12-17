// OPS-STAFF-AUTH-FACTOR-PG（DISPATCH-2026-12-15 §2-M1 / P0）独立 PostgreSQL 集成验收测试：
// 基于全量迁移 PGlite + DB_ENTRY=ops（app_login_ops -> app_platform / app_auth）验证：
//   1) 复用 0105 auth_factor（user_id 作用域）承载员工 TOTP，不新建冗余表；app_platform 查询/修改/删除 auth_factor 一律被拒（42501）；
//   2) 密钥以 AES-256-GCM 密文（带 user_id AAD 绑定与随机 IV）落库，绝不明文存储、绝不在任何仓储返回值回显，跨员工移植密文解密失败；
//   3) findStaffByEmail 返回真实 user_account.id（UUID 正则）与 STAFF_ROLES 枚举角色，拦截商户账号、系统账号与注销员工；
//   4) verifyStaffTotp 基于 computeHotpSixDigits 支持 ±1 时间步容差并防同时间步重放；
//   5) recordStaffLogin 与连续 5 次失败锁定 15 分钟纯由 login_event 推导（零内存状态），锁定期内连正确验证码也拒绝，满 15 分钟后恢复；
//   6) seedOpsLocalDemoStaffInDb 在本机/测试档位幂等预置演示员工及加密因子，生产档位严格跳过。

import { STAFF_ROLES } from '@platform/core'
import type { Db } from '@platform/db'
import { SYSTEM_STAFF_ID } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import {
  authenticateOpsStaffWithTotpInDb,
  computeOpsStaffTotpCodeAt,
  decryptOpsTotpSeedBytes,
  DEFAULT_LOCAL_DEMO_OPS_STAFF,
  encryptOpsTotpSeedBytes,
  enrollOpsStaffTotpFactorInDb,
  findStaffByEmail,
  generateOpsStaffTotpProvisioningBundle,
  getOpsStaffLoginLockStatusInDb,
  getOpsStaffTotpFactorStatusInDb,
  listOpsStaffDirectoryInDb,
  OPS_STAFF_LOGIN_LOCKOUT_MS,
  OPS_STAFF_TOTP_STEP_MS,
  resolveOpsTotpCipherKey,
  seedOpsLocalDemoStaffInDb,
  updateOpsStaffRoleInDb,
  verifyStaffTotp,
} from '@platform/db-repositories'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { decodeBase32 } from '../../tenancy/src/totp-and-recovery.ts'

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const STAFF_ADMIN_ID = 'f5100000-0000-4000-8000-000000000001'
const STAFF_OPS_ID = 'f5100000-0000-4000-8000-000000000002'
const STAFF_REVIEWER_ID = 'f5100000-0000-4000-8000-000000000003'
const STAFF_ERASED_ID = 'f5100000-0000-4000-8000-000000000004'
const MERCHANT_USER_ID = 'f5100000-0000-4000-8000-000000000099'
const TENANT_FIXTURE_ID = 'f5100000-9999-4000-8000-000000000001'

const PROD_ENV = Object.freeze({
  APP_PROFILE: 'production',
  NODE_ENV: 'production',
  OPS_TOTP_ENCRYPTION_KEY: 'test-ops-totp-dedicated-cipher-key-2026-32b',
})

describe('OPS-STAFF-AUTH-FACTOR-PG · 运营员工 TOTP 因子复用 auth_factor、AES-256-GCM 加密与 15m 锁定真库验收', () => {
  let fx: TestDb
  let opsDb: Db

  beforeAll(async () => {
    const files = loadMigrations()
    expect(files.some((f) => f.name === '1014_ops_staff_auth_factor.sql')).toBe(true)
    fx = await createTestDb({ files })
    opsDb = createEntryDb(fx.appDriver, 'ops')

    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, 'm1-totp-fixture', 'M1 Fixture Co., Ltd.', 'M1测试灯具', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_FIXTURE_ID],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name, email_verified_at, erased_at)
         VALUES
           ($1::uuid, 'm1.admin@platform.example', '赵平台管理员', now(), NULL),
           ($2::uuid, 'm1.ops@platform.example', '钱风险运营', now(), NULL),
           ($3::uuid, 'm1.reviewer@platform.example', '孙独立复核', now(), NULL),
           ($4::uuid, NULL, '已离职注销员工', NULL, now()),
           ($5::uuid, 'merchant.boss@fixture.example', '普通商户老板', now(), NULL)`,
        [STAFF_ADMIN_ID, STAFF_OPS_ID, STAFF_REVIEWER_ID, STAFF_ERASED_ID, MERCHANT_USER_ID],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role)
         VALUES ($1::uuid, $2::uuid, 'OWNER')`,
        [TENANT_FIXTURE_ID, MERCHANT_USER_ID],
      )
      await tx.query(
        `INSERT INTO staff_account (user_id, role)
         VALUES
           ($1::uuid, 'PLATFORM_ADMIN'),
           ($2::uuid, 'OPERATIONS'),
           ($3::uuid, 'REVIEWER'),
           ($4::uuid, 'SUPPORT')`,
        [STAFF_ADMIN_ID, STAFF_OPS_ID, STAFF_REVIEWER_ID, STAFF_ERASED_ID],
      )
    })
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  it('1. 复用 0105 auth_factor（不新建员工密钥表），且 app_platform 查询/修改/删除 auth_factor 一律被数据库拒绝', async () => {
    const redundantTableRes = await fx.admin.query<{ exists: boolean }>(
      `SELECT to_regclass('public.staff_totp_secret') IS NOT NULL AS exists`,
    )
    expect(redundantTableRes.rows[0]?.exists).toBe(false)

    // app_platform 尝试 SELECT / UPDATE / DELETE auth_factor 均被 1014 迁移以 42501 拒绝
    await expect(
      opsDb.asPlatform({ staffId: STAFF_ADMIN_ID, reason: '尝试跨用户查询验证因子密文' }, (tx) =>
        tx.query('SELECT id, secret_enc FROM auth_factor LIMIT 1'),
      ),
    ).rejects.toMatchObject({ code: '42501' })

    await expect(
      opsDb.asPlatform({ staffId: STAFF_ADMIN_ID, reason: '尝试跨用户修改验证因子标签' }, (tx) =>
        tx.query(`UPDATE auth_factor SET label = 'tampered'`),
      ),
    ).rejects.toMatchObject({ code: '42501' })

    await expect(
      opsDb.asPlatform({ staffId: STAFF_ADMIN_ID, reason: '尝试跨用户删除验证因子' }, (tx) =>
        tx.query('DELETE FROM auth_factor'),
      ),
    ).rejects.toMatchObject({ code: '42501' })
  })

  it('2. 密钥 AES-256-GCM 加密存储、带 user_id AAD 绑定且全链路零回显；生产档位缺密钥 fail-closed', async () => {
    expect(() => resolveOpsTotpCipherKey({ APP_PROFILE: 'production', NODE_ENV: 'production' })).toThrow(/OPS_TOTP_ENCRYPTION_KEY/)

    const bundle = generateOpsStaffTotpProvisioningBundle('m1.admin@platform.example')
    expect(bundle.base32Key.length).toBeGreaterThanOrEqual(32)
    expect(bundle.otpauthUri).toContain('otpauth://totp/')

    const enrolled = await enrollOpsStaffTotpFactorInDb(opsDb, {
      staffId: STAFF_ADMIN_ID,
      base32Key: bundle.base32Key,
      label: 'YubiKey Bio TOTP',
      env: PROD_ENV,
    })

    // 返回值严格只含元数据，绝不回显 base32Key / secret_enc / otpauthUri
    expect(enrolled.factorId).toMatch(UUID_REGEX)
    expect(enrolled.staffId).toBe(STAFF_ADMIN_ID)
    expect(enrolled.kind).toBe('TOTP')
    expect(JSON.stringify(enrolled)).not.toContain(bundle.base32Key)
    expect('secret_enc' in enrolled).toBe(false)
    expect('base32Key' in enrolled).toBe(false)

    const status = await getOpsStaffTotpFactorStatusInDb(opsDb, { staffId: STAFF_ADMIN_ID })
    expect(status.hasTotpFactor).toBe(true)
    expect(JSON.stringify(status)).not.toContain(bundle.base32Key)

    // 经 app_auth 本人读取底层 bytea，核实存的是 OTF1 AES-256-GCM 密文而非明文或原始种子
    const rawCipherRow = await opsDb.asAuth({ userId: STAFF_ADMIN_ID }, async (tx) => {
      const res = await tx.query<{ secret_enc: Buffer }>(`SELECT secret_enc FROM auth_factor WHERE user_id = $1::uuid AND kind = 'TOTP'`, [
        STAFF_ADMIN_ID,
      ])
      return res.rows[0]
    })
    const cipherBuf = Buffer.from(rawCipherRow?.secret_enc ?? [])
    const rawSeed = decodeBase32(bundle.base32Key)
    expect(cipherBuf.subarray(0, 4).toString('utf8')).toBe('OTF1')
    expect(cipherBuf.includes(rawSeed)).toBe(false)
    expect(cipherBuf.toString('utf8')).not.toContain(bundle.base32Key)

    // AAD 绑定本人 user_id：若把 STAFF_ADMIN_ID 的密文拿去按 STAFF_OPS_ID 解密，GCM 标签鉴权必须失败
    const cipherKey = resolveOpsTotpCipherKey(PROD_ENV)
    const encryptedOnce = encryptOpsTotpSeedBytes(rawSeed, STAFF_ADMIN_ID, cipherKey)
    const encryptedTwice = encryptOpsTotpSeedBytes(rawSeed, STAFF_ADMIN_ID, cipherKey)
    expect(encryptedOnce.equals(encryptedTwice)).toBe(false)
    expect(decryptOpsTotpSeedBytes(encryptedOnce, STAFF_ADMIN_ID, cipherKey).equals(rawSeed)).toBe(true)
    expect(() => decryptOpsTotpSeedBytes(encryptedOnce, STAFF_OPS_ID, cipherKey)).toThrow()

    // app_auth 隔离：STAFF_OPS_ID 会话看不到 STAFF_ADMIN_ID 的 auth_factor
    const crossRead = await opsDb.asAuth({ userId: STAFF_OPS_ID }, async (tx) => {
      return (await tx.query('SELECT id FROM auth_factor')).rows
    })
    expect(crossRead).toHaveLength(0)
  })

  it('3. findStaffByEmail 返回合法 UUID staffId 与 STAFF_ROLES 角色，拒绝普通商户、系统员工与已注销员工', async () => {
    const adminStaff = await findStaffByEmail(opsDb, { email: 'M1.ADMIN@PLATFORM.EXAMPLE' })
    expect(adminStaff).not.toBeNull()
    expect(adminStaff?.staffId).toBe(STAFF_ADMIN_ID)
    expect(adminStaff?.staffId).toMatch(UUID_REGEX)
    expect(STAFF_ROLES).toContain(adminStaff?.role)
    expect(adminStaff?.role).toBe('PLATFORM_ADMIN')
    expect(adminStaff?.hasTotpFactor).toBe(true)

    const reviewerStaff = await findStaffByEmail(opsDb, { email: 'm1.reviewer@platform.example' })
    expect(reviewerStaff?.staffId).toBe(STAFF_REVIEWER_ID)
    expect(reviewerStaff?.staffId).toMatch(UUID_REGEX)
    expect(STAFF_ROLES).toContain(reviewerStaff?.role)
    expect(reviewerStaff?.role).toBe('REVIEWER')
    expect(reviewerStaff?.hasTotpFactor).toBe(false)

    // 普通商户、未知邮箱、系统员工均返回 null
    expect(await findStaffByEmail(opsDb, { email: 'merchant.boss@fixture.example' })).toBeNull()
    expect(await findStaffByEmail(opsDb, { email: 'nobody@platform.example' })).toBeNull()
    expect(await findStaffByEmail(opsDb, { email: 'system@platform.example' })).toBeNull()
    await expect(getOpsStaffTotpFactorStatusInDb(opsDb, { staffId: SYSTEM_STAFF_ID })).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('4. verifyStaffTotp 支持 ±1 个 30 秒时间步容差，拒绝越界/错误验证码并拦截同时间步重放', async () => {
    const opsBundle = generateOpsStaffTotpProvisioningBundle('m1.ops@platform.example')
    await enrollOpsStaffTotpFactorInDb(opsDb, {
      staffId: STAFF_OPS_ID,
      base32Key: opsBundle.base32Key,
      env: PROD_ENV,
    })

    const baseTimeMs = Date.parse('2026-12-17T06:00:00.000Z')

    // -1 步（前一个 30 秒窗口）生成的验证码在当前窗口内合法通过
    const minusOneStepCode = computeOpsStaffTotpCodeAt(opsBundle.base32Key, baseTimeMs - OPS_STAFF_TOTP_STEP_MS)
    const okMinusOne = await verifyStaffTotp(opsDb, {
      staffId: STAFF_OPS_ID,
      code: minusOneStepCode,
      timestampMs: baseTimeMs,
      env: PROD_ENV,
    })
    expect(okMinusOne.verified).toBe(true)

    // 同一时间步重放必须被拒绝
    const replayAttempt = await verifyStaffTotp(opsDb, {
      staffId: STAFF_OPS_ID,
      code: minusOneStepCode,
      timestampMs: baseTimeMs,
      env: PROD_ENV,
    })
    expect(replayAttempt).toEqual({ verified: false, reason: 'replayed_code' })

    // +1 步（下一个 30 秒窗口）验证码可通过
    const plusOneStepCode = computeOpsStaffTotpCodeAt(opsBundle.base32Key, baseTimeMs + OPS_STAFF_TOTP_STEP_MS)
    const okPlusOne = await verifyStaffTotp(opsDb, {
      staffId: STAFF_OPS_ID,
      code: plusOneStepCode,
      timestampMs: baseTimeMs,
      env: PROD_ENV,
    })
    expect(okPlusOne.verified).toBe(true)

    // 超出 ±1 步（如 +4 步）必须拒绝
    const farFutureCode = computeOpsStaffTotpCodeAt(opsBundle.base32Key, baseTimeMs + 4 * OPS_STAFF_TOTP_STEP_MS)
    const outOfWindow = await verifyStaffTotp(opsDb, {
      staffId: STAFF_OPS_ID,
      code: farFutureCode,
      timestampMs: baseTimeMs,
      env: PROD_ENV,
    })
    expect(outOfWindow).toEqual({ verified: false, reason: 'code_mismatch' })
  })

  it('5. 连续 5 次 TOTP 失败锁定 15 分钟（纯由 login_event 推导）：锁定窗口内拒绝一切尝试，满 15 分钟后恢复登录', async () => {
    const reviewerBundle = generateOpsStaffTotpProvisioningBundle('m1.reviewer@platform.example')
    await enrollOpsStaffTotpFactorInDb(opsDb, {
      staffId: STAFF_REVIEWER_ID,
      base32Key: reviewerBundle.base32Key,
      env: PROD_ENV,
    })

    const t0 = Date.parse('2026-12-17T08:00:00.000Z')

    // 前 4 次错误验证码：记 MFA_FAILED，返回 totp_mismatch，尚未锁定
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const res = await authenticateOpsStaffWithTotpInDb(opsDb, {
        email: 'm1.reviewer@platform.example',
        totpCode: '000000',
        now: t0 + attempt * 1_000,
        env: PROD_ENV,
      })
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.errorCode).toBe('totp_mismatch')
        expect(res.failedAttempts).toBe(attempt)
        expect(res.remainingAttempts).toBe(5 - attempt)
      }
    }

    // 第 5 次错误验证码：立即触发 15 分钟锁定
    const fifthAt = t0 + 5_000
    const fifthRes = await authenticateOpsStaffWithTotpInDb(opsDb, {
      email: 'm1.reviewer@platform.example',
      totpCode: '000000',
      now: fifthAt,
      env: PROD_ENV,
    })
    expect(fifthRes).toMatchObject({
      ok: false,
      errorCode: 'locked',
      failedAttempts: 5,
      remainingAttempts: 0,
      lockedUntil: new Date(fifthAt + OPS_STAFF_LOGIN_LOCKOUT_MS).toISOString(),
    })

    // 独立查询锁定状态（无任何进程内存共享）：确认为 locked
    const dbLockStatus = await getOpsStaffLoginLockStatusInDb(opsDb, {
      staffId: STAFF_REVIEWER_ID,
      now: fifthAt + 60_000,
    })
    expect(dbLockStatus.locked).toBe(true)

    // 锁定窗口内（第 3 分钟）即便输入完全正确的本人 TOTP 码也必须被拒绝！
    const validCodeDuringLock = computeOpsStaffTotpCodeAt(reviewerBundle.base32Key, fifthAt + 3 * 60_000)
    const blockedValidAttempt = await authenticateOpsStaffWithTotpInDb(opsDb, {
      email: 'm1.reviewer@platform.example',
      totpCode: validCodeDuringLock,
      now: fifthAt + 3 * 60_000,
      env: PROD_ENV,
    })
    expect(blockedValidAttempt).toMatchObject({
      ok: false,
      errorCode: 'locked',
    })

    // 15 分钟锁定窗口到期后（+15m + 10s），输入正确本人 TOTP 码成功签发 OPS 会话并清零失败计数
    const afterUnlockAt = fifthAt + OPS_STAFF_LOGIN_LOCKOUT_MS + 10_000
    const validCodeAfterUnlock = computeOpsStaffTotpCodeAt(reviewerBundle.base32Key, afterUnlockAt)
    const unlockedLogin = await authenticateOpsStaffWithTotpInDb(opsDb, {
      email: 'm1.reviewer@platform.example',
      totpCode: validCodeAfterUnlock,
      now: afterUnlockAt,
      env: PROD_ENV,
    })
    expect(unlockedLogin.ok).toBe(true)
    if (unlockedLogin.ok) {
      expect(unlockedLogin.sessionId).toMatch(UUID_REGEX)
      expect(unlockedLogin.factorSource).toBe('auth_factor')
      expect(unlockedLogin.staff.staffId).toBe(STAFF_REVIEWER_ID)
      expect(unlockedLogin.staff.role).toBe('REVIEWER')
    }

    const postLoginLock = await getOpsStaffLoginLockStatusInDb(opsDb, {
      staffId: STAFF_REVIEWER_ID,
      now: afterUnlockAt + 1_000,
    })
    expect(postLoginLock).toEqual({
      locked: false,
      failedAttempts: 0,
      remainingAttempts: 5,
      lockedUntil: null,
    })
  })

  it('6. 本机演示员工种子幂等写入 5 个 STAFF_ROLES 角色与加密因子（生产档位跳过），且员工目录与角色修改权限严格隔离', async () => {
    const prodSkip = await seedOpsLocalDemoStaffInDb(opsDb, { appProfile: 'production' })
    expect(prodSkip).toEqual({ seeded: false, skippedReason: 'profile_not_allowed', staff: [] })

    const localSeed1 = await seedOpsLocalDemoStaffInDb(opsDb, { appProfile: 'local' })
    expect(localSeed1.seeded).toBe(true)
    expect(localSeed1.staff).toHaveLength(DEFAULT_LOCAL_DEMO_OPS_STAFF.length)
    for (const s of localSeed1.staff) {
      expect(s.staffId).toMatch(UUID_REGEX)
      expect(STAFF_ROLES).toContain(s.role)
      expect(s.hasTotpFactor).toBe(true)
    }

    // 二次执行完全幂等
    const localSeed2 = await seedOpsLocalDemoStaffInDb(opsDb, { appProfile: 'local' })
    expect(localSeed2.staff.map((s) => s.staffId)).toEqual(localSeed1.staff.map((s) => s.staffId))

    // O14 员工目录只读列表包含角色、2FA 状态与最近登录时间，不含系统账号与已注销账号，不含任何密钥字段
    const directory = await listOpsStaffDirectoryInDb(opsDb, { staffId: STAFF_ADMIN_ID })
    expect(directory.length).toBeGreaterThanOrEqual(8)
    expect(directory.some((e) => e.staffId === SYSTEM_STAFF_ID)).toBe(false)
    expect(directory.some((e) => e.staffId === STAFF_ERASED_ID)).toBe(false)
    const reviewerEntry = directory.find((e) => e.staffId === STAFF_REVIEWER_ID)
    expect(reviewerEntry?.role).toBe('REVIEWER')
    expect(reviewerEntry?.mfaEnabled).toBe(true)
    expect(reviewerEntry?.lastLoginAt).toBeTruthy()

    // REVIEWER 尝试调用员工角色变更写接口 -> 403 forbidden；PLATFORM_ADMIN 允许修改他人但禁止自改
    await expect(
      updateOpsStaffRoleInDb(opsDb, {
        actorStaffId: STAFF_REVIEWER_ID,
        targetStaffId: STAFF_OPS_ID,
        nextRole: 'SUPPORT',
        reason: '独立复核员尝试越权修改员工角色',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })

    await expect(
      updateOpsStaffRoleInDb(opsDb, {
        actorStaffId: STAFF_ADMIN_ID,
        targetStaffId: STAFF_ADMIN_ID,
        nextRole: 'OPERATIONS',
        reason: '管理员尝试自改角色绕过双人复核',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })

    const updated = await updateOpsStaffRoleInDb(opsDb, {
      actorStaffId: STAFF_ADMIN_ID,
      targetStaffId: STAFF_OPS_ID,
      nextRole: 'FINANCE_OPS',
      reason: '季度岗位轮换调整为账务运营角色',
    })
    expect(updated.role).toBe('FINANCE_OPS')
  })
})
