// The quote editor and its send confirmation name the buyer of a quote made from an inquiry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

vi.mock('@/server/session', () => ({ requireSession: vi.fn(), currentSession: vi.fn() }))

import { normalizeQuoteSnapshot } from '@/app/quotes/editor/[quoteId]/quote-editor-model'
import { readMerchantQuoteEditorSnapshot } from '@/server/quote-editor-server'

const tenantA = '11111111-1111-4111-8111-111111111111'
const tenantB = '22222222-2222-4222-8222-222222222222'
const ownerA = { tenantId: tenantA, userId: 'aaaaaaaa-1111-4111-8111-111111111111' }
const ownerB = { tenantId: tenantB, userId: 'bbbbbbbb-1111-4111-8111-111111111111' }
const inquiryA = 'dddddddd-1111-4111-8111-111111111111'
const quoteA = 'cccccccc-1111-4111-8111-111111111111'

describe('quote editor buyer', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    await tdb.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
        ('${tenantA}','quote-a','A','A','CN','lighting','1.0','ACTIVE'),
        ('${tenantB}','quote-b','B','B','CN','lighting','1.0','ACTIVE');
      INSERT INTO user_account(id,email,display_name) VALUES
        ('${ownerA.userId}','owner@a.example.test','a'), ('${ownerB.userId}','owner@b.example.test','b');
      INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenantA}','${ownerA.userId}','OWNER'), ('${tenantB}','${ownerB.userId}','OWNER');
      INSERT INTO inquiry(id,tenant_id,channel,buyer_name,buyer_company,buyer_email,message)
        VALUES ('${inquiryA}','${tenantA}','WEB_FORM','Anna Buyer','Buyer GmbH','anna@buyer.example.test','500 panels');
      INSERT INTO quote(id,tenant_id,kind,currency,locale,inquiry_id) VALUES ('${quoteA}','${tenantA}','QUOTE','USD','en','${inquiryA}');`)
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('shows company, contact and masked email to this workspace only', async () => {
    const snapshot = normalizeQuoteSnapshot(await readMerchantQuoteEditorSnapshot(db, ownerA, quoteA), quoteA)
    expect(snapshot.buyerCompanyDisplay).toBe('Buyer GmbH · Anna Buyer')
    expect(snapshot.hasBuyerEmail).toBe(true)
    expect(snapshot.buyerEmailMasked).toContain('@buyer.example.test')
    expect(snapshot.buyerEmailMasked).not.toContain('anna@')
    await expect(readMerchantQuoteEditorSnapshot(db, ownerB, quoteA)).rejects.toMatchObject({ code: 'not_found' })
  })
})
