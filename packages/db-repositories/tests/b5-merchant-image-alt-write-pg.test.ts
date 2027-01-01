// B5-03: authorized member saves only one exact locale on an existing image.
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { getMerchantImageAltText as read } from '../src/merchant-image-alt.ts'

const id = (kind: number, n: number) => `b503100${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const member = (tn: number, un = 1) => ({ tenantId: id(1, tn), userId: id(2, un) })
const image = (n: number) => id(3, n)
const repository = () => import('@platform/db-repositories/merchant-image-alt-write')
const original = { en: '  Sample “A”  ', 'zh-CN': '样本甲', vi: 'Mẫu A' }
const caption = '  樣本甲 💡  '
let t: TestDb
const admin = () => createDb(t.appDriver, { entry: 'admin' })
beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [i, status] of ['ACTIVE', 'ONBOARDING', 'SUSPENDED', 'CLOSED'].entries())
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
    VALUES ($1,$2,'Fixture','示例','VN','lighting','1.0',$3)`,
        [id(1, i + 1), 'b5-caption-' + i, status],
      )
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8])
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture')", [id(2, n), 'b5-caption-' + n + '@example.test'])
    for (const [tn, un, role] of [
      [1, 1, 'EDITOR'],
      [1, 2, 'ADMIN'],
      [1, 3, 'VIEWER'],
      [1, 4, 'SALES'],
      [1, 5, 'FINANCE'],
      [1, 6, 'EDITOR'],
      [2, 1, 'OWNER'],
      [3, 7, 'OWNER'],
      [4, 7, 'OWNER'],
    ] as const)
      await tx.query(
        `INSERT INTO membership(tenant_id,user_id,role,status,suspended_at)
    VALUES ($1,$2,$3,$4,CASE WHEN $4='SUSPENDED' THEN now() END)`,
        [id(1, tn), id(2, un), role, un === 6 ? 'SUSPENDED' : 'ACTIVE'],
      )
    for (const [tn, n, kind, mime, alt] of [
      [1, 1, 'IMAGE', 'image/png', original],
      [1, 2, 'IMAGE', 'image/png', original],
      [1, 3, 'IMAGE', 'image/png', {}],
      [1, 4, 'VIDEO', 'video/mp4', {}],
      [1, 5, 'DOCUMENT', 'application/pdf', {}],
      [2, 6, 'IMAGE', 'image/png', { en: 'Tenant B' }],
      [3, 7, 'IMAGE', 'image/png', {}],
      [4, 8, 'IMAGE', 'image/png', {}],
    ] as const)
      await tx.query(
        `INSERT INTO asset(id,tenant_id,kind,origin,storage_key,mime_type,size_bytes,sha256,alt_text)
    VALUES ($1,$2,$3,'UPLOADED',$4,$5,64,repeat($6,64),$7::jsonb)`,
        [image(n), id(1, tn), kind, 'fixture/' + n, mime, String(n), JSON.stringify(alt)],
      )
  })
}, 120_000)
afterAll(async () => {
  await t?.close()
}, 30_000)

const state = () =>
  t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const assets = await tx.query<{ id: string; alt_text: Record<string, string>; rest: unknown }>(
      `SELECT id,alt_text,to_jsonb(a)-'alt_text' AS rest,xmin::text AS version FROM asset a ORDER BY id`,
    )
    const audits = await tx.query<{ id: string; metadata: unknown }>(
      `SELECT id,tenant_id,actor_type,actor_id,action,target_type,target_id,metadata FROM audit_log ORDER BY id`,
    )
    return { assets: assets.rows, audits: audits.rows }
  })
const error = (code: string) => ({ name: 'AppError', code })

it('reads existing text verbatim and distinguishes an absent language with the original reader', async () => {
  const db = admin()
  expect(await read(db, member(1), image(1), 'en')).toBe(original.en)
  expect(await read(db, member(1), image(3), 'zh-TW')).toBeNull()
  expect(await read(db, member(2), image(6), 'en')).toBe('Tenant B')
  expect((await state()).assets).toHaveLength(8)
})

it('adds one locale as EDITOR with a minimal audit; an authorized replay leaves the row and audit unchanged', async () => {
  const { saveMerchantImageAltText: save } = await repository()
  const db = admin(),
    actor = member(1),
    asset = image(1)
  const before = await state()
  const scope = vi.spyOn(db, 'asTenant')
  expect(await save(db, actor, asset, 'zh-TW', null, caption)).toBe(true)
  expect(scope).toHaveBeenCalled()
  for (const [session] of scope.mock.calls) expect(session).toMatchObject({ ...actor, actor: 'MEMBER' })
  const after = await state()
  const row = after.assets.find((a) => a.id === asset)
  expect(row?.rest).toStrictEqual(before.assets.find((a) => a.id === asset)?.rest)
  expect(row?.alt_text).toStrictEqual({ ...original, 'zh-TW': caption })
  expect(after.assets.filter((a) => a.id !== asset)).toStrictEqual(before.assets.filter((a) => a.id !== asset))
  const entries = after.audits.filter((a) => !before.audits.some((old) => old.id === a.id))
  expect(entries).toMatchObject([
    { tenant_id: actor.tenantId, actor_type: 'USER', actor_id: actor.userId, action: 'asset.alt_text.save', target_type: 'ASSET', target_id: asset },
  ])
  expect(entries[0]?.metadata).toStrictEqual({ locale: 'zh-TW' })
  expect(await read(db, member(1, 3), asset, 'zh-TW')).toBe(caption)
  expect(await save(db, member(1, 2), asset, 'zh-TW', null, caption)).toBe(false)
  expect(await state()).toStrictEqual(after)
})

it('requires the exact previous language value, rejecting stale, unexpectedly present or missing text without mutations', async () => {
  const { saveMerchantImageAltText: save } = await repository()
  const db = admin(),
    actor = member(1, 2),
    asset = image(2)
  const current = await read(db, actor, asset, 'en')
  const before = await state()
  expect(await save(db, actor, asset, 'en', current, original.en)).toBe(false)
  const next = '  Sample B  '
  for (const expected of [null, original.en.trim(), 'Previous'])
    await expect(save(db, actor, asset, 'en', expected, next)).rejects.toMatchObject(error('conflict'))
  await expect(save(db, actor, image(3), 'en', original.en, next)).rejects.toMatchObject(error('conflict'))
  expect(await state()).toStrictEqual(before)
  expect(await save(db, actor, asset, 'en', current, next)).toBe(true)
  expect(await read(db, actor, asset, 'en')).toBe(next)
  const saved = await state()
  expect(saved.assets.find((a) => a.id === asset)?.alt_text).toStrictEqual({ ...original, en: next })
  expect(saved.audits).toHaveLength(before.audits.length + 1)
  expect(await save(db, actor, asset, 'en', current, next)).toBe(false)
  await expect(save(db, actor, asset, 'en', current, 'Different')).rejects.toMatchObject(error('conflict'))
  expect(await state()).toStrictEqual(saved)
})

it('allows an onboarding owner to add simplified Chinese without altering English', async () => {
  const { saveMerchantImageAltText: save } = await repository()
  const db = admin(),
    actor = member(2)
  expect(await save(db, actor, image(6), 'zh-CN', null, '样本乙')).toBe(true)
  expect(await read(db, actor, image(6), 'zh-CN')).toBe('样本乙')
  expect(await read(db, actor, image(6), 'en')).toBe('Tenant B')
})

it('reports missing, foreign and non-image assets alike without writes', async () => {
  const { saveMerchantImageAltText: save } = await repository()
  const db = admin(),
    before = await state()
  const missing = async (n: number) => {
    try {
      await save(db, member(1), image(n), 'zh-TW', null, caption)
    } catch (e) {
      if (!(e instanceof AppError)) throw e
      expect(e.code).toBe('not_found')
      return e.toJSON()
    }
    throw new Error('Expected image not_found')
  }
  const absent = await missing(99)
  for (const n of [4, 5, 6]) expect(await missing(n)).toStrictEqual(absent)
  expect(await state()).toStrictEqual(before)
})

it('requires product write permission, active membership and an available tenant', async () => {
  const { saveMerchantImageAltText: save } = await repository()
  const db = admin(),
    before = await state()
  for (const [tn, un, n] of [
    [1, 3, 3],
    [1, 4, 3],
    [1, 5, 3],
    [1, 6, 3],
    [1, 8, 3],
    [3, 7, 7],
    [4, 7, 8],
  ] as const)
    await expect(save(db, member(tn, un), image(n), 'zh-TW', null, caption)).rejects.toMatchObject(error('forbidden'))
  expect(await state()).toStrictEqual(before)
})

it('rejects invalid identifiers, unopened locales and blank or unpersistable text without clearing a caption', async () => {
  const { saveMerchantImageAltText: save } = await repository()
  const db = admin(),
    actor = member(1),
    asset = image(3),
    before = await state()
  const invalid = error('invalid_input')
  for (const locale of ['vi', 'zh', 'en-US', 'zh-cn', ' en '])
    await expect(async () => save(db, actor, asset, locale, null, caption)).rejects.toMatchObject(invalid)
  for (const [ctx, n] of [
    [{ ...actor, tenantId: 'bad' }, asset],
    [{ ...actor, userId: 'bad' }, asset],
    [actor, 'bad'],
  ] as const)
    await expect(async () => save(db, ctx, n, 'en', null, caption)).rejects.toMatchObject(invalid)
  for (const next of ['', ' \t\n ', 'A\0B', 'A\ud800B'])
    await expect(async () => save(db, actor, image(1), 'en', original.en, next)).rejects.toMatchObject(invalid)
  expect(await state()).toStrictEqual(before)
})
