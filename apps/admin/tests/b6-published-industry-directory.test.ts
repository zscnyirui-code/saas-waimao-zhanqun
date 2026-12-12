// B6-01: operator-facing directory through the real Next handler and a migrated member-role database.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../src/app/api/merchant/industry-packs/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const u = (n: number) => `b6010000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [shop, pinned, paused] = [u(1), u(2), u(3)]
const [viewer, sales, former, stranger] = [u(11), u(12), u(13), u(14)]
const pack = (code: string) => ({ code, names: { en: `EN ${code}`, 'zh-CN': `中 ${code}` } })
const url = 'https://admin.example.test/api/merchant/industry-packs'
const get = (search = '') => GET(new Request(url + search))
let t: TestDb
beforeAll(async () => {
  t = await createTestDb()
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
      ('${shop}','b6-dir-new','New','New','SG',NULL,NULL,'ONBOARDING'),
      ('${pinned}','b6-dir-existing','Existing','Existing','SG','lighting','1.0','ACTIVE'),
      ('${paused}','b6-dir-paused','Paused','Paused','SG','lighting','1.0','SUSPENDED');
    INSERT INTO user_account(id,email,display_name) VALUES
      ('${viewer}','b6-directory-viewer@example.test','V'),('${sales}','b6-directory-sales@example.test','S'),
      ('${former}','b6-directory-former@example.test','F'),('${stranger}','b6-directory-stranger@example.test','N');
    INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES
      ('${shop}','${viewer}','VIEWER','ACTIVE',NULL),('${pinned}','${viewer}','VIEWER','ACTIVE',NULL),
      ('${paused}','${viewer}','VIEWER','ACTIVE',NULL),('${shop}','${sales}','SALES','ACTIVE',NULL),
      ('${shop}','${former}','EDITOR','SUSPENDED',now());
    INSERT INTO industry_pack (code,names,enabled)
    SELECT k, jsonb_build_object('en','EN ' || k,'zh-CN','中 ' || k,'fr','Non-projected'), k <> 'aa_disabled'
      FROM (SELECT unnest(ARRAY['aa_aa','aa_bb','aa_cc','aa_draft','aa_retired','aa_noversion','aa_disabled']) k
        UNION ALL SELECT 'zz_dir' || lpad(n::text,2,'0') FROM generate_series(1,22)n) x;
    INSERT INTO pack_version(pack_id,version)
      SELECT id,'1.0' FROM industry_pack WHERE (code LIKE 'aa_%' OR code LIKE 'zz_dir%') AND code <> 'aa_noversion';
    INSERT INTO pack_version(pack_id,version) SELECT id,'2.0' FROM industry_pack WHERE code='aa_aa';
    UPDATE pack_version SET status='PUBLISHED',published_at=now(),changelog='{"en":"Private editorial detail"}'
       WHERE (pack_code LIKE 'aa_%' OR pack_code LIKE 'zz_dir%') AND pack_code <> 'aa_draft';
    UPDATE pack_version SET status='RETIRED' WHERE pack_code='aa_retired';
    RESET ROLE;
  `)
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset().mockResolvedValue({ tenantId: shop, userId: viewer })
  getDb.mockReset().mockResolvedValue(t.db)
})
async function responseError(res: Response, status: number, code: string) {
  expect(res.status).toBe(status)
  expect(res.headers.get('cache-control')).toContain('private')
  expect(res.headers.get('cache-control')).toContain('no-store')
  expect(await res.json()).toEqual({ code })
}
describe('B6-01 published industry options', () => {
  it('lists eligible options once each before initial selection, with safe names only and stable cursor', async () => {
    const asTenant = vi.fn(t.db.asTenant.bind(t.db))
    getDb.mockResolvedValue({ asTenant })
    const r = await get('?limit=2')
    expect(r.status).toBe(200)
    expect(r.headers.get('cache-control')).toContain('private')
    expect(r.headers.get('cache-control')).toContain('no-store')
    expect(await r.json()).toEqual({ packs: [pack('aa_aa'), pack('aa_bb')], nextCursor: 'aa_bb' })
    expect(asTenant.mock.calls[0]?.[0]).toMatchObject({ tenantId: shop, userId: viewer, actor: 'MEMBER', readOnly: true })
    const following = await (await get('?after=aa_bb&limit=1')).json()
    expect(following).toEqual({ packs: [pack('aa_cc')], nextCursor: 'aa_cc' })
  })
  it('does not expose disabled, draft-only, retired-only or versionless entries, or restrict the directory to the current pin', async () => {
    const first = await (await get('?limit=100')).json()
    for (const k of ['aa_draft', 'aa_retired', 'aa_noversion', 'aa_disabled']) expect(first.packs.map((v: { code: string }) => v.code)).not.toContain(k)
    currentSession.mockResolvedValue({ tenantId: pinned, userId: viewer })
    expect(await (await get('?limit=100')).json()).toEqual(first)
    const state = await t.db.asTenant({ tenantId: shop, userId: viewer, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query('SELECT industry_pack,industry_pack_version FROM tenant'),
    )
    expect(state.rows).toEqual([{ industry_pack: null, industry_pack_version: null }])
  })
  it('defaults to 20 and terminates the cursor on exact-size final and empty pages', async () => {
    const first = await (await get()).json()
    expect(first.packs).toHaveLength(20)
    expect(first.nextCursor).toBe(first.packs.at(-1).code)
    expect(await (await get('?after=zz_dir20&limit=2')).json()).toEqual({ packs: [pack('zz_dir21'), pack('zz_dir22')], nextCursor: null })
    expect(await (await get('?after=zzzzzz')).json()).toEqual({ packs: [], nextCursor: null })
  })
  it.each(['?limit=0', '?limit=101', '?limit=1.5', '?after=NOT-CODE', '?after=', '?other=1'])('rejects invalid paging %s', async (s) => {
    await responseError(await get(s), 400, 'invalid_input')
  })
  it('requires an authenticated session before database access', async () => {
    currentSession.mockResolvedValue(null)
    await responseError(await get(), 401, 'unauthenticated')
    expect(getDb).not.toHaveBeenCalled()
  })
  it.each([
    ['sales', shop, sales],
    ['suspended member', shop, former],
    ['nonmember', shop, stranger],
    ['suspended tenant', paused, viewer],
  ])('rejects %s from canonical membership', async (_, tenantId, userId) => {
    currentSession.mockResolvedValue({ tenantId, userId, role: 'OWNER' })
    await responseError(await get(), 403, 'forbidden')
  })
  it('does not disclose infrastructure details', async () => {
    getDb.mockRejectedValue(new Error('private synthetic db detail'))
    await responseError(await get(), 503, 'external_unavailable')
  })
})
