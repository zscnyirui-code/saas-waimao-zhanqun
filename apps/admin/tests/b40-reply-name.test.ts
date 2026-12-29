// Batch 40: the reply box says when a foreign buyer would read the company name in Chinese only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { listMerchantInboxInquiries, readMerchantInquiryDetail } from '@/server/merchant-inquiries-workbench'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

let tdb: TestDb
const sql = (text: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<Record<string, string>>(text, params)).rows
  })

beforeAll(async () => {
  tdb = await createTestDb()
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

describe('b40: the reply box and the company name', () => {
  it('flags an English inquiry until a name without Chinese is saved, never a Chinese one', async () => {
    const [t] = await sql(
      "INSERT INTO tenant (slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ('b40-r','北门灯饰有限公司','北门灯饰','SG','lighting','1.0','ACTIVE') RETURNING id::text AS id",
    )
    const [u] = await sql("INSERT INTO user_account (email,display_name) VALUES ('b40r@example.test','o') RETURNING id::text AS id")
    await sql("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,'OWNER','ACTIVE')", [t?.id, u?.id])
    const who = { tenantId: String(t?.id), userId: String(u?.id) }
    const add = async (message: string) =>
      String(
        (
          await sql(
            "INSERT INTO inquiry (tenant_id,channel,status,buyer_email,message) VALUES ($1::uuid,'MANUAL','NEW','b@list.example',$2) RETURNING id::text AS id",
            [who.tenantId, message],
          )
        )[0]?.id,
      )
    const english = await add('Hello, could you please send us your price list for the LED panels? We are interested in your products.')
    const chinese = await add('你好，请把你们的面板灯价格表发给我们，我们很想了解一下。')
    const db = createEntryDb(tdb.appDriver, 'admin')
    const flags = async () => {
      const list = (await listMerchantInboxInquiries(db, who)).items
      return [
        list.find((i) => i.id === english)?.sellerNameMissing ?? false,
        list.find((i) => i.id === chinese)?.sellerNameMissing ?? false,
        (await readMerchantInquiryDetail(db, who, english)).inquiry.sellerNameMissing ?? false,
        (await readMerchantInquiryDetail(db, who, chinese)).inquiry.sellerNameMissing ?? false,
      ]
    }
    expect(await flags()).toEqual([true, false, true, false])
    await sql(`INSERT INTO company_profile (tenant_id, short_names) VALUES ($1::uuid, '{"en":"Northgate Lighting"}')`, [who.tenantId])
    expect(await flags()).toEqual([false, false, false, false])
  }, 60_000)
})
