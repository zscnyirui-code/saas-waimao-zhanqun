// B6-13: independently exercise the merchant GET with actual migrated tables and MEMBER permissions.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../src/app/api/merchant/industry-pack/content-pillars/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
let t: TestDb
beforeAll(async () => {
  t = await createTestDb()
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(t.db)
})
const read = (query = '') => GET(new Request('https://merchant.example.test/api/merchant/industry-pack/content-pillars' + query))
const pillar = (code: string) => ({ code, labels: { 'zh-CN': '标签 ' + code, en: 'Label ' + code } })
const fixturePillars = [pillar('z_last_code'), pillar('a_first_code')]
async function makePack() {
  const pack = 'pin_' + randomUUID().slice(0, 8)
  const id = randomUUID()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query('INSERT INTO industry_pack(id,code,names) VALUES($1,$2,$3::jsonb)', [id, pack, JSON.stringify({ en: 'Fixture', 'zh-CN': '夹具' })])
    for (const [version, status, values] of [
      ['1.0', 'RETIRED', fixturePillars.map((p) => ({ ...p, internalNote: 'private-operator-note' }))],
      ['2.0', 'PUBLISHED', [pillar('published_two')]],
      ['3.0', 'DRAFT', [pillar('unpublished_draft')]],
      ['4.0', 'PUBLISHED', null],
    ] as const) {
      await tx.query(`INSERT INTO pack_version(pack_id,version,changelog,content_pillars) VALUES($1,$2,$3::jsonb,$4::jsonb)`, [
        id,
        version,
        JSON.stringify({ en: 'Private editorial changelog' }),
        values === null ? null : JSON.stringify(values),
      ])
      if (status !== 'DRAFT') await tx.query("UPDATE pack_version SET status='PUBLISHED',published_at=now() WHERE pack_id=$1 AND version=$2", [id, version])
      if (status === 'RETIRED') await tx.query("UPDATE pack_version SET status='RETIRED' WHERE pack_id=$1 AND version=$2", [id, version])
    }
  })
  return pack
}
async function member(pack: string, version: string, role = 'VIEWER') {
  const tenantId = randomUUID(),
    userId = randomUUID()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES($1,$2,'Fixture','Fixture','VN',$3,$4)`,
      [tenantId, 'pillar-' + tenantId.slice(0, 12), pack, version],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Reader')", [userId, userId + '@example.test'])
    await tx.query('INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,$3)', [tenantId, userId, role])
  })
  return { tenantId, userId }
}
function privateResponse(res: Response) {
  expect(res.headers.get('cache-control')).toContain('private')
  expect(res.headers.get('cache-control')).toContain('no-store')
}
describe('B6 stored, pinned merchant content pillars', () => {
  it('returns only the stored, ordered codes and localized labels from a retired pin, not the latest publish nor operator metadata', async () => {
    currentSession.mockResolvedValue(await member(await makePack(), '1.0'))
    for (let i = 0; i < 2; i++) {
      const res = await read()
      privateResponse(res)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ pillars: fixturePillars })
    }
  })
  it('resolves a different active tenant’s published pin with no cross-tenant carryover and ignores or rejects caller-selected scope', async () => {
    const pack = await makePack(),
      old = await member(pack, '1.0'),
      next = await member(pack, '2.0')
    currentSession.mockResolvedValue(next)
    expect(await (await read()).json()).toEqual({ pillars: [pillar('published_two')] })
    const res = await read('?tenantId=' + old.tenantId + '&packVersion=1.0')
    privateResponse(res)
    if (res.status === 400) {
      expect(await res.json()).toEqual({ code: 'invalid_input' })
    } else {
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ pillars: [pillar('published_two')] })
    }
  })
  it('never treats draft data or null pillar data as availability; neither falls back to a different version', async () => {
    const pack = await makePack()
    for (const version of ['3.0', '4.0']) {
      currentSession.mockResolvedValue(await member(pack, version))
      const res = await read()
      privateResponse(res)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ pillars: [] })
    }
  })
  it('checks fact.manage at read level and refuses missing membership or suspended members even with a known tenant ID', async () => {
    const pack = await makePack(),
      viewer = await member(pack, '2.0'),
      sales = await member(pack, '1.0', 'SALES')
    currentSession.mockResolvedValue(sales)
    expect((await read()).status).toBe(403)
    currentSession.mockResolvedValue({ tenantId: viewer.tenantId, userId: sales.userId })
    const denied = await read()
    privateResponse(denied)
    expect(denied.status).toBe(403)
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE tenant_id=$1 AND user_id=$2", [viewer.tenantId, viewer.userId])
    })
    currentSession.mockResolvedValue(viewer)
    expect((await read()).status).toBe(403)
  })
  it('returns private unauthenticated and sanitized database-unavailable errors without returning any pack or identity metadata', async () => {
    currentSession.mockResolvedValue(null)
    const anon = await read()
    privateResponse(anon)
    expect(anon.status).toBe(401)
    expect(await anon.json()).toEqual({ code: 'unauthenticated' })
    currentSession.mockResolvedValue({ tenantId: randomUUID(), userId: randomUUID() })
    getDb.mockRejectedValue(new Error('sensitive-connection-fixture'))
    const unavailable = await read()
    privateResponse(unavailable)
    expect(unavailable.status).toBe(503)
    expect(await unavailable.json()).toEqual({ code: 'external_unavailable' })
  })
})
