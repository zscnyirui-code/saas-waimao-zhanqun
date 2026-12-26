import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as getMetadata, PATCH as patchMetadata } from '../src/app/api/merchant/pages/[pageId]/meta/route'
import { GET as getInventory } from '../src/app/api/merchant/pages/route'
import { normalizePagesWorkspacePayload } from '../src/app/site/pages/live/site-pages-live-model'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const id = (n: number) => `a5201200-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: id(1), userId: id(11) },
  B = { tenantId: id(2), userId: id(21) },
  V = { tenantId: id(1), userId: id(12) }
const SITE_A = id(31),
  SITE_B = id(32),
  PAGE_A = id(41),
  PAGE_B = id(42),
  IMG_A = id(51),
  IMG_NEW = id(52),
  IMG_B = id(53)
const ORIGIN = 'https://merchant.example.test'
const settings = {
  schemaVersion: 1,
  defaultLocale: 'en',
  locales: ['en', 'zh-CN'],
  theme: { id: 'modern-light' },
  seo: { titleTemplate: { en: '%s' }, defaultDescription: { en: 'Description' } },
}
const doc = (title: string, description: string, assetId: string) => ({
  schemaVersion: 1,
  locales: {
    en: {
      root: { props: { title, description, noindex: false, ogImage: { assetId, alt: 'Share' } } },
      content: [{ type: 'Hero', props: { id: 'hero-existing', heading: 'Preserve this content' } }],
    },
    'zh-CN': { root: { props: { title: '保留原语言' } }, content: [] },
  },
})
const A_DOC = doc('Actual A title', 'Actual A description', IMG_A),
  B_DOC = doc('Actual B title', 'Actual B description', IMG_B)
const path = (p: string) => `/api/merchant/pages/${p}/meta`
const save = (p: string, body: Record<string, unknown>) =>
  patchMetadata(
    new Request(ORIGIN + path(p), { method: 'PATCH', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    { params: Promise.resolve({ pageId: p }) },
  )
const input = {
  expectedVersion: 3,
  title: 'Revised actual A title',
  description: 'Revised actual A description',
  ogImageRef: '/assets/a-new.webp',
  noindex: true,
}

describe('Track 2 #120 actual page metadata and versioned draft save', () => {
  let fx: TestDb
  let db: Db
  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    db = createEntryDb(fx.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    vi.stubEnv('DATABASE_URL', 'fixture-database-connected')
    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [s, slug] of [
        [A, 'meta-a'],
        [B, 'meta-b'],
      ] as const) {
        await tx.query(
          "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,$2,$2,'SG','lighting','1.0','ACTIVE')",
          [s.tenantId, slug],
        )
        await tx.query('INSERT INTO user_account(id,email,display_name) VALUES($1,$2,$3)', [s.userId, slug + '@example.test', slug])
        await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES($1,$2,'OWNER','ACTIVE')", [s.tenantId, s.userId])
      }
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,'viewer@meta.example','Viewer')", [V.userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES($1,$2,'VIEWER','ACTIVE')", [V.tenantId, V.userId])
      for (const [s, site, p, version, d] of [
        [A, SITE_A, PAGE_A, 3, A_DOC],
        [B, SITE_B, PAGE_B, 5, B_DOC],
      ] as const) {
        await tx.query("INSERT INTO site(id,tenant_id,default_locale,locales,status,settings) VALUES($1,$2,'en',ARRAY['en','zh-CN'],'DRAFT',$3::jsonb)", [
          site,
          s.tenantId,
          JSON.stringify(settings),
        ])
        await tx.query(
          "INSERT INTO page(id,tenant_id,site_id,route,page_type,status,draft_data,draft_version) VALUES($1,$2,$3,'/','HOME','DRAFT',$4::jsonb,$5)",
          [p, s.tenantId, site, JSON.stringify(d), version],
        )
        await tx.query("INSERT INTO page_version(tenant_id,page_id,version,data,author_type,author_id) VALUES($1,$2,$3,$4::jsonb,'USER',$5)", [
          s.tenantId,
          p,
          version,
          JSON.stringify(d),
          s.userId,
        ])
      }
      for (const [asset, s, storage, digit] of [
        [IMG_A, A, 'assets/a-cover.webp', '1'],
        [IMG_NEW, A, 'assets/a-new.webp', '2'],
        [IMG_B, B, 'assets/b-cover.webp', '3'],
      ] as const) {
        await tx.query(
          "INSERT INTO asset(id,tenant_id,kind,origin,storage_key,mime_type,size_bytes,sha256) VALUES($1,$2,'IMAGE','UPLOADED',$3,'image/webp',100,$4)",
          [asset, s.tenantId, storage, digit.repeat(64)],
        )
      }
    })
  }, 180_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await fx?.close()
  })
  const inventory = async (s: typeof A) => {
    currentSession.mockResolvedValue(s)
    const r = await getInventory()
    expect(r.status).toBe(200)
    return await r.json()
  }
  const snapshot = (s: typeof A, p: string) =>
    db.asTenant({ ...s, actor: 'MEMBER', readOnly: true }, async (tx) => ({
      page: (await tx.query('SELECT draft_version,draft_data,status FROM page WHERE tenant_id=$1 AND id=$2', [s.tenantId, p])).rows[0],
      versions: (await tx.query('SELECT id,version,data,author_id FROM page_version WHERE tenant_id=$1 AND page_id=$2 ORDER BY version', [s.tenantId, p])).rows,
    }))
  it('GET actual stored page root and version, PATCH exact existing UI contract, preserve content and durable version, reload correct A/B', async () => {
    const beforeB = await snapshot(B, PAGE_B)
    const initial = normalizePagesWorkspacePayload(await inventory(A), 'en')
    expect(initial.pages).toMatchObject([
      {
        id: PAGE_A,
        title: 'Actual A title',
        version: 3,
        meta: { title: 'Actual A title', description: 'Actual A description', ogImageRef: '/assets/a-cover.webp', noindex: false },
      },
    ])
    const r = await save(PAGE_A, input)
    expect(r.status).toBe(200)
    const receipt = await r.json()
    expect(receipt).toMatchObject({ ok: true, pageId: PAGE_A, draftVersion: 4 })
    const after = await inventory(A)
    expect(normalizePagesWorkspacePayload(after, 'en').pages).toMatchObject([
      { id: PAGE_A, title: input.title, version: 4, meta: { title: input.title, description: input.description, ogImageRef: input.ogImageRef, noindex: true } },
    ])
    const afterA = await snapshot(A, PAGE_A)
    const updated = {
      ...A_DOC,
      locales: {
        ...A_DOC.locales,
        en: {
          ...A_DOC.locales.en,
          root: { props: { title: input.title, description: input.description, ogImage: { assetId: IMG_NEW, alt: 'Share' }, noindex: true } },
        },
      },
    }
    expect(afterA.page).toMatchObject({ draft_version: 4, draft_data: updated, status: 'DRAFT' })
    expect(afterA.versions).toMatchObject([
      { version: 3, data: A_DOC },
      { id: receipt.revisionId, version: 4, data: updated, author_id: A.userId },
    ])
    const direct = await getMetadata(new Request(ORIGIN + path(PAGE_A)), { params: Promise.resolve({ pageId: PAGE_A }) })
    expect(direct.status).toBe(200)
    expect(await direct.json()).toMatchObject({ draftVersion: 4, locales: { en: { title: input.title, description: input.description, noindex: true } } })
    expect((await save(PAGE_A, input)).status).toBe(409)
    expect((await save(PAGE_A, { ...input, expectedVersion: 4, ogImageRef: '/assets/b-cover.webp' })).status).toBe(400)
    expect((await save(PAGE_B, { ...input, expectedVersion: 5 })).status).toBe(404)
    expect(await snapshot(A, PAGE_A)).toEqual(afterA)
    expect(await snapshot(B, PAGE_B)).toEqual(beforeB)
    expect(normalizePagesWorkspacePayload(await inventory(B), 'en').pages).toMatchObject([
      { id: PAGE_B, title: 'Actual B title', version: 5, meta: { description: 'Actual B description', ogImageRef: '/assets/b-cover.webp' } },
    ])
  })
  it('rejects unknown images, unsafe references, unauthenticated and viewer writes without version creation', async () => {
    const before = await snapshot(A, PAGE_A)
    const version = Number((before.page as { draft_version: number }).draft_version)
    currentSession.mockResolvedValue(A)
    expect((await save(PAGE_A, { ...input, expectedVersion: version, ogImageRef: 'javascript:alert(1)' })).status).toBe(400)
    expect((await save(PAGE_A, { ...input, expectedVersion: version, ogImageRef: '/assets/missing.webp' })).status).toBe(400)
    currentSession.mockResolvedValue(V)
    expect((await save(PAGE_A, { ...input, expectedVersion: version })).status).toBe(403)
    currentSession.mockResolvedValue(null)
    expect((await save(PAGE_A, { ...input, expectedVersion: version })).status).toBe(401)
    expect(await snapshot(A, PAGE_A)).toEqual(before)
  })
  it('reads actual version zero for an unsaved page rather than inventing v1 and keeps viewer access read-only', async () => {
    const empty = id(44)
    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("INSERT INTO page(id,tenant_id,site_id,route,page_type) VALUES($1,$2,$3,'/empty-qa','CUSTOM')", [empty, A.tenantId, SITE_A])
    })
    const read = normalizePagesWorkspacePayload(await inventory(V), 'en')
    expect(read.access.canEditPageMeta).toBe(false)
    expect(read.pages.find((p) => p.id === empty)?.version).toBe(0)
    currentSession.mockResolvedValue(A)
    expect((await save(empty, { ...input, expectedVersion: 0, ogImageRef: '' })).status).toBe(400)
    expect((await snapshot(A, empty)).versions).toEqual([])
  })
})
