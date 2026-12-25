// #14: company terms are recorded as pending facts, and only members with fact.manage may record them.
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createMerchantDraftFact } from '@/server/merchant-catalog-ledger'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

let tdb: TestDb
let db: Db
const tenantId = randomUUID()
const owner: AdminSession = { tenantId, userId: randomUUID() }
const sales: AdminSession = { tenantId, userId: randomUUID() }

const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, params)).rows
  })

beforeAll(async () => {
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: true })
  db = createEntryDb(tdb.appDriver, 'admin')
  await sql(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1::uuid, $2, 'Terms Co', '条款公司', 'SG', 'lighting', '1.0', 'ACTIVE')`,
    [tenantId, `terms-${tenantId.slice(0, 8)}`],
  )
  for (const [who, role] of [
    [owner, 'OWNER'],
    [sales, 'SALES'],
  ] as const) {
    await sql('INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, $2, $3)', [who.userId, `${who.userId}@example.test`, role])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE')", [tenantId, who.userId, role])
  }
}, 180_000)
afterAll(async () => {
  await tdb?.close()
}, 60_000)

it('records an owner’s minimum order as a pending fact and refuses a sales member', async () => {
  const input = { subjectType: 'COMPANY', subjectId: null, attributeKey: 'moq', value: { t: 'number', n: 200, unit: 'sets' } } as const
  await expect(createMerchantDraftFact(db, sales, input)).rejects.toMatchObject({ code: 'forbidden' })
  await createMerchantDraftFact(db, owner, input)
  const rows = await sql<{ status: string; value: unknown }>('SELECT status, value FROM fact WHERE tenant_id = $1::uuid', [tenantId])
  expect(rows).toHaveLength(1)
  expect(rows[0]?.status).not.toBe('CONFIRMED')
  expect(rows[0]?.value).toMatchObject({ n: 200, unit: 'sets' })
})
