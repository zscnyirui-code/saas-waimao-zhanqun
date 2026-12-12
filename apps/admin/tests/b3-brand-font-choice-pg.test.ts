// B3-05: real tenant-scoped store at the merchant's font choice entry point.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PUT } from '../src/app/api/company/brand/fonts/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const site = 'https://merchant.example.test'
const entry = site + '/api/company/brand/fonts'
const selected = { heading: 'noto-serif', body: 'inter' }
const swap = { heading: 'inter', body: 'noto-serif' }
const color = { primary: '#123456' }
const makeBody = (expectedFonts: unknown, fonts: unknown) => ({ expectedFonts, fonts })
const send = (input: unknown, origin: string | null = site) =>
  PUT(new Request(entry, { method: 'PUT', headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) }, body: JSON.stringify(input) }))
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
async function make(role = 'OWNER', tokens: unknown = { color }, brand = true) {
  const tenantId = randomUUID(),
    userId = randomUUID(),
    logoId = randomUUID(),
    session = { tenantId, userId }
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES($1,$2,'Fixture','样例','SG','lighting','1.0')",
      [tenantId, 'fonts-' + tenantId.slice(0, 12)],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Member')", [userId, userId + '@example.test'])
    await tx.query('INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,$3)', [tenantId, userId, role])
    if (brand) {
      await tx.query(
        "INSERT INTO asset(tenant_id,id,kind,origin,storage_key,mime_type,size_bytes,sha256,width,height) VALUES($1,$2,'IMAGE','UPLOADED',$3,'image/png',128,repeat('b',64),300,200)",
        [tenantId, logoId, 'test/logo-' + logoId],
      )
      await tx.query("INSERT INTO brand(tenant_id,logo_asset_id,design_tokens,tone) VALUES($1,$2,$3::jsonb,'TECHNICAL')", [
        tenantId,
        logoId,
        JSON.stringify(tokens),
      ])
    }
  })
  const read = () =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query('SELECT design_tokens,logo_asset_id,tone FROM brand WHERE tenant_id=$1', [tenantId])).rows[0]
    })
  const audit = () =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query("SELECT actor_id,actor_type,metadata FROM audit_log WHERE tenant_id=$1 AND action='brand.fonts.set' ORDER BY created_at,id", [tenantId])
      ).rows
    })
  return { session, logoId, read, audit }
}
describe('B3-05 stored merchant brand font choice', () => {
  it('stores independent heading/body from the self-hosted font set without altering other brand or tenant data', async () => {
    const mine = await make('EDITOR'),
      peer = await make('OWNER', { color, font: { heading: 'system', body: 'system' } })
    const untouched = await peer.read()
    currentSession.mockResolvedValue(mine.session)
    const r = await send(makeBody(null, selected))
    expect(r.status).toBe(200)
    expect(r.headers.get('cache-control')).toBe('private, no-store')
    expect(await r.json()).toEqual({ fonts: selected, changed: true })
    expect(await mine.read()).toEqual({ design_tokens: { color, font: selected }, logo_asset_id: mine.logoId, tone: 'TECHNICAL' })
    expect(await peer.read()).toEqual(untouched)
    expect(await peer.audit()).toEqual([])
    expect(await mine.audit()).toMatchObject([{ actor_id: mine.session.userId, actor_type: 'USER' }])
    expect(JSON.stringify(await mine.audit())).not.toContain(color.primary)
  })
  it('accepts every canonical self-hosted family, handles an observed partial pair, and avoids duplicate audit for replay', async () => {
    const f = await make('EDITOR', { color, font: { body: 'source-sans' } })
    currentSession.mockResolvedValue(f.session)
    let expected: object = { body: 'source-sans' }
    const families = ['system', 'inter', 'noto-sans', 'noto-serif', 'source-sans', 'ibm-plex-sans', 'manrope']
    for (const [i, heading] of families.entries()) {
      const target = { heading, body: families[(i + 2) % families.length] }
      const body = makeBody(expected, target)
      expect(await (await send(body)).json()).toEqual({ fonts: target, changed: true })
      expect(await (await send(body)).json()).toEqual({ fonts: target, changed: false })
      expected = target
    }
    expect(await f.audit()).toHaveLength(families.length)
    expect(await f.read()).toMatchObject({ design_tokens: { color, font: expected } })
  })
  it('rejects non-font names, remote URLs, malformed pairs and tenant injection without writing', async () => {
    const f = await make()
    currentSession.mockResolvedValue(f.session)
    for (const input of [
      makeBody(null, { heading: 'https://fonts.example.test/font.woff', body: 'inter' }),
      makeBody(null, { heading: 'Comic Sans MS', body: 'inter' }),
      makeBody(null, { body: 'inter' }),
      makeBody(null, { ...selected, baseSize: 18 }),
      makeBody({ heading: 'unknown' }, selected),
      { ...makeBody(null, selected), tenantId: randomUUID() },
    ]) {
      const r = await send(input)
      expect(r.status).toBe(400)
      expect(await r.json()).toEqual({ code: 'invalid_input' })
    }
    for (const origin of [null, 'https://other.example.test']) expect((await send(makeBody(null, selected), origin)).status).toBe(403)
    expect(await f.read()).toMatchObject({ design_tokens: { color } })
    expect(await f.audit()).toEqual([])
  })
  it('requires active tenant membership with write permission, and does not manufacture a missing brand', async () => {
    currentSession.mockResolvedValue(null)
    expect((await send(makeBody(null, selected))).status).toBe(401)
    const owner = await make(),
      view = await make('VIEWER'),
      sales = await make('SALES'),
      suspended = await make('EDITOR'),
      missing = await make('OWNER', {}, false)
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE tenant_id=$1 AND user_id=$2", [
        suspended.session.tenantId,
        suspended.session.userId,
      ])
    })
    for (const session of [view.session, sales.session, suspended.session, { ...owner.session, userId: view.session.userId }]) {
      currentSession.mockResolvedValue(session)
      expect((await send(makeBody(null, selected))).status).toBe(403)
    }
    currentSession.mockResolvedValue(missing.session)
    expect((await send(makeBody(null, selected))).status).toBe(404)
    expect(await missing.read()).toBeUndefined()
    expect(await view.audit()).toEqual([])
  })
  it('different concurrent updates of one observed pair cannot both win; stale and malformed stored pairs are not silently replaced', async () => {
    const f = await make('OWNER', { color, font: selected })
    currentSession.mockResolvedValue(f.session)
    const next = { heading: 'manrope', body: 'source-sans' }
    const results = await Promise.all([send(makeBody(selected, swap)), send(makeBody(selected, next))])
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
    expect(await f.audit()).toHaveLength(1)
    const bad = { color, font: { body: 'missing-font' } }
    const legacy = await make('OWNER', bad)
    currentSession.mockResolvedValue(legacy.session)
    expect((await send(makeBody(null, selected))).status).toBe(409)
    expect(await legacy.read()).toMatchObject({ design_tokens: bad })
  })
  it('rolls back a brand write if the change audit cannot be stored, and hides service details', async () => {
    const f = await make()
    currentSession.mockResolvedValue(f.session)
    await t.admin.exec(
      `ALTER TABLE audit_log ADD CONSTRAINT test_b3_write_font_audit CHECK(tenant_id <> '${f.session.tenantId}'::uuid OR action <> 'brand.fonts.set') NOT VALID`,
    )
    try {
      const r = await send(makeBody(null, selected))
      expect(r.status).toBe(503)
      expect(await r.json()).toEqual({ code: 'external_unavailable' })
      expect(r.headers.get('cache-control')).toBe('private, no-store')
      expect(await f.read()).toMatchObject({ design_tokens: { color } })
    } finally {
      await t.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT test_b3_write_font_audit')
    }
  })
})
