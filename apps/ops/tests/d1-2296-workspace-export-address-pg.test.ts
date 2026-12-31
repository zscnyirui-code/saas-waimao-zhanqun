// #2296: the workspace file an owner asks for carries the delivery address and the call time of each inquiry, and only their own.
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { readWorkspaceData, toCsvBundle } from '../src/server/dsar-workspace-data'

const uid = (n: number) => `d2296000-2222-4000-8000-${String(n).padStart(12, '0')}`
const STAFF = uid(31)
const INQUIRIES = [
  { id: uid(41), tenant: uid(1), address: 'Industriestr. 14, 80331 Munich', time: '15:00 UTC' },
  { id: uid(42), tenant: uid(1), address: null, time: null },
  { id: uid(43), tenant: uid(2), address: 'Rue Etrangere 7, Lyon', time: '07:00 UTC' },
]
let tdb: TestDb

beforeAll(async () => {
  tdb = await createTestDb({ files: loadMigrations(), cache: false })
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'staff@pr2296-ops.test', 'Staff')`, [STAFF])
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [STAFF])
    for (const [tenant, slug] of [
      [uid(1), 'pr2296-ops-a'],
      [uid(2), 'pr2296-ops-b'],
    ])
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
    for (const i of INQUIRIES)
      await tx.query(
        `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, message, idempotency_key, shipping_address, preferred_call_time)
         VALUES ($1, $2, 'WEB_FORM', 'Buyer', 'Hello', $3, $4, $5)`,
        [i.id, i.tenant, `pr2296-ops-key-${i.id}`, i.address, i.time],
      )
  })
}, 120_000)
afterAll(async () => tdb?.close(), 60_000)

it.each([uid(1), uid(2)])('the workspace file of %s has both values of its inquiries and nothing of the other workspace', async (tenant) => {
  const data = await createEntryDb(tdb.appDriver, 'ops').asPlatform({ staffId: STAFF, reason: 'workspace export test' }, (tx) => readWorkspaceData(tx, tenant))
  const mine = INQUIRIES.filter((i) => i.tenant === tenant)
  const theirs = INQUIRIES.filter((i) => i.tenant !== tenant && i.address)
  expect(data.inquiries).toHaveLength(mine.length)
  for (const i of mine) expect(data.inquiries?.find((row) => row.id === i.id)).toMatchObject({ shipping_address: i.address, preferred_call_time: i.time })
  const csv = toCsvBundle({}, data)
  for (const i of mine) if (i.address) expect(csv).toContain(i.address)
  for (const i of theirs) for (const text of [csv, JSON.stringify(data)]) expect(text).not.toContain(i.address)
})
