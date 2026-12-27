// Owner decision: an archived product cannot be added to a new quote. Real migrations and the `admin` database entry.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { confirmMerchantDraftFact, createMerchantDraftFact, createMerchantProduct, updateMerchantProductBasic } from '@/server/merchant-catalog-ledger'
import { createMerchantQuoteDraft, updateMerchantQuoteDraft } from '@/server/merchant-quotes-payments'
import { saveProductPricing } from '@/server/product-pricing'
import { archivedProductResponse } from '@/server/quote-archived-products'
import { duplicateMerchantQuote } from '@/server/quote-list'
import { listStoredQuotePrices } from '@/server/quote-price-link'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import type { Db } from '../../../packages/db/src/index.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

/** A product can only go live with a confirmed spec. */
async function listedProduct(db: Db, owner: AdminSession, input: { nameZh: string; slug: string; modelNo?: string }) {
  const made = await createMerchantProduct(db, owner, input)
  const spec = await createMerchantDraftFact(db, owner, {
    subjectType: 'PRODUCT',
    subjectId: made.id,
    attributeKey: 'wattage',
    value: { t: 'number', n: 9 },
  })
  await confirmMerchantDraftFact(db, owner, spec.id)
  return updateMerchantProductBasic(db, owner, made.id, { status: 'ACTIVE' })
}

describe('archived products and new quote lines', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const sessions: Record<string, AdminSession> = {}

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const slug of ['acme', 'other']) {
        await tx.query(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [slug],
        )
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${slug}@x.test`])
        const { rows } = await tx.query<AdminSession>(
          `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, 'OWNER', 'ACTIVE' FROM tenant t, user_account u
            WHERE t.slug = $1 AND u.email = $2 RETURNING tenant_id AS "tenantId", user_id AS "userId"`,
          [slug, `${slug}@x.test`],
        )
        sessions[slug] = rows[0] as AdminSession
      }
    })
  }, 60_000)
  afterAll(async () => {
    await tdb.close()
  })

  const count = async () =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<{ q: number; l: number }>('SELECT (SELECT count(*)::int FROM quote) AS q, (SELECT count(*)::int FROM quote_line) AS l')).rows[0]
    })

  it('refuses every path that adds a line, keeps existing lines editable and allows it again after restore', async () => {
    const owner = sessions.acme as AdminSession
    const lamp = await listedProduct(db, owner, { nameZh: 'Old lamp', slug: 'old-lamp' })
    const fan = await listedProduct(db, owner, { nameZh: 'Fan', slug: 'fan' })
    const line = (productId: string, quantity = '1') => ({ productId, description: 'Item', quantity, unitPriceMinor: '100' })
    const old = await createMerchantQuoteDraft(db, owner, { currency: 'USD', lines: [line(lamp.id)] })
    const other = await createMerchantQuoteDraft(db, owner, { currency: 'USD', lines: [line(fan.id)] })
    const status = (value: 'DISCONTINUED' | 'ACTIVE') => updateMerchantProductBasic(db, owner, lamp.id, { status: value })
    await saveProductPricing(db, owner, lamp.id, {
      mode: 'TIERED_PUBLIC',
      currency: 'USD',
      tiers: [{ minQty: 1, unitPriceMinor: 100 }],
      rangeMinMinor: null,
      rangeMaxMinor: null,
      validUntil: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
    })
    expect(await listStoredQuotePrices(db, owner)).toHaveLength(1)
    await status('DISCONTINUED')
    expect(await listStoredQuotePrices(db, owner)).toEqual([])
    const before = await count()

    const refused = await createMerchantQuoteDraft(db, owner, { currency: 'USD', lines: [line(fan.id), line(lamp.id)] }).catch((e: unknown) => e)
    const res = archivedProductResponse(refused)
    expect(res?.status).toBe(422)
    expect(await res?.json()).toMatchObject({ code: 'product_archived', products: ['Old lamp'] })
    // added to another quote, a second line on the quote that has it, and a copy
    for (const attempt of [
      updateMerchantQuoteDraft(db, owner, other.id, { lines: [line(fan.id), line(lamp.id)] }),
      updateMerchantQuoteDraft(db, owner, old.id, { lines: [line(lamp.id), line(lamp.id.toUpperCase())] }),
      duplicateMerchantQuote(db, owner, old.id),
    ]) {
      await expect(attempt).rejects.toMatchObject({ details: { reason: 'product_archived' } })
    }
    expect(await count()).toEqual(before)

    await updateMerchantQuoteDraft(db, owner, old.id, { lines: [line(lamp.id, '7')] })
    expect(await count()).toEqual(before)

    // the other workspace is not affected, and cannot learn the product's name
    const stranger = sessions.other as AdminSession
    await expect(createMerchantQuoteDraft(db, stranger, { currency: 'USD', lines: [line(lamp.id)] })).rejects.not.toMatchObject({
      details: { reason: 'product_archived' },
    })
    expect(await count()).toEqual(before)

    await status('ACTIVE')
    await createMerchantQuoteDraft(db, owner, { currency: 'USD', lines: [line(lamp.id)] })
    await duplicateMerchantQuote(db, owner, old.id)
    expect((await count())?.q).toBe((before?.q ?? 0) + 2)
  })
})
