// A5-04 / A5-24: the public rate card shows only prices that operations staff published.
// 1. Before migration 1208, a5_execute_metered_usage_charge (1185) published a made-up list by itself when none existed.
//    Such a list can still be in effect in an upgraded database; it is not the official price list.
// 2. Two fees of one type (a post on X, and a post on X with a link) must be told apart by name.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect'
import { migrateUp } from '../../../packages/db/src/migrations'
import { createTestDb, loadTestMigrations, type TestDb } from '../../../packages/db/src/testing'

const state = vi.hoisted(() => ({ locale: 'en' }))
vi.mock('next-intl/server', () => ({ getLocale: async () => state.locale, getTranslations: async () => (key: string) => key }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => h('span', null, 'LANG') }))

import RatesRoute from '@/app/rates/page'

const MADE_UP_NOTE = 'Standard platform metered model & pass-through tariff'
const TENANT = '13400000-0000-4000-8000-00000000000a'
const OWNER = '13400000-0000-4000-8000-0000000000a1'
const STAFF = '13400000-0000-4000-8000-0000000000f1'
const LOCALES = ['en', 'zh-CN'] as const

const holder = globalThis as unknown as { __platformWwwDb?: Promise<unknown> }
let tdb: TestDb

interface Fee {
  code: string
  type: string
  /** USD micros per use: provider price, merchant price */
  cost: number
  price: number
}

const addStaff = () =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'tariff@staff.test', 'tariff') ON CONFLICT DO NOTHING", [STAFF])
    await tx.query("INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN') ON CONFLICT DO NOTHING", [STAFF])
  })

/** What operations staff do on /wallet-metering: draft, enter prices, publish. Returns the version. */
const staffPublishes = (fees: Fee[], { note = null, effective = 'now()' }: { note?: string | null; effective?: string } = {}): Promise<number> =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const list = (
      await tx.query<{ id: string; version: number }>(
        `INSERT INTO price_list (version, effective_from, change_note)
         VALUES ((SELECT coalesce(max(version), 0) + 1 FROM price_list WHERE version < 2147483640), ${effective}, $1) RETURNING id, version`,
        [note],
      )
    ).rows[0]
    if (!list) throw new Error('price list not created')
    for (const fee of fees) {
      await tx.query(
        `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
         VALUES ($1, 3000, 'THIRD_PARTY', $2, 'COUNT', $3, $4, $5)`,
        [list.id, fee.code, fee.type, fee.cost, fee.price],
      )
    }
    await tx.query("UPDATE price_list SET status = 'PUBLISHED', published_by = $2 WHERE id = $1", [list.id, STAFF])
    return list.version
  })

/** The same restricted login the site uses in production */
const site = () => createEntryDb(tdb.appDriver, 'admin')
const publicRows = async () =>
  (await site().asAuth({}, (tx) => tx.query<{ version: number; code: string }>('SELECT version, code FROM a5_public_price_list()'))).rows

const noteInEffect = async () =>
  (
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<{ change_note: string | null }>('SELECT change_note FROM price_list WHERE id = a5_price_list_in_effect(now())')
    })
  ).rows[0]?.change_note

const text = (part: string) =>
  part
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

async function openRates(locale: (typeof LOCALES)[number]) {
  state.locale = locale
  const html = renderToStaticMarkup(await RatesRoute())
  // The price list part only: the metering rules elsewhere on the page carry their own tables
  const section = /<section id="price-list"[\s\S]*?<\/section>/.exec(html)?.[0] ?? ''
  const rows = [...section.matchAll(/<tr[\s>][\s\S]*?<\/tr>/g)].map((m) => ({
    name: text(/<th scope="row"[^>]*>([\s\S]*?)<\/th>/.exec(m[0])?.[1] ?? ''),
    all: text(m[0]),
  }))
  return { section: text(section), rows }
}

beforeEach(() => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured.invalid/test')
  holder.__platformWwwDb = Promise.resolve(site())
})
afterEach(() => {
  holder.__platformWwwDb = undefined
  vi.unstubAllEnvs()
})

// The old function signed the made-up list with the first staff account, or created one when there was none.
describe.each([
  { who: 'no staff account existed', staffFirst: false },
  { who: 'a real staff account existed', staffFirst: true },
])('/rates after an upgrade from a database that published a list by itself ($who)', ({ staffFirst }) => {
  beforeAll(async () => {
    const files = loadTestMigrations()
    tdb = await createTestDb({ files: files.filter((f) => f.name < '1208'), cache: true })
    if (staffFirst) await addStaff()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, 'rates-upgrade', 'Rates Upgrade', 'A', 'SG', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT],
      )
      await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@rates.test', 'owner')", [OWNER])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [TENANT, OWNER])
      await tx.query("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, 'USD', $2)", [TENANT, OWNER])
    })
    // Empty wallet: the charge is refused, the list it published stays
    const charge = await site().asTenant({ tenantId: TENANT, userId: OWNER, actor: 'MEMBER' }, (tx) =>
      tx.query<{ r: { ok: boolean; code: string } }>("SELECT a5_execute_metered_usage_charge('social.aggregator_publish', 'rev-key-0001', 1) AS r"),
    )
    expect(charge.rows[0]?.r).toMatchObject({ ok: false, code: 'insufficient_balance' })
    await migrateUp(tdb.admin, { files })
    if (!staffFirst) await addStaff()
  }, 170_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it('returns no rows while the made-up list is the one in effect', async () => {
    expect(await noteInEffect(), 'precondition: the made-up list is in effect').toBe(MADE_UP_NOTE)
    expect(await publicRows()).toEqual([])
  })

  it.each(LOCALES)('%s: says that prices are not published yet and shows no made-up figure', async (locale) => {
    const { section, rows } = await openRates(locale)
    expect(section).toMatch(locale === 'en' ? /not published yet/i : /尚未发布/)
    expect(section).not.toMatch(/deepseek|US\$|0\.13|0\.65/i)
    expect(rows).toEqual([])
  })

  it('still shows nothing when the first real list only starts later', async () => {
    await staffPublishes([{ code: 'kyb_check', type: 'KYB_CHECK', cost: 300_000, price: 390_000 }], { effective: "now() + interval '40 days'" })
    expect(await publicRows()).toEqual([])
    expect((await openRates('en')).section).toMatch(/not published yet/i)
  })

  // Same item and same price as the made-up list, so only the origin of the list can decide
  it.each([
    ['no note', null],
    ['a note of its own', 'Standard platform tariff, first official version'],
  ])('shows the list that staff publish later, with %s', async (_label, note) => {
    const version = await staffPublishes([{ code: 'aggregator_post', type: 'AGGREGATOR_POST', cost: 100_000, price: 130_000 }], { note })
    expect(await publicRows()).toEqual([{ version, code: 'aggregator_post' }])
    for (const locale of LOCALES) {
      const { section, rows } = await openRates(locale)
      expect(section).not.toMatch(/not published yet|尚未发布/i)
      expect(section).toMatch(locale === 'en' ? new RegExp(`version ${version}\\b`, 'i') : new RegExp(`版本 ${version}(?!\\d)`))
      expect(rows.filter((r) => /US\$0\.10\b.*US\$0\.13\b/.test(r.all))).toHaveLength(1)
    }
  })
})

describe('/rates names of third-party fees', () => {
  const aggregator: Fee = { code: 'aggregator_post', type: 'AGGREGATOR_POST', cost: 4_000, price: 5_200 }
  const xPost: Fee = { code: 'x_post', type: 'X_POST', cost: 15_000, price: 19_500 }
  const xPostLink: Fee = { code: 'x_post_link', type: 'X_POST', cost: 200_000, price: 260_000 }
  const nameAt = (rows: { name: string; all: string }[], amount: string) => rows.find((r) => r.all.includes(`US$${amount}`))?.name ?? ''
  const plain = {
    en: { x: 'Post on X', aggregator: 'Social post through the publishing service' },
    'zh-CN': { x: 'X 发帖', aggregator: '经发布服务代发社媒帖子' },
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    await addStaff()
  }, 170_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it('keeps the plain name when each fee type appears once', async () => {
    await staffPublishes([aggregator, xPost])
    for (const locale of LOCALES) {
      const { rows } = await openRates(locale)
      expect(nameAt(rows, '0.0195')).toBe(plain[locale].x)
      expect(nameAt(rows, '0.0052')).toBe(plain[locale].aggregator)
    }
  })

  describe('with two fees of the type X post', () => {
    beforeAll(async () => {
      await staffPublishes([aggregator, xPost, xPostLink])
    })

    it.each(LOCALES)('%s: gives the two fees different names', async (locale) => {
      const { rows } = await openRates(locale)
      const post = nameAt(rows, '0.0195')
      const withLink = nameAt(rows, '0.26')
      expect(post).toMatch(/\bX\b/)
      expect(withLink).toMatch(/\bX\b/)
      expect(withLink, 'both X post fees carry the same name').not.toBe(post)
      if (locale === 'en') expect(post + withLink).not.toMatch(/[\u4e00-\u9fff]/)
    })

    it.each(LOCALES)('%s: leaves the name of a type that appears once alone', async (locale) => {
      expect(nameAt((await openRates(locale)).rows, '0.0052')).toBe(plain[locale].aggregator)
    })
  })
})
