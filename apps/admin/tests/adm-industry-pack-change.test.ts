// The owner can move a workspace to another industry pack while nothing rests on the first one.
// Real route handler, migrations and `admin` database entry on PGlite; only the session is chosen by the test.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

import { getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { POST } from '@/app/api/onboarding/industry-pack/route'
import { readIndustryPackChoice } from '@/server/industry-pack-choice'
import { storedTheme } from '@/server/site-template-switch'

const ORIGIN = 'https://admin.zhanqun.test'
const uid = (n: number) => `a3010000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: uid(1), userId: uid(11) }
const ADMIN = { tenantId: uid(1), userId: uid(12) }
const B = { tenantId: uid(2), userId: uid(21) }

describe('changing the industry pack', () => {
  let tdb: TestDb

  const sql = async <T>(text: string) => {
    await tdb.admin.exec('BEGIN; SET LOCAL ROLE app_platform;')
    const res = await tdb.admin.query<T>(text)
    await tdb.admin.exec('COMMIT;')
    return res.rows
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    process.env.DATABASE_URL = 'postgresql://local-pglite/test'
    await tdb.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${A.tenantId}', 'pack-a', 'Pack A', '甲', 'CN', 'lighting', '1.0', 'ACTIVE'),
        ('${B.tenantId}', 'pack-b', 'Pack B', '乙', 'CN', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES ('${A.userId}', 'a@pack.test', 'A'), ('${ADMIN.userId}', 'm@pack.test', 'M'), ('${B.userId}', 'b@pack.test', 'B');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${A.tenantId}', '${A.userId}', 'OWNER', 'ACTIVE'), ('${A.tenantId}', '${ADMIN.userId}', 'ADMIN', 'ACTIVE'), ('${B.tenantId}', '${B.userId}', 'OWNER', 'ACTIVE');
      INSERT INTO site (tenant_id, default_locale, locales, status, settings) VALUES
        ('${A.tenantId}', 'en', ARRAY['en'], 'DRAFT', NULL), ('${B.tenantId}', 'en', ARRAY['en'], 'DRAFT', NULL);
      INSERT INTO product_category (tenant_id, name_zh, slug, sort_order, pack_category_code) VALUES
        ('${A.tenantId}', '商业照明', 'commercial', 1, 'commercial_lighting'), ('${A.tenantId}', '我的分类', 'mine', 2, NULL),
        ('${B.tenantId}', '商业照明', 'commercial', 1, 'commercial_lighting');
      COMMIT;
    `)
    getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  }, 180_000)

  afterAll(async () => {
    await tdb.close()
  })

  const change = (industryCode: string) =>
    POST(
      new Request(`${ORIGIN}/api/onboarding/industry-pack`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ industryCode }),
      }),
    )
  const packs = async () =>
    Object.fromEntries((await sql<{ slug: string; industry_pack: string }>('SELECT slug, industry_pack FROM tenant')).map((r) => [r.slug, r.industry_pack]))
  const categories = async (tenantId: string) =>
    (await sql<{ slug: string }>(`SELECT slug FROM product_category WHERE tenant_id = '${tenantId}' ORDER BY slug`)).map((r) => r.slug)

  it('offers the ten trades and no other pack, and lets nobody but the owner change', async () => {
    const state = await readIndustryPackChoice(await getDb(), ADMIN as never)
    expect(state).toMatchObject({ current: 'lighting', isOwner: false, blockers: [] })
    expect(state?.options.map((o) => o.code).sort()).toEqual([
      'auto_parts',
      'beauty_personal_care',
      'building_materials',
      'electronics',
      'furniture',
      'lighting',
      'machinery',
      'packaging',
      'small_appliance',
      'textiles',
    ])

    currentSession.mockResolvedValue(ADMIN)
    expect((await change('small_appliance')).status).toBe(403)
    currentSession.mockResolvedValue(A)
    // a pack that exists in the database but is no trade of the list, and one that exists nowhere
    for (const code of ['appliance', 'chemicals']) expect((await change(code)).status, code).toBe(422)
    expect(await packs()).toEqual({ 'pack-a': 'lighting', 'pack-b': 'lighting' })
  })

  it('switches this workspace only, drops the old pack categories and writes the audit entry', async () => {
    currentSession.mockResolvedValue(A)
    const res = await change('small_appliance')
    expect(res.status).toBe(200)
    expect(await packs()).toEqual({ 'pack-a': 'small_appliance', 'pack-b': 'lighting' })
    expect(await categories(A.tenantId)).toEqual(['mine'])
    expect(await categories(B.tenantId)).toEqual(['commercial'])
    expect(await sql(`SELECT tenant_id, metadata->>'from' AS f, metadata->>'to' AS t FROM audit_log WHERE action = 'tenant.industry_pack.changed'`)).toEqual([
      { tenant_id: A.tenantId, f: 'lighting', t: 'small_appliance' },
    ])
  })

  it('is fixed once a product, a confirmed fact or a published site exists', async () => {
    currentSession.mockResolvedValue(A)
    await sql(`INSERT INTO product (tenant_id, name_zh, slug, status) VALUES ('${A.tenantId}', '电热水壶', 'kettle', 'DRAFT')`)
    expect((await change('lighting')).status).toBe(409)
    expect((await readIndustryPackChoice(await getDb(), A as never))?.blockers).toEqual(['product'])
    expect((await packs())['pack-a']).toBe('small_appliance')
  })

  it('counts a confirmed fact and a publish, not a draft fact, and only for their own workspace', async () => {
    const blockers = async () => (await readIndustryPackChoice(await getDb(), B as never))?.blockers
    const fact = async (status: string) => {
      const db = await getDb()
      await db.asTenant({ ...B, actor: 'MEMBER' }, (tx: import('@platform/db').Tx) =>
        tx.query(
          `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at)
           VALUES ($1, 'COMPANY', $2, '{"n":2001}'::jsonb, 'OWNER_INPUT', $3, CASE WHEN $3 = 'CONFIRMED' THEN $4::uuid END,
             CASE WHEN $3 = 'CONFIRMED' THEN now() END)`,
          [B.tenantId, `founded_${status.toLowerCase()}`, status, B.userId],
        ),
      )
    }
    await fact('DRAFT')
    expect(await blockers()).toEqual([])
    await fact('CONFIRMED')
    expect(await blockers()).toEqual(['fact'])
    await sql(`INSERT INTO site_release (tenant_id, site_id, settings_snapshot, change_summary, published_by)
      SELECT tenant_id, id, '{"schemaVersion":1}'::jsonb, '{}'::jsonb, '${B.userId}' FROM site WHERE tenant_id = '${B.tenantId}'`)
    expect(await blockers()).toEqual(['fact', 'site'])
    currentSession.mockResolvedValue(B)
    expect((await change('small_appliance')).status).toBe(409)
  })

  it('gives a small appliance site with no saved style an appliance style', () => {
    expect(getBuiltinThemeById(storedTheme(null, 'small_appliance').themeId)?.industry).toBe('small_appliance')
  })
})
