// C8-02/04/07/08/11: existing sites, SQL binding only. No provider, DNS or certificate operations.

import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createExtendedPgRepositories, type ExtendedPgRepositories } from '../src/index.ts'

const key = (kind: number, n: number) => `c802000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => key(1, n)
const site = (n: number) => key(2, n)
const binding = (n: number, hostname: string, isPrimary: boolean) => ({ tenantId: tenant(n), siteId: site(n), hostname, isPrimary })
let t: TestDb
let bind: ExtendedPgRepositories['bindSiteDomainInDb']

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  // Same T1 prerequisites as 0450_c8_domain.sql. System fixture seeding is separate from the app_user repository.
  await t.db.asSystem({ workflowKey: 'c8.fixture', runId: 'binding' }, async (tx) => {
    for (const n of [1, 2, 3, 4, 5, 6, 7]) {
      await tx.query(
        `INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
    VALUES ($1,$2,'Fixture','示例','VN','lighting','1.0','ACTIVE')`,
        [tenant(n), 'c8-bind-' + n],
      )
      if (n !== 6) {
        await tx.query(
          `INSERT INTO kyb_case (tenant_id,status,registration_country,registration_no,legal_name,legal_representative,
      registered_address,submitted_at,decided_at,approved_at)
      VALUES ($1,'APPROVED','VN',$2,'Fixture','Fixture','Fixture',now(),now(),now())`,
          [tenant(n), '030000000' + n],
        )
        await tx.query("UPDATE tenant SET trust_level='T1',kyc_verified_at=now() WHERE id=$1", [tenant(n)])
      }
      await tx.query('INSERT INTO site (id,tenant_id) VALUES ($1,$2)', [site(n), tenant(n)])
    }
    for (const [n, hostname, primary] of [
      [2, 'old.test', true],
      [4, 'taken.test', true],
      [5, 'keep.test', true],
      [7, 'first.test', true],
      [7, 'second.test', false],
    ] as const) {
      await tx.query('INSERT INTO site_domain(tenant_id,site_id,hostname,is_primary) VALUES ($1,$2,$3,$4)', [tenant(n), site(n), hostname, primary])
    }
    // Persisted synthetic history only. The public binding method must never recreate these system fields.
    await tx.query(
      `INSERT INTO site_domain (tenant_id,site_id,hostname,status,ownership_verified_at,ssl_status,provider_ref,verification)
   VALUES ($1,$2,'ready.test','ACTIVE',now(),'ACTIVE','fixture-ready','{"fixture":true}')`,
      [tenant(2), site(2)],
    )
    await tx.query(`INSERT INTO site_domain(tenant_id,site_id,hostname,status) VALUES ($1,$2,'again.test','REMOVED')`, [tenant(3), site(3)])
  })
  bind = createExtendedPgRepositories(createDb(t.appDriver, { entry: 'worker', roles: ['app_user'] })).bindSiteDomainInDb
}, 120_000)
afterAll(async () => {
  await t?.close()
}, 30_000)

function rows(n: number) {
  return t.db.asTenant(
    { tenantId: tenant(n), actor: 'SYSTEM', readOnly: true },
    async (tx) =>
      (
        await tx.query(`SELECT id,tenant_id AS "tenantId",site_id AS "siteId",hostname,is_primary AS "isPrimary",status,
    ssl_status,provider_ref,verification,ownership_verified_at::text,activated_at::text,removed_at::text
    FROM site_domain ORDER BY hostname,status`)
      ).rows,
  )
}
const blank = { ssl_status: null, provider_ref: null, verification: null, ownership_verified_at: null, activated_at: null, removed_at: null }

it('defaults to pending DNS, permits explicit pending, and replays on the same site with no extra row', async () => {
  const first = binding(1, 'new.test', true)
  const fresh = await bind(first)
  expect(fresh).toStrictEqual({ ...first, id: expect.any(String), status: 'PENDING_DNS' })
  expect(await bind({ ...first, status: 'PENDING_DNS' })).toStrictEqual(fresh)
  const second = binding(1, 'other.test', false)
  const other = await bind({ ...second, status: 'PENDING_DNS' })
  expect(other).toStrictEqual({ ...second, id: expect.any(String), status: 'PENDING_DNS' })
  expect(await rows(1)).toStrictEqual([
    { ...fresh, ...blank },
    { ...other, ...blank },
  ])
})

it('at the two-host limit, makes an existing domain primary without resetting its active verification, certificate or identity', async () => {
  const [old, ready] = await rows(2)
  expect(ready).toMatchObject({
    hostname: 'ready.test',
    status: 'ACTIVE',
    ssl_status: 'ACTIVE',
    ownership_verified_at: expect.any(String),
    activated_at: expect.any(String),
  })
  const selection = binding(2, 'ready.test', true)
  const expected = { ...selection, id: ready?.id, status: 'ACTIVE' }
  expect(await bind({ ...selection, status: 'PENDING_DNS' })).toStrictEqual(expected)
  expect(await bind(selection)).toStrictEqual(expected)
  expect(await rows(2)).toStrictEqual([
    { ...old, isPrimary: false },
    { ...ready, isPrimary: true },
  ])
})

it('creates a fresh pending identity after removal without reviving or overwriting the historical row', async () => {
  const [removed] = await rows(3)
  expect(removed).toMatchObject({ status: 'REMOVED', removed_at: expect.any(String), isPrimary: false })
  const input = binding(3, 'again.test', true)
  const fresh = await bind(input)
  expect(fresh).toStrictEqual({ ...input, status: 'PENDING_DNS', id: expect.any(String) })
  expect(fresh.id).not.toBe(removed?.id)
  expect(await rows(3)).toStrictEqual([{ ...fresh, ...blank }, removed])
})

it('an occupied hostname conflicts; both sites retain their own primary after rollback', async () => {
  const a = await rows(4)
  const b = await rows(5)
  expect(a).toMatchObject([{ hostname: 'taken.test', isPrimary: true }])
  expect(b).toMatchObject([{ hostname: 'keep.test', isPrimary: true }])
  await expect(bind(binding(5, 'taken.test', true))).rejects.toMatchObject({ name: 'AppError', code: 'conflict' })
  expect(await rows(4)).toStrictEqual(a)
  expect(await rows(5)).toStrictEqual(b)
})

it('keeps the existing T0 and two-host quota guards for new bindings without losing a previous primary', async () => {
  for (const n of [6, 7]) {
    const before = await rows(n)
    expect(before).toHaveLength(n === 6 ? 0 : 2)
    await expect(bind(binding(n, 'extra.test', true))).rejects.toMatchObject({ code: '42501', message: expect.stringContaining(n === 6 ? 'R-062' : 'R-061') })
    expect(await rows(n)).toStrictEqual(before)
  }
})
