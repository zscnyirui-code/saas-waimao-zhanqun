// The inquiry receipt is named inside the database (migration 1439); every other buyer mail is named by
// buyer-seller-name.ts. Same inputs, same name.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buyerSellerName } from '@/server/buyer-seller-name'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { acceptPublicInquiryInDb, queueInquiryReceiptInDb } from '../../../packages/db-repositories/src/public-inquiry-intake.ts'

const CN = '北门灯饰有限公司'
type Names = Record<string, string>
interface Case {
  legal: string
  display?: string
  legalNames?: Names
  shortNames?: Names
  hidden?: boolean
  en: string
  zh: string
}
const CASES: readonly Case[] = [
  { legal: 'Northgate Lighting Co., Ltd.', legalNames: { 'zh-CN': CN }, en: 'Northgate Lighting Co., Ltd.', zh: CN },
  { legal: CN, shortNames: { en: 'Northgate' }, en: 'Northgate', zh: CN },
  { legal: CN, shortNames: { en: 'Northgate', 'zh-CN': '北门' }, en: 'Northgate', zh: '北门' },
  { legal: CN, display: 'Northgate Lighting', en: 'Northgate Lighting', zh: CN },
  { legal: CN, legalNames: { en: 'Northgate Legal' }, shortNames: { en: 'Northgate' }, en: 'Northgate Legal', zh: CN },
  { legal: CN, legalNames: { 'zh-CN': 'Northgate Stored As Chinese Key' }, en: 'Northgate Stored As Chinese Key', zh: CN },
  { legal: CN, legalNames: { fr: 'Porte du Nord', de: 'Nordtor' }, en: 'Nordtor', zh: CN },
  { legal: CN, shortNames: { en: 'Northgate (北门)' }, en: CN, zh: CN },
  { legal: CN, shortNames: { en: '  <Northgate>\t' }, en: 'Northgate', zh: CN },
  { legal: CN, shortNames: { en: 'Northgate' }, hidden: true, en: CN, zh: CN },
  { legal: 'Plain Co', display: 'Plain Co', en: 'Plain Co', zh: 'Plain Co' },
  { legal: CN, display: '北门灯饰', en: CN, zh: CN },
]

describe('the name on the inquiry receipt', () => {
  let tdb: TestDb
  const sql = <T>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  beforeAll(async () => {
    tdb = await createTestDb()
  }, 180_000)
  afterAll(async () => {
    await tdb?.close()
  })

  async function workspace(c: Case) {
    const id = randomUUID()
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, $3, $4, 'CN', 'lighting', '1.0', 'ACTIVE')`,
      [id, `n-${id.slice(0, 8)}`, c.legal, c.display ?? c.legal],
    )
    await sql('INSERT INTO company_profile (tenant_id, legal_names, short_names, field_visibility) VALUES ($1, $2::jsonb, $3::jsonb, $4::jsonb)', [
      id,
      JSON.stringify(c.legalNames ?? {}),
      JSON.stringify(c.shortNames ?? {}),
      JSON.stringify(c.hidden ? { companyName: 'private' } : {}),
    ])
    return id
  }

  async function receipt(tenantId: string, chinese: boolean, key = `key-${randomUUID()}`, send = true) {
    const edge = createEntryDb(tdb.appDriver, 'edge')
    if (send) {
      await acceptPublicInquiryInDb(
        edge,
        { tenantId },
        { idempotencyKey: key, message: 'Price please', consent: { explicit: true }, buyerName: 'Anna', buyerEmail: `${randomUUID()}@buyer.test` },
      )
    }
    return queueInquiryReceiptInDb(edge, tenantId, {
      idempotencyKey: key,
      fromEmail: 'no-reply@mail.test',
      subject: 'S {{company}}',
      body: 'B {{company}}',
      chinese,
      provider: null,
    })
  }

  it.each(CASES.map((c, i) => [i, c] as const))('is the name the TypeScript rule gives (case %i)', async (_i, c) => {
    const id = await workspace(c)
    for (const [locale, chinese, expected] of [
      ['en', false, c.en],
      ['zh-CN', true, c.zh],
    ] as const) {
      const mail = await receipt(id, chinese)
      const ts = buyerSellerName(
        {
          legal_name: c.legal,
          display_name_zh: c.display ?? c.legal,
          legal_names: c.legalNames ?? {},
          short_names: c.shortNames ?? {},
          field_visibility: c.hidden ? { companyName: 'private' } : {},
        },
        locale,
      ).name
      expect([mail?.from_name, ts]).toEqual([expected, expected])
      expect(mail?.subject).toBe(`S ${expected}`)
    }
  })

  it('takes nothing from another workspace and queues nothing for its inquiry', async () => {
    const own = await workspace({ legal: CN, en: '', zh: '' })
    const other = await workspace({ legal: CN, shortNames: { en: 'Other Brand' }, en: '', zh: '' })
    const key = `key-${randomUUID()}`
    expect((await receipt(own, false, key))?.from_name).toBe(CN)
    expect(await receipt(other, false, key, false)).toBeFalsy()
    expect(await sql('SELECT from_name FROM outbound_message WHERE tenant_id = $1', [other])).toEqual([])
  })
})
