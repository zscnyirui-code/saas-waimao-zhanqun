// The products and categories offered in the page editor: the member's own company only, and nothing for someone who may not
// see products. Real database, session and Server Action.
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { loadCatalogChoicesAction } from '../src/app/editor/catalog-choices-action'
import { completeEmailLogin, SESSION_COOKIE, startEmailLogin } from '../src/server/auth'
import { currentSession } from '../src/server/session'

const { jar, getDb } = vi.hoisted(() => ({ jar: new Map<string, string>(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

let fixture: TestDb
let db: Db
let session: { tenantId: string; userId: string }
const [lighting, outdoor, foreignCategory, lamp, draft, foreignProduct] = Array.from({ length: 6 }, () => randomUUID())

const setRole = (role: string) =>
  fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query('UPDATE membership SET role = $1 WHERE tenant_id = $2 AND user_id = $3', [role, session.tenantId, session.userId])
  })

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'admin')
  getDb.mockResolvedValue(db)
  const challenge = await startEmailLogin('choices@example.test')
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  jar.set(SESSION_COOKIE, signed?.token ?? '')
  const current = await currentSession()
  if (!current) throw new Error('no session')
  session = { tenantId: current.tenantId, userId: current.userId }
  const other = randomUUID()
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [tenant, slug] of [
      [session.tenantId, 'choices'],
      [other, 'choices-other'],
    ]) {
      await tx.query(
        `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Lamp Ltd', '灯具厂', 'CN', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
    }
    await tx.query(`INSERT INTO user_account(id, email, display_name) VALUES ($1, 'choices@example.test', 'Owner')`, [session.userId])
    await tx.query(`INSERT INTO membership(tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [session.tenantId, session.userId])
    for (const [tenant, id, parent, name, slug] of [
      [session.tenantId, lighting, null, '灯具', 'lighting'],
      [session.tenantId, outdoor, lighting, '户外', 'outdoor'],
      [other, foreignCategory, null, '别家分类', 'foreign'],
    ]) {
      await tx.query('INSERT INTO product_category(tenant_id, id, parent_id, name_zh, slug) VALUES ($1, $2, $3, $4, $5)', [tenant, id, parent, name, slug])
    }
    for (const [tenant, id, category, name, sku, model, status] of [
      [session.tenantId, lamp, outdoor, '路灯', 'SL-1', 'M-100', 'ACTIVE'],
      [session.tenantId, draft, null, '投光灯', 'FL-2', null, 'DRAFT'],
      [other, foreignProduct, foreignCategory, '别家产品', 'X-1', null, 'ACTIVE'],
    ]) {
      await tx.query('INSERT INTO product(tenant_id, id, category_id, name_zh, sku, model_no, slug, status) VALUES ($1, $2, $3, $4, $5, $6, lower($5), $7)', [
        tenant,
        id,
        category,
        name,
        sku,
        model,
        status,
      ])
    }
    await tx.query("INSERT INTO product_copy(tenant_id, product_id, locale, title, author_type) VALUES ($1, $2, 'en', 'Street light', 'SYSTEM')", [
      session.tenantId,
      lamp,
    ])
  })
}, 120_000)
afterAll(async () => {
  vi.unstubAllEnvs()
  await fixture?.close()
})

it("offers the company's own products and categories, a category with the names above it", async () => {
  const choices = await loadCatalogChoicesAction()
  expect(choices?.categories).toEqual([
    { id: lighting, path: '灯具', slug: 'lighting' },
    { id: outdoor, path: '灯具 / 户外', slug: 'outdoor' },
  ])
  expect(choices?.products).toHaveLength(2)
  expect(choices?.products).toEqual(
    expect.arrayContaining([
      { id: lamp, nameZh: '路灯', nameEn: 'Street light', code: 'M-100', live: true },
      { id: draft, nameZh: '投光灯', nameEn: null, code: 'FL-2', live: false },
    ]),
  )
})

it('offers them to a member who edits pages, and nothing to one who may not see products', async () => {
  await setRole('EDITOR')
  expect((await loadCatalogChoicesAction())?.products).toHaveLength(2)
  await setRole('FINANCE')
  expect(await loadCatalogChoicesAction()).toBeNull()
})
