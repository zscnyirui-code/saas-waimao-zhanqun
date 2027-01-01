// Migration 1452: the trades sign-up offers all exist as industry packs with a published version, and the function that
// opens a workspace accepts them. Applied on top of a database that already has tenants.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../src/migrations.ts'
import { createTestDb, type TestDb } from '../src/testing.ts'

const ADDED = ['auto_parts', 'beauty_personal_care', 'building_materials', 'electronics', 'packaging', 'textiles']
const TEN = [...ADDED, 'furniture', 'lighting', 'machinery', 'small_appliance'].sort()
const FN = 'a1_self_service_provision_workspace'

const files = loadMigrations()
const before = files.filter((f) => f.name < '1452')
const own = files.find((f) => f.name.startsWith('1452'))

describe('1452: ten trades at sign-up', () => {
  let t: TestDb
  const sql = <T>(text: string, params: unknown[] = []) =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(text, params)).rows
    })
  const apply = async () => {
    if (!own) throw new Error('migration 1452 does not exist')
    await t.admin.exec(`BEGIN;\n${own.sql}\nCOMMIT;`)
  }
  const fn = async () =>
    (
      await t.admin.query(
        `SELECT p.prosecdef, p.proowner::regrole::text AS owner, p.proconfig, p.provolatile, pg_get_function_arguments(p.oid) AS args,
                (SELECT array_agg(a::text ORDER BY a::text) FROM unnest(p.proacl) a) AS acl
           FROM pg_proc p WHERE p.proname = $1`,
        [FN],
      )
    ).rows
  const packs = () =>
    sql<{ code: string; version: string; status: string }>(
      `SELECT p.id, p.code, p.names, p.enabled, v.id AS version_id, v.version, v.status, v.published_at
         FROM industry_pack p LEFT JOIN pack_version v ON v.pack_id = p.id ORDER BY p.code, v.version`,
    )
  const tenants = () => sql('SELECT * FROM tenant ORDER BY slug')
  const open = (slug: string, pack: string | null) =>
    t.db.asAuth(
      {},
      async (tx) =>
        (await tx.query<{ id: string }>(`SELECT out_tenant_id AS id FROM ${FN}($1, $2, $3, $4, 'en', NULL)`, [`o@${slug}.test`, slug, slug, pack])).rows[0]?.id,
    )
  const packOf = async (slug: string) =>
    (
      await sql<{ pack: string; status: string }>(
        `SELECT t.industry_pack AS pack, v.status FROM tenant t
           LEFT JOIN pack_version v ON v.pack_code = t.industry_pack AND v.version = t.industry_pack_version WHERE t.slug = $1`,
        [slug],
      )
    )[0]

  let was: { fn: unknown[]; tenants: unknown[]; packs: { code: string }[] }
  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite', files: before, cache: false })
    await open('old-lamps', 'lighting')
    await open('old-kettles', 'small_appliance')
    await sql(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('old-chairs', 'Old Chairs', '椅', 'CN', 'furniture', '1.0', 'ACTIVE'), ('old-new', 'Old New', '新', 'CN', NULL, NULL, 'ONBOARDING')`,
    )
    // one of the added trades may already be there, put in by hand with a name of its own
    await sql(`INSERT INTO industry_pack (code, names) VALUES ('packaging', '{"en":"By hand","zh-CN":"手工"}')`)
    was = { fn: await fn(), tenants: await tenants(), packs: await packs() }
    if (own) await apply()
  }, 180_000)
  afterAll(async () => {
    await t?.close()
  })

  it('is one migration with the agreed name', () => {
    expect(files.filter((f) => f.name.startsWith('1452')).map((f) => f.name)).toEqual(['1452_a1_signup_ten_industries.sql'])
  })

  it('gives every trade a published version 1.0 and both names', async () => {
    const rows = (await packs()) as unknown as { code: string; names: Record<string, string>; enabled: boolean; version: string; status: string }[]
    for (const code of TEN) {
      const found = rows.filter((r) => r.code === code)
      expect(found, code).toMatchObject([{ enabled: true, version: '1.0', status: 'PUBLISHED' }])
      expect(found[0]?.names.en, code).toBeTruthy()
      expect(found[0]?.names['zh-CN'], code).toMatch(/\p{Script=Han}/u)
    }
  })

  it('adds only these packs and changes no pack that was there', async () => {
    const rows = await packs()
    expect(rows.map((r) => r.code).filter((code) => !was.packs.some((p) => p.code === code))).toEqual(ADDED.filter((c) => c !== 'packaging'))
    const untouched = (list: { code: string }[]) => list.filter((r) => was.packs.some((p) => p.code === r.code) && r.code !== 'packaging')
    expect(untouched(rows)).toEqual(untouched(was.packs))
    // a version that was missing is added, the name given by hand stays
    expect(rows.filter((r) => r.code === 'packaging')).toMatchObject([{ names: { en: 'By hand' }, version: '1.0' }])
  })

  it('leaves every existing tenant exactly as it was', async () => {
    expect(own, 'migration 1452').toBeDefined()
    expect(await sql("SELECT * FROM tenant WHERE slug LIKE 'old-%' ORDER BY slug")).toEqual(was.tenants)
  })

  it('keeps owner, grants, SECURITY DEFINER, search_path and arguments of the function', async () => {
    expect(own, 'migration 1452').toBeDefined()
    const now = await fn()
    expect(now).toEqual(was.fn)
    expect(now).toMatchObject([{ prosecdef: true, proconfig: ['search_path=public, pg_temp'] }])
  })

  it('can run a second time without a second row', async () => {
    const once = await packs()
    await apply()
    expect(await packs()).toEqual(once)
    expect(await fn()).toEqual(was.fn)
  })

  it.each(TEN)('opens a workspace in the trade %s with a published version', async (code) => {
    const slug = `new-${code.replaceAll('_', '-')}`
    await open(slug, code)
    expect(await packOf(slug)).toEqual({ pack: code, status: 'PUBLISHED' })
  })

  it('opens a lighting workspace when no trade is given (as before)', async () => {
    await open('new-none', null)
    expect(await packOf('new-none')).toEqual({ pack: 'lighting', status: 'PUBLISHED' })
  })

  it.each(['chemicals', 'constructor', 'appliances', 'Lighting'])('refuses the unknown trade %s and writes nothing', async (code) => {
    await expect(open('new-odd', code)).rejects.toMatchObject({ code: '22023' })
    expect(await sql("SELECT 1 FROM tenant WHERE slug = 'new-odd'")).toEqual([])
    expect(await sql("SELECT 1 FROM user_account WHERE email = 'o@new-odd.test'")).toEqual([])
  })
})
