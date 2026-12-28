// The buyer sees one company name: the merchant's reply is sent under the same name as the automatic confirmation of the
// same language. Real intake, receipt queue, draft and send through the edge and admin database entries.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { approveAndSendMerchantInquiryReply, listMerchantInboxInquiries, saveMerchantInquiryReplyDraft } from '@/server/merchant-inquiries-workbench'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { acceptPublicInquiryInDb, queueInquiryReceiptInDb } from '../../../packages/db-repositories/src/public-inquiry-intake.ts'

const uid = (n: number) => `d1080000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT_A, TENANT_B, OWNER_A, OWNER_B] = [uid(1), uid(2), uid(3), uid(4)]

describe('buyer mail sender name', () => {
  let tdb: TestDb

  beforeAll(async () => {
    tdb = await createTestDb()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
          ($1, 'name-a', 'Alpha Lighting Ltd', '甲照明', 'MY', 'lighting', '1.0', 'ACTIVE'),
          ($2, 'name-b', 'Beta Lighting Ltd', '乙照明', 'VN', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      for (const [user, email, tenant] of [
        [OWNER_A, 'owner@name-a.test', TENANT_A],
        [OWNER_B, 'owner@name-b.test', TENANT_B],
      ]) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [user, email])
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [tenant, user])
      }
    })
  }, 180_000)

  afterAll(async () => {
    await tdb?.close()
  }, 60_000)

  it('sends the reply under the name the confirmation used: legal name to an English buyer, Chinese name to a Chinese one', async () => {
    const edge = createEntryDb(tdb.appDriver, 'edge')
    const db = createEntryDb(tdb.appDriver, 'admin')
    const owner = { userId: OWNER_A, tenantId: TENANT_A } as Parameters<typeof listMerchantInboxInquiries>[1]
    for (const [language, chinese] of [
      ['en', false],
      ['zh-CN', true],
    ] as const) {
      const key = `sender-name-intake-${language}`
      const buyerEmail = `buyer-${language.toLowerCase()}@buyer-co.de`
      await acceptPublicInquiryInDb(
        edge,
        { tenantId: TENANT_A },
        { idempotencyKey: key, message: 'Price please', consent: { explicit: true }, buyerName: 'Anna', buyerEmail },
      )
      await queueInquiryReceiptInDb(edge, TENANT_A, {
        idempotencyKey: key,
        fromEmail: 'no-reply@mail.test',
        subject: '{{company}}',
        body: '{{company}}',
        chinese,
        provider: null,
      })
      const inquiry = (await listMerchantInboxInquiries(db, owner)).items.find((i) => i.buyerEmail === buyerEmail)
      const id = inquiry?.id as string
      const { draft } = await saveMerchantInquiryReplyDraft(db, owner, id, { language, subject: 'Re', body: 'Hello', pendingFields: [] })
      const send = { draftId: draft.id, idempotencyKey: `sender-name-reply-${language}` }
      const other = { userId: OWNER_B, tenantId: TENANT_B } as typeof owner
      await expect(approveAndSendMerchantInquiryReply(db, other, id, send)).rejects.toThrow('not found')
      await approveAndSendMerchantInquiryReply(db, owner, id, send)
      const rows = await tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        const sql = 'SELECT kind, from_name FROM outbound_message WHERE tenant_id = $1 AND inquiry_id = $2 ORDER BY kind'
        return (await tx.query(sql, [TENANT_A, id])).rows
      })
      const name = chinese ? '甲照明' : 'Alpha Lighting Ltd'
      expect(rows).toEqual([
        { kind: 'RECEIPT', from_name: name },
        { kind: 'REPLY', from_name: name },
      ])
    }
  })

  it('without a confirmation, takes the name of the language the buyer wrote in', async () => {
    const edge = createEntryDb(tdb.appDriver, 'edge')
    const db = createEntryDb(tdb.appDriver, 'admin')
    const owner = { userId: OWNER_A, tenantId: TENANT_A } as Parameters<typeof listMerchantInboxInquiries>[1]
    for (const [key, message, name] of [
      ['no-receipt-en', 'Hello, we need your price and lead time for our project', 'Alpha Lighting Ltd'],
      ['no-receipt-zh', '您好，请问价格和交期', '甲照明'],
    ] as const) {
      const buyerEmail = `${key}@buyer-co.de`
      await acceptPublicInquiryInDb(
        edge,
        { tenantId: TENANT_A },
        { idempotencyKey: `${key}-intake`, message, consent: { explicit: true }, buyerName: 'Anna', buyerEmail },
      )
      const id = (await listMerchantInboxInquiries(db, owner)).items.find((i) => i.buyerEmail === buyerEmail)?.id as string
      const { draft } = await saveMerchantInquiryReplyDraft(db, owner, id, { language: 'en', subject: 'Re', body: 'Hello', pendingFields: [] })
      await approveAndSendMerchantInquiryReply(db, owner, id, { draftId: draft.id, idempotencyKey: `${key}-reply` })
      const sent = await tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        return (await tx.query("SELECT from_name FROM outbound_message WHERE inquiry_id = $1 AND kind = 'REPLY'", [id])).rows
      })
      expect(sent).toEqual([{ from_name: name }])
    }
  })

  it('leaves a Chinese confirmation name behind for a buyer who writes another language, once an English one is saved', async () => {
    const edge = createEntryDb(tdb.appDriver, 'edge')
    const db = createEntryDb(tdb.appDriver, 'admin')
    const owner = { userId: OWNER_B, tenantId: TENANT_B } as Parameters<typeof listMerchantInboxInquiries>[1]
    const asPlatform = <T>(text: string, params: unknown[]) =>
      tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        return (await tx.query<T>(text, params)).rows
      })
    await asPlatform("UPDATE tenant SET legal_name = '乙照明有限公司' WHERE id = $1", [TENANT_B])
    const inquiries: (readonly [string, string])[] = []
    for (const [key, message] of [
      ['old-thread-en', 'Hello, we need your price and lead time for our project'],
      ['old-thread-zh', '您好，请问价格和交期'],
    ] as const) {
      const buyerEmail = `${key}@buyer-co.de`
      await acceptPublicInquiryInDb(
        edge,
        { tenantId: TENANT_B },
        { idempotencyKey: `${key}-intake`, message, consent: { explicit: true }, buyerName: 'Anna', buyerEmail },
      )
      await queueInquiryReceiptInDb(edge, TENANT_B, {
        idempotencyKey: `${key}-intake`,
        fromEmail: 'no-reply@mail.test',
        subject: '{{company}}',
        body: '{{company}}',
        chinese: false,
        provider: null,
      })
      const id = (await listMerchantInboxInquiries(db, owner)).items.find((i) => i.buyerEmail === buyerEmail)?.id as string
      inquiries.push([key, id])
    }
    await asPlatform(
      `INSERT INTO company_profile (tenant_id, short_names) VALUES ($1, '{"en":"Beta Lighting"}')
       ON CONFLICT (tenant_id) DO UPDATE SET short_names = EXCLUDED.short_names`,
      [TENANT_B],
    )
    const names: unknown[] = []
    for (const [key, id] of inquiries) {
      const { draft } = await saveMerchantInquiryReplyDraft(db, owner, id, { language: 'en', subject: 'Re', body: 'Hello', pendingFields: [] })
      await approveAndSendMerchantInquiryReply(db, owner, id, { draftId: draft.id, idempotencyKey: `${key}-reply` })
      names.push(...(await asPlatform("SELECT from_name FROM outbound_message WHERE inquiry_id = $1 AND kind = 'REPLY'", [id])))
    }
    expect(names).toEqual([{ from_name: 'Beta Lighting' }, { from_name: '乙照明有限公司' }])
  })
})
