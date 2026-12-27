// 1416 reads history written before it existed: what is down stays down after the next unfreeze or lift, what was brought
// back stays up. The rows are written with the statements the earlier code issued, before 1416 runs.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations, migrateUp } from '../src/migrations.ts'
import { createTestDb, type TestDb } from '../src/testing.ts'

const id = (n: number) => `0f660000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [LIVE_AFTER_UNFREEZE, REPORT_SUSPENDED, PAGE_FREEZE_RESTORED, HEALTHY, REPORT_FROZEN, PAGE_FROZEN, RESTORED_SUSPENDED] = [
  id(1),
  id(2),
  id(3),
  id(4),
  id(5),
  id(6),
  id(7),
] as const
const S1 = id(21)
const S2 = id(22)

let tdb: TestDb
let seq = 0

const as = (staff: string, sql: string) =>
  tdb.admin.exec(`
    SET ROLE app_platform;
    SELECT set_config('app.staff_id', '${staff}', false), set_config('app.access_reason', 'history fixture', false);
    ${sql};
    RESET app.staff_id;
    RESET app.access_reason;
    RESET app.staff_action_id;
    RESET ROLE;`)

async function action(tenant: string, type: string, mode: 'NONE' | 'SECOND_PERSON', params = '{}') {
  const actionId = id(100 + ++seq)
  await as(
    S1,
    `INSERT INTO staff_action(id, staff_id, tenant_id, action_type, target_type, target_ref, params, reason, risk_level, review_mode, idempotency_key)
     VALUES ('${actionId}', '${S1}', '${tenant}', '${type}', 'tenant', '${tenant}', '${params}', 'history fixture',
             '${mode === 'NONE' ? 'NORMAL' : 'HIGH'}', '${mode}', 'history-fixture-${String(seq).padStart(8, '0')}')`,
  )
  return actionId
}
const set = (tenant: string, sql: string) => as(S1, `UPDATE tenant SET ${sql} WHERE id = '${tenant}'`)
async function approvedFreeze(tenant: string, type: 'SITE_FREEZE' | 'TENANT_FREEZE', change: string) {
  const actionId = await action(tenant, type, 'SECOND_PERSON')
  await as(S2, `UPDATE staff_action SET status = 'EFFECTIVE', reviewed_by = '${S2}', review_note = 'ok' WHERE id = '${actionId}'`)
  await as(S2, `SELECT set_config('app.staff_action_id', '${actionId}', false); UPDATE tenant SET ${change} WHERE id = '${tenant}'`)
}
const reportTakedown = async (tenant: string) => {
  await set(tenant, "site_status = 'OFFLINE'")
  await as(
    S1,
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES ('${tenant}', 'STAFF', '${S1}', 'abuse_report.resolve', 'abuse_report', '${id(900 + ++seq)}', '{"emergencyOfflineApplied": true}')`,
  )
}
const takedown = async (tenant: string) => {
  await action(tenant, 'SITE_TAKEDOWN', 'SECOND_PERSON', '{"emergency":true}')
  await set(tenant, "site_status = 'OFFLINE'")
}
const restore = async (tenant: string) => {
  await action(tenant, 'SITE_RESTORE', 'NONE')
  await set(tenant, "site_status = 'SUBDOMAIN_ONLY'")
}

beforeAll(async () => {
  const all = loadMigrations()
  tdb = await createTestDb({ engine: 'pglite', files: all.filter((f) => f.name < '1416'), cache: false })
  const tenants = [LIVE_AFTER_UNFREEZE, REPORT_SUSPENDED, PAGE_FREEZE_RESTORED, HEALTHY, REPORT_FROZEN, PAGE_FROZEN, RESTORED_SUSPENDED]
  await tdb.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
      ${tenants.map((t, i) => `('${t}', 'history-${i}', 'H', 'H', 'MY', 'lighting', '1.0', 'ACTIVE')`).join(',')};
    INSERT INTO user_account(id, email, display_name) VALUES ('${S1}', 's1@platform.test', 'S1'), ('${S2}', 's2@platform.test', 'S2');
    INSERT INTO staff_account(user_id, role) VALUES ('${S1}', 'PLATFORM_ADMIN'), ('${S2}', 'OPERATIONS');
    RESET ROLE;`)

  // taken down, then brought back by the earlier Unfreeze
  await takedown(LIVE_AFTER_UNFREEZE)
  await action(LIVE_AFTER_UNFREEZE, 'TENANT_UNFREEZE', 'NONE', '{"nextStatus":"ACTIVE","nextSiteStatus":"SUBDOMAIN_ONLY"}')
  await set(LIVE_AFTER_UNFREEZE, "status = 'ACTIVE', site_status = 'SUBDOMAIN_ONLY'")
  await reportTakedown(REPORT_SUSPENDED)
  await approvedFreeze(REPORT_SUSPENDED, 'TENANT_FREEZE', "status = 'SUSPENDED', site_status = 'OFFLINE'")
  // a tenant-page freeze whose site the earlier Restore brought back
  await approvedFreeze(PAGE_FREEZE_RESTORED, 'SITE_FREEZE', "site_status = 'FROZEN'")
  await takedown(PAGE_FREEZE_RESTORED)
  await restore(PAGE_FREEZE_RESTORED)
  await reportTakedown(REPORT_FROZEN)
  await approvedFreeze(REPORT_FROZEN, 'SITE_FREEZE', "site_status = 'FROZEN'")
  await approvedFreeze(PAGE_FROZEN, 'SITE_FREEZE', "site_status = 'FROZEN'")
  await takedown(RESTORED_SUSPENDED)
  await restore(RESTORED_SUSPENDED)
  await approvedFreeze(RESTORED_SUSPENDED, 'TENANT_FREEZE', "status = 'SUSPENDED', site_status = 'OFFLINE'")

  await migrateUp(tdb.admin, { files: all, allowMissing: true })
}, 180_000)

afterAll(async () => {
  await tdb?.close()
})

describe('1416 backfill', () => {
  it('keeps what is down and leaves what was brought back', async () => {
    const rows = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ id: string; takedown: boolean; freeze: boolean; after_lift: string; after_unfreeze: string }>(
          `SELECT id, site_takedown_at IS NOT NULL AS takedown, i2_active_site_freeze(id) IS NOT NULL AS freeze,
                  i2_demanded_site_status(id) AS after_lift, i2_demanded_site_status(id, true) AS after_unfreeze
             FROM tenant`,
        )
      ).rows
    })
    const of = (tenant: string) => {
      const { id: _, ...state } = rows.find((r) => r.id === tenant) as (typeof rows)[number]
      return state
    }
    const up = { takedown: false, freeze: false, after_lift: 'SUBDOMAIN_ONLY', after_unfreeze: 'SUBDOMAIN_ONLY' }
    expect(of(LIVE_AFTER_UNFREEZE)).toEqual(up)
    expect(of(PAGE_FREEZE_RESTORED)).toEqual(up)
    expect(of(RESTORED_SUSPENDED)).toEqual(up)
    expect(of(HEALTHY)).toEqual(up)
    expect(of(REPORT_SUSPENDED)).toEqual({ takedown: true, freeze: false, after_lift: 'OFFLINE', after_unfreeze: 'OFFLINE' })
    expect(of(REPORT_FROZEN)).toEqual({ takedown: true, freeze: true, after_lift: 'FROZEN', after_unfreeze: 'OFFLINE' })
    expect(of(PAGE_FROZEN)).toEqual({ takedown: false, freeze: true, after_lift: 'FROZEN', after_unfreeze: 'SUBDOMAIN_ONLY' })
  })
})
