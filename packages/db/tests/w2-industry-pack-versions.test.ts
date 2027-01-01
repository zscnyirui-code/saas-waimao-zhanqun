// Migration 1452 on a database where operations staff already keep packs of their own: it gives version 1.0 only to a
// pack that has no version at all, and a shop that signs up gets the version the staff published.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../src/migrations.ts'
import { createTestDb, type TestDb } from '../src/testing.ts'

const files = loadMigrations()
const own = files.find((f) => f.name.startsWith('1452'))

describe('1452 beside packs that operations staff made', () => {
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
  const versions = async (code: string) =>
    (
      await sql<{ v: string }>(
        `SELECT v.version || ' ' || v.status AS v FROM pack_version v JOIN industry_pack p ON p.id = v.pack_id WHERE p.code = $1 ORDER BY v.version`,
        [code],
      )
    ).map((r) => r.v)
  const rowsOf = (codes: string[]) =>
    sql(
      `SELECT p.code, p.names, p.enabled, p.updated_at AS pack_updated, v.* FROM industry_pack p LEFT JOIN pack_version v ON v.pack_id = p.id
        WHERE p.code = ANY($1::text[]) ORDER BY p.code, v.version`,
      [codes],
    )
  async function open(slug: string, pack: string) {
    await t.db.asAuth({}, (tx) =>
      tx.query(`SELECT * FROM a1_self_service_provision_workspace($1, $2, $3, $4, 'en', NULL)`, [`o@${slug}.test`, slug, slug, pack]),
    )
    return (await sql<{ version: string }>('SELECT industry_pack_version AS version FROM tenant WHERE slug = $1', [slug]))[0]?.version
  }

  /** What the staff had, and what must be there afterwards */
  const STAFF: readonly (readonly [code: string, before: readonly (readonly [version: string, status: string])[]])[] = [
    ['textiles', [['2.0', 'PUBLISHED']]],
    [
      'electronics',
      [
        ['1.1', 'PUBLISHED'],
        ['1.2', 'DRAFT'],
      ],
    ],
    ['auto_parts', [['1.5', 'DRAFT']]],
    ['building_materials', [['0.9', 'RETIRED']]],
  ]
  const CODES = STAFF.map(([code]) => code)
  let was: unknown[]

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite', files: files.filter((f) => f.name < '1452'), cache: false })
    for (const [code, list] of [...STAFF, ['packaging', []] as const]) {
      await sql(`INSERT INTO industry_pack (code, names) VALUES ($1, '{"en":"By staff","zh-CN":"运营"}')`, [code])
      for (const [version, status] of list)
        await sql(
          `INSERT INTO pack_version (pack_id, version, status, changelog, published_at)
           SELECT id, $2, $3::text, '{"en":"Staff","zh-CN":"运营"}', CASE WHEN $3::text = 'DRAFT' THEN NULL ELSE now() - interval '30 days' END
             FROM industry_pack WHERE code = $1`,
          [code, version, status],
        )
    }
    was = await rowsOf(CODES)
    await apply()
  }, 180_000)
  afterAll(async () => {
    await t?.close()
  })

  it.each(STAFF)('%s keeps exactly the versions it had', async (code, list) => {
    expect(await versions(code)).toEqual(list.map(([version, status]) => `${version} ${status}`))
  })

  it('leaves every row of these packs as it was, also when it runs again', async () => {
    expect(await rowsOf(CODES)).toEqual(was)
    await apply()
    expect(await rowsOf(CODES)).toEqual(was)
  })

  it.each([
    ['packaging', 'a pack without any version'],
    ['beauty_personal_care', 'a pack that was not there'],
  ])('%s, %s, has the published version 1.0 once (guard)', async (code) => {
    expect(await versions(code)).toEqual(['1.0 PUBLISHED'])
  })

  it.each([
    ['textiles', '2.0'],
    ['electronics', '1.1'],
    ['packaging', '1.0'],
  ])('a new shop in %s gets version %s', async (code, version) => {
    expect(await open(`new-${code}`, code)).toBe(version)
  })
})
