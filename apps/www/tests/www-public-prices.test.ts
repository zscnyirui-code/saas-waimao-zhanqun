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

async function sql(text: string, params: unknown[] = []) {
  return (
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<{ id: string }>(text, params)
    })
  ).rows
}
const id = async (text: string, params: unknown[] = []) => String((await sql(text, params))[0]?.id)
const html = (prices: PublicPrices | null) => renderToStaticMarkup(createElement(PublicPriceSection, { locale: 'en', prices }))

beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
}, 120_000)

afterAll(async () => {
  await tdb?.close()
})

it('a fresh database has no price in force: the page says so and shows no figure', async () => {
  const prices = await loadPublicPrices()
  expect(prices).toEqual({ list: null, rates: [] })
  expect(html(prices)).toContain('No price list is in force yet')
  expect(html(prices)).not.toContain('US$1.')
})

it('shows only the published list in force, with its date and the exchange rates', async () => {
  const staffId = await id("INSERT INTO user_account (email, display_name) VALUES ('staff@example.test', 'Staff') RETURNING id::text AS id")
  await sql("INSERT INTO staff_account (user_id, role) VALUES ($1::uuid, 'PLATFORM_ADMIN')", [staffId])
  const list = async (version: number, cost: number) => {
    const listId = await id(
      "INSERT INTO price_list (version, markup_bps, effective_from, change_note) VALUES ($1, 3000, now(), 'internal note') RETURNING id::text AS id",
      [version],
    )
    await sql(
      `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
       VALUES ($1::uuid, 3000, 'THIRD_PARTY', 'x_post', 'COUNT', 'X_POST', $2::bigint, ($2::bigint * 13000 + 9999) / 10000)`,
      [listId, cost],
    )
    return listId
  }
  const published = await list(1, 4000)
  await sql("UPDATE price_list SET status = 'PUBLISHED', published_by = $2::uuid, effective_from = now() WHERE id = $1::uuid", [published, staffId])
  await list(2, 7_000_000) // a draft
  await sql("INSERT INTO fx_rate (effective_date, quote_currency, rate, source) VALUES (current_date, 'MYR', 4.45, 'Bank reference')")

  const prices = (await loadPublicPrices()) as PublicPrices
  expect(prices.list?.version).toBe(1)
  expect(prices.list?.items).toHaveLength(1)
  expect(prices.list?.items[0]?.unitPrice).toBe('5200')
  // A5-04 makes the provider list price public; the markup rate, the change note and drafts stay private.
  expect(prices.list?.items[0]?.unitListPrice).toBe('4000')
  expect(JSON.stringify(prices)).not.toMatch(/cost|markup|internal note|7000000|9100000/i)
  const page = html(prices)
  expect(page).toContain('US$0.0052 per use')
  expect(page).toContain('in force since')
  expect(page).toContain('US$1 = 4.45 MYR')
})

it('the anonymous role has the function and no table', async () => {
  const db = createEntryDb(tdb.appDriver, 'admin')
  for (const table of ['price_list', 'price_item', 'fx_rate'])
    await expect(db.asAuth({}, (tx) => tx.query(`SELECT 1 FROM ${table}`))).rejects.toThrow(/permission denied/)
})

it('says the prices cannot be loaded instead of showing figures', async () => {
  mocks.getDb.mockRejectedValueOnce(new Error('down'))
  vi.spyOn(console, 'error').mockImplementationOnce(() => {})
  expect(await loadPublicPrices()).toBeNull()
  mocks.configured.mockReturnValueOnce(false)
  expect(await loadPublicPrices()).toBeNull()
  expect(html(null)).toContain('cannot be loaded right now')
  expect(html(null)).not.toContain('US$')
})
