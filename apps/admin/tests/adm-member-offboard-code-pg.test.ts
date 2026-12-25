import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import {
  computeMerchantTotpCodeAt,
  confirmMerchantTotpFactorInDb,
  enrollMerchantTotpFactorInDb,
} from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

const mockGetDb = vi.fn()
const mockCurrentSession = vi.fn()
vi.mock('@/server/db', () => ({ getDb: () => mockGetDb() }))
vi.mock('@/server/session', () => ({ currentSession: () => mockCurrentSession(), requireSession: () => mockCurrentSession() }))

import { POST as postOffboard } from '@/app/api/members/[memberId]/offboard/route'
import { totpEnv } from '@/server/auth'

const ORIGIN = 'https://admin.zhanqun.test'

describe('offboarding needs the two-factor code of an owner who has it on (real PGlite)', () => {
  let tdb: TestDb
  const ids = { tenant: '', owner: '', ownerMember: '', salesMember: '' }

  beforeAll(async () => {
    tdb = await createTestDb()
    process.env.DATABASE_URL = 'postgresql://local-pglite/test'
    process.env.SESSION_SECRET = 'test-only-session-material-0123456789'
    await tdb.db.asPlatform({ staffId: '00000000-0000-4000-8000-000000000000', reason: 'seed offboard archive test' }, async (tx) => {
      const id = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(sql, params)).rows[0]?.id ?? ''
      const pack = (await tx.query<{ pack_code: string; version: string }>('SELECT pack_code, version FROM pack_version LIMIT 1')).rows[0]
      ids.tenant = await id(
        "INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ('arch-a', 'Arch Co', '甲', 'MY', $1, $2, 'ACTIVE') RETURNING id::text AS id",
        [pack?.pack_code, pack?.version],
      )
      const user = (email: string, name: string) => id('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id::text AS id', [email, name])
      const member = (uid: string, role: string) =>
        id("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE') RETURNING id::text AS id", [
          ids.tenant,
          uid,
          role,
        ])
      ids.owner = await user('owner@arch.test', 'Alice Owner')
      ids.ownerMember = await member(ids.owner, 'OWNER')
      const sales = await user('sales@arch.test', 'Carol Sales')
      ids.salesMember = await member(sales, 'SALES')
      await tx.query("INSERT INTO inquiry (tenant_id, channel, subject, message, assignee_id) VALUES ($1::uuid, 'MANUAL', 'Pumps', 'Need pumps', $2::uuid)", [
        ids.tenant,
        sales,
      ])
    })
    mockGetDb.mockReturnValue(createEntryDb(tdb.appDriver, 'admin'))
    mockCurrentSession.mockResolvedValue({ tenantId: ids.tenant, userId: ids.owner })
  })

  afterAll(async () => {
    await tdb.close()
  })

  const offboard = (verificationCode: string) =>
    postOffboard(
      new Request(`${ORIGIN}/api/members/${ids.salesMember}/offboard`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ assigneeMemberId: ids.ownerMember, expectedVersion: 1, verificationCode, preserveFirstResponseDeadline: true }),
      }),
      { params: Promise.resolve({ memberId: ids.salesMember }) },
    )

  const salesStatus = async () =>
    (
      await tdb.db.asPlatform({ staffId: '00000000-0000-4000-8000-000000000000', reason: 'read offboard result' }, (tx) =>
        tx.query<{ status: string }>('SELECT status FROM membership WHERE id = $1::uuid', [ids.salesMember]),
      )
    ).rows[0]?.status

  it('refuses a wrong, a reused and an expired code, locks after repeated failures, then accepts nothing changed until a good code', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const db = createEntryDb(tdb.appDriver, 'admin')
    const setup = await enrollMerchantTotpFactorInDb(db, { userId: ids.owner, accountEmail: 'owner@arch.test', env: totpEnv() })
    const codeAt = (offsetMs = 0) => computeMerchantTotpCodeAt(setup.base32Key, Date.now() + offsetMs)
    const used = codeAt()
    await confirmMerchantTotpFactorInDb(db, { userId: ids.owner, code: used, env: totpEnv() })

    expect((await offboard(used)).status).toBe(401) // reused
    expect((await offboard(codeAt(-600_000))).status).toBe(401) // expired
    expect((await offboard(codeAt() === '000000' ? '111111' : '000000')).status).toBe(401) // wrong
    expect((await offboard('')).status).toBe(400)
    expect(await salesStatus()).toBe('ACTIVE')

    let last = 0
    for (let i = 0; i < 6 && last !== 429; i++) last = (await offboard(codeAt(-600_000))).status
    expect(last).toBe(429)
    expect(await salesStatus()).toBe('ACTIVE')

    vi.setSystemTime(Date.now() + 16 * 60_000)
    expect((await offboard(codeAt())).status).toBe(200)
    expect(await salesStatus()).toBe('SUSPENDED')
    vi.useRealTimers()
  })
})
