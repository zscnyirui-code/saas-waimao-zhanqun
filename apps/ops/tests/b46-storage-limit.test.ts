// Batch 46 (A5-15, R-061): Ops changes a tenant's storage limit like the member limit, and the merchant can upload again.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OPS_SESSION_COOKIE, type OpsStaffSession, resolveOpsSessionSecret, signOpsSession } from '@/server/staff-session'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { getOpsTenantDetailFromDb } from '../../../packages/db-repositories/src/ops-platform-wiring.ts'
import { assertStorageRoom } from '../../../packages/db-repositories/src/storage-quota.ts'
import { GET as readTenant } from '../src/app/api/ops/tenants/[tenantId]/route'
import { POST } from '../src/app/api/ops/tenants/[tenantId]/storage-limit/route'
import { readOpsTenantLimits, readOpsTenantStorageUsed, setOpsTenantMemberLimit } from '../src/server/ops-tenant-limits'
import { loadOpsLiveTenantDetailData } from '../src/server/ops-workbench-loader'
import { queryStaffAuditLogs } from '../src/server/staff-actions'

const cookie = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE && cookie.value ? { name, value: cookie.value } : undefined) }),
}))

const ADMIN = '0f460000-0000-4000-8000-000000000001'
const SUPPORT = '0f460000-0000-4000-8000-000000000003'
const OWNER = '0f460000-0000-4000-8000-0000000000a1'
const TENANT = '0f460000-0000-4000-8000-0000000000aa'
const OTHER = '0f460000-0000-4000-8000-0000000000bb'
const GB = 1024 ** 3
const ORIGIN = 'http://ops.test'

let tdb: TestDb
let ops: Db
const globalForOpsDb = globalThis as unknown as { __platformOpsDb?: Promise<Db> }

async function as(staffId: string, role: OpsStaffSession['role']) {
  const now = Math.floor(Date.now() / 1000)
  const secret = resolveOpsSessionSecret()
  if (!secret) throw new Error('no secret')
  cookie.value = await signOpsSession({ staffId, email: `${staffId.slice(-1)}@staff.test`, role, mfaVerified: true, iat: now - 5, exp: now + 3600 }, secret)
}
async function change(body: Record<string, unknown>, tenantId = TENANT) {
  const response = await POST(
    new Request(`${ORIGIN}/x`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    { params: Promise.resolve({ tenantId }) },
  )
  return response.status
}
const platform = <T>(sql: string) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql)).rows
  })
const upload = () =>
  createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: TENANT, userId: OWNER, actor: 'MEMBER' }, (tx) =>
    assertStorageRoom(tx, { storageKey: `t/${TENANT}/new`, bytes: 100 }),
  )

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  tdb = await createTestDb()
  ops = createEntryDb(tdb.appDriver, 'ops')
  globalForOpsDb.__platformOpsDb = Promise.resolve(ops)
  for (const [id, slug] of [
    [TENANT, 'store-a'],
    [OTHER, 'store-b'],
  ]) {
    await platform(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('${id}', '${slug}', 'A Co', 'A Co', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    )
  }
  await platform(
    `INSERT INTO user_account (id, email, display_name) VALUES ('${ADMIN}', '1@staff.test', 'admin'), ('${SUPPORT}', '3@staff.test', 'support'), ('${OWNER}', 'a@shop.test', 'a')`,
  )
  await platform(`INSERT INTO staff_account (user_id, role) VALUES ('${ADMIN}', 'OPERATIONS'), ('${SUPPORT}', 'SUPPORT')`)
  await platform(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${TENANT}', '${OWNER}', 'OWNER', 'ACTIVE')`)
  // 2 GB of material already stored, one object recorded twice
  for (const kind of ['a', 'b']) {
    await platform(
      `INSERT INTO asset (tenant_id, kind, origin, storage_key, sha256, mime_type, size_bytes)
       VALUES ('${TENANT}', 'DOCUMENT', 'UPLOADED', 't/${TENANT}/one', repeat('${kind}', 64), 'application/pdf', ${2 * GB})`,
    )
  }
}, 120_000)

afterAll(async () => {
  globalForOpsDb.__platformOpsDb = undefined
  vi.unstubAllEnvs()
  await tdb?.close()
})

describe('b46 storage limit', () => {
  it('reads what the tenant uses, each stored object once', async () => {
    expect(await readOpsTenantStorageUsed(ops, ADMIN, TENANT)).toBe(String(2 * GB))
    expect(await readOpsTenantStorageUsed(ops, ADMIN, OTHER)).toBe('0')
  })

  it('counts one content once, also when it is stored under a second address (an onboarding photo)', async () => {
    await platform(
      `INSERT INTO asset (tenant_id, kind, origin, storage_key, sha256, mime_type, size_bytes)
       VALUES ('${TENANT}', 'DOCUMENT', 'UPLOADED', 'intake/${TENANT}/one-again', repeat('b', 64), 'application/pdf', ${2 * GB})`,
    )
    expect(await readOpsTenantStorageUsed(ops, ADMIN, TENANT)).toBe(String(2 * GB))
  })

  it('refuses another staff role, a missing reason and a bad number', async () => {
    await as(SUPPORT, 'SUPPORT')
    expect(await change({ storageLimitGb: 20, reason: 'asked in ticket TK-9' })).toBe(403)
    await as(ADMIN, 'OPERATIONS')
    expect(await change({ storageLimitGb: 20, reason: ' ' })).toBe(400)
    for (const storageLimitGb of [0, -1, 2.5, 1025, '20', undefined]) expect(await change({ storageLimitGb, reason: 'asked in ticket TK-9' })).toBe(400)
    expect(await readOpsTenantLimits(ops, ADMIN, TENANT)).toMatchObject({ storageBytes: { limit: String(10 * GB), own: false } })
  })

  it('takes effect for the next upload, below use too, and returns to the default', async () => {
    await as(ADMIN, 'OPERATIONS')
    expect(await change({ storageLimitGb: 1, reason: 'asked in ticket TK-9' })).toBe(200)
    await expect(upload()).rejects.toMatchObject({ details: { reason: 'storage_full', limitBytes: String(GB) } })
    expect(await change({ storageLimitGb: 20, reason: 'asked in ticket TK-9' })).toBe(200)
    await expect(upload()).resolves.toBeUndefined()
    expect(await readOpsTenantLimits(ops, ADMIN, TENANT)).toMatchObject({ storageBytes: { limit: String(20 * GB), own: true } })
    expect(await readOpsTenantLimits(ops, ADMIN, OTHER)).toMatchObject({ storageBytes: { own: false } })
    expect(await change({ storageLimitGb: null, reason: 'trial period over' })).toBe(200)
    expect(await readOpsTenantLimits(ops, ADMIN, TENANT)).toMatchObject({ storageBytes: { limit: String(10 * GB), own: false } })
    expect(
      await platform(`SELECT action_type, status, params->>'limit' AS what, params->>'to' AS value, params->>'reason' AS words FROM staff_action
                       WHERE tenant_id = '${TENANT}' ORDER BY created_at LIMIT 1`),
    ).toEqual([{ action_type: 'FREE_LIMIT_ADJUST', status: 'EFFECTIVE', what: 'storageBytes', value: String(GB), words: 'asked in ticket TK-9' }])
    const seen = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_user')
      await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [TENANT, OWNER])
      return (await tx.query<{ row: string }>('SELECT row_to_json(a)::text AS row FROM audit_log a')).rows
    })
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.map((r) => r.row).join()).not.toContain('TK-9')
  })

  it('shows staff the old value, new value and reason on the tenant page and the audit page', async () => {
    await setOpsTenantMemberLimit(ops, ADMIN, TENANT, { memberLimit: 25, reason: 'asked in ticket TK-7' })
    const memberChange = { limit: 'members', from: null, to: 25, reason: 'asked in ticket TK-7' }
    const storageChange = { limit: 'storageBytes', from: null, to: GB, reason: 'asked in ticket TK-9' }
    const detail = await getOpsTenantDetailFromDb(ops, { staffId: SUPPORT, tenantId: TENANT })
    const changes = detail.pendingActions.map((action) => action.limitChange)
    expect(changes).toContainEqual(memberChange)
    expect(changes).toContainEqual(storageChange)
    const page = await queryStaffAuditLogs({ db: ops }, { staffId: SUPPORT, tenantId: TENANT, limit: 100 })
    const shown = page.items.flatMap((item) => (item.limitChange ? [item.limitChange] : []))
    expect(shown).toHaveLength(4)
    expect(shown).toContainEqual(memberChange)
    expect(shown).toContainEqual(storageChange)
    // the action filter the page offers for them finds them
    const filtered = await queryStaffAuditLogs({ db: ops }, { staffId: SUPPORT, tenantId: TENANT, actionType: 'FREE_LIMIT_ADJUST', limit: 100 })
    expect(filtered.items.flatMap((item) => (item.limitChange ? [item.limitChange] : []))).toHaveLength(4)
    // named fields only
    expect(JSON.stringify([page.items, detail.pendingActions])).not.toContain('"params"')
    const merchant = await createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: TENANT, userId: OWNER, actor: 'MEMBER', readOnly: true }, async (tx) =>
      tx.query<{ row: string }>('SELECT row_to_json(a)::text AS row FROM audit_log a'),
    )
    expect(merchant.rows.map((r) => r.row).join()).not.toContain('TK-7')
  })

  it('takes contact details out of the reason on the tenant page and its API', async () => {
    await setOpsTenantMemberLimit(ops, ADMIN, TENANT, { memberLimit: 30, reason: 'asked by lee@buyer.example +60 12-345 6789' })
    await as(SUPPORT, 'SUPPORT')
    const response = await readTenant(new Request(`${ORIGIN}/api/ops/tenants/${TENANT}`), { params: Promise.resolve({ tenantId: TENANT }) })
    expect(response.status).toBe(200)
    const page = await loadOpsLiveTenantDetailData(TENANT)
    expect(page.connected).toBe(true)
    for (const seen of [await response.text(), JSON.stringify(page.detail)]) {
      expect(seen).toContain('[REDACTED_EMAIL]')
      expect(seen).not.toContain('lee@buyer.example')
      expect(seen).not.toContain('345 6789')
    }
  })

  it('is out of reach for the merchant', async () => {
    await expect(
      createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: TENANT, userId: OWNER, actor: 'MEMBER' }, (tx) =>
        tx.query('UPDATE tenant SET free_limit_storage_bytes = 99 WHERE id = app_tenant_id()'),
      ),
    ).rejects.toThrow()
  })
})
