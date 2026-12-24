// ADMIN #82 /quotes: the list shows stored quotes with their customer and status, and duplicate / delete / withdraw
// persist. Real migrations and the `admin` database entry.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { approveAndSendMerchantQuote, createMerchantQuoteDraft } from '@/server/merchant-quotes-payments'
import { duplicateMerchantQuote, listMerchantQuotesAndPaymentsWithCustomers, withdrawMerchantQuote } from '@/server/quote-list'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

describe('#82 quote list', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const one = { tenantId: '', userId: '', tenantSlug: 'list-one' }
  const two = { tenantId: '', userId: '', tenantSlug: 'list-two' }
  let sentId = ''
  let draftId = ''

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const who of [one, two]) {
        const t = await tx.query<{ id: string }>(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, 'Example Co', '示例', 'VN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
          [who.tenantSlug],
        )
        const u = await tx.query<{ id: string }>(`INSERT INTO user_account (email, display_name, email_verified_at) VALUES ($1, 'Owner', now()) RETURNING id`, [
          `owner@${who.tenantSlug}.test`,
        ])
        who.tenantId = t.rows[0]?.id ?? ''
        who.userId = u.rows[0]?.id ?? ''
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [who.tenantId, who.userId])
      }
    })
    const inquiry = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const r = await tx.query<{ id: string }>(
        `INSERT INTO inquiry (tenant_id, channel, message, buyer_name, buyer_company) VALUES ($1, 'MANUAL', 'valves', 'Anna Berg', 'Berg GmbH') RETURNING id`,
        [one.tenantId],
      )
      return r.rows[0]?.id ?? ''
    })
    const line = { description: 'Brass valve', quantity: '500', unitPriceMinor: '420' }
    sentId = (await createMerchantQuoteDraft(db, one, { currency: 'EUR', inquiryId: inquiry, lines: [line] })).id
    await approveAndSendMerchantQuote(db, one, sentId)
    draftId = (await createMerchantQuoteDraft(db, one, { currency: 'USD', lines: [line] })).id
  }, 180_000)
  afterAll(async () => {
    await tdb?.close()
  })

  const list = async (who: typeof one) => (await listMerchantQuotesAndPaymentsWithCustomers(db, who)).quotes
  const row = async (id: string) => (await list(one)).find((q) => q.id === id)

  it('shows the linked customer, amount, currency and status', async () => {
    expect(await row(sentId)).toMatchObject({ customerName: 'Berg GmbH · Anna Berg', currency: 'EUR', totalMinor: '210000', displayStatus: 'sent' })
    expect(await row(draftId)).toMatchObject({ customerName: null, currency: 'USD', displayStatus: 'draft' })
    expect(await list(two)).toEqual([])
  })

  it('another workspace cannot duplicate or withdraw', async () => {
    await expect(duplicateMerchantQuote(db, two, sentId)).rejects.toMatchObject({ code: 'not_found' })
    await expect(withdrawMerchantQuote(db, two, sentId)).rejects.toMatchObject({ code: 'not_found' })
    await expect(withdrawMerchantQuote(db, two, draftId)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('duplicates into a new draft with the same lines, withdraws the buyer link and deletes drafts', async () => {
    const copy = await duplicateMerchantQuote(db, one, sentId)
    expect(await row(copy.id)).toMatchObject({ customerName: 'Berg GmbH · Anna Berg', totalMinor: '210000', number: null, displayStatus: 'draft' })

    await expect(withdrawMerchantQuote(db, one, sentId)).resolves.toEqual({ deleted: false })
    expect(await row(sentId)).toMatchObject({ displayStatus: 'withdrawn' })

    await expect(withdrawMerchantQuote(db, one, copy.id)).resolves.toEqual({ deleted: true })
    expect((await list(one)).map((q) => q.id).sort()).toEqual([sentId, draftId].sort())
  })
})
