// F5-02 / F5-03: both marketing routes give the same product-aware draft and the same complete lead conversion.
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { sessionRef, getDbMock } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDbMock: vi.fn<() => Promise<Db>>(),
}))
vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/session', () => ({ currentSession: async () => sessionRef.current, requireSession: async () => sessionRef.current }))

import { POST as postInteractions } from '@/app/api/r3/interactions/route'
import { POST as postMarketing } from '@/app/api/r3/marketing/route'
import { extractBuyerCompany } from '@/server/f5-interactions-pg'
import { readMerchantInquiryDetail } from '@/server/merchant-inquiries-workbench'

const ORIGIN = 'https://admin.neutral-host.test'

describe('F5-02 reply draft and F5-03 lead conversion', () => {
  let tdb: TestDb
  let db: Db
  const tenantId = randomUUID()
  const as = (): AdminSession => ({ tenantId, userId: randomUUID() })
  const [owner, sales, otherSales] = [as(), as(), as()]

  const sql = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  const send = async (route: typeof postMarketing, path: string, session: AdminSession, fields: Record<string, string>) => {
    sessionRef.current = session
    const body = new FormData()
    for (const [k, v] of Object.entries(fields)) body.set(k, v)
    return route(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN }, body }))
  }
  const viaMarketing = (session: AdminSession, fields: Record<string, string>) => send(postMarketing, '/api/r3/marketing', session, fields)
  const viaInteractions = (session: AdminSession, fields: Record<string, string>) => send(postInteractions, '/api/r3/interactions', session, fields)

  const record = async (post: typeof viaMarketing, sender: string, bodyText: string) => {
    expect((await post(owner, { action: 'create_interaction', platform: 'LINKEDIN', senderDisplayName: sender, bodyText })).status).toBe(303)
    const [row] = await sql<{ id: string; ai_reply_draft: string }>(
      'SELECT id::text AS id, ai_reply_draft FROM social_interaction WHERE tenant_id = $1::uuid AND sender_display_name = $2',
      [tenantId, sender],
    )
    if (!row) throw new Error('interaction not stored')
    return row
  }

  beforeAll(async () => {
    tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: true })
    db = createEntryDb(tdb.appDriver, 'admin')
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, sales_sees_own_inquiries_only)
       VALUES ($1::uuid, $2, 'Bottle Export Co', '水瓶出口', 'SG', 'lighting', '1.0', 'ACTIVE', true)`,
      [tenantId, `f5-${tenantId.slice(0, 8)}`],
    )
    for (const [who, role] of [
      [owner, 'OWNER'],
      [sales, 'SALES'],
      [otherSales, 'SALES'],
    ] as const) {
      await sql('INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, $2, $3)', [who.userId, `${who.userId}@example.test`, role])
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE')", [tenantId, who.userId, role])
    }
    const repos = createPgDatabaseRepositories(db)
    for (const [nameZh, titleEn, status, moq] of [
      ['不锈钢水瓶', 'Stainless Steel Water Bottle 750ml', 'ACTIVE', '300 pcs'],
      ['铝制水瓶', 'Aluminium Sport Flask', 'DRAFT', '999 pcs'],
    ] as const) {
      const productId = randomUUID()
      await sql('INSERT INTO product (id, tenant_id, sku, model_no, name_zh, slug, status) VALUES ($1::uuid, $2::uuid, $3, $3, $4, $5, $6)', [
        productId,
        tenantId,
        `B-${moq.slice(0, 3)}`,
        nameZh,
        `p-${productId.slice(0, 8)}`,
        status,
      ])
      await sql("INSERT INTO product_copy (tenant_id, product_id, locale, title, author_type) VALUES ($1::uuid, $2::uuid, 'en', $3, 'SYSTEM')", [
        tenantId,
        productId,
        titleEn,
      ])
      for (const [attributeKey, value, confirm] of [
        ['moq', moq, true],
        ['warranty_period', status === 'ACTIVE' ? '24 months' : '99 months', status === 'ACTIVE'],
      ] as const) {
        const fact = await repos.createDraftFactInDb({
          tenantId,
          userId: owner.userId,
          subjectType: 'PRODUCT',
          subjectId: productId,
          attributeKey,
          origin: 'OWNER_INPUT',
          value: { t: 'text', text: value },
        })
        if (confirm) await repos.confirmFactInDb({ tenantId, actor: { type: 'USER', id: owner.userId }, factId: fact.id })
      }
    }
  }, 180_000)
  beforeEach(() => {
    getDbMock.mockReset().mockResolvedValue(db)
  })
  afterAll(async () => {
    await tdb?.close()
  }, 60_000)

  it.each([
    ['marketing', viaMarketing],
    ['interactions', viaInteractions],
  ] as const)('answers in the language of the question with active products and confirmed facts (%s route)', async (name, post) => {
    const zh = await record(post, `Zh ${name}`, '你好，不锈钢水瓶订500个，起订量是多少？保修多久？')
    expect(zh.ai_reply_draft).toMatch(/^您好/)
    for (const part of ['不锈钢水瓶', '300 pcs', '24 months']) expect(zh.ai_reply_draft).toContain(part)

    const en = await record(post, `En ${name}`, 'What is the MOQ for stainless steel water bottles?')
    expect(en.ai_reply_draft).toContain('Stainless Steel Water Bottle 750ml')
    expect(en.ai_reply_draft).toContain('300 pcs')
    for (const draft of [zh, en]) expect(draft.ai_reply_draft).not.toMatch(/999|99 months|Aluminium|铝制/)
  })

  it('names the product when no confirmed fact answers the question', async () => {
    const row = await record(viaMarketing, 'Voltage', 'Which colours do your stainless steel water bottles come in?')
    expect(row.ai_reply_draft).toContain('Stainless Steel Water Bottle 750ml')
  })

  it.each([
    ['marketing', viaMarketing],
    ['interactions', viaInteractions],
  ] as const)('stores the company, one contact and the assignee, and shows contactId (%s route)', async (name, post) => {
    const ids: string[] = []
    for (const n of [1, 2]) {
      const lead = await record(
        post,
        `Lead ${name} ${n}`,
        `Hello, we are QA F5-03 ${name.toUpperCase()} Trading Co sourcing stainless steel water bottles, 500 pcs.`,
      )
      const done = await post(sales, { action: 'convert_to_inquiry', interactionId: lead.id, buyerEmail: `buyer-${name}@example.test` })
      expect(done.status).toBe(303)
      const [row] = await sql<{ id: string }>('SELECT converted_inquiry_id::text AS id FROM social_interaction WHERE id = $1::uuid', [lead.id])
      ids.push(row?.id ?? '')
    }
    const details = await Promise.all(ids.map((id) => readMerchantInquiryDetail(db, sales, id)))
    expect(details.map((d) => d.inquiry.buyerCompany)).toEqual(Array(2).fill(`QA F5-03 ${name.toUpperCase()} Trading Co`))
    expect(details.map((d) => d.inquiry.assigneeId)).toEqual([sales.userId, sales.userId])
    expect(details[0]?.inquiry.contactId).toBeTruthy()
    expect(details[1]?.inquiry.contactId).toBe(details[0]?.inquiry.contactId)
    const linked = await sql<{ name: string }>('SELECT c.name FROM contact p JOIN company c ON c.id = p.company_id WHERE p.id = $1::uuid', [
      details[0]?.inquiry.contactId,
    ])
    expect(linked).toEqual([{ name: `QA F5-03 ${name.toUpperCase()} Trading Co` }])
    await expect(readMerchantInquiryDetail(db, otherSales, ids[0] ?? '')).rejects.toMatchObject({ code: 'not_found' })
  })

  it.each([
    ['Hi, this is Acme Import Co., Ltd. We need a quote', 'Acme Import Co., Ltd'],
    ['我们是上海明亮贸易有限公司，想采购水瓶', '上海明亮贸易有限公司'],
    ['Does your company offer samples?', null],
    ['Our Company needs 500 bottles', null],
    ['请问贵公司的起订量是多少？', null],
  ])('reads the company in %j', (text, expected) => {
    expect(extractBuyerCompany(text)).toBe(expected)
  })
})
