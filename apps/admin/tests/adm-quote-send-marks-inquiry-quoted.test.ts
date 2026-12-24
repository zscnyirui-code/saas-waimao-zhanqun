// D2-03 / inquiryMachine: issuing a quote moves its inquiry to QUOTED; a closed (WON) inquiry stays as it is.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { approveAndSendMerchantQuote, createMerchantQuoteDraft } from '@/server/merchant-quotes-payments'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const tenantA = '11111111-1111-4111-8111-111111111111'
const tenantB = '22222222-2222-4222-8222-222222222222'
const ownerA = { tenantId: tenantA, userId: 'aaaaaaaa-1111-4111-8111-111111111111' }
const ownerB = { tenantId: tenantB, userId: 'bbbbbbbb-1111-4111-8111-111111111111' }
const open = 'dddddddd-1111-4111-8111-111111111111'
const won = 'dddddddd-2222-4222-8222-222222222222'

describe('quote sent, inquiry quoted', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const status = async (id: string) =>
    (
      await tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        return tx.query<{ status: string }>('SELECT status FROM inquiry WHERE id = $1', [id])
      })
    ).rows[0]?.status
  const send = async (inquiryId: string) => {
    const draft = await createMerchantQuoteDraft(db, ownerA as never, {
      currency: 'USD',
      inquiryId,
      lines: [{ description: 'Lamp', quantity: '10', unitPriceMinor: '100' }],
    })
    await approveAndSendMerchantQuote(db, ownerA as never, draft.id)
    return draft.id
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    await tdb.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
        ('${tenantA}','quoted-a','A','A','CN','lighting','1.0','ACTIVE'),
        ('${tenantB}','quoted-b','B','B','CN','lighting','1.0','ACTIVE');
      INSERT INTO user_account(id,email,display_name) VALUES
        ('${ownerA.userId}','owner@a.example.test','a'), ('${ownerB.userId}','owner@b.example.test','b');
      INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenantA}','${ownerA.userId}','OWNER'), ('${tenantB}','${ownerB.userId}','OWNER');
      INSERT INTO inquiry(id,tenant_id,channel,buyer_name,message) VALUES
        ('${open}','${tenantA}','WEB_FORM','Anna','500 panels'), ('${won}','${tenantA}','WEB_FORM','Bo','10 lamps');
      UPDATE inquiry SET status = 'IN_PROGRESS' WHERE id = '${won}';
      UPDATE inquiry SET status = 'WON' WHERE id = '${won}';`)
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('moves an open inquiry and leaves a won one', async () => {
    const quoteId = await send(open)
    expect(await status(open)).toBe('QUOTED')
    await send(won)
    expect(await status(won)).toBe('WON')
    await expect(approveAndSendMerchantQuote(db, ownerB as never, quoteId)).rejects.toMatchObject({ code: 'not_found' })
  })
})
