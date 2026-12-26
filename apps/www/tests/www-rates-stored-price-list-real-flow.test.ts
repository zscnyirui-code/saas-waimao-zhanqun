// A5-04 / A5-24: the public rate card shows the price list that is in effect (per model: provider, data region,
// provider price, merchant price; third-party per-use fees separately). Runs /rates against a real database through
// the same restricted entry the site uses in production.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const state = vi.hoisted(() => ({ locale: 'en' }))
vi.mock('next-intl/server', () => ({ getLocale: async () => state.locale, getTranslations: async () => (key: string) => key }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => h('span', null, 'LANG') }))

import RatesRoute from '@/app/rates/page'
import { WwwRatesPage } from '@/components/www-rates-page'
import { loadPublicPriceList } from '@/server/public-price-list'

const holder = globalThis as unknown as { __platformWwwDb?: Promise<unknown> }
let tdb: TestDb
let staff = ''
let endpoint = ''

interface ListInput {
  version: number
  model: string
  /** USD micros per million tokens: input, output */
  cost: readonly [number, number]
  effective?: string
  publish?: boolean
}

/** What operations staff do on /wallet-metering */
async function saveList({ version, model, cost, effective = 'now()', publish = true }: ListInput): Promise<void> {
  const price = (micros: number) => Math.ceil(micros * 1.3 - 1e-6)
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const list = (await tx.query<{ id: string }>(`INSERT INTO price_list (version, effective_from) VALUES ($1, ${effective}) RETURNING id`, [version])).rows[0]
      ?.id
    await tx.query(
      `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region,
         input_cost_per_mtok_micros, output_cost_per_mtok_micros, input_price_per_mtok_micros, output_price_per_mtok_micros)
       VALUES ($1, 3000, 'MODEL', 'text-one', 'TOKEN', $2, 'northwind', $3, 'SG', $4, $5, $6, $7)`,
      [list, endpoint, model, cost[0], cost[1], price(cost[0]), price(cost[1])],
    )
    await tx.query(
      `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
       VALUES ($1, 3000, 'THIRD_PARTY', 'aggregator_post', 'COUNT', 'AGGREGATOR_POST', 4000, 5200)`,
      [list],
    )
    if (publish) await tx.query(`UPDATE price_list SET status = 'PUBLISHED', effective_from = ${effective}, published_by = $2 WHERE id = $1`, [list, staff])
  })
}

async function openRates(locale: 'en' | 'zh-CN'): Promise<{ html: string; rows: string[] }> {
  state.locale = locale
  const html = renderToStaticMarkup(await RatesRoute())
  const text = (part: string) =>
    part
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  return { html, rows: [...html.matchAll(/<tr[\s>][\s\S]*?<\/tr>/g)].map((m) => text(m[0])) }
}

/** Staff publish a list at one markup. Item codes are new in each version, so a higher markup needs no 30-day notice. */
async function publishAtMarkup(markupBps: number, costs: readonly (readonly [number, number])[]): Promise<void> {
  // The table itself refuses any merchant price other than this one
  const price = (micros: number) => Math.floor((micros * (10_000 + markupBps) + 9_999) / 10_000)
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const list = (
      await tx.query<{ id: string; version: number }>(
        `INSERT INTO price_list (version, effective_from, markup_bps)
         VALUES ((SELECT coalesce(max(version), 0) + 1 FROM price_list WHERE version < 2147483640), now(), $1) RETURNING id, version`,
        [markupBps],
      )
    ).rows[0]
    if (!list) throw new Error('price list not created')
    for (const [index, [input, output]] of costs.entries()) {
      const name = `m${list.version}-${index}`
      await tx.query(
        `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region,
           input_cost_per_mtok_micros, output_cost_per_mtok_micros, input_price_per_mtok_micros, output_price_per_mtok_micros)
         VALUES ($1, $2, 'MODEL', $3, 'TOKEN', $4, 'northwind', $3, 'SG', $5, $6, $7, $8)`,
        [list.id, markupBps, name, endpoint, input, output, price(input), price(output)],
      )
    }
    await tx.query("UPDATE price_list SET status = 'PUBLISHED', published_by = $2 WHERE id = $1", [list.id, staff])
  })
}

/** Every markup the page states, as written: the factors after "x" or "×", and the "+N%" figures */
const statedMarkups = (html: string) => {
  const text = html.replace(/<[^>]+>/g, ' ')
  const unique = (pattern: RegExp) => [...new Set([...text.matchAll(pattern)].map((m) => m[1]))]
  return {
    factors: unique(/(?<![\w#])[x×]\s*(\d[\d.,]*\d(?:\s*[-–—~至到]\s*\d[\d.]*)?)/g),
    percents: unique(/(\+\s*\d[\d.,]*(?:\s*%?\s*[-–—~至到]\s*\+?\d[\d.]*)?\s*%)/g),
  }
}

beforeAll(async () => {
  tdb = await createTestDb()
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    staff =
      (await tx.query<{ id: string }>("INSERT INTO user_account (email, display_name) VALUES ('tariff@staff.test', 'tariff') RETURNING id")).rows[0]?.id ?? ''
    await tx.query("INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')", [staff])
    endpoint =
      (
        await tx.query<{ id: string }>(
          `INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data, enabled)
           VALUES ('text-one', 'northwind', 'nw-text-1', 'https://models.neutral-host.test/v1', 'VENDOR', 'SG', false, true) RETURNING id`,
        )
      ).rows[0]?.id ?? ''
  })
}, 120_000)
afterAll(async () => {
  await tdb.close()
})

beforeEach(() => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured.invalid/test')
  // Production runs the site with the "admin" login: only app_user and app_auth are reachable
  holder.__platformWwwDb = Promise.resolve(createEntryDb(tdb.appDriver, 'admin'))
})
afterEach(() => {
  holder.__platformWwwDb = undefined
  vi.unstubAllEnvs()
})

describe('/rates before a price list is published', () => {
  it('never shows a draft and still opens while nothing is published', async () => {
    await saveList({ version: 1, model: 'nw-draft-only', cost: [7_770_000, 8_880_000], publish: false })
    const { html } = await openRates('en')
    expect(html).toContain('x 1.30')
    expect(html).not.toMatch(/nw-draft-only|7\.77|8\.88/)
  })

  it.each([
    ['en', /not published yet/i, /\bask (?:us )?for (?:the )?current prices\b/i],
    ['zh-CN', /尚未发布/, /索取(?:现行|当前)价格/],
  ] as const)('%s: says the list is not published yet and to ask for current prices, with no figure', async (locale, notPublished, askForPrices) => {
    const { html } = await openRates(locale)
    const section = (/<section id="price-list"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '').replace(/<[^>]+>/g, ' ')
    expect(section).toMatch(notPublished)
    expect(section).toMatch(askForPrices)
    expect(section).not.toMatch(/\d/)
  })
})

describe('/rates with a published price list', () => {
  beforeAll(async () => {
    await saveList({ version: 2, model: 'nw-text-1', cost: [1_250_000, 4_100_000] })
    await saveList({ version: 3, model: 'nw-text-1', cost: [2_500_000, 9_700_000], effective: "now() + interval '40 days'" })
  })

  it.each(['en', 'zh-CN'] as const)('%s: lists each model with provider, data region, provider price and merchant price', async (locale) => {
    const { html, rows } = await openRates(locale)
    const row = rows.find((r) => r.includes('nw-text-1')) ?? ''
    expect(row, 'the page has no row for the published model').toMatch(/northwind/i)
    expect(row).toMatch(/\bSG\b|Singapore|新加坡/)
    for (const amount of [/\b1\.25\b/, /\b1\.625\b/, /\b4\.10?\b/, /\b5\.33\b/]) expect(row).toMatch(amount)
    // The increase that starts in 40 days is not today's price
    expect(row).not.toMatch(/\b3\.25\b|\b12\.61\b/)
    expect(html).toMatch(locale === 'en' ? /million|1M/i : /百万|100 ?万/)
    expect(html).not.toContain('nw-draft-only')
    if (locale === 'en') expect(html).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it.each(['en', 'zh-CN'] as const)('%s: lists the third-party fee per use with a readable name', async (locale) => {
    const { html, rows } = await openRates(locale)
    const row = rows.find((r) => /\b0\.0052\b/.test(r)) ?? ''
    expect(row, 'the page has no row for the published per-post fee').toMatch(/\b0\.004\b/)
    expect(row).toMatch(locale === 'en' ? /post/i : /帖/)
    expect(html).not.toContain('AGGREGATOR_POST')
  })

  it('names the version in effect and follows a price cut on the next visit', async () => {
    expect((await openRates('en')).html).toMatch(/version\s*(?:<[^>]*>|\s)*v?2\b/i)
    await saveList({ version: 4, model: 'nw-text-1', cost: [500_000, 4_100_000] })
    const { html, rows } = await openRates('en')
    expect(html).toMatch(/version\s*(?:<[^>]*>|\s)*v?4\b/i)
    const row = rows.find((r) => r.includes('nw-text-1')) ?? ''
    expect(row).toMatch(/\b0\.65\b/)
    expect(row).not.toMatch(/\b1\.625\b/)
  })

  it('keeps the metering rules readable when the database cannot be reached, without figures', async () => {
    holder.__platformWwwDb = Promise.reject(new Error('connection refused'))
    holder.__platformWwwDb.catch(() => undefined)
    const { html } = await openRates('en')
    expect(html).toContain('x 1.30')
    expect(html).not.toMatch(/nw-text-1|connection refused/)
  })
})

describe('/rates states the markup of the published list exactly', () => {
  const NORMAL = [1_250_000, 4_100_000] as const

  // The database accepts a markup from 20% to 50% only
  it.each([
    { name: '25.5%', bps: 2550, costs: [NORMAL], factor: '1.255', percent: '+25.5%' },
    { name: '30%', bps: 3000, costs: [NORMAL], factor: '1.30', percent: '+30%' },
    { name: '32.75%', bps: 3275, costs: [NORMAL], factor: '1.3275', percent: '+32.75%' },
    // 7 -> 10 and 41 -> 54 micros after rounding up: +43% and +32% on their own
    { name: '30% with tiny prices that are rounded up', bps: 3000, costs: [[7, 41], NORMAL], factor: '1.30', percent: '+30%' },
    { name: '25.5% with tiny prices that are rounded up', bps: 2550, costs: [[7, 41], NORMAL], factor: '1.255', percent: '+25.5%' },
  ] as const)('$name, in both languages', async ({ bps, costs, factor, percent }) => {
    await publishAtMarkup(bps, costs)
    for (const locale of ['en', 'zh-CN'] as const) {
      const { html, rows } = await openRates(locale)
      expect(
        rows.filter((r) => /\bm\d+-\d\b/.test(r)),
        `${locale}: rows of the list just published`,
      ).toHaveLength(costs.length)
      expect(statedMarkups(html), locale).toEqual({ factors: [factor], percents: [percent] })
    }
  })

  it('12.75%: the database refuses such a list today, the page would still state it exactly', async () => {
    await expect(publishAtMarkup(1275, [NORMAL])).rejects.toThrow(/price_list_markup_bps_check/)
    const stored = await loadPublicPriceList()
    if (stored.status !== 'published' || !stored.rows[0]) throw new Error('precondition: a list is published')
    const row = { ...stored.rows[0], input_cost: '1250000', input_price: '1409375', output_cost: '4100000', output_price: '4622750' }
    for (const locale of ['en', 'zh-CN'] as const) {
      const html = renderToStaticMarkup(
        h(WwwRatesPage, { locale, adminUrl: '/', skipToContentLabel: 'skip', languageSwitcher: null, priceList: { ...stored, rows: [row] } }),
      )
      expect(statedMarkups(html), locale).toEqual({ factors: ['1.1275'], percents: ['+12.75%'] })
    }
  })
})
