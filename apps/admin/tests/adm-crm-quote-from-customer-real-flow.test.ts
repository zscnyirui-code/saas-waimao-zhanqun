// #17: a quote started from a customer reads the buyer by contact id and keeps it. Real migrations and `admin`
// database entry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMerchantQuoteDraft, createQuoteDraftSchema } from '@/server/merchant-quotes-payments'
import { canCreateQuote, readQuoteBuyer } from '@/server/quote-buyer'
import { readMerchantQuoteEditorSnapshot } from '@/server/quote-editor-server'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

describe('quote started from a customer', () => {
  let tdb: TestDb
  type Member = { tenantId: string; userId: string }
  let a: Member
  let b: Member
  let viewer: Member
  let contactId: string

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const id = async (sql: string, params: unknown[]) => ((await tx.query<{ id: string }>(sql, params)).rows[0] as { id: string }).id
      const tenant = (slug: string) =>
        id(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
          [slug],
        )
      const member = async (tenantId: string, name: string, role: string) => {
        const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${name}@quote.test`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
        return { tenantId, userId }
      }
      const one = await tenant('quote-one')
      a = await member(one, 'owner-one', 'OWNER')
      viewer = await member(one, 'viewer-one', 'VIEWER')
      b = await member(await tenant('quote-two'), 'owner-two', 'OWNER')
      const company = await id("INSERT INTO company (tenant_id, name) VALUES ($1, 'Roy Ltd') RETURNING id", [one])
      contactId = await id("INSERT INTO contact (tenant_id, company_id, name, email, country) VALUES ($1, $2, 'Ann', 'ann@roy.test', 'DE') RETURNING id", [
        one,
        company,
      ])
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('reads the buyer for its own workspace only and saves it on the draft', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    expect(await readQuoteBuyer(db, a, contactId)).toEqual({ id: contactId, name: 'Ann', email: 'ann@roy.test', company: 'Roy Ltd', country: 'DE' })
    expect(await readQuoteBuyer(db, b, contactId)).toBeNull()
    expect([await canCreateQuote(db, a), await canCreateQuote(db, viewer)]).toEqual([true, false])

    const input = createQuoteDraftSchema.parse({ currency: 'USD', contactId, lines: [{ description: 'Panel', quantity: '10' }] })
    await expect(createMerchantQuoteDraft(db, b, input)).rejects.toMatchObject({ code: 'not_found' })
    const quote = await createMerchantQuoteDraft(db, a, input)
    const saved = await db.asTenant({ ...a, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query('SELECT contact_id, inquiry_id FROM quote WHERE id = $1::uuid', [quote.id]),
    )
    expect(saved.rows).toEqual([{ contact_id: contactId, inquiry_id: null }])
    // The saved quote's own page shows the same buyer
    expect((await readMerchantQuoteEditorSnapshot(db, a, quote.id)).quote).toMatchObject({ buyerCompany: 'Roy Ltd · Ann', buyerEmail: 'ann@roy.test' })
  })
})
