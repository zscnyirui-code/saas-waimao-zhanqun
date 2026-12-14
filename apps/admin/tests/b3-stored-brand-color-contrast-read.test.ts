// B3-05: report only what can be measured from the merchant's stored brand overrides.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../src/app/api/company/brand/color-contrast/route'

const { getDb, currentSession } = vi.hoisted(() => ({ getDb: vi.fn(), currentSession: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/session', () => ({ currentSession }))
const url = 'https://admin.example.test/api/company/brand/color-contrast'
const read = (query = '') => GET(new Request(url + query))
const pairs = ['text/background', 'text/surface', 'textMuted/background', 'textMuted/surface', 'onPrimary/primary', 'onAccent/accent']
const empty = pairs.map((pair) => ({ pair, status: 'unavailable', ratio: null }))
let t: TestDb
beforeAll(async () => {
  t = await createTestDb()
}, 120000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  getDb.mockReset().mockResolvedValue(t.db)
  currentSession.mockReset()
})
async function setup(tokens: unknown, role = 'VIEWER', brand = true) {
  const tenantId = randomUUID()
  const userId = randomUUID()
  const session = { tenantId, userId }
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES($1,$2,'Fixture','示例','SG','lighting','1.0')",
      [tenantId, `colors-${tenantId.slice(0, 10)}`],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Member')", [userId, `${userId}@example.test`])
    await tx.query('INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,$3)', [tenantId, userId, role])
    if (brand) await tx.query('INSERT INTO brand(tenant_id,design_tokens) VALUES($1,$2::jsonb)', [tenantId, JSON.stringify(tokens)])
  })
  return session
}
const noStore = (r: Response) => expect(r.headers.get('cache-control')).toBe('private, no-store')
describe('B3-05 stored brand color pair inspection', () => {
  it('uses only stored values for the six defined pairs and returns only pair/status/truncated ratio', async () => {
    const s = await setup({
      color: {
        text: '#000000',
        background: '#FFFFFF',
        surface: '#000000',
        textMuted: '#7c7577',
        onPrimary: '#FFFFFF',
        primary: '#000000',
        onAccent: '#FFFFFF',
        accent: '#FFFFFF',
        border: '#123456',
      },
      other: 'private-token-data',
    })
    currentSession.mockResolvedValue(s)
    const r = await read()
    expect(r.status).toBe(200)
    noStore(r)
    // #7c7577 on white = 4.498796..., which cannot be rounded up to a pass.
    expect(await r.json()).toEqual({
      required: 4.5,
      pairs: [
        { pair: pairs[0], status: 'pass', ratio: 21 },
        { pair: pairs[1], status: 'fail', ratio: 1 },
        { pair: pairs[2], status: 'fail', ratio: 4.49 },
        { pair: pairs[3], status: 'pass', ratio: 4.66 },
        { pair: pairs[4], status: 'pass', ratio: 21 },
        { pair: pairs[5], status: 'fail', ratio: 1 },
      ],
    })
  })
  it('does not invent theme defaults and does not treat malformed values as measured failures', async () => {
    for (const tokens of [
      {},
      { color: null },
      { color: ['#000000', '#FFFFFF'] },
      {
        color: {
          text: '#00000g',
          textMuted: 123,
          background: '#ffffff',
          surface: '#fff',
          onPrimary: null,
          primary: '#000000',
          onAccent: { hex: '#000000' },
          accent: '#ffffff',
        },
      },
    ]) {
      currentSession.mockResolvedValue(await setup(tokens))
      const r = await read()
      expect(r.status).toBe(200)
      expect(await r.json()).toEqual({ required: 4.5, pairs: empty })
    }
    const one = await setup({ color: { text: '#000000', background: '#FFFFFF' } })
    currentSession.mockResolvedValue(one)
    expect(await (await read()).json()).toEqual({ required: 4.5, pairs: [{ pair: pairs[0], status: 'pass', ratio: 21 }, ...empty.slice(1)] })
  })
  it('uses only current tenant, allows reader roles and refuses tenants without a brand row', async () => {
    const own = await setup({ color: { onPrimary: '#ffffff', primary: '#000000' } }, 'SALES')
    const none = await setup({}, 'OWNER', false)
    currentSession.mockResolvedValue(own)
    expect((await read()).status).toBe(200)
    currentSession.mockResolvedValue(none)
    const r = await read()
    expect(r.status).toBe(404)
    noStore(r)
    currentSession.mockResolvedValue({ ...own, userId: none.userId })
    const denied = await read()
    expect(denied.status).toBe(403)
    noStore(denied)
  })
  it('requires authentication, an active member and product.manage read; no DB lookup for query reassignment', async () => {
    currentSession.mockResolvedValue(null)
    expect((await read()).status).toBe(401)
    const no = await setup({}, 'FINANCE')
    const inactive = await setup({}, 'EDITOR')
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE tenant_id=$1 AND user_id=$2", [inactive.tenantId, inactive.userId])
    })
    currentSession.mockResolvedValue(no)
    expect((await read(`?tenantId=${inactive.tenantId}`)).status).toBe(400)
    expect(getDb).not.toHaveBeenCalled()
    for (const s of [no, inactive]) {
      currentSession.mockResolvedValue(s)
      const r = await read()
      expect(r.status).toBe(403)
      noStore(r)
    }
  })
  it('runs in the normal member read-only transaction and makes no change on repeat reads', async () => {
    const s = await setup({ color: { text: '#111111', surface: '#eeeeee' } })
    currentSession.mockResolvedValue(s)
    const snapshot = async () =>
      t.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        return (await tx.query('SELECT design_tokens,updated_at FROM brand WHERE tenant_id=$1', [s.tenantId])).rows
      })
    const before = await snapshot()
    const asTenant = vi.fn(t.db.asTenant.bind(t.db))
    getDb.mockResolvedValue({ asTenant })
    for (let i = 0; i < 2; i++) expect((await read()).status).toBe(200)
    expect(asTenant.mock.calls[0]?.[0]).toMatchObject({ ...s, actor: 'MEMBER', readOnly: true })
    expect(await snapshot()).toEqual(before)
  })
  it('gives only a safe private response when storage is unavailable', async () => {
    currentSession.mockResolvedValue({ tenantId: randomUUID(), userId: randomUUID() })
    getDb.mockRejectedValue(new Error('private stored color'))
    const r = await read()
    expect(r.status).toBe(503)
    noStore(r)
    expect(await r.json()).toEqual({ code: 'external_unavailable' })
  })
})
