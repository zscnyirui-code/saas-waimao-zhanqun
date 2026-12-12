// B7-02: exercise the actual read endpoint against migrated SQL and real role checks.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../src/app/api/glossary/do-not-translate/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const id = (g: number, n: number) => `b702000${g}-0000-4000-8000-${String(n).padStart(12, '0')}`
const [a, b, c, d] = [1, 2, 3, 4].map((n) => id(1, n)) as [string, string, string, string]
const [editor, viewer, sales, inactive] = [1, 2, 3, 4].map((n) => id(2, n)) as [string, string, string, string]
const pair = 'sourceLocale=zh-CN&targetLocale=en'
const request = (q = pair) => GET(new Request(`https://admin.example.test/api/glossary/do-not-translate?${q}`))
let t: TestDb
async function read(q = pair, status = 200) {
  const response = await request(q)
  expect(response.status).toBe(status)
  expect(response.headers.get('Cache-Control')).toMatch(/private/i)
  expect(response.headers.get('Cache-Control')).toMatch(/no-store/i)
  return response.json()
}
beforeAll(async () => {
  t = await createTestDb()
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
      ('${a}', 'b7-inventory-a', 'Demo A','A','SG','lighting','1.0','ACTIVE'),
      ('${b}', 'b7-inventory-b', 'Demo B','B','SG','lighting','1.0','ONBOARDING'),
      ('${c}', 'b7-inventory-c', 'Demo C','C','SG','lighting','1.0','SUSPENDED'),
      ('${d}', 'b7-inventory-d', 'Demo D','D','SG','lighting','1.0','CLOSED');
    INSERT INTO user_account (id,email,display_name) VALUES
      ('${editor}','b7editor@example.test','Editor'), ('${viewer}','b7viewer@example.test','Viewer'),
      ('${sales}','b7sales@example.test','Sales'), ('${inactive}','b7inactive@example.test','Inactive');
    INSERT INTO membership (tenant_id,user_id,role) VALUES
      ('${a}','${editor}','EDITOR'), ('${b}','${editor}','EDITOR'), ('${c}','${editor}','EDITOR'), ('${d}','${editor}','EDITOR'),
      ('${a}','${viewer}','VIEWER'), ('${a}','${sales}','SALES');
    INSERT INTO membership (tenant_id,user_id,role,status,suspended_at) VALUES ('${a}','${inactive}','EDITOR','SUSPENDED',now());
    INSERT INTO glossary_term (id, tenant_id, source_locale, source_term, locale, target, do_not_translate, origin, note)
      SELECT ('b7020003-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,'${a}','zh-CN','Model '||n,'en','Model '||n,true,
             CASE (n%3) WHEN 1 THEN 'PACK_SEED' WHEN 2 THEN 'FACT' ELSE 'MERCHANT' END,'not part of the inventory'
      FROM generate_series(51,1,-1) n;
    INSERT INTO glossary_term (id,tenant_id,source_locale,source_term,locale,target,do_not_translate) VALUES
      ('${id(4, 1)}','${a}','en','Reverse','zh-CN','Reverse',true),
      ('${id(4, 2)}','${a}','zh-CN','Ordinary','en','Ordinary',false),
      ('${id(4, 3)}','${b}','zh-CN','Tenant B','en','Tenant B',true),
      ('${id(4, 4)}','${a}','zh-CN','Untranslated','en','Different',false),
      ('${id(4, 5)}','${a}','de','Werk','fr','Werk',true);
    RESET ROLE;`)
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset().mockResolvedValue({ tenantId: a, userId: editor })
  getDb.mockReset().mockResolvedValue(t.db)
})
describe('B7-02 stored do-not-translate pair inventory', () => {
  it('returns minimal stored terms of every origin, stable bounded pages and no duplicates', async () => {
    expect(await read()).toEqual({ items: Array.from({ length: 50 }, (_, i) => ({ id: id(3, i + 1), sourceTerm: 'Model ' + (i + 1) })), nextCursor: id(3, 50) })
    expect(await read(pair + '&after=' + id(3, 50))).toEqual({ items: [{ id: id(3, 51), sourceTerm: 'Model 51' }], nextCursor: null })
    expect(await read(pair + '&after=' + id(3, 51))).toEqual({ items: [], nextCursor: null })
    expect(await read(pair + '&after=' + id(3, 1))).toEqual({
      items: Array.from({ length: 50 }, (_, i) => ({ id: id(3, i + 2), sourceTerm: 'Model ' + (i + 2) })),
      nextCursor: null,
    })
  })
  it('uses the ordered pair and actual supported locales, not only open storefront locales', async () => {
    expect(await read('sourceLocale=en&targetLocale=zh-CN')).toEqual({ items: [{ id: id(4, 1), sourceTerm: 'Reverse' }], nextCursor: null })
    expect(await read('sourceLocale=de&targetLocale=fr')).toEqual({ items: [{ id: id(4, 5), sourceTerm: 'Werk' }], nextCursor: null })
    expect(await read('sourceLocale=fr&targetLocale=de')).toEqual({ items: [], nextCursor: null })
  })
  it('scopes to the session tenant including ONBOARDING and honors read-only permission', async () => {
    currentSession.mockResolvedValue({ tenantId: b, userId: editor })
    expect(await read()).toEqual({ items: [{ id: id(4, 3), sourceTerm: 'Tenant B' }], nextCursor: null })
    currentSession.mockResolvedValue({ tenantId: a, userId: viewer })
    expect(await read(pair + '&after=' + id(3, 50))).toEqual({ items: [{ id: id(3, 51), sourceTerm: 'Model 51' }], nextCursor: null })
  })
  it.each([
    [a, sales],
    [a, inactive],
    [b, viewer],
    [c, editor],
    [d, editor],
  ])('denies inactive or unauthorized sessions (%s %s)', async (tenantId, userId) => {
    currentSession.mockResolvedValue({ tenantId, userId })
    expect(await read(pair, 403)).not.toHaveProperty('items')
  })
  it('requires a session', async () => {
    currentSession.mockResolvedValue(null)
    expect(await read(pair, 401)).not.toHaveProperty('items')
  })
  it.each([
    '',
    'sourceLocale=en',
    'targetLocale=en',
    'sourceLocale=en&targetLocale=en',
    'sourceLocale=invalid&targetLocale=en',
    'sourceLocale=zh-CN&targetLocale=XX',
    pair + '&sourceLocale=en',
    pair + '&targetLocale=en',
    pair + '&after=broken',
    pair + '&after=' + id(3, 1) + '&after=' + id(3, 1),
    pair + '&tenantId=' + b,
    pair + '&limit=10',
  ])('rejects malformed, ambiguous and overriding parameters (%s)', async (q) => {
    expect(await read(q, 400)).not.toHaveProperty('items')
  })
  it('does not modify the stored glossary or add an audit event on read', async () => {
    const snapshot = () =>
      t.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        const r = await tx.query<{ digest: string; audits: string }>(
          `SELECT (SELECT md5(string_agg(to_jsonb(g)::text, '' ORDER BY id)) FROM glossary_term g WHERE tenant_id=$1) AS digest,
                (SELECT count(*)::text FROM audit_log WHERE tenant_id=$1) AS audits`,
          [a],
        )
        return r.rows[0]
      })
    const before = await snapshot()
    expect(before?.digest).toMatch(/^[a-f0-9]{32}$/)
    expect(before?.audits).toMatch(/^\d+$/)
    await read()
    expect(await snapshot()).toEqual(before)
  })
})
