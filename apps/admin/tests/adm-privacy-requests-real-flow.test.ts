// #107 /settings/privacy-dsar: a member files requests and reads them back; export and erasure need the authenticator
// code; erasure is owner only. Real route handlers, migrations and `admin` database entry; only the session is supplied.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import {
  computeMerchantTotpCodeAt,
  confirmMerchantTotpFactorInDb,
  enrollMerchantTotpFactorInDb,
} from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { GET as detail } from '@/app/api/privacy/requests/[requestId]/route'
import { POST as create, GET as list } from '@/app/api/privacy/requests/route'
import { totpEnv } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `a1070000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER, SALES, OUTSIDER] = [uid(1), uid(2), uid(11), uid(12), uid(13)]
const as = (userId: string, tenantId = A) => {
  ctx.session = { tenantId, userId }
}
const post = (body: unknown) =>
  create(
    new Request(`${ORIGIN}/api/privacy/requests`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
const listed = async () => (await (await list()).json()) as { actorRole: string; requests: { id: string; kind: string; status: string; note: string }[] }

describe('#107 data subject requests', () => {
  let tdb: TestDb
  beforeAll(async () => {
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [id, slug] of [
        [A, 'acme'],
        [B, 'other'],
      ]) {
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [id, slug],
        )
      }
      for (const [id, tenant, role] of [
        [OWNER, A, 'OWNER'],
        [SALES, A, 'SALES'],
        [OUTSIDER, B, 'OWNER'],
      ]) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [id, `${id}@t.test`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, id, role])
      }
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('stores a request and shows it only to the member who filed it', async () => {
    as(SALES)
    expect((await post({ kind: 'rectification', targetField: 'name', proposedCorrection: 'Lee' })).status).toBe(201)
    const mine = await listed()
    expect(mine).toMatchObject({ actorRole: 'sales', requests: [{ kind: 'rectification', status: 'pending', note: 'name: Lee' }] })
    const id = mine.requests[0]?.id ?? ''
    const read = () => detail(new Request(`${ORIGIN}/x`), { params: Promise.resolve({ requestId: id }) })
    expect((await read()).status).toBe(200)
    for (const [user, tenant] of [
      [OWNER, A],
      [OUTSIDER, B],
    ] as const) {
      as(user, tenant)
      expect((await listed()).requests).toEqual([])
      expect((await read()).status).toBe(404)
    }
  })

  it('lets only the owner ask for erasure, and only with a current authenticator code', async () => {
    const erase = (stepUpCode: string) => post({ kind: 'erasure', reason: 'closing', recoveryWindowDays: 90, stepUpCode })
    as(OWNER)
    expect(await (await erase('123456')).json()).toEqual({ code: 'two_factor_required' })

    const db = createEntryDb(tdb.appDriver, 'admin')
    let code = ''
    for (const userId of [OWNER, SALES]) {
      const { base32Key } = await enrollMerchantTotpFactorInDb(db, { userId, accountEmail: `${userId}@t.test`, env: totpEnv() })
      const before = computeMerchantTotpCodeAt(base32Key, Date.now() - 30_000)
      await confirmMerchantTotpFactorInDb(db, { userId, code: before, env: totpEnv() })
      code = computeMerchantTotpCodeAt(base32Key)
      as(userId)
      const wrong = code === '000000' ? '111111' : '000000'
      expect((await erase(wrong)).status).toBe(401)
      expect((await erase(code)).status).toBe(userId === OWNER ? 201 : 403)
    }
    as(OWNER)
    expect((await listed()).requests).toMatchObject([{ kind: 'erasure', note: 'closing' }])
  })
})
