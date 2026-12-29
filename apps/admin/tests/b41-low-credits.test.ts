// Batch 41: the home page and the wallet page say that credits are low or used up.

import type { Db } from '@platform/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readLowCredits } from '@/server/low-credits'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

describe('b41: low credits', () => {
  let tdb: TestDb
  let db: Db
  let tenantId = ''
  let userId = ''
  let staffId = ''
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const id = async (text: string, values: unknown[] = []) => (await sql<{ id: string }>(`${text} RETURNING id::text AS id`, values))[0]?.id ?? ''
  const read = () => db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, (tx) => readLowCredits(tx, tenantId))

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    staffId = await id("INSERT INTO user_account (email, display_name) VALUES ('staff@x.test', 'staff')")
    await sql("INSERT INTO staff_account (user_id, role) VALUES ($1::uuid, 'PLATFORM_ADMIN')", [staffId])
    tenantId = await id(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('low', 'low', 'low', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    )
    userId = await id("INSERT INTO user_account (email, display_name) VALUES ('low@x.test', 'low')")
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenantId, userId])
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it('says nothing without a wallet, then used up, then low, then nothing', async () => {
    expect(await read()).toBeNull()
    await sql("INSERT INTO wallet (tenant_id, currency, low_balance_threshold_micros) VALUES ($1::uuid, 'USD', 20000000)", [tenantId])
    expect(await read()).toBe('empty')
    const topUp = async (minor: number, reference: string) => {
      const topupId = await id("INSERT INTO topup (tenant_id, currency, method, amount_minor) VALUES ($1::uuid, 'USD', 'MANUAL', $2)", [tenantId, minor])
      await sql("UPDATE topup SET status = 'CREDITED', bank_reference = $2, credited_by = $3::uuid WHERE id = $1::uuid", [topupId, reference, staffId])
    }
    await topUp(1000, 'REF-1')
    expect(await read()).toBe('low')
    await topUp(5000, 'REF-2')
    expect(await read()).toBeNull()
  })
})
