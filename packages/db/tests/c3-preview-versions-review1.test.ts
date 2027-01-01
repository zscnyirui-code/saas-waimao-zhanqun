// The clearing of preview versions, checked in two ways that the examples in c3-preview-versions-upgrade.test.ts cannot give:
// on many random histories it takes exactly the versions that the rule written out here takes, and what it reads does not
// grow with previews times releases times versions.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from '../src/testing.ts'

let tdb: TestDb
let shops = 0
beforeAll(async () => {
  tdb = await createTestDb()
}, 180_000)
afterAll(() => tdb?.close())

const platform = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })

interface Shop {
  tenantId: string
  userId: string
  siteId: string
}
async function openShop(): Promise<Shop> {
  const shop = { tenantId: randomUUID(), userId: randomUUID(), siteId: randomUUID() }
  const slug = `history-${++shops}`
  await platform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, 'H', 'H', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [shop.tenantId, slug],
  )
  await platform("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'H')", [shop.userId, `owner@${slug}.test`])
  await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
  await platform('INSERT INTO site (id, tenant_id) VALUES ($1, $2)', [shop.siteId, shop.tenantId])
  return shop
}

/** ago: minutes before `now`, so that the smaller number is the later one */
interface Version {
  id: string
  version: number
  ago: number
  preview: boolean
}
interface History {
  pageId: string
  draft: number
  versions: Version[]
  /** ids of versions that a release lists or a translation was made from */
  named: Set<string>
}
const WEEK = 7 * 24 * 60

/** The rule in plain words: which versions of a page are left */
function left(page: History, releases: readonly number[]): number[] {
  const previews = page.versions.filter((v) => v.preview).sort((a, b) => b.version - a.version)
  return page.versions
    .filter((v) => {
      if (!v.preview || v.version === page.draft || page.named.has(v.id)) return true
      if (previews.indexOf(v) < 5 && v.ago < WEEK) return true
      // the newest one when a release was made: stored by then, and the next one stored later than that
      const next = page.versions.filter((n) => n.version > v.version).sort((a, b) => a.version - b.version)[0]
      return releases.some((made) => made <= v.ago && (next === undefined || made > next.ago))
    })
    .map((v) => v.version)
}

const now = new Date()
const at = (ago: number) => new Date(now.getTime() - ago * 60_000).toISOString()
const addVersions = (shop: Shop, pageId: string, versions: readonly Version[]) =>
  platform(
    `INSERT INTO page_version (id, tenant_id, page_id, version, data, author_type, author_id, created_at, for_preview)
     SELECT v.id, $1, $2, v.version, '{"schemaVersion":1,"locales":{}}', 'USER', $3, v.at, v.preview
       FROM jsonb_to_recordset($4::jsonb) AS v(id uuid, version int, at timestamptz, preview boolean)`,
    [shop.tenantId, pageId, shop.userId, JSON.stringify(versions.map((v) => ({ ...v, at: at(v.ago) })))],
  )
const addRelease = async (shop: Shop, ago: number) => {
  const id = randomUUID()
  await platform(
    `INSERT INTO site_release (id, tenant_id, site_id, settings_snapshot, change_summary, published_by, created_at)
     VALUES ($1, $2, $3, '{"schemaVersion":1}', '[]', $4, $5)`,
    [id, shop.tenantId, shop.siteId, shop.userId, at(ago)],
  )
  return id
}
const inShop = <T>(shop: Shop, run: Parameters<TestDb['db']['asTenant']>[1]) =>
  tdb.db.asTenant({ tenantId: shop.tenantId, userId: shop.userId, actor: 'MEMBER' }, run) as Promise<T>
const clear = (shop: Shop) => inShop<number>(shop, async (tx) => (await tx.query<{ n: number }>('SELECT c3_clear_preview_versions() AS n')).rows[0]?.n)
const stored = async (pageId: string) =>
  (await platform<{ version: number }>('SELECT version FROM page_version WHERE page_id = $1 ORDER BY version', [pageId])).map((r) => r.version)

/** The same numbers in every run (mulberry32) */
function numbers(seed: number) {
  let a = seed
  const next = () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { chance: (p: number) => next() < p, upTo: (n: number) => Math.floor(next() * (n + 1)) }
}

describe('which versions are cleared', () => {
  it.each([1450, 2298, 7, 31, 20261231])(
    'random histories (seed %i): exactly those of the rule, each time',
    async (seed) => {
      const random = numbers(seed)
      let taken = 0
      let keptByRelease = 0
      for (let round = 0; round < 8; round++) {
        const shop = await openShop()
        const pages: History[] = []
        const releases: number[] = []
        for (let p = 0; p < 2; p++) {
          const pageId = randomUUID()
          const versions: Version[] = []
          const count = 6 + random.upTo(24)
          let ago = 60 + random.upTo(16 * 24 * 60)
          const step = Math.ceil((2 * ago) / count)
          for (let version = 1; version <= count; version++) {
            versions.push({ id: randomUUID(), version, ago, preview: random.chance(0.65) })
            // sometimes two in the same moment; never closer to the limit of a week than this test takes
            if (!random.chance(0.1)) ago = Math.max(30, ago - 1 - random.upTo(step))
          }
          for (const v of versions) if (Math.abs(v.ago - WEEK) < 30) v.ago = v.ago >= WEEK ? WEEK + 30 : WEEK - 30
          const draft = random.chance(0.85) ? count : 1 + random.upTo(count - 1)
          await platform("INSERT INTO page (id, tenant_id, site_id, route, page_type, draft_version) VALUES ($1, $2, $3, $4, 'CUSTOM', $5)", [
            pageId,
            shop.tenantId,
            shop.siteId,
            `/page-${p}`,
            draft,
          ])
          await addVersions(shop, pageId, versions)
          const pick = () => versions[random.upTo(count - 1)] as Version
          const page: History = { pageId, draft, versions, named: new Set() }
          pages.push(page)
          // made in the very moment of a version, or some minutes around it
          for (let n = random.upTo(4); n > 0; n--) {
            const made = Math.max(1, pick().ago + (random.chance(0.4) ? 0 : random.upTo(40) - 20))
            releases.push(made)
            const id = await addRelease(shop, made)
            if (!random.chance(0.4)) continue
            const listed = pick()
            page.named.add(listed.id)
            await platform(
              "INSERT INTO release_page (tenant_id, release_id, page_id, page_version_id, route, page_type) VALUES ($1, $2, $3, $4, $5, 'CUSTOM')",
              [shop.tenantId, id, pageId, listed.id, `/page-${p}`],
            )
          }
          if (random.chance(0.4)) {
            const translated = pick()
            page.named.add(translated.id)
            await platform(
              "INSERT INTO translation_status (tenant_id, page_id, locale, source_locale, status, source_version_id) VALUES ($1, $2, 'ar', 'en', 'STALE', $3)",
              [shop.tenantId, pageId, translated.id],
            )
          }
        }

        // cleared, some more versions, cleared again: the second time the neighbours of a version are others
        for (const time of ['first', 'second']) {
          if (time === 'second')
            for (const page of pages) {
              const last = page.versions.at(-1) as Version
              const more = [1, 2, 3, 4].map((n) => ({ id: randomUUID(), version: last.version + n, ago: 20 - n * 4, preview: random.chance(0.8) }))
              await addVersions(shop, page.pageId, more)
              page.versions.push(...more)
            }
          const wanted = pages.map((page) => left(page, releases))
          const without = pages.map((page) => left(page, []))
          const before = pages.reduce((sum, page) => sum + page.versions.length, 0)
          const gone = await clear(shop)
          const where = `seed ${seed}, round ${round}, ${time} time`
          for (const [n, page] of pages.entries()) expect(await stored(page.pageId), `${where}, page ${n}`).toEqual(wanted[n])
          expect(gone, where).toBe(before - wanted.flat().length)
          taken += gone
          keptByRelease += wanted.flat().length - without.flat().length
          for (const [n, page] of pages.entries()) page.versions = page.versions.filter((v) => wanted[n]?.includes(v.version))
        }
      }
      // the histories do ask both questions
      expect(taken).toBeGreaterThan(20)
      expect(keptByRelease).toBeGreaterThan(3)
    },
    120_000,
  )
})

describe('what clearing reads', () => {
  const VERSIONS = 3000
  const RELEASES = 100
  /** rows and index entries of page_version that the clearing of this workspace went through */
  const read = (shop: Shop) =>
    inShop<number>(shop, async (tx) => {
      const count = async () =>
        Number(
          (
            await tx.query<{ n: string }>(
              `SELECT sum(pg_stat_get_xact_tuples_returned(t.id) + pg_stat_get_xact_tuples_fetched(t.id)) AS n
                 FROM (SELECT 'page_version'::regclass::oid AS id UNION ALL SELECT indexrelid FROM pg_index WHERE indrelid = 'page_version'::regclass) t`,
            )
          ).rows[0]?.n,
        )
      const before = await count()
      await tx.query('SELECT c3_clear_preview_versions()')
      return (await count()) - before
    })

  it.each([
    ['every tenth version is a preview', 'g % 10 = 0', VERSIONS / 10],
    ['five old previews and then only ordinary versions', 'g <= 5', 5],
  ])(
    '%s: never the whole history for each pair of a preview and a release',
    async (_name, preview, previews) => {
      const shop = await openShop()
      const pageId = randomUUID()
      await platform("INSERT INTO page (id, tenant_id, site_id, route, page_type, draft_version) VALUES ($1, $2, $3, '/', 'HOME', $4)", [
        pageId,
        shop.tenantId,
        shop.siteId,
        VERSIONS,
      ])
      // twenty days, so that the previews are older than a week or become so
      await platform(
        `INSERT INTO page_version (tenant_id, page_id, version, data, author_type, author_id, created_at, for_preview)
       SELECT $1, $2, g, '{"schemaVersion":1,"locales":{}}', 'USER', $3, now() - interval '20 days' * ($4::int - g) / $4::int, ${preview}
         FROM generate_series(1, $4::int) g`,
        [shop.tenantId, pageId, shop.userId, VERSIONS],
      )
      await platform(
        `INSERT INTO site_release (tenant_id, site_id, settings_snapshot, change_summary, published_by, created_at)
       SELECT $1, $2, '{"schemaVersion":1}', '[]', $3, now() - interval '20 days' * g / $4::int FROM generate_series(1, $4::int) g`,
        [shop.tenantId, shop.siteId, shop.userId, RELEASES],
      )
      const [first, again] = [await read(shop), await read(shop)]
      // generous: any two of the three numbers may be multiplied, all three may not (that is 90 million and 1.5 million)
      const limit = 10 * VERSIONS + 5 * previews * (VERSIONS + RELEASES)
      expect(first, 'the count works').toBeGreaterThan(0)
      expect.soft(first, 'rows read when there is something to clear').toBeLessThan(limit)
      expect.soft(again, 'rows read when there is nothing left to clear').toBeLessThan(limit)
      expect(await stored(pageId)).toContain(VERSIONS)
    },
    120_000,
  )
})
