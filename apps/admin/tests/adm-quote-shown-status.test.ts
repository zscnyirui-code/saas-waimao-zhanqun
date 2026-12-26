// E1-07/09 and E1-11: a withdrawn or expired quote no longer reads as issued in the editor or its PDF,
// and the PDF says who bears import duties.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { approveAndSendMerchantQuote, createMerchantQuoteDraft } from '@/server/merchant-quotes-payments'
import { readMerchantQuoteEditorSnapshot } from '@/server/quote-editor-server'
import { withdrawMerchantQuote } from '@/server/quote-list'
import { renderMerchantQuotePdf } from '@/server/quote-pdf'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

describe('quote status and duties as the merchant sees them', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const session = { tenantId: randomUUID(), userId: randomUUID() }

  const sql = (text: string, params: unknown[]) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(text, params)
    })

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'qs-status', 'Status Co', 'S', 'CN', 'lighting', '1.0', 'ACTIVE')`,
      [session.tenantId],
    )
    await sql(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'status@example.test', 'Owner')`, [session.userId])
    await sql(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [session.tenantId, session.userId])
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  async function quote(incoterm: 'FOB' | 'DDP', validUntil?: string): Promise<string> {
    const { id } = await createMerchantQuoteDraft(db, session, {
      currency: 'USD',
      incoterm,
      incotermPlace: 'Hamburg',
      lines: [{ description: 'LED panel', quantity: '10', unit: 'pcs', unitPriceMinor: '2400' }],
    })
    await approveAndSendMerchantQuote(db, session, id, validUntil ? { validUntil } : {})
    return id
  }

  async function shown(id: string) {
    const snapshot = await readMerchantQuoteEditorSnapshot(db, session, id)
    const pdf = Buffer.from((await renderMerchantQuotePdf(db, session, id, 'quote')).bytes).toString('latin1')
    return { status: snapshot.quote.status, revision: snapshot.revisions[0]?.status, pdf }
  }

  it('a live quote stays SENT and names the buyer for duties', async () => {
    const live = await shown(await quote('FOB'))
    expect(live).toMatchObject({ status: 'SENT', revision: 'SENT' })
    expect(live.pdf).toContain('Import duties and taxes: borne by the buyer')
    expect(live.pdf).not.toMatch(/WITHDRAWN|EXPIRED/)
  })

  it('a withdrawn quote reads WITHDRAWN; DDP duties are the seller’s', async () => {
    const id = await quote('DDP')
    await withdrawMerchantQuote(db, session, id)
    const gone = await shown(id)
    expect(gone).toMatchObject({ status: 'WITHDRAWN', revision: 'WITHDRAWN' })
    expect(gone.pdf).toContain('(WITHDRAWN)')
    expect(gone.pdf).toContain('Import duties and taxes: borne by the seller')
  })

  it('a quote past its valid-until date reads EXPIRED', async () => {
    const id = await quote('FOB', new Date(Date.now() + 1500).toISOString())
    await new Promise((resolve) => setTimeout(resolve, 2000))
    const old = await shown(id)
    expect(old).toMatchObject({ status: 'EXPIRED', revision: 'EXPIRED' })
    expect(old.pdf).toContain('(EXPIRED)')
  })
})
