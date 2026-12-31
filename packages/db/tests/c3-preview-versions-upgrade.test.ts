// 1450 on a database that is already in use: it is filled at 1448 with page versions, releases in every state and
// translations, then upgraded. Nothing that was stored before is touched, and the clearing of preview versions never takes
// a version that a release (in any state) or a translation goes back to, nor one of another workspace.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations, migrateUp } from '../src/migrations.ts'
import { createTestDb, type TestDb } from '../src/testing.ts'

const STATES = ['BUILDING', 'READY', 'LIVE', 'SUPERSEDED', 'FAILED'] as const
type State = (typeof STATES)[number]
interface Shop {
  tenantId: string
  userId: string
  siteId: string
  pageId: string
}

let tdb: TestDb
let shops = 0

const platform = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })

async function openShop(): Promise<Shop> {
  const shop = { tenantId: randomUUID(), userId: randomUUID(), siteId: randomUUID(), pageId: randomUUID() }
  const slug = `upgrade-${++shops}`
  await platform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, 'U', 'U', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [shop.tenantId, slug],
  )
  await platform("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'U')", [shop.userId, `owner@${slug}.test`])
  await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
  await platform('INSERT INTO site (id, tenant_id) VALUES ($1, $2)', [shop.siteId, shop.tenantId])
  await platform("INSERT INTO page (id, tenant_id, site_id, route, page_type) VALUES ($1, $2, $3, '/', 'HOME')", [shop.pageId, shop.tenantId, shop.siteId])
  return shop
}

/** Stores the page as this version, so many minutes ago, and makes it the draft */
async function store(shop: Shop, version: number, minutesAgo: number, forPreview?: boolean): Promise<string> {
  const id = randomUUID()
  const extra = forPreview === undefined ? ['', ''] : [', for_preview', `, ${forPreview}`]
  await platform(
    `INSERT INTO page_version (id, tenant_id, page_id, version, data, author_type, author_id, created_at${extra[0]})
     VALUES ($1, $2, $3, $4, '{"schemaVersion":1,"locales":{}}', 'USER', $5, now() - make_interval(mins => $6)${extra[1]})`,
    [id, shop.tenantId, shop.pageId, version, shop.userId, minutesAgo],
  )
  await platform('UPDATE page SET draft_version = $2 WHERE id = $1', [shop.pageId, version])
  return id
}

/** A release made so many minutes ago and brought to this state; `lists` is the version its page list names, when it has one */
async function release(shop: Shop, state: State, minutesAgo: number, lists?: string): Promise<string> {
  const id = randomUUID()
  await platform(
    `INSERT INTO site_release (id, tenant_id, site_id, settings_snapshot, change_summary, published_by, created_at)
     VALUES ($1, $2, $3, '{"schemaVersion":1}', '[]', $4, now() - make_interval(mins => $5))`,
    [id, shop.tenantId, shop.siteId, shop.userId, minutesAgo],
  )
  if (lists)
    await platform("INSERT INTO release_page (tenant_id, release_id, page_id, page_version_id, route, page_type) VALUES ($1, $2, $3, $4, '/', 'HOME')", [
      shop.tenantId,
      id,
      shop.pageId,
      lists,
    ])
  if (state === 'FAILED') await platform("UPDATE site_release SET status = 'FAILED' WHERE id = $1", [id])
  if (state === 'READY' || state === 'LIVE' || state === 'SUPERSEDED') {
    const report = randomUUID()
    await platform("INSERT INTO qa_report (id, tenant_id, release_id, checker_version) VALUES ($1, $2, $3, 'qa@1')", [report, shop.tenantId, id])
    await platform("UPDATE qa_report SET status = 'PASSED', finished_at = now() WHERE id = $1", [report])
    await platform("UPDATE site_release SET status = 'READY', qa_report_id = $2 WHERE id = $1", [id, report])
  }
  if (state === 'LIVE' || state === 'SUPERSEDED')
    await platform(
      `UPDATE site_release SET status = 'LIVE', published_at = now(), content_hash = repeat('a', 64),
              storage_prefix = 'releases/' || tenant_id || '/' || id || '/' WHERE id = $1`,
      [id],
    )
  if (state === 'SUPERSEDED') await platform("UPDATE site_release SET status = 'SUPERSEDED' WHERE id = $1", [id])
  expect((await platform<{ status: string }>('SELECT status FROM site_release WHERE id = $1', [id]))[0]?.status).toBe(state)
  return id
}

const translateFrom = (shop: Shop, versionId: string, status = 'UP_TO_DATE') =>
  platform(`INSERT INTO translation_status (tenant_id, page_id, locale, source_locale, status, source_version_id) VALUES ($1, $2, 'ar', 'en', $3, $4)`, [
    shop.tenantId,
    shop.pageId,
    status,
    versionId,
  ])

const clear = async (shop: Shop): Promise<number> =>
  tdb.db.asTenant(
    { tenantId: shop.tenantId, userId: shop.userId, actor: 'MEMBER' },
    async (tx) => (await tx.query<{ n: number }>('SELECT c3_clear_preview_versions() AS n')).rows[0]?.n as number,
  )
const versions = async (shop: Shop) =>
  (await platform<{ version: number }>('SELECT version FROM page_version WHERE page_id = $1 ORDER BY version', [shop.pageId])).map((r) => r.version)

/** Everything that was stored before the upgrade, row by row */
const snapshot = async () => {
  const rows: Record<string, unknown> = {}
  for (const table of ['page', 'page_version', 'site_release', 'release_page', 'translation_status'])
    rows[table] = (await platform<{ row: Record<string, unknown> }>(`SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY id`)).map(({ row }) => {
      const { for_preview: _new, ...before } = row
      return before
    })
  return rows
}

const DAY = 24 * 60
const old: { shop: Shop; state: State }[] = []
let before: Record<string, unknown>
let applied: string[]

beforeAll(async () => {
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations().filter((f) => f.name < '1449'), cache: false })
  for (const state of STATES) {
    const shop = await openShop()
    // more versions than previews are kept, and all of them older than previews may get
    const stored: string[] = []
    for (let v = 1; v <= 8; v++) stored.push(await store(shop, v, 30 * DAY - v))
    await release(shop, state, 30 * DAY - 3, stored[2])
    await release(shop, state === 'LIVE' ? 'FAILED' : state, 30 * DAY - 5)
    await translateFrom(shop, stored[3] as string, state === 'FAILED' ? 'STALE' : 'UP_TO_DATE')
    old.push({ shop, state })
  }
  before = await snapshot()
  applied = (await migrateUp(tdb.admin, { files: loadMigrations() })).applied
}, 180_000)
afterAll(() => tdb?.close())

describe('upgrading a database that is in use', () => {
  it('1450 is the preview versions, and it is applied on top of 1448 without touching a stored row', async () => {
    expect(applied).toContain('1450_c3_preview_versions.sql')
    expect(
      loadMigrations()
        .filter((f) => f.name.startsWith('1450'))
        .map((f) => f.name),
    ).toEqual(['1450_c3_preview_versions.sql'])
    expect((before.page_version as unknown[]).length).toBe(8 * STATES.length)
    expect((before.site_release as unknown[]).length).toBe(2 * STATES.length)
    expect((before.translation_status as unknown[]).length).toBe(STATES.length)
    expect(await snapshot()).toEqual(before)
  })

  it('counts every version from before as an ordinary one, so clearing takes none of them', async () => {
    expect(await platform('SELECT version FROM page_version WHERE for_preview IS DISTINCT FROM false')).toEqual([])
    for (const { shop, state } of old) {
      expect(await clear(shop), state).toBe(0)
      expect(await versions(shop), state).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    }
    expect(await snapshot()).toEqual(before)
  })
})

describe('clearing preview versions', () => {
  /** version 1 is a preview from nine days ago; seven newer previews follow it, the last one is the draft */
  async function previewed(use: (shop: Shop, versionId: string) => Promise<unknown>) {
    const shop = await openShop()
    const first = await store(shop, 1, 9 * DAY, true)
    await use(shop, first)
    for (let v = 2; v <= 8; v++) await store(shop, v, 60 - v, true)
    return shop
  }

  it('takes what is older than seven days or not among the newest five', async () => {
    const shop = await previewed(async () => {})
    expect(await clear(shop)).toBe(3)
    expect(await versions(shop)).toEqual([4, 5, 6, 7, 8])
    // once more finds nothing left to do
    expect(await clear(shop)).toBe(0)
    expect(await versions(shop)).toEqual([4, 5, 6, 7, 8])
  })

  it.each(STATES)('keeps the version that was the draft when a release was made that is %s now', async (state) => {
    const shop = await previewed((s) => release(s, state, 9 * DAY - 1))
    await clear(shop)
    expect(await versions(shop)).toEqual([1, 4, 5, 6, 7, 8])
  })

  it.each(STATES)('keeps the version that the page list of a release names that is %s now', async (state) => {
    const shop = await openShop()
    const listed = await store(shop, 1, 9 * DAY, true)
    // made while version 2 was the draft: only the list goes back to version 1
    await store(shop, 2, 8 * DAY, false)
    const id = await release(shop, state, 8 * DAY - 1, listed)
    for (let v = 3; v <= 9; v++) await store(shop, v, 60 - v, true)
    expect(await clear(shop)).toBe(2)
    expect(await versions(shop)).toEqual([1, 2, 5, 6, 7, 8, 9])
    expect(await platform('SELECT page_version_id FROM release_page WHERE release_id = $1', [id])).toEqual([{ page_version_id: listed }])
  })

  it.each(['UP_TO_DATE', 'STALE', 'MANUAL_LOCKED'])('keeps the version a translation was made from (%s) and the translation knows it still', async (status) => {
    let source = ''
    const shop = await previewed(async (s, versionId) => {
      source = versionId
      await translateFrom(s, versionId, status)
    })
    await clear(shop)
    expect(await versions(shop)).toEqual([1, 4, 5, 6, 7, 8])
    expect(await platform('SELECT source_version_id FROM translation_status WHERE page_id = $1', [shop.pageId])).toEqual([{ source_version_id: source }])
  })

  it('leaves the previews of another workspace alone', async () => {
    const mine = await previewed(async () => {})
    const other = await previewed(async () => {})
    expect(await clear(mine)).toBe(3)
    expect(await versions(other)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    // a member of one workspace who names the other one
    await expect(
      tdb.db.asTenant({ tenantId: other.tenantId, userId: mine.userId, actor: 'MEMBER' }, (tx) => tx.query('SELECT c3_clear_preview_versions()')),
    ).rejects.toMatchObject({ message: '该用户不是此租户的 ACTIVE 成员' })
    expect(await versions(other)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  })

  it('a stored version cannot be turned into an ordinary one or back', async () => {
    const shop = await openShop()
    const id = await store(shop, 1, 1, true)
    await expect(platform('UPDATE page_version SET for_preview = false WHERE id = $1', [id])).rejects.toMatchObject({ code: '42501' })
    await expect(
      tdb.db.asTenant({ tenantId: shop.tenantId, userId: shop.userId, actor: 'MEMBER' }, (tx) =>
        tx.query('UPDATE page_version SET for_preview = false WHERE id = $1', [id]),
      ),
    ).rejects.toMatchObject({ code: '42501' })
  })
})
