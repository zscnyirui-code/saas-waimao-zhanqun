// B4-07: only merchant draft copy, with an explicit per-locale read baseline.
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { type MerchantProductCopy as Copy, readMerchantProductCopy as read } from '../src/merchant-product-copy.ts'

const key = (kind: number, n: number) => `b407100${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const member = (tn: number, un = 1) => ({ tenantId: key(1, tn), userId: key(2, un) })
const product = (n: number) => key(3, n)
const repository = () => import('../src/merchant-product-copy-write.ts')
let t: TestDb
const admin = () => createDb(t.appDriver, { entry: 'admin' })
beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [i, status] of ['ACTIVE', 'ONBOARDING', 'SUSPENDED', 'CLOSED'].entries()) {
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
     VALUES ($1,$2,'Fixture','示例','VN','lighting','1.0',$3)`,
        [key(1, i + 1), 'b4-copy-' + i, status],
      )
    }
    for (const n of [1, 2, 3, 4, 5, 6, 7])
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture')", [key(2, n), 'b4-copy-' + n + '@example.test'])
    for (const [tn, un, role] of [
      [1, 1, 'EDITOR'],
      [1, 2, 'VIEWER'],
      [1, 3, 'SALES'],
      [1, 4, 'FINANCE'],
      [1, 5, 'EDITOR'],
      [1, 7, 'ADMIN'],
      [2, 1, 'OWNER'],
      [3, 6, 'OWNER'],
      [4, 6, 'OWNER'],
    ] as const) {
      await tx.query(
        `INSERT INTO membership(tenant_id,user_id,role,status,suspended_at)
     VALUES ($1,$2,$3,$4,CASE WHEN $4='SUSPENDED' THEN now() END)`,
        [key(1, tn), key(2, un), role, un === 5 ? 'SUSPENDED' : 'ACTIVE'],
      )
    }
    for (const [tn, pn, status] of [
      [1, 1, 'DRAFT'],
      [1, 2, 'DRAFT'],
      [1, 3, 'DRAFT'],
      [1, 4, 'ACTIVE'],
      [1, 5, 'DISCONTINUED'],
      [2, 6, 'DRAFT'],
      [3, 7, 'DRAFT'],
      [4, 8, 'DRAFT'],
    ] as const)
      await tx.query("INSERT INTO product(tenant_id,id,name_zh,slug,status) VALUES ($1,$2,'合成样本',$3,$4)", [key(1, tn), product(pn), 'item-' + pn, status])
    for (const [tn, pn] of [
      [1, 1],
      [1, 2],
      [1, 4],
      [1, 5],
      [2, 6],
    ] as const)
      await tx.query(
        `INSERT INTO product_copy(tenant_id,product_id,locale,title,description,selling_points,applications,author_type)
    VALUES ($1,$2,'en','FixtureNoteTitle','FixtureNoteDesc',ARRAY['FixtureNoteTwo','FixtureNoteOne'],ARRAY['FixtureNoteWest','FixtureNoteEast'],'SYSTEM')`,
        [key(1, tn), product(pn)],
      )
  })
}, 120_000)
afterAll(async () => {
  await t?.close()
}, 30_000)

const english: Copy = {
  locale: 'en',
  title: 'FixtureNoteTitle',
  description: 'FixtureNoteDesc',
  sellingPoints: ['FixtureNoteTwo', 'FixtureNoteOne'],
  applications: ['FixtureNoteWest', 'FixtureNoteEast'],
}
const draft: Copy = {
  locale: 'zh-CN',
  title: '文案样本标题',
  description: null,
  sellingPoints: ['文案样本乙', '文案样本甲', '文案样本乙'],
  applications: ['文案样本北', '文案样本南'],
}
const changed: Copy = { ...english, title: 'FixtureNoteEdit', description: null }
const state = () =>
  t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const copies = await tx.query<{ id: string; product_id: string; locale: string }>(
      `SELECT id,tenant_id,product_id,locale,author_type,edited_by,xmin::text AS version FROM product_copy ORDER BY id`,
    )
    const audits = await tx.query<{ id: string; target_id: string }>(
      `SELECT id,tenant_id,actor_type,actor_id,action,target_type,target_id,metadata FROM audit_log ORDER BY id`,
    )
    return { copies: copies.rows, audits: audits.rows }
  })
const error = (code: string) => ({ name: 'AppError', code })

it('starts with exact-language rows readable by the existing merchant reader, without fallback', async () => {
  const db = admin()
  expect(await read(db, member(1), product(1), 'en')).toStrictEqual(english)
  expect(await read(db, member(1), product(3), 'en')).toBeNull()
  expect(await read(db, member(2), product(6), 'en')).toStrictEqual(english)
})

it('creates only the selected locale as the current editor; replay by a second authorised member leaves author and audit intact', async () => {
  const { saveMerchantDraftProductCopy: save } = await repository()
  const db = admin(),
    actor = member(1),
    id = product(1)
  const before = await state()
  const scope = vi.spyOn(db, 'asTenant')
  expect(await save(db, actor, id, null, draft)).toBe(true)
  expect(scope).toHaveBeenCalled()
  for (const [session] of scope.mock.calls) expect(session).toMatchObject({ ...actor, actor: 'MEMBER' })
  const saved = await state()
  const row = saved.copies.find((c) => c.product_id === id && c.locale === draft.locale)
  expect(row).toMatchObject({ tenant_id: actor.tenantId, author_type: 'USER', edited_by: actor.userId })
  expect(saved.copies.filter((c) => c.id !== row?.id)).toStrictEqual(before.copies)
  const entries = saved.audits.filter((a) => !before.audits.some((old) => old.id === a.id))
  expect(entries).toMatchObject([
    { tenant_id: actor.tenantId, actor_type: 'USER', actor_id: actor.userId, action: 'product_copy.save', target_type: 'PRODUCT_COPY', target_id: row?.id },
  ])
  expect(JSON.stringify(entries)).not.toContain('文案样本')
  expect(await read(db, member(1, 2), id, 'zh-CN')).toStrictEqual(draft)
  expect(await save(db, member(1, 7), id, null, draft)).toBe(false)
  expect(await state()).toStrictEqual(saved)
})

it('compares all five saved fields, rejects unexpected existing or missing rows, and updates only from a fresh reader snapshot', async () => {
  const { saveMerchantDraftProductCopy: save } = await repository()
  const db = admin(),
    actor = member(1),
    id = product(2)
  const current = await read(db, actor, id, 'en')
  expect(current).toStrictEqual(english)
  const before = await state()
  expect(await save(db, actor, id, current, english)).toBe(false)
  for (const expected of [
    null,
    { ...english, title: 'FixtureNotePrior' },
    { ...english, description: null },
    { ...english, sellingPoints: [...english.sellingPoints].reverse() },
    { ...english, applications: [...english.applications].reverse() },
  ])
    await expect(save(db, actor, id, expected, changed)).rejects.toMatchObject(error('conflict'))
  await expect(save(db, actor, product(3), english, changed)).rejects.toMatchObject(error('conflict'))
  expect(await state()).toStrictEqual(before)
  expect(await save(db, actor, id, current, changed)).toBe(true)
  expect(await read(db, actor, id, 'en')).toStrictEqual(changed)
  const after = await state()
  const updated = after.copies.find((c) => c.product_id === id)
  expect(updated).toMatchObject({ author_type: 'USER', edited_by: actor.userId })
  expect(after.audits.filter((a) => a.target_id === updated?.id)).toMatchObject([
    { actor_id: actor.userId, action: 'product_copy.save', target_type: 'PRODUCT_COPY' },
  ])
  expect(JSON.stringify(after.audits)).not.toContain('FixtureNote')
  expect(await save(db, actor, id, current, changed)).toBe(false)
  expect(await state()).toStrictEqual(after)
})

it('supports a second onboarding tenant writing traditional Chinese without changing its English copy', async () => {
  const { saveMerchantDraftProductCopy: save } = await repository()
  const db = admin(),
    actor = member(2),
    id = product(6)
  const traditional: Copy = { ...draft, locale: 'zh-TW', description: '文案样本段落' }
  expect(await save(db, actor, id, null, traditional)).toBe(true)
  expect(await read(db, actor, id, 'zh-TW')).toStrictEqual(traditional)
  expect(await read(db, actor, id, 'en')).toStrictEqual(english)
  expect(await read(db, actor, id, 'zh-CN')).toBeNull()
})

it('preserves non-draft copy and reports absent and other-tenant products alike', async () => {
  const { saveMerchantDraftProductCopy: save } = await repository()
  const db = admin(),
    actor = member(1)
  const before = await state()
  for (const n of [4, 5]) await expect(save(db, actor, product(n), english, changed)).rejects.toMatchObject(error('invalid_state'))
  const missing = async (n: number) => {
    try {
      await save(db, actor, product(n), null, draft)
    } catch (e) {
      if (!(e instanceof AppError)) throw e
      expect(e.code).toBe('not_found')
      return e.toJSON()
    }
    throw new Error('Expected product not_found')
  }
  expect(await missing(6)).toStrictEqual(await missing(99))
  expect(await state()).toStrictEqual(before)
})

it('requires product write access, active membership and an available tenant', async () => {
  const { saveMerchantDraftProductCopy: save } = await repository()
  const db = admin(),
    before = await state()
  for (const [tn, un, pn] of [
    [1, 2, 3],
    [1, 3, 3],
    [1, 4, 3],
    [1, 5, 3],
    [1, 6, 3],
    [3, 6, 7],
    [4, 6, 8],
  ] as const)
    await expect(save(db, member(tn, un), product(pn), null, draft)).rejects.toMatchObject(error('forbidden'))
  expect(await state()).toStrictEqual(before)
})

it('rejects blank titles, unopened or mismatched locales, and non-string list items without writes', async () => {
  const { saveMerchantDraftProductCopy: save } = await repository()
  const db = admin(),
    actor = member(1),
    id = product(3)
  const before = await state()
  for (const invalid of [
    { ...draft, title: '  ' },
    { ...draft, locale: 'vi' },
    { ...draft, locale: 'zh-cn' },
    { ...draft, sellingPoints: [null] },
    { ...draft, applications: [1] },
  ]) {
    await expect(async () => save(db, actor, id, null, invalid as unknown as Copy)).rejects.toMatchObject(error('invalid_input'))
  }
  await expect(async () => save(db, actor, id, english, draft)).rejects.toMatchObject(error('invalid_input'))
  expect(await state()).toStrictEqual(before)
})
