// B4-07: exact stored copy for a merchant, not buyer locale negotiation or translation.
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const key = (kind: number, n: number) => `b407000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const member = (tn: number, un = 1) => ({ tenantId: key(1, tn), userId: key(2, un) })
const product = (n: number) => key(3, n)
const repository = () => import('../src/merchant-product-copy.ts')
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
    for (const n of [1, 2, 3, 4, 5, 6])
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture')", [key(2, n), 'b4-copy-' + n + '@example.test'])
    for (const [tn, un, role] of [
      [1, 1, 'EDITOR'],
      [1, 2, 'VIEWER'],
      [1, 3, 'SALES'],
      [1, 4, 'FINANCE'],
      [1, 5, 'EDITOR'],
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
    for (const [tn, pn, slug] of [
      [1, 1, 'sample'],
      [1, 2, 'english-only'],
      [1, 3, 'blank'],
      [2, 4, 'sample'],
      [3, 5, 'paused'],
      [4, 6, 'closed'],
    ] as const) {
      await tx.query("INSERT INTO product(tenant_id,id,name_zh,slug) VALUES ($1,$2,'后台内部名称',$3)", [key(1, tn), product(pn), slug])
    }
    // A candidate locale can be stored by PostgreSQL even though it is not in OPEN_SITE_LOCALES.
    await tx.query(
      `INSERT INTO product_copy(tenant_id,product_id,locale,title,description,selling_points,applications,author_type,edited_by) VALUES
   ($1,$2,'en','A English',NULL,ARRAY['Zulu','Alpha','Zulu'],ARRAY['West','East'],'USER',$7),
   ($1,$2,'zh-TW','甲繁體','繁體段落','{}',ARRAY['展廳'],'SYSTEM',NULL),
   ($1,$2,'zh-CN','甲简体','简体段落',ARRAY['稳定','便捷'],'{}','SYSTEM',NULL),
   ($1,$2,'vi','Stored candidate',NULL,'{}','{}','SYSTEM',NULL),
   ($1,$3,'en','English only',NULL,'{}','{}','SYSTEM',NULL),
   ($4,$5,'en','B English',$6,'{}','{}','SYSTEM',NULL)`,
      [key(1, 1), product(1), product(2), key(1, 2), product(4), 'Other tenant', key(2, 1)],
    )
  })
}, 120_000)
afterAll(async () => {
  await t?.close()
}, 30_000)

const english = { locale: 'en', title: 'A English', description: null, sellingPoints: ['Zulu', 'Alpha', 'Zulu'], applications: ['West', 'East'] }
it('returns only the requested five fields, retaining null, array order, duplicates and both Chinese scripts', async () => {
  const { readMerchantProductCopy: read } = await repository()
  const db = admin()
  expect(await read(db, member(1), product(1), 'en')).toStrictEqual(english)
  expect(await read(db, member(1), product(1), 'zh-CN')).toStrictEqual({
    locale: 'zh-CN',
    title: '甲简体',
    description: '简体段落',
    sellingPoints: ['稳定', '便捷'],
    applications: [],
  })
  expect(await read(db, member(1), product(1), 'zh-TW')).toStrictEqual({
    locale: 'zh-TW',
    title: '甲繁體',
    description: '繁體段落',
    sellingPoints: [],
    applications: ['展廳'],
  })
})
it('uses a read-only MEMBER transaction for sales and viewer; missing exact copy is null, not English, internal name or a new row', async () => {
  const { readMerchantProductCopy: read } = await repository()
  const db = admin()
  const scope = vi.spyOn(db, 'asTenant')
  for (const ctx of [member(1, 2), member(1, 3)]) {
    scope.mockClear()
    expect(await read(db, ctx, product(1), 'en')).toStrictEqual(english)
    expect(await read(db, ctx, product(2), 'zh-TW')).toBeNull()
    expect(await read(db, ctx, product(3), 'en')).toBeNull()
    expect(scope).toHaveBeenCalled()
    for (const [session] of scope.mock.calls) expect(session).toMatchObject({ ...ctx, actor: 'MEMBER', readOnly: true })
  }
})
it('reads only the selected tenant for a shared member; foreign and missing products yield the same not_found', async () => {
  const { readMerchantProductCopy: read } = await repository()
  const db = admin()
  expect(await read(db, member(2), product(4), 'en')).toStrictEqual({
    locale: 'en',
    title: 'B English',
    description: 'Other tenant',
    sellingPoints: [],
    applications: [],
  })
  const missing = async (tn: number, pn: number) => {
    try {
      await read(db, member(tn), product(pn), 'en')
    } catch (error) {
      if (!(error instanceof AppError)) throw error
      expect(error.code).toBe('not_found')
      return error.toJSON()
    }
    throw new Error('Expected product not_found')
  }
  expect(await missing(1, 4)).toStrictEqual(await missing(1, 99))
  expect(await missing(2, 1)).toStrictEqual(await missing(2, 99))
})
it('rejects expired access, lack of product read permission, and owners in suspended or closed tenants', async () => {
  const { readMerchantProductCopy: read } = await repository()
  const db = admin()
  for (const [tn, un, pn] of [
    [1, 4, 1],
    [1, 5, 1],
    [1, 6, 1],
    [3, 6, 5],
    [4, 6, 6],
  ] as const)
    await expect(read(db, member(tn, un), product(pn), 'en')).rejects.toMatchObject({ name: 'AppError', code: 'forbidden' })
})
it('rejects unopened languages even with a stored row, aliases, and malformed identities or product IDs', async () => {
  const { readMerchantProductCopy: read } = await repository()
  const db = admin()
  const invalid = { name: 'AppError', code: 'invalid_input' }
  for (const locale of ['vi', 'de', 'en-US', 'zh', 'zh-cn', '']) {
    await expect(async () => read(db, member(1), product(1), locale)).rejects.toMatchObject(invalid)
  }
  for (const [ctx, id] of [
    [{ ...member(1), tenantId: 'bad' }, product(1)],
    [{ ...member(1), userId: 'bad' }, product(1)],
    [member(1), 'bad'],
  ] as const) {
    await expect(async () => read(db, ctx, id, 'en')).rejects.toMatchObject(invalid)
  }
})
