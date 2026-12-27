// OPS:/notices and OPS:/appeals: a notice reaches the targeted merchant only; a merchant appeal is decided by another staff
// member, is audited, and the result reaches that merchant. Real migrations on PGlite.
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { loadMerchantEnforcement, submitEnforcementAppeal } from '../../admin/src/server/merchant-enforcement'
import { publishOpsAnnouncement, readOpsAnnouncements } from '../src/server/ops-announcements'
import { decideOpsAppeal } from '../src/server/ops-appeals'
import { mutateOpsEnforcementInDb } from '../src/server/ops-enforcement'

vi.mock('@/server/db', () => ({ getOpsDb: vi.fn(), hasConfiguredOpsDatabase: () => true }))

const id = (n: number) => `0b500000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`
const [operator, reviewer, support, ownerA, ownerB, salesA, tenantA, tenantB] = [1, 2, 3, 4, 5, 6, 11, 12].map(id) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
]
let fx: TestDb
const ops = () => createEntryDb(fx.appDriver, 'ops')
const merchant = () => createEntryDb(fx.appDriver, 'admin')
const inbox = (tenantId: string, userId: string) =>
  merchant().asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ event_type: string }>('SELECT event_type FROM notification ORDER BY event_type')
    return res.rows.map((r) => r.event_type)
  })

beforeAll(async () => {
  fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  await ops().asPlatform({ staffId: '00000000-0000-4000-8000-000000000000', reason: 'seed notice test' }, async (tx) => {
    for (const [i, user] of [operator, reviewer, support, ownerA, ownerB, salesA].entries()) {
      await tx.query(`INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, $2)`, [user, `u${i}@notice.example`])
    }
    await tx.query(`INSERT INTO staff_account(user_id, role) VALUES ($1, 'OPERATIONS'), ($2, 'REVIEWER'), ($3, 'SUPPORT')`, [operator, reviewer, support])
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'notice-a', 'A Co', 'A', 'MY', 'lighting', '1.0', 'ACTIVE'), ($2, 'notice-b', 'B Co', 'B', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [tenantA, tenantB],
    )
    await tx.query(
      `INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1,$3,'OWNER','ACTIVE'), ($1,$5,'SALES','ACTIVE'), ($2,$4,'OWNER','ACTIVE')`,
      [tenantA, tenantB, ownerA, ownerB, salesA],
    )
  })
}, 180_000)
afterAll(async () => {
  await fx?.close()
})

it('a notice is stored, delivered to the targeted merchant only, and refused to a support role', async () => {
  const form = { titleEn: 'Maintenance', bodyEn: 'Saturday 02:00 UTC.', tenantId: tenantA, reason: 'planned work', idempotencyKey: 'notice-test-000000001' }
  await expect(publishOpsAnnouncement(ops(), support, form)).rejects.toMatchObject({ code: 'forbidden' })
  await expect(publishOpsAnnouncement(ops(), operator, form)).resolves.toEqual({ recipients: 2 })
  await expect(publishOpsAnnouncement(ops(), operator, form)).resolves.toEqual({ recipients: 0 })
  expect(await inbox(tenantA, salesA)).toEqual(['announcement.published'])
  expect(await inbox(tenantB, ownerB)).toEqual([])
  const view = await readOpsAnnouncements(ops(), { staffId: operator, email: 'u0@notice.example' })
  expect(view.items).toMatchObject([{ title: { en: 'Maintenance' }, recipients: 2, read: 0 }])
})

it('a merchant appeal is decided once by another staff member and the result reaches that merchant only', async () => {
  await mutateOpsEnforcementInDb(ops(), operator, {
    operation: 'warn',
    tenantId: tenantA,
    policyCode: 'TRADEMARK',
    merchantNotice: 'Remove the unlicensed brand mark.',
    reason: 'verified report',
    idempotencyKey: 'enforcement-test-00000001',
  })
  const [action] = (await loadMerchantEnforcement(merchant(), { tenantId: tenantA, userId: ownerA })).actions
  const appeal = { actionId: action?.id as string, text: 'We hold a distributor licence.' }
  await expect(submitEnforcementAppeal(merchant(), { tenantId: tenantA, userId: salesA }, appeal)).rejects.toMatchObject({ code: 'forbidden' })
  await expect(submitEnforcementAppeal(merchant(), { tenantId: tenantB, userId: ownerB }, appeal)).rejects.toMatchObject({ code: 'conflict' })
  await submitEnforcementAppeal(merchant(), { tenantId: tenantA, userId: ownerA }, appeal)

  const decision = { actionId: appeal.actionId, outcome: 'OVERTURNED', note: 'Licence checked.' }
  await expect(decideOpsAppeal(ops(), operator, decision)).rejects.toMatchObject({ code: 'forbidden' })
  await expect(decideOpsAppeal(ops(), support, decision)).rejects.toMatchObject({ code: 'forbidden' })
  await decideOpsAppeal(ops(), reviewer, decision)
  await expect(decideOpsAppeal(ops(), reviewer, decision)).rejects.toMatchObject({ code: 'conflict' })

  const after = await loadMerchantEnforcement(merchant(), { tenantId: tenantA, userId: ownerA })
  expect(after.actions).toMatchObject([{ status: 'OVERTURNED', outcome: 'OVERTURNED', decisionNote: 'Licence checked.' }])
  expect(await inbox(tenantA, ownerA)).toEqual(['announcement.published', 'appeal.decided', 'enforcement.issued'])
  expect((await loadMerchantEnforcement(merchant(), { tenantId: tenantB, userId: ownerB })).actions).toEqual([])
  expect(await inbox(tenantB, ownerB)).toEqual([])
  const audit = await ops().asPlatform({ staffId: reviewer, reason: 'read audit' }, (tx) =>
    tx.query<{ action: string }>(`SELECT action FROM audit_log WHERE tenant_id = $1 AND action LIKE 'enforcement.appeal%' ORDER BY action`, [tenantA]),
  )
  expect(audit.rows.map((r) => r.action)).toEqual(['enforcement.appeal', 'enforcement.appeal_overturned'])
})
