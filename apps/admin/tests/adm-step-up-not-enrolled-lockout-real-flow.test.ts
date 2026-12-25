// Step-up codes and the sign-in lock: a member without two-factor has no code to guess, so refusals must not lock them out;
// a member with a verified authenticator is still locked after five wrong codes. Real routes, migrations and `admin` entry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import {
  computeMerchantTotpCodeAt,
  confirmMerchantTotpFactorInDb,
  enrollMerchantTotpFactorInDb,
  getMerchantLoginLockStatusInDb,
} from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

type Member = { tenantId: string; userId: string; email: string }

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { POST as exportAudit } from '@/app/api/audit/exports/route'
import { POST as createPrivacyRequest } from '@/app/api/privacy/requests/route'
import { completeEmailLogin, configureAdminAuthBackend, startEmailLogin, totpEnv } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'
const send = (route: (request: Request) => Promise<Response>, path: string, body: unknown) =>
  route(
    new Request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

const ROUTES = [
  {
    path: '/api/audit/exports',
    refusal: { status: 403, code: 'forbidden' },
    wrongCodeStatus: 403,
    post: (stepUpCode: string) => send(exportAudit, '/api/audit/exports', { format: 'csv', stepUpCode, filters: {} }),
  },
  {
    path: '/api/privacy/requests',
    refusal: { status: 409, code: 'two_factor_required' },
    wrongCodeStatus: 401,
    post: (stepUpCode: string) => send(createPrivacyRequest, '/api/privacy/requests', { kind: 'portability', exportFormat: 'json', note: 'copy', stepUpCode }),
  },
]

describe('step-up refusals and the sign-in lock', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let mailedCode = ''
  let seq = 0

  /** A fresh owner in a fresh tenant, so no case inherits another one's failures. */
  const newOwner = async (): Promise<Member> => {
    seq += 1
    const email = `owner${seq}@lockout.test`
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const one = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]?.id ?? ''
      const tenantId = await one(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'US', 'lighting', '1.0', 'ACTIVE')`,
        [`lockout-${seq}`],
      )
      const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
      return { tenantId, userId, email }
    })
  }

  const startEnrolment = async (who: Member) =>
    (await enrollMerchantTotpFactorInDb(db, { userId: who.userId, accountEmail: who.email, env: totpEnv() })).base32Key

  /** A well-formed code that no accepted time step produces. */
  const wrongCode = (key: string) => {
    const near = [-2, -1, 0, 1, 2].map((step) => computeMerchantTotpCodeAt(key, Date.now() + step * 30_000))
    return ['000000', '111111', '222222', '333333', '444444', '555555'].find((code) => !near.includes(code)) ?? ''
  }

  const failures = (who: Member, event: 'MFA_FAILED' | 'LOGIN_FAILED') =>
    db.asTenant({ tenantId: who.tenantId, userId: who.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const { rows } = await tx.query<{ failure_reason: string }>(
        'SELECT failure_reason FROM login_event WHERE user_id = $1::uuid AND event = $2 ORDER BY created_at, id',
        [who.userId, event],
      )
      return rows.map((row) => row.failure_reason)
    })

  const lockStatus = ({ tenantId, userId }: Member) => getMerchantLoginLockStatusInDb(db, { tenantId, userId })

  const signIn = async (who: Member) => {
    const { challengeId } = await startEmailLogin(who.email)
    return completeEmailLogin(challengeId, mailedCode)
  }

  const expectSixRefusalsWithoutLock = async (who: Member, route: (typeof ROUTES)[number], codeFor: () => string) => {
    ctx.session = who
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      const res = await route.post(codeFor())
      expect({ attempt, status: res.status, code: ((await res.json()) as { code?: string }).code }).toEqual({ attempt, ...route.refusal })
    }
    expect(await failures(who, 'MFA_FAILED')).toEqual([])
    expect(await lockStatus(who)).toMatchObject({ locked: false, failedAttempts: 0, lockedUntil: null })
    expect(await signIn(who)).toMatchObject({ tenantId: who.tenantId, userId: who.userId })
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-step-up-lockout-secret-0123456789')
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)
    configureAdminAuthBackend({
      db,
      env: totpEnv(),
      otpDeliverer: async ({ code }) => {
        mailedCode = code
      },
    })
  }, 120_000)

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  describe.each(ROUTES)('$path', (route) => {
    it('refuses a member without two-factor the same way six times and leaves sign-in open', async () => {
      await expectSixRefusalsWithoutLock(await newOwner(), route, () => '123456')
    })

    it('treats a set-up that was never confirmed as not enrolled, even for the code it would produce', async () => {
      const who = await newOwner()
      const key = await startEnrolment(who)
      await expectSixRefusalsWithoutLock(who, route, () => computeMerchantTotpCodeAt(key, Date.now()))
    })

    it('still locks a member with a verified authenticator after five wrong codes, and nobody else', async () => {
      const [who, otherTenant] = [await newOwner(), await newOwner()]
      const key = await startEnrolment(who)
      await confirmMerchantTotpFactorInDb(db, { userId: who.userId, code: computeMerchantTotpCodeAt(key, Date.now() - 30_000), env: totpEnv() })

      ctx.session = who
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        expect((await route.post(wrongCode(key))).status, `attempt ${attempt}`).toBe(route.wrongCodeStatus)
      }
      expect(await failures(who, 'MFA_FAILED')).toEqual(Array(5).fill('wrong_totp_code'))
      expect(await lockStatus(who)).toMatchObject({ locked: true, failedAttempts: 5, remainingAttempts: 0 })

      // The sixth carries the right code: a lock that only rejects wrong codes is no lock.
      expect((await route.post(computeMerchantTotpCodeAt(key, Date.now()))).status).toBe(429)
      expect(await signIn(who)).toBeNull()
      expect(await lockStatus(otherTenant)).toMatchObject({ locked: false, failedAttempts: 0 })
    })

    it('still answers a member without two-factor as locked when wrong email codes locked them', async () => {
      const who = await newOwner()
      const { challengeId } = await startEmailLogin(who.email)
      const wrong = mailedCode === '100000' ? '100001' : '100000'
      for (let attempt = 1; attempt <= 5; attempt += 1) expect(await completeEmailLogin(challengeId, wrong)).toBeNull()
      expect(await failures(who, 'LOGIN_FAILED')).toEqual(Array(5).fill('wrong_code'))
      expect((await lockStatus(who)).locked).toBe(true)

      ctx.session = who
      expect((await route.post('123456')).status).toBe(429)
      expect((await lockStatus(who)).locked).toBe(true)
    })
  })
})
