// B5-03: only a saved caption for the selected image and exact open site locale.
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const key = (kind: number, n: number) => `b503000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const member = (tn: number, un = 1) => ({ tenantId: key(1, tn), userId: key(2, un) })
const asset = (n: number) => key(3, n)
const repository = () => import('../src/merchant-image-alt.ts')
const text = { en: '  Tall “Linen” lamp  ', 'zh-CN': '布面台灯', 'zh-TW': '布面檯燈' }
let t: TestDb
const admin = () => createDb(t.appDriver, { entry: 'admin' })
beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [i, status] of ['ACTIVE', 'ONBOARDING', 'SUSPENDED', 'CLOSED'].entries()) {
      await tx.query(
        `INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
    VALUES ($1,$2,'Fixture','示例','VN','lighting','1.0',$3)`,
        [key(1, i + 1), 'b5-alt-' + i, status],
      )
    }
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8])
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture')", [key(2, n), 'b5-alt-' + n + '@example.test'])
    for (const n of [1, 2, 3, 4]) await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [key(1, n), key(2, 1)])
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
    for (const [tn, n, kind, mime, alt] of [
      [1, 1, 'IMAGE', 'image/png', { ...text, vi: 'Đèn để bàn' }],
      [1, 2, 'IMAGE', 'image/png', { en: 'English only' }],
      [1, 3, 'IMAGE', 'image/png', {}],
      [1, 4, 'VIDEO', 'video/mp4', { en: 'Video description' }],
      [1, 5, 'DOCUMENT', 'application/pdf', { en: 'Document description' }],
      [2, 6, 'IMAGE', 'image/png', { en: 'Second tenant' }],
      [3, 7, 'IMAGE', 'image/png', { en: 'Suspended' }],
      [4, 8, 'IMAGE', 'image/png', { en: 'Closed' }],
    ] as const) {
      await tx.query(
        `INSERT INTO asset(id,tenant_id,kind,origin,storage_key,mime_type,size_bytes,sha256,alt_text)
      VALUES ($1,$2,$3,'UPLOADED',$4,$5,64,repeat($6,64),$7::jsonb)`,
        [asset(n), key(1, tn), kind, 'fixture/' + n, mime, String(n), JSON.stringify(alt)],
      )
    }
  })
}, 120_000)
afterAll(async () => {
  await t?.close()
}, 30_000)

async function versions() {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT
   ARRAY(SELECT concat(id,':',xmin::text) FROM asset ORDER BY id) AS assets,
   ARRAY(SELECT concat(id,':',xmin::text) FROM audit_log ORDER BY id) AS audits`)
    ).rows
  })
}

it('returns just the original en, zh-CN or zh-TW string under a read-only product reader session', async () => {
  const { getMerchantImageAltText: read } = await repository()
  const db = admin()
  const scope = vi.spyOn(db, 'asTenant')
  for (const un of [1, 2, 3, 4, 5]) {
    const ctx = member(1, un)
    scope.mockClear()
    for (const [locale, expected] of Object.entries(text)) expect(await read(db, ctx, asset(1), locale)).toBe(expected)
    expect(scope).toHaveBeenCalled()
    for (const [session] of scope.mock.calls) expect(session).toMatchObject({ ...ctx, actor: 'MEMBER', readOnly: true })
  }
})

it('returns null for an absent key and an empty map without fallback or writing anything', async () => {
  const { getMerchantImageAltText: read } = await repository()
  const db = admin()
  const before = await versions()
  expect(await read(db, member(1), asset(2), 'en')).toBe('English only')
  expect(await read(db, member(1), asset(2), 'zh-CN')).toBeNull()
  expect(await read(db, member(1), asset(3), 'en')).toBeNull()
  expect(await versions()).toStrictEqual(before)
})

it('scopes a shared owner to the selected tenant and gives one not_found for foreign, missing and non-image records', async () => {
  const { getMerchantImageAltText: read } = await repository()
  const db = admin()
  expect(await read(db, member(2), asset(6), 'en')).toBe('Second tenant')
  const missing = async (n: number) => {
    try {
      await read(db, member(1), asset(n), 'en')
    } catch (error) {
      if (!(error instanceof AppError)) throw error
      expect(error.code).toBe('not_found')
      return error.toJSON()
    }
    throw new Error('Expected image not_found')
  }
  const absent = await missing(99)
  for (const n of [4, 5, 6]) expect(await missing(n)).toStrictEqual(absent)
})

it('rejects finance, suspended and absent members, and owners in suspended or closed tenants', async () => {
  const { getMerchantImageAltText: read } = await repository()
  const db = admin()
  for (const [tn, un, n] of [
    [1, 6, 1],
    [1, 7, 1],
    [1, 8, 1],
    [3, 1, 7],
    [4, 1, 8],
  ] as const)
    await expect(read(db, member(tn, un), asset(n), 'en')).rejects.toMatchObject({ name: 'AppError', code: 'forbidden' })
})

it('rejects a stored but unopened language, locale aliases and malformed IDs', async () => {
  const { getMerchantImageAltText: read } = await repository()
  const db = admin()
  const invalid = { name: 'AppError', code: 'invalid_input' }
  for (const locale of ['vi', 'de', 'zh', 'zh-cn', 'en-US', ' en ', '']) {
    await expect(async () => read(db, member(1), asset(1), locale)).rejects.toMatchObject(invalid)
  }
  for (const [ctx, id] of [
    [{ ...member(1), tenantId: 'bad' }, asset(1)],
    [{ ...member(1), userId: 'bad' }, asset(1)],
    [member(1), 'bad'],
  ] as const) {
    await expect(async () => read(db, ctx, id, 'en')).rejects.toMatchObject(invalid)
  }
})
