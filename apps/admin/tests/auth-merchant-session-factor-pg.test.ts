// Wave 4 P0-2 AUTH-MERCHANT-SESSION-FACTOR-PG（M-A1）商户后台 auth.ts 真库接线验收测试：
// 1. 非 local 档位（如 APP_PROFILE=production）未配置真库后端时保持失败关闭；注入 PG 认证后端后解除仅 local 可登录限制，
//    且非 local 档位 startEmailLogin 绝不回显 devCode（只经 otpDeliverer 投递并写 CODE_SENT）；
// 2. 完整真库邮箱验证码登录 -> PostgreSQL session 落盘 -> readSession 鉴权 -> endSession 即时吊销；
// 3. 已启用 0105 auth_factor TOTP 的商户登录必须过第二因子（completeAdminSecondFactor 支持 TOTP 与一次性恢复码），
//    未完成第二因子前 readSession 返回 null，恢复码二次重放返回 already_used；
// 4. 清除 PG 后端切回 APP_PROFILE=local 无库环境后，100% 兼容 FRZ-09 内存演示登录。

import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { computeMerchantTotpCodeAt, confirmMerchantTotpFactorInDb, enrollMerchantTotpFactorInDb } from '@platform/db-repositories/merchant-auth-pg'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import {
  completeAdminSecondFactor,
  completeEmailLogin,
  configureAdminAuthBackend,
  endSession,
  isLoginAvailable,
  LOCAL_DEV_TENANT_ID,
  readSession,
  startEmailLogin,
} from '../src/server/auth'

const TENANT_ID = 'a1ad0000-0000-4000-8000-000000000001'
const USER_PLAIN_ID = 'a1ad0000-1111-4000-8000-000000000001'
const USER_MFA_ID = 'a1ad0000-1111-4000-8000-000000000002'

const PROD_AUTH_ENV = Object.freeze({
  APP_PROFILE: 'production',
  NODE_ENV: 'production',
  ADMIN_TOTP_ENCRYPTION_KEY: 'admin-server-auth-pg-test-cipher-key-2026!',
})

describe('AUTH-MERCHANT-SESSION-FACTOR-PG · apps/admin/src/server/auth.ts 真库登录、两步验证与本机回退兼容验收', () => {
  let fx: TestDb
  let adminDb: Db
  const savedAppProfile = process.env.APP_PROFILE
  const savedDatabaseUrl = process.env.DATABASE_URL

  beforeAll(async () => {
    const files = loadMigrations()
    fx = await createTestDb({ files })
    adminDb = createEntryDb(fx.appDriver, 'admin')

    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, 'admin-auth-pg-merchant', 'Admin Auth PG Co., Ltd.', '后台真库登录商户', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_ID],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name, preferred_locale, email_verified_at)
         VALUES
           ($1::uuid, 'plain.member@merchant.example', '免二步业务员', 'zh-CN', now()),
           ($2::uuid, 'mfa.owner@merchant.example', '开启二步老板', 'zh-CN', now())`,
        [USER_PLAIN_ID, USER_MFA_ID],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status)
         VALUES
           ($1::uuid, $2::uuid, 'SALES', 'ACTIVE'),
           ($1::uuid, $3::uuid, 'OWNER', 'ACTIVE')`,
        [TENANT_ID, USER_PLAIN_ID, USER_MFA_ID],
      )
    })
  }, 180_000)

  afterEach(() => {
    configureAdminAuthBackend(null)
    if (savedAppProfile === undefined) delete process.env.APP_PROFILE
    else process.env.APP_PROFILE = savedAppProfile
    if (savedDatabaseUrl === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = savedDatabaseUrl
  })

  afterAll(async () => {
    configureAdminAuthBackend(null)
    await fx?.close()
  })

  it('1. APP_PROFILE=production 无真库时拒绝登录；配置 PG 后端后可正常登录且绝不泄露 devCode，会话落盘并可服务端吊销', async () => {
    process.env.APP_PROFILE = 'production'
    delete process.env.DATABASE_URL
    configureAdminAuthBackend(null)

    expect(isLoginAvailable()).toBe(false)
    await expect(startEmailLogin('plain.member@merchant.example')).rejects.toMatchObject({ code: 'forbidden' })

    const delivered: Array<{ email: string; code: string; challengeId: string }> = []
    configureAdminAuthBackend({
      db: adminDb,
      env: PROD_AUTH_ENV,
      otpDeliverer: (payload) => {
        delivered.push(payload)
      },
    })

    expect(isLoginAvailable()).toBe(true)

    const challenge = await startEmailLogin('  PLAIN.MEMBER@MERCHANT.EXAMPLE  ')
    expect(challenge.challengeId.length).toBeGreaterThan(0)
    expect(challenge.devCode).toBeUndefined()
    expect(delivered).toHaveLength(1)
    expect(delivered[0]?.email).toBe('plain.member@merchant.example')
    expect(delivered[0]?.code).toMatch(/^\d{6}$/)

    // 错误验证码返回 null，未知商户账号无法建会话
    expect(await completeEmailLogin(challenge.challengeId, '000000')).toBeNull()

    const completed = await completeEmailLogin(challenge.challengeId, delivered[0]?.code ?? '')
    expect(completed).not.toBeNull()
    expect(completed?.tenantId).toBe(TENANT_ID)
    expect(completed?.userId).toBe(USER_PLAIN_ID)
    expect(completed?.email).toBe('plain.member@merchant.example')

    const token = completed?.token ?? ''
    expect(await readSession(token)).toEqual({ tenantId: TENANT_ID, userId: USER_PLAIN_ID })

    // 确认 login_event 已写入真库
    const eventCount = await adminDb.asTenant({ tenantId: TENANT_ID, userId: USER_PLAIN_ID, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const r = await tx.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM login_event WHERE user_id = $1::uuid`, [USER_PLAIN_ID])
      return r.rows[0]?.cnt ?? 0
    })
    expect(eventCount).toBeGreaterThan(0)

    await endSession(token)
    expect(await readSession(token)).toBeNull()
  })

  it('2. 已绑定 TOTP 的商户成员：第一因子完成后 readSession 保持未授权，直至 completeAdminSecondFactor（TOTP 或一次性恢复码）核验通过', async () => {
    const enrollTs = Date.parse('2026-12-19T11:00:00.000Z')
    const enrolled = await enrollMerchantTotpFactorInDb(adminDb, {
      userId: USER_MFA_ID,
      accountEmail: 'mfa.owner@merchant.example',
      env: PROD_AUTH_ENV,
    })
    const confirmed = await confirmMerchantTotpFactorInDb(adminDb, {
      userId: USER_MFA_ID,
      code: computeMerchantTotpCodeAt(enrolled.base32Key, enrollTs),
      timestampMs: enrollTs,
      env: PROD_AUTH_ENV,
    })

    process.env.APP_PROFILE = 'production'
    delete process.env.DATABASE_URL
    let latestOtp = ''
    configureAdminAuthBackend({
      db: adminDb,
      env: PROD_AUTH_ENV,
      otpDeliverer: ({ code }) => {
        latestOtp = code
      },
    })

    // 第一次登录：用 TOTP 完成第二因子
    const ch1 = await startEmailLogin('mfa.owner@merchant.example')
    const step1 = await completeEmailLogin(ch1.challengeId, latestOtp)
    expect(step1).not.toBeNull()
    const token1 = step1?.token ?? ''

    // 未完成第二因子前，readSession 必须返回 null，禁止绕过 2FA 访问后台
    expect(await readSession(token1)).toBeNull()

    const wrongTotp = await completeAdminSecondFactor({
      token: token1,
      mode: 'totp',
      code: '000000',
      timestampMs: enrollTs + 60_000,
    })
    expect(wrongTotp).toEqual({ ok: false, reason: 'invalid_code' })
    expect(await readSession(token1)).toBeNull()

    const okTotp = await completeAdminSecondFactor({
      token: token1,
      mode: 'totp',
      code: computeMerchantTotpCodeAt(enrolled.base32Key, enrollTs + 60_000),
      timestampMs: enrollTs + 60_000,
    })
    expect(okTotp).toEqual({ ok: true, tenantId: TENANT_ID, userId: USER_MFA_ID })
    expect(await readSession(token1)).toEqual({ tenantId: TENANT_ID, userId: USER_MFA_ID })

    // 第二次登录：用一次性恢复码完成第二因子，再次复用同一恢复码必须被拒
    const ch2 = await startEmailLogin('mfa.owner@merchant.example')
    const step2 = await completeEmailLogin(ch2.challengeId, latestOtp)
    const token2 = step2?.token ?? ''
    expect(await readSession(token2)).toBeNull()

    const recoveryCode = confirmed.recoveryCodesPlainOnce[0] ?? ''
    const okRecovery = await completeAdminSecondFactor({
      token: token2,
      mode: 'recovery_code',
      code: recoveryCode,
    })
    expect(okRecovery).toEqual({
      ok: true,
      tenantId: TENANT_ID,
      userId: USER_MFA_ID,
      remainingCodes: 9,
    })
    expect(await readSession(token2)).toEqual({ tenantId: TENANT_ID, userId: USER_MFA_ID })

    const ch3 = await startEmailLogin('mfa.owner@merchant.example')
    const step3 = await completeEmailLogin(ch3.challengeId, latestOtp)
    const token3 = step3?.token ?? ''
    const reusedRecovery = await completeAdminSecondFactor({
      token: token3,
      mode: 'recovery_code',
      code: recoveryCode,
    })
    expect(reusedRecovery).toEqual({ ok: false, reason: 'already_used' })
    expect(await readSession(token3)).toBeNull()
  })

  it('3. APP_PROFILE=local 且无数据库后端时保留 100% 既有本机演示登录兼容（LOCAL_DEV_TENANT_ID + devCode）', async () => {
    configureAdminAuthBackend(null)
    process.env.APP_PROFILE = 'local'
    delete process.env.DATABASE_URL

    expect(isLoginAvailable()).toBe(true)
    const challenge = await startEmailLogin('local-fallback-check@example.test')
    expect(challenge.devCode).toMatch(/^\d{6}$/)

    const session = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
    expect(session?.tenantId).toBe(LOCAL_DEV_TENANT_ID)
    expect(await readSession(session?.token)).toEqual({
      tenantId: LOCAL_DEV_TENANT_ID,
      userId: session?.userId,
    })

    await endSession(session?.token)
    expect(await readSession(session?.token)).toBeNull()
  })
})
