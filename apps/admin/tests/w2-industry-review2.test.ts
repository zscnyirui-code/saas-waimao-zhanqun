// The sample product and the trade of the shop always agree. A trade change locks the tenant row; the route has to hold
// that row as well from the moment it reads the trade until its inserts are committed. PGlite has one connection, so the
// waiting itself cannot be shown here: the statements the real route sends are looked at instead.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Db, Tx } from '../../../packages/db/src/client'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { onPlatform, type Shop } from './w2-industry-kit'

const ctx = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { POST as seedStarter } from '@/app/api/home/seed-starter/route'
import { changeIndustryPack } from '@/server/industry-pack-choice'

const ORIGIN = 'https://admin.neutral-host.test'

describe('the sample product and a change of trade', () => {
  let tdb: TestDb
  let real: Db
  /** Every statement of the route, with the number of the transaction it ran in */
  let sent: { transaction: number; text: string; params: readonly unknown[] }[] = []
  const { sql, openShop, ensurePacks } = onPlatform(() => tdb)

  beforeAll(async () => {
    tdb = await createTestDb()
    real = createEntryDb(tdb.appDriver, 'admin')
    let transactions = 0
    const asTenant: Db['asTenant'] = (who, fn) =>
      real.asTenant(who, (tx) => {
        const transaction = ++transactions
        const query = (text: string, params: unknown[] = []) => {
          sent.push({ transaction, text: text.replace(/--.*$/gm, ' ').replace(/\s+/g, ' ').trim(), params })
          return tx.query(text, params)
        }
        return fn(new Proxy(tx, { get: (target, key) => (key === 'query' ? query : Reflect.get(target, key, target)) }) as Tx)
      })
    ctx.getDb.mockResolvedValue(new Proxy(real, { get: (target, key) => (key === 'asTenant' ? asTenant : Reflect.get(target, key, target)) }))
    await ensurePacks()
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })
  beforeEach(() => {
    sent = []
  })

  const press = (shop: Shop) => {
    ctx.session = { tenantId: shop.tenantId, userId: shop.userId }
    const request = new Request(`${ORIGIN}/api/home/seed-starter`, { method: 'POST' })
    request.headers.set('origin', ORIGIN)
    return seedStarter(request)
  }
  const change = (shop: Shop, code: string) =>
    changeIndustryPack(real, { tenantId: shop.tenantId, userId: shop.userId } as Parameters<typeof changeIndustryPack>[1], code)
  const stateOf = async (shop: Shop) =>
    (
      await sql(
        `SELECT industry_pack AS trade,
                (SELECT coalesce(array_agg(sku), '{}') FROM product WHERE tenant_id = t.id) AS products,
                (SELECT count(*)::int FROM product_category WHERE tenant_id = t.id AND slug = 'commercial-led-fixtures') AS categories,
                (SELECT count(*)::int FROM fact WHERE tenant_id = t.id) AS facts,
                (SELECT count(*)::int FROM inquiry WHERE tenant_id = t.id) AS inquiries
           FROM tenant t WHERE id = $1`,
        [shop.tenantId],
      )
    )[0]
  const NOTHING = { products: [], categories: 0, facts: 0, inquiries: 0 }
  const SAMPLE = { products: ['DL-12-PRO'], categories: 1, facts: 1, inquiries: 1 }

  it('the trade is read with a lock on the tenant row, in the transaction of the inserts and before them', async () => {
    const shop = await openShop('sample-lock', 'lighting')
    expect((await press(shop)).status).toBe(303)
    expect(await stateOf(shop)).toEqual({ trade: 'lighting', ...SAMPLE })

    const inserts = sent.filter((s) => /\bINSERT INTO\b/i.test(s.text))
    expect(inserts.length).toBeGreaterThan(0)
    const readsTrade = sent.filter((s) => /\bindustry_pack\b.*\bFROM tenant\b/i.test(s.text))
    expect(readsTrade.length).toBeGreaterThan(0)
    for (const read of readsTrade) {
      // FOR KEY SHARE is not enough: it lets a change of industry_pack through
      expect(read.text).toMatch(/\bFOR (SHARE|NO KEY UPDATE|UPDATE)\b/i)
      expect(read.text).not.toMatch(/\bSKIP LOCKED\b/i)
      expect(read.params.includes(shop.tenantId) || /app_tenant_id\(\)/.test(read.text)).toBe(true)
    }
    expect(new Set([...readsTrade, ...inserts].map((s) => s.transaction)).size).toBe(1)
    expect(sent.indexOf(readsTrade[0] as (typeof sent)[number])).toBeLessThan(sent.indexOf(inserts[0] as (typeof sent)[number]))
  })

  it('after a change from lighting to textiles the lighting sample is refused and nothing is created (guard)', async () => {
    const shop = await openShop('sample-to-textiles', 'lighting')
    expect(await change(shop, 'textiles')).toEqual({ changed: true })
    const res = await press(shop)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ code: 'sample_not_for_industry' })
    expect(await stateOf(shop)).toEqual({ trade: 'textiles', ...NOTHING })
  })

  it('after a change from textiles to lighting the sample is the lighting one, once, and then the trade is fixed (guard)', async () => {
    const shop = await openShop('sample-to-lighting', 'textiles')
    const neighbour = await openShop('sample-neighbour', 'textiles')
    expect(await change(shop, 'lighting')).toEqual({ changed: true })
    for (let n = 0; n < 2; n++) expect((await press(shop)).status).toBe(303)
    expect(await stateOf(shop)).toEqual({ trade: 'lighting', ...SAMPLE })
    await expect(change(shop, 'textiles')).rejects.toMatchObject({ code: 'conflict' })
    expect(await stateOf(shop)).toEqual({ trade: 'lighting', ...SAMPLE })
    expect(await stateOf(neighbour)).toEqual({ trade: 'textiles', ...NOTHING })
  })
})
