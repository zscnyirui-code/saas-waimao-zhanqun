// B5-09: logical bytes of current catalog rows. No object reads or billing assumptions.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const key = (kind: number, n: number) => `b509000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const member = (tn: number, un = 1) => ({ tenantId: key(1, tn), userId: key(2, un) })
const asset = (n: number) => key(3, n)
const repository = () => import('../src/merchant-asset-storage-usage.ts')
let t: TestDb
const admin = () => createDb(t.appDriver, { entry: 'admin' })
beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [i, status] of ['ACTIVE', 'ONBOARDING', 'ACTIVE', 'ACTIVE', 'SUSPENDED', 'CLOSED'].entries()) {
      await tx.query(
        `INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
    VALUES ($1,$2,'Fixture','示例','VN','lighting','1.0',$3)`,
        [key(1, i + 1), 'b5-usage-' + i, status],
      )
    }
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8])
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture')", [key(2, n), 'b5-usage-' + n + '@example.test'])
    for (const n of [1, 2, 3, 4, 5, 6]) await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [key(1, n), key(2, 1)])
    for (const [n, role] of [
      [2, 'ADMIN'],
      [3, 'EDITOR'],
      [4, 'SALES'],
      [5, 'VIEWER'],
      [6, 'FINANCE'],
      [7, 'EDITOR'],
    ] as const) {
      await tx.query(
        `INSERT INTO membership(tenant_id,user_id,role,status,suspended_at)
    VALUES ($1,$2,$3,$4,CASE WHEN $4='SUSPENDED' THEN now() END)`,
        [key(1, 1), key(2, n), role, n === 7 ? 'SUSPENDED' : 'ACTIVE'],
      )
    }
    // Same digest and length, different originals. No binary data is allocated for any of these fixtures.
    for (const [tn, n, size, digest] of [
      [1, 1, '101', 'a'],
      [1, 2, '101', 'a'],
      [2, 4, '9223372036854775807', 'b'],
      [2, 5, '2', 'c'],
      [4, 6, '53', 'd'],
      [4, 7, '7', 'e'],
    ] as const) {
      await tx.query(
        `INSERT INTO asset(id,tenant_id,kind,origin,storage_key,mime_type,size_bytes,sha256)
     VALUES ($1,$2,'IMAGE','UPLOADED',$3,'image/png',$4::bigint,repeat($5,64))`,
        [asset(n), key(1, tn), 'fixture/' + n, size, digest],
      )
    }
    await tx.query(
      `INSERT INTO asset(id,tenant_id,kind,origin,storage_key,mime_type,size_bytes,sha256,ai_model,derived_from_asset_id)
   VALUES ($1,$2,'IMAGE','AI_EDITED','fixture/edit','image/png',31,repeat('f',64),'fixture',$3)`,
      [asset(3), key(1, 1), asset(1)],
    )
    for (const [tn, n, format, size] of [
      [1, 1, 'WEBP', '13'],
      [1, 1, 'AVIF', '13'],
      [1, 3, 'JPEG', '11'],
      [2, 4, 'WEBP', '9223372036854775805'],
      [2, 5, 'AVIF', '8'],
      [4, 6, 'WEBP', '11'],
      [4, 6, 'AVIF', '3'],
    ] as const) {
      await tx.query(
        `INSERT INTO asset_rendition(tenant_id,asset_id,purpose,format,width,height,storage_key,mime_type,size_bytes)
    VALUES ($1,$2,'RESPONSIVE',$3,800,600,$4,$5,$6::bigint)`,
        [key(1, tn), asset(n), format, 'fixture/' + n + '/' + format, 'image/' + format.toLowerCase(), size],
      )
    }
  })
}, 120_000)
afterAll(async () => {
  await t?.close()
}, 30_000)

const usage = (assetBytes: string, renditionBytes: string, totalBytes: string) => ({ assetBytes, renditionBytes, totalBytes })
async function versions() {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT
    ARRAY(SELECT concat(id,':',xmin::text) FROM asset ORDER BY id) AS assets,
    ARRAY(SELECT concat(id,':',xmin::text) FROM asset_rendition ORDER BY id) AS renditions,
    ARRAY(SELECT concat(id,':',xmin::text) FROM audit_log ORDER BY id) AS audits`)
    ).rows
  })
}

it('counts each stored original, edited asset and rendition exactly once, including duplicate hashes and equal sizes', async () => {
  const { getMerchantAssetStorageUsage: read } = await repository()
  const db = admin()
  const spy = vi.spyOn(db, 'asTenant')
  const before = await versions()
  for (const un of [1, 2, 3, 4, 5]) {
    const ctx = member(1, un)
    spy.mockClear()
    expect(await read(db, ctx)).toStrictEqual(usage('233', '37', '270'))
    expect(spy).toHaveBeenCalled()
    for (const [session] of spy.mock.calls) expect(session).toMatchObject({ ...ctx, actor: 'MEMBER', readOnly: true })
  }
  expect(await versions()).toStrictEqual(before)
})
it('preserves exact decimal sums beyond bigint in an onboarding tenant, and zeroes for the same owner in an empty tenant', async () => {
  const { getMerchantAssetStorageUsage: read } = await repository()
  const db = admin()
  expect(await read(db, member(2))).toStrictEqual(usage('9223372036854775809', '9223372036854775813', '18446744073709551622'))
  expect(await read(db, member(3))).toStrictEqual(usage('0', '0', '0'))
})
it('excludes a deleted asset and its cascaded renditions on the next read, retaining the other original', async () => {
  const { getMerchantAssetStorageUsage: read } = await repository()
  const db = admin()
  expect(await read(db, member(4))).toStrictEqual(usage('60', '14', '74'))
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const removal = await tx.query('DELETE FROM asset WHERE tenant_id=$1 AND id=$2 RETURNING id', [key(1, 4), asset(6)])
    expect(removal.rowCount).toBe(1)
  })
  expect(await read(db, member(4))).toStrictEqual(usage('7', '0', '7'))
})
it('denies finance, suspended or absent members, and owners in suspended or closed tenants', async () => {
  const { getMerchantAssetStorageUsage: read } = await repository()
  const db = admin()
  for (const ctx of [member(1, 6), member(1, 7), member(1, 8), member(5), member(6)]) {
    await expect(read(db, ctx)).rejects.toMatchObject({ name: 'AppError', code: 'forbidden' })
  }
})
it('rejects malformed session identifiers', async () => {
  const { getMerchantAssetStorageUsage: read } = await repository()
  const db = admin()
  for (const ctx of [
    { ...member(1), tenantId: 'invalid' },
    { ...member(1), userId: 'invalid' },
  ]) {
    await expect(async () => read(db, ctx)).rejects.toMatchObject({ name: 'AppError', code: 'invalid_input' })
  }
})
