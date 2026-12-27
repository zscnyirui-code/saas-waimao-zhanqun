// B2-10 / B2-11: expiry reminders and "where is this fact used" computed from stored rows, then page drafts moved to the new value.
// Real migrations and the `admin` database entry.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readFactTracking, syncFactPages } from '@/server/fact-tracking'
import { confirmMerchantDraftFact, createMerchantDraftFact, createMerchantProduct, updateMerchantProductBasic } from '@/server/merchant-catalog-ledger'
import { createMerchantQuoteDraft, updateMerchantQuoteDraft } from '@/server/merchant-quotes-payments'
import { createHomeDraft } from '@/server/pages'
import { saveProductPricing } from '@/server/product-pricing'
import { duplicateMerchantQuote } from '@/server/quote-list'
import { listStoredQuotePrices } from '@/server/quote-price-link'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { createPgDatabaseRepositories } from '../../../packages/db-repositories/src'

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)

describe('fact expiry reminders and usage tracking', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const sessions: Record<string, AdminSession> = {}
  const siteId = '5a000000-0000-4000-8000-000000000001'

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [name, slug, role] of [
        ['owner', 'acme', 'OWNER'],
        ['viewer', 'acme', 'VIEWER'],
        ['other', 'other', 'OWNER'],
      ]) {
        await tx.query(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') ON CONFLICT (slug) DO NOTHING`,
          [slug],
        )
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${name}@x.test`])
        const { rows } = await tx.query<AdminSession>(
          `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u
            WHERE t.slug = $1 AND u.email = $2 RETURNING tenant_id AS "tenantId", user_id AS "userId"`,
          [slug, `${name}@x.test`, role],
        )
        sessions[name as string] = rows[0] as AdminSession
      }
      await tx.query("INSERT INTO site(id,tenant_id,default_locale,locales) VALUES ($1,$2,'en',ARRAY['en'])", [siteId, sessions.owner?.tenantId])
    })
  }, 60_000)
  afterAll(async () => {
    await tdb.close()
  })

  const as = (who: string) => sessions[who] as AdminSession
  const confirmed = async (attributeKey: string, n: number, validUntil: string | null = null) => {
    const draft = await createMerchantDraftFact(db, as('owner'), {
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey,
      value: { t: 'number', n },
      validUntil,
    })
    await confirmMerchantDraftFact(db, as('owner'), draft.id)
    return draft.id
  }

  it('reminds at 30 and 7 days, lists the pages that use a changed fact and moves their drafts', async () => {
    const soon = await confirmed('employee_count', 80, day(5))
    await confirmed('production_lines', 4, day(20))
    await confirmed('annual_capacity', 900, day(90))
    const { pageId } = await createHomeDraft(db, as('owner'), siteId, 'en', {
      root: { props: { title: 'Home' } },
      content: [{ type: 'FactoryStats', props: { id: 'stats', title: 'Numbers', items: [{ label: 'Staff', value: { $fact: soon } }] } }],
    })

    const before = await readFactTracking(db, as('owner'))
    expect(before.expiring.map((f) => [f.attributeKey, f.daysLeft, f.useCount])).toEqual([
      ['employee_count', 5, 1],
      ['production_lines', 20, 0],
    ])
    expect(before.used).toMatchObject([{ factId: soon, state: 'current', uses: [{ kind: 'page', id: pageId, label: '/' }] }])
    await expect(syncFactPages(db, as('owner'), soon)).rejects.toMatchObject({ code: 'conflict' })

    const next = await confirmed('employee_count', 95)
    const changed = await readFactTracking(db, as('owner'))
    expect(changed.used).toMatchObject([{ factId: soon, state: 'replaced', replacement: { factId: next, value: '95' }, uses: [{ id: pageId }] }])

    expect(await readFactTracking(db, as('other'))).toMatchObject({ expiring: [], used: [] })
    await expect(syncFactPages(db, as('other'), soon)).rejects.toMatchObject({ code: 'conflict' })
    await expect(syncFactPages(db, as('viewer'), soon)).rejects.toMatchObject({ code: 'forbidden' })

    expect(await syncFactPages(db, as('owner'), soon)).toEqual({ pages: 1 })
    const stored = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<{ draft_version: number; draft: string }>('SELECT draft_version, draft_data::text AS draft FROM page WHERE id=$1', [pageId]))
        .rows[0]
    })
    expect(stored?.draft_version).toBe(2)
    expect(stored?.draft).toContain(next)
    expect(stored?.draft).not.toContain(soon)
    expect((await readFactTracking(db, as('owner'))).used).toMatchObject([{ factId: next, state: 'current' }])
  })

  it('counts a fact as expired from its expiry date on', async () => {
    const id = await confirmed('founded_year', 2001, day(1))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('UPDATE fact SET valid_until = $2::date WHERE id = $1', [id, day(0)])
    })
    expect((await readFactTracking(db, as('owner'))).expiring[0]).toMatchObject({ factId: id, daysLeft: 0 })
  })

  it('lists the published product page, and the open quotes built from a changed public price', async () => {
    const owner = as('owner')
    const product = await createMerchantProduct(db, owner, { nameZh: 'Lamp', slug: 'lamp' })
    const spec = await createMerchantDraftFact(db, owner, {
      subjectType: 'PRODUCT',
      subjectId: product.id,
      attributeKey: 'wattage',
      value: { t: 'number', n: 9 },
    })
    await confirmMerchantDraftFact(db, owner, spec.id)
    await updateMerchantProductBasic(db, owner, product.id, { status: 'ACTIVE' })
    const doc = {
      root: { props: { title: 'Lamp' } },
      content: [{ type: 'FactoryStats', props: { id: 'specs', title: 'Specs', items: [{ label: 'W', value: { $fact: spec.id } }] } }],
    }
    await createPgDatabaseRepositories(db).publishSiteReleaseInDb({
      ...owner,
      defaultLocale: 'en',
      locales: ['en'],
      specJson: { schemaVersion: '1.0', pages: [], catalogPages: [{ route: '/products/lamp', document: { schemaVersion: 1, locales: { en: doc } } }] },
      factCheckJson: { ok: true },
      storagePrefix: `releases/${owner.tenantId}/one/`,
    })

    const price = (minor: number) =>
      saveProductPricing(db, owner, product.id, {
        mode: 'TIERED_PUBLIC',
        currency: 'USD',
        tiers: [{ minQty: 10, unitPriceMinor: minor }],
        rangeMinMinor: null,
        rangeMaxMinor: null,
        validUntil: day(60),
      })
    await price(500)
    const [tier] = await listStoredQuotePrices(db, owner)
    expect(tier).toMatchObject({ productId: product.id, unitPriceMinor: '500', minQty: '10', currency: 'USD' })
    await expect(listStoredQuotePrices(db, as('viewer'))).rejects.toMatchObject({ code: 'forbidden' })
    expect(await listStoredQuotePrices(db, as('other'))).toEqual([])

    const line = { productId: product.id, priceTierId: tier?.priceTierId, description: 'Lamp', quantity: '20' }
    const fromStored = await createMerchantQuoteDraft(db, owner, { currency: 'USD', lines: [{ ...line, unitPriceMinor: '500' }] })
    await createMerchantQuoteDraft(db, owner, { currency: 'USD', lines: [{ ...line, unitPriceMinor: '450' }] })
    // saving again without the tier id (the quote editor) keeps where the unchanged price came from
    await updateMerchantQuoteDraft(db, owner, fromStored.id, {
      lines: [{ productId: product.id, description: 'Lamp', quantity: '30', unitPriceMinor: '500' }],
    })

    const read = async () => (await readFactTracking(db, owner)).used
    const priceFact = (await read()).find((f) => f.attributeKey === 'public_price')
    expect(priceFact?.uses.filter((u) => u.kind === 'quote').map((u) => u.id)).toEqual([fromStored.id])
    expect((await read()).find((f) => f.factId === spec.id)?.uses.map((u) => [u.kind, u.label])).toEqual([
      ['live', '/products/lamp'],
      ['product', 'Lamp'],
    ])

    await price(600)
    const changed = (await read()).find((f) => f.factId === priceFact?.factId)
    expect(changed).toMatchObject({ state: 'replaced', uses: [{ kind: 'quote', id: fromStored.id }] })
    expect(changed?.replacement?.value).toContain('6.00')
    // a copy keeps the old amount and stays listed
    const copy = await duplicateMerchantQuote(db, owner, fromStored.id)
    expect(
      (await read())
        .find((f) => f.factId === priceFact?.factId)
        ?.uses.map((u) => u.id)
        .sort(),
    ).toEqual([copy.id, fromStored.id].sort())
    const stored = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<{ price: string }>('SELECT unit_price_minor::text AS price FROM quote_line WHERE quote_id=$1', [fromStored.id])).rows[0]
    })
    expect(stored?.price).toBe('500')

    // B2-10: the published page still carries the fact after it expires
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('UPDATE fact SET valid_until = $2::date WHERE id = $1', [spec.id, day(0)])
    })
    expect((await readFactTracking(db, owner)).expiring.find((f) => f.factId === spec.id)).toMatchObject({
      daysLeft: 0,
      liveRoutes: ['/products/lamp'],
    })
    expect((await readFactTracking(db, as('other'))).used).toEqual([])
  })
})
