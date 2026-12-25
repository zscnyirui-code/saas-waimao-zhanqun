// Track 2 #104 /settings/ownership: owner starts with a second factor, recipient accepts, roles swap after the cooling-off.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import {
  computeMerchantTotpCodeAt,
  confirmMerchantTotpFactorInDb,
  enrollMerchantTotpFactorInDb,
} from '../../../packages/db-repositories/src/merchant-auth-pg.ts'
import { DELETE, GET, POST, PUT } from '../src/app/api/ownership-transfers/route'
import { totpEnv } from '../src/server/auth'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

const id = (n: number) => `a5104000-0000-4000-8000-${String(n).padStart(12, '0')}`
const owner = { tenantId: id(1), userId: id(11) }
const sales = { tenantId: id(1), userId: id(12) }
const otherOwner = { tenantId: id(2), userId: id(21) }
const salesMember = id(112)
const ORIGIN = 'https://admin.neutral-host.test'

describe('#104 ownership transfer', () => {
  let fx: TestDb
  let key = ''

  const call = async (who: typeof owner, handler: (r: Request) => Promise<Response>, body: unknown, method = 'POST') => {
    ctx.session = who
    return handler(
      new Request(`${ORIGIN}/api/ownership-transfers`, {
        method,
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
  }
  const state = async (who: typeof owner) => {
    ctx.session = who
    return (await GET()).json()
  }
  const platform = (sql: string, params: unknown[] = []) =>
    fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query(sql, params)).rows
    })
  const roles = () => platform('SELECT user_id::text AS u, role FROM membership WHERE tenant_id = $1 ORDER BY user_id', [owner.tenantId])
  const code = () => {
    vi.setSystemTime(Date.now() + 31_000)
    return computeMerchantTotpCodeAt(key, Date.now())
  }

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-ownership-secret-0123456789')
    fx = await createTestDb()
    const db = createEntryDb(fx.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)
    for (const [s, slug, role, member] of [
      [owner, 'own-a', 'OWNER', id(111)],
      [sales, 'own-s', 'SALES', salesMember],
      [otherOwner, 'own-b', 'OWNER', id(121)],
    ] as const) {
      await platform(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,$2,$2,'SG','lighting','1.0','ACTIVE') ON CONFLICT (id) DO NOTHING",
        [s.tenantId, slug],
      )
      await platform('INSERT INTO user_account(id,email,display_name) VALUES($1,$2,$3)', [s.userId, `${slug}@example.test`, slug])
      await platform("INSERT INTO membership(id,tenant_id,user_id,role,status) VALUES($1,$2,$3,$4,'ACTIVE')", [member, s.tenantId, s.userId, role])
    }
    const enrolled = await enrollMerchantTotpFactorInDb(db, { userId: owner.userId, accountEmail: 'own-a@example.test', env: totpEnv() })
    key = enrolled.base32Key
    await confirmMerchantTotpFactorInDb(db, { userId: owner.userId, code: computeMerchantTotpCodeAt(key, Date.now()), env: totpEnv() })
  }, 180_000)
  afterAll(() => fx?.close())

  it('owner only, second factor, recipient accepts, cooling-off, then roles swap', async () => {
    expect((await call(sales, POST, { toUserId: id(111), totpCode: '000000', riskAccepted: true })).status).toBe(400)
    expect((await call(owner, POST, { toUserId: salesMember, totpCode: '000000', riskAccepted: true })).status).toBe(400)
    expect((await call(owner, POST, { toUserId: id(121), totpCode: code(), riskAccepted: true })).status).toBe(404)
    const started = await call(owner, POST, { toUserId: salesMember, totpCode: code(), riskAccepted: true })
    expect(started.status).toBe(201)
    const transferId = (await started.json()).transfer.id as string

    expect((await state(otherOwner)).transfer).toBeNull()
    expect((await call(otherOwner, DELETE, { transferId }, 'DELETE')).status).toBe(404)
    expect((await call(owner, PUT, { transferId }, 'PUT')).status).toBe(404)
    expect((await state(sales)).incoming.status).toBe('PENDING')
    expect((await call(sales, PUT, { transferId }, 'PUT')).status).toBe(204)
    expect((await state(owner)).transfer.status).toBe('COOLING_OFF')
    expect(await roles()).toEqual([
      { u: owner.userId, role: 'OWNER' },
      { u: sales.userId, role: 'SALES' },
    ])

    // move the database window into the past instead of waiting 24 hours
    await fx.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE ownership_transfer DISABLE TRIGGER ownership_transfer_guard')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE ownership_transfer SET cooling_off_started_at = now() - interval '25 hours', cooling_off_until = now() - interval '1 hour'")
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE ownership_transfer ENABLE TRIGGER ownership_transfer_guard')
    })
    expect((await state(sales)).actorRole).toBe('OWNER')
    expect(await roles()).toEqual([
      { u: owner.userId, role: 'ADMIN' },
      { u: sales.userId, role: 'OWNER' },
    ])
    expect(await platform('SELECT role FROM membership WHERE tenant_id = $1', [otherOwner.tenantId])).toEqual([{ role: 'OWNER' }])
  })
})
