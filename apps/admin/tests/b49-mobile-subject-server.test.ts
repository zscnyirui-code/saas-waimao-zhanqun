// Batch 49: the phone reply's subject comes from the inquiry's own subject, which a role without contact details does not get.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readMerchantInquiryDetail } from '@/server/merchant-inquiries-workbench'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

describe('batch 49: the subject in the inquiry detail', () => {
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

  it('is given to the owner and withheld from a viewer', async () => {
    const [t] = await sql(
      `INSERT INTO tenant (slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
       VALUES ('b49-subject','Subject Co','Subject Co','CN','lighting','1.0','ACTIVE') RETURNING id::text AS id`,
    )
    const member = async (role: string) => {
      const [u] = await sql('INSERT INTO user_account (email,display_name) VALUES ($1,$1) RETURNING id::text AS id', [`${role}@b49.test`])
      await sql("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,$3,'ACTIVE')", [t?.id, u?.id, role])
      return { tenantId: String(t?.id), userId: String(u?.id) }
    }
    const [i] = await sql(
      `INSERT INTO inquiry (tenant_id,channel,status,buyer_email,subject,message)
       VALUES ($1::uuid,'MANUAL','NEW','b@list.example','Flood lights for Anna','Price please') RETURNING id::text AS id`,
      [t?.id],
    )
    const db = createEntryDb(tdb.appDriver, 'admin')
    const read = async (role: string) => (await readMerchantInquiryDetail(db, await member(role), String(i?.id))).inquiry.subject
    expect(await read('OWNER')).toBe('Flood lights for Anna')
    expect(await read('VIEWER')).toBeNull()
  }, 60_000)
})
