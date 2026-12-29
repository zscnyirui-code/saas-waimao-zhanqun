// Batch 49: a legal name with English words beside the Chinese ones is not "Chinese only".

import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SellerNameNotice } from '@/components/seller-name-notice'
import { listMerchantInboxInquiries, readMerchantInquiryDetail } from '@/server/merchant-inquiries-workbench'
import { listMerchantQuotesAndPayments, readMerchantQuoteDetail } from '@/server/merchant-quotes-payments'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const CN = '宁波永鑫照明科技有限公司'
const TRADE = '永鑫照明 Yongxin Lighting'

describe('batch 49: the "Chinese only" notice', () => {
  let tdb: TestDb
  beforeAll(async () => {
    tdb = await createTestDb()
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })
  const sql = (text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<Record<string, string>>(text, params)).rows
    })

  const seed = async (slug: string, legalName: string, legalNames: Record<string, string> = {}) => {
    const [t] = await sql(
      `INSERT INTO tenant (slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
       VALUES ($1,$2,$2,'CN','lighting','1.0','ACTIVE') RETURNING id::text AS id`,
      [slug, legalName],
    )
    const [u] = await sql('INSERT INTO user_account (email,display_name) VALUES ($1,$1) RETURNING id::text AS id', [`${slug}@b49.test`])
    await sql("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,'OWNER','ACTIVE')", [t?.id, u?.id])
    await sql('INSERT INTO company_profile (tenant_id, legal_names) VALUES ($1::uuid, $2::jsonb)', [t?.id, JSON.stringify(legalNames)])
    const [i] = await sql(
      `INSERT INTO inquiry (tenant_id,channel,status,buyer_email,message)
       VALUES ($1::uuid,'MANUAL','NEW','b@list.example','Hello, please send us your price list for flood lights, we are interested.') RETURNING id::text AS id`,
      [t?.id],
    )
    const [q] = await sql(
      "INSERT INTO quote (tenant_id, kind, currency, locale, created_by) VALUES ($1::uuid, 'QUOTE', 'USD', 'en', $2::uuid) RETURNING id::text AS id",
      [t?.id, u?.id],
    )
    return { who: { tenantId: String(t?.id), userId: String(u?.id) }, inquiryId: String(i?.id), quoteId: String(q?.id) }
  }
  /** what the inbox, the inquiry, the quote list and the quote say the buyer sees */
  const said = async ({ who, inquiryId, quoteId }: Awaited<ReturnType<typeof seed>>) => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    return [
      (await listMerchantInboxInquiries(db, who)).items[0]?.sellerNameSeen ?? null,
      (await readMerchantInquiryDetail(db, who, inquiryId)).inquiry.sellerNameSeen ?? null,
      (await listMerchantQuotesAndPayments(db, who)).quotes[0]?.sellerNameSeen ?? null,
      (await readMerchantQuoteDetail(db, who, quoteId)).quote.sellerNameSeen ?? null,
    ]
  }

  it('follows the name a buyer who reads no Chinese gets, and names it', async () => {
    const hidden = await seed('b49-zh-profile', TRADE, { 'zh-CN': CN })
    expect(await said(hidden)).toEqual([CN, CN, CN, CN])
    const notice = renderToStaticMarkup(h(SellerNameNotice, { locale: 'en', name: CN }))
    expect(notice).toContain(CN)
    expect(notice).toContain('English company name')
    expect(renderToStaticMarkup(h(SellerNameNotice, { locale: 'zh-CN', name: CN }))).toContain(`「${CN}」`)
  }, 60_000)

  it('is not said of a name that has English words, only of a Chinese one', async () => {
    expect(await said(await seed('b49-mixed', TRADE))).toEqual([null, null, null, null])
    expect(await said(await seed('b49-chinese', CN))).toEqual([CN, CN, CN, CN])
  }, 60_000)
})
