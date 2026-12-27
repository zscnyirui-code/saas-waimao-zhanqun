// D3: a colleague can read the whole conversation. Real service, migrations, RLS and the `admin` database entry.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { approveAndSendMerchantInquiryReply, readMerchantInquiryDetail, saveMerchantInquiryReplyDraft } from '@/server/merchant-inquiries-workbench'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { acceptPublicInquiryInDb } from '../../../packages/db-repositories/src/public-inquiry-intake.ts'

describe('inquiry thread', () => {
  let tdb: TestDb
  let tenantA = ''
  let tenantB = ''

  const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  async function member(tenantId: string, email: string, name: string, role: string) {
    const [user] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id', [email, name])
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenantId, user?.id, role])
    return { tenantId, userId: user?.id ?? '' } as never
  }
  async function workspace(slug: string) {
    const [tenant] = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'US', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug],
    )
    return tenant?.id ?? ''
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    tenantA = await workspace('thread-a')
    tenantB = await workspace('thread-b')
  }, 240_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it('shows the message and each reply with text, author and state; hides reply text from a viewer; nothing across tenants', async () => {
    const owner = await member(tenantA, 'o@thread-a.test', 'Olga Owner', 'OWNER')
    const sales = await member(tenantA, 's@thread-a.test', 'Sam Sales', 'SALES')
    const viewer = await member(tenantA, 'v@thread-a.test', 'Vera', 'VIEWER')
    const outsider = await member(tenantB, 'o@thread-b.test', 'Other', 'OWNER')
    await acceptPublicInquiryInDb(
      createEntryDb(tdb.appDriver, 'edge'),
      { tenantId: tenantA },
      { idempotencyKey: randomUUID(), buyerName: 'Anna', buyerEmail: 'anna@buyer.example', message: 'Price for 50 pumps?', consent: {} },
    )
    const [inquiry] = await sql<{ id: string }>('SELECT id FROM inquiry')
    const id = inquiry?.id ?? ''
    const db = createEntryDb(tdb.appDriver, 'admin')
    const draft = { language: 'en', tone: 'SHORT', subject: 'Re: pumps', body: '<b>USD 48</b> each\nFOB Shenzhen', pendingFields: [] }
    const saved = await saveMerchantInquiryReplyDraft(db, owner, id, draft as never)
    await approveAndSendMerchantInquiryReply(db, owner, id, { draftId: saved.draft.id, idempotencyKey: randomUUID() })

    const { thread } = await readMerchantInquiryDetail(db, sales, id)
    expect(thread.map((e) => [e.kind, e.body, e.author ?? null])).toEqual([
      ['buyer', 'Price for 50 pumps?', null],
      ['reply', '<b>USD 48</b> each\nFOB Shenzhen', 'Olga Owner'],
    ])
    expect(thread[1]).toMatchObject({ status: 'QUEUED', deliveryEnvironment: 'SANDBOX_QUEUE', toEmail: 'anna@buyer.example' })

    const redacted = await readMerchantInquiryDetail(db, viewer, id)
    expect(redacted.thread[1]).toMatchObject({ body: null, toEmail: '***', author: 'Olga Owner' })
    expect(JSON.stringify(redacted.thread)).not.toContain('USD 48')

    await expect(readMerchantInquiryDetail(db, outsider, id)).rejects.toThrow('inquiry not found')
  })
})
