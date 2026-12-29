// Batch 49: a legal name with English words beside the Chinese ones is not "Chinese only".
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SELLER_NAME_MISSING_SQL } from '@/server/buyer-seller-name'
import { listMerchantInboxInquiries, readMerchantInquiryDetail } from '@/server/merchant-inquiries-workbench'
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

  it('is not said of a name that has English words, only of a Chinese one', async () => {
    const run = async (slug: string, legalName: string) => {
      const [t] = await sql(
        `INSERT INTO tenant (slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
         VALUES ($1,$2,$2,'CN','lighting','1.0','ACTIVE') RETURNING id::text AS id`,
        [slug, legalName],
      )
      const [u] = await sql('INSERT INTO user_account (email,display_name) VALUES ($1,$1) RETURNING id::text AS id', [`${slug}@b49.test`])
      await sql("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,'OWNER','ACTIVE')", [t?.id, u?.id])
      const [i] = await sql(
        `INSERT INTO inquiry (tenant_id,channel,status,buyer_email,message)
         VALUES ($1::uuid,'MANUAL','NEW','b@list.example','Hello, please send us your price list for flood lights, we are interested.') RETURNING id::text AS id`,
        [t?.id],
      )
      const who = { tenantId: String(t?.id), userId: String(u?.id) }
      const db = createEntryDb(tdb.appDriver, 'admin')
      const [quoteMissing] = await sql(
        `SELECT ${SELLER_NAME_MISSING_SQL} AS missing FROM (SELECT $1::uuid AS tenant_id, 'DRAFT' AS status, 'en' AS locale) q`,
        [t?.id],
      )
      return [
        (await listMerchantInboxInquiries(db, who)).items[0]?.sellerNameMissing ?? false,
        (await readMerchantInquiryDetail(db, who, String(i?.id))).inquiry.sellerNameMissing ?? false,
        Boolean(quoteMissing?.missing),
      ]
    }
    expect(await run('b49-mixed', TRADE)).toEqual([false, false, false])
    expect(await run('b49-chinese', CN)).toEqual([true, true, true])
  }, 60_000)
})
