// A5-04: the provider list price stands next to the merchant price. What 1185 published by itself is not public.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { PublicPriceSection, type PublicPrices } from '@/components/public-price-table'
import { loadPublicPrices } from '@/server/public-prices'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), configured: vi.fn(() => true) }))
vi.mock('@/server/db', () => ({ getWwwDb: mocks.getDb, hasConfiguredWwwDatabase: mocks.configured }))

let tdb: TestDb
let staffId: string

async function id(text: string, params: unknown[] = []) {
  return tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return String((await tx.query<{ id: string }>(text, params)).rows[0]?.id)
  })
}
const html = (prices: PublicPrices | null, locale: 'en' | 'zh-CN' = 'en') => renderToStaticMarkup(createElement(PublicPriceSection, { locale, prices }))

async function publish(version: number, note: string, cost: number) {
  const list = await id('INSERT INTO price_list (version, markup_bps, effective_from, change_note) VALUES ($1, 3000, now(), $2) RETURNING id::text AS id', [
    version,
    note,
  ])
  await id(
    `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
     VALUES ($1::uuid, 3000, 'THIRD_PARTY', 'x_post', 'COUNT', 'X_POST', $2::bigint, ($2::bigint * 13000 + 9999) / 10000) RETURNING id::text AS id`,
    [list, cost],
  )
  await id("UPDATE price_list SET status = 'PUBLISHED', published_by = $2::uuid, effective_from = now() WHERE id = $1::uuid RETURNING id::text AS id", [
    list,
    staffId,
  ])
}
const rate = (day: string, value: number, source: string) =>
  id(`INSERT INTO fx_rate (effective_date, quote_currency, rate, source) VALUES (current_date - ${day}, 'MYR', $1, $2) RETURNING id::text AS id`, [
    value,
    source,
  ])

beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  staffId = await id("INSERT INTO user_account (email, display_name) VALUES ('staff@example.test', 'Staff') RETURNING id::text AS id")
  await id("INSERT INTO staff_account (user_id, role) VALUES ($1::uuid, 'PLATFORM_ADMIN') RETURNING user_id::text AS id", [staffId])
}, 120_000)

afterAll(async () => {
  await tdb?.close()
})

it('the price list and rate that 1185 made up are not public, and the page does not say nothing is charged', async () => {
  await rate('1', 4.4, 'Bank reference')
  await rate('0', 4.45, 'platform-reference-fx')
  await publish(1, 'Standard platform metered model & pass-through tariff', 4000)
  const prices = (await loadPublicPrices()) as PublicPrices
  expect(prices.list).toBeNull()
  // The made-up rate is the one in force, so an older one is not shown in its place.
  expect(prices.rates).toEqual([])
  const page = html(prices)
  expect(page).not.toContain('US$0.')
  expect(page).not.toContain('4.45')
  expect(page).toContain('Prices are not available')
  expect(page).not.toContain('Nothing is charged')
  expect(page).not.toContain('can only be charged in US dollars')
  expect(html(prices, 'zh-CN')).toContain('价格暂不可用')
})

it('an official list shows the provider list price next to the merchant price', async () => {
  await publish(2, 'Official list', 3_000)
  const prices = (await loadPublicPrices()) as PublicPrices
  expect(prices.list?.items[0]).toMatchObject({ unitListPrice: '3000', unitPrice: '3900', inputListPrice: null })
  const page = html(prices)
  expect(page).toContain('Provider list price')
  expect(page.indexOf('US$0.003 per use')).toBeGreaterThan(0)
  expect(page.indexOf('US$0.0039 per use')).toBeGreaterThan(page.indexOf('US$0.003 per use'))
  expect(html(prices, 'zh-CN')).toContain('原价')
})

it('says "not available" where no list price is stored', () => {
  const item = {
    kind: 'THIRD_PARTY',
    code: 'x_post',
    unit: 'COUNT',
    provider: null,
    model: null,
    dataRegion: null,
    feeType: 'X_POST',
    inputPrice: null,
    outputPrice: null,
    cachedPrice: null,
    unitPrice: '5200',
    inputListPrice: null,
    outputListPrice: null,
    cachedListPrice: null,
    unitListPrice: null,
  } as const
  const page = html({ list: { version: 1, effectiveFrom: '2026-12-01T00:00:00Z', items: [item] }, rates: [] })
  expect(page).toContain('Not available')
  expect(page).not.toContain('US$0.00 ')
})

it('leaves out a price per business verification, which is free', async () => {
  const list = await id(
    "INSERT INTO price_list (version, markup_bps, effective_from, change_note) VALUES (3, 3000, now(), 'With a check fee') RETURNING id::text AS id",
  )
  for (const [code, fee] of [
    ['x_post', 'X_POST'],
    ['kyb_check', 'KYB_CHECK'],
  ]) {
    await id(
      `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
       VALUES ($1::uuid, 3000, 'THIRD_PARTY', $2, 'COUNT', $3, 3000, 3900) RETURNING id::text AS id`,
      [list, code, fee],
    )
  }
  await id("UPDATE price_list SET status = 'PUBLISHED', published_by = $2::uuid, effective_from = now() WHERE id = $1::uuid RETURNING id::text AS id", [
    list,
    staffId,
  ])
  const prices = (await loadPublicPrices()) as PublicPrices
  expect(prices.list?.items.map((item) => item.feeType)).toEqual(['X_POST'])
  expect(html(prices)).not.toContain('Business verification')
})
