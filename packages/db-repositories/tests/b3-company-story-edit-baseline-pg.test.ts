// B3-07, 1011: editing requires the reviewed story and its revision together.
// This is a stricter contract than the existing viewer-facing story reader.
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { getMerchantCompanyStory } from '../src/company-story.ts'

const key = (kind: number, n: number) => `b307000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const member = (tn: number, un = 1) => ({ tenantId: key(1, tn), userId: key(2, un) })
const repository = () => import('@platform/db-repositories/company-story-edit-baseline')
let t: TestDb
const admin = () => createDb(t.appDriver, { entry: 'admin' })
const story = { en: '  Fixture studio.\nSecond paragraph.  ', 'zh-CN': '示例甲', 'zh-TW': '範例甲', vi: 'Xưởng mẫu.' }
const draft = { en: 'Fixture branch.' }
beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const n of [1, 2, 3, 4])
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture')", [key(2, n), 'b3-baseline-' + n + '@example.test'])
    for (const [i, status] of ['ACTIVE', 'ONBOARDING', 'ACTIVE', 'SUSPENDED', 'CLOSED', 'ACTIVE'].entries()) {
      const tenant = key(1, i + 1)
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
     VALUES ($1,$2,'Fixture','示例','VN','lighting','1.0',$3)`,
        [tenant, 'b3-baseline-' + i, status],
      )
      await tx.query('INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,$3)', [tenant, key(2, 1), i === 0 ? 'EDITOR' : 'OWNER'])
      if (i !== 2) {
        const initial = i === 0 ? story : i === 1 ? {} : draft
        await tx.query("INSERT INTO company_profile(tenant_id,story,intro_zh) VALUES ($1,$2::jsonb,'Internal fixture note')", [tenant, JSON.stringify(initial)])
      }
    }
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'VIEWER'),($1,$3,'ADMIN')", [key(1, 1), key(2, 2), key(2, 4)])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES ($1,$2,'EDITOR','SUSPENDED',now())", [key(1, 1), key(2, 3)])
  })
}, 120_000)
afterAll(async () => {
  await t?.close()
}, 30_000)

async function state(tn: number) {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const { rows } = await tx.query<{ revision: string; version: string; audits: number }>(
      `SELECT story_revision AS revision,xmin::text AS version,
    (SELECT count(*)::int FROM audit_log WHERE tenant_id=$1) AS audits
    FROM company_profile WHERE tenant_id=$1`,
      [key(1, tn)],
    )
    const current = rows[0]
    if (!current) throw new Error('Missing test profile')
    return current
  })
}

it('returns only the entire unmodified story and the database revision together in one read-only MEMBER snapshot', async () => {
  const { readCompanyStoryEditBaseline: read } = await repository()
  const db = admin()
  const editor = member(1)
  const before = await state(1)
  let statements = 0
  const observed: Db = {
    ...db,
    asTenant(ctx, fn) {
      expect(ctx).toMatchObject({ ...editor, actor: 'MEMBER', readOnly: true })
      return db.asTenant(ctx, async (tx) => {
        const spy = vi.spyOn(tx, 'query')
        const value = await fn(tx)
        statements += spy.mock.calls.length
        return value
      })
    },
  }
  const expected = { expectedStory: story, expectedRevision: before.revision }
  expect(await read(observed, editor)).toStrictEqual(expected)
  expect(statements).toBe(1)
  expect(await read(db, member(1, 4))).toStrictEqual(expected)
  expect(await state(1)).toStrictEqual(before)
})
it('keeps an existing empty story for first edit, while a missing profile is not_found', async () => {
  const { readCompanyStoryEditBaseline: read } = await repository()
  const db = admin()
  expect(await read(db, member(2))).toStrictEqual({ expectedStory: {}, expectedRevision: (await state(2)).revision })
  await expect(read(db, member(3))).rejects.toMatchObject({ name: 'AppError', code: 'not_found' })
})
it('uses the current story revision after ordinary review and text changes, not a digest of text or unrelated edit time', async () => {
  const { readCompanyStoryEditBaseline: read } = await repository()
  const db = admin()
  const ctx = member(6)
  const first = await state(6)
  expect(await read(db, ctx)).toStrictEqual({ expectedStory: draft, expectedRevision: first.revision })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("UPDATE company_profile SET intro_zh='Unrelated note' WHERE tenant_id=$1", [ctx.tenantId])
  })
  expect(await read(db, ctx)).toStrictEqual({ expectedStory: draft, expectedRevision: first.revision })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query('UPDATE company_profile SET story_confirmed_by=$2,story_confirmed_at=now() WHERE tenant_id=$1', [ctx.tenantId, ctx.userId])
  })
  const reviewed = await state(6)
  expect(reviewed.revision).not.toBe(first.revision)
  expect(await read(db, ctx)).toStrictEqual({ expectedStory: draft, expectedRevision: reviewed.revision })
  const changed = { en: 'New fixture paragraph.' }
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query('UPDATE company_profile SET story=$2::jsonb,story_confirmed_by=NULL,story_confirmed_at=NULL WHERE tenant_id=$1', [
      ctx.tenantId,
      JSON.stringify(changed),
    ])
  })
  const updated = await state(6)
  expect(updated.revision).not.toBe(reviewed.revision)
  expect(await read(db, ctx)).toStrictEqual({ expectedStory: changed, expectedRevision: updated.revision })
})
it('separates existing viewer access from editing authority and refuses absent, suspended or closed access', async () => {
  const { readCompanyStoryEditBaseline: read } = await repository()
  const db = admin()
  expect(await getMerchantCompanyStory(db, member(1, 2))).toStrictEqual({ story, confirmedAtIso: null })
  for (const ctx of [member(1, 2), member(1, 3), member(2, 4), member(4), member(5)]) {
    await expect(read(db, ctx)).rejects.toMatchObject({ name: 'AppError', code: 'forbidden' })
  }
})
it('rejects malformed session ids', async () => {
  const { readCompanyStoryEditBaseline: read } = await repository()
  const db = admin()
  for (const ctx of [
    { ...member(1), tenantId: 'invalid' },
    { ...member(1), userId: 'invalid' },
  ]) {
    await expect(async () => read(db, ctx)).rejects.toMatchObject({ name: 'AppError', code: 'invalid_input' })
  }
})
