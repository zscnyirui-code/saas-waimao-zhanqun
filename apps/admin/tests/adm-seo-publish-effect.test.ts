// /seo/meta-persist and /seo/redirects saves must reach the site the next publish builds.
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { pageDocumentSchema, siteSettingsSchema } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createSiteRedirect, updatePageSeoMeta, updateSiteSeoSettings } from '@/app/api/seo/_lib/service'
import { POST as postRedirect } from '@/app/api/sites/[siteId]/redirects/route'
import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const mocks = vi.hoisted(() => ({ cookie: vi.fn(), db: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: mocks.cookie }) }))
vi.mock('@/server/db', () => ({ getDb: mocks.db }))
const auth = createBuiltinAuthAdapter('local')
vi.mock('@/server/auth', () => ({ SESSION_COOKIE: 'admin_session', readSession: (value?: string) => (value ? auth.verifySession(value) : null) }))

const A = { tenantId: randomUUID(), userId: randomUUID() }
const B = { tenantId: randomUUID(), userId: randomUUID() }
const siteA = randomUUID()
const siteB = randomUUID()
const homeA = randomUUID()
const aboutA = randomUUID()
const doc = (title: string) => ({ schemaVersion: 1, locales: { en: { root: { props: { title } }, content: [] } } })
let fixture: TestDb
let db: Db

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'admin')
  mocks.db.mockResolvedValue(db)
  const local = await auth.createSession({ tenantId: A.tenantId, userId: A.userId, ttlSec: 3600 })
  mocks.cookie.mockImplementation((name: string) => (name === 'admin_session' ? { name, value: local.tokenHash } : undefined))
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [who, slug, site] of [
      [A, 'seo-a', siteA],
      [B, 'seo-b', siteB],
    ] as const) {
      await tx.query("INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, 'Owner')", [who.userId, `${slug}@example.test`])
      await tx.query(
        "INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ($1, $2, 'Acme', '甲', 'US', 'lighting', '1.0', 'ACTIVE')",
        [who.tenantId, slug],
      )
      await tx.query("INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [who.tenantId, who.userId])
      await tx.query("INSERT INTO site(id, tenant_id, default_locale, locales, status) VALUES ($1, $2, 'en', ARRAY['en'], 'DRAFT')", [site, who.tenantId])
    }
    // the second row carries the `seo` key older saves wrote, which blocked every publish
    const legacy = {
      schemaVersion: 1,
      locales: { en: { ...doc('About').locales.en, seo: { title: 'Legacy About', description: 'Old save', noindex: false } } },
    }
    await tx.query(
      "INSERT INTO page(id, tenant_id, site_id, route, page_type, draft_data, draft_version) VALUES ($1, $2, $3, '/', 'HOME', $4::jsonb, 1), ($5, $2, $3, '/about', 'ABOUT', $6::jsonb, 1)",
      [homeA, A.tenantId, siteA, JSON.stringify(doc('Home')), aboutA, JSON.stringify(legacy)],
    )
  })
}, 120000)

afterAll(async () => {
  await fixture?.close()
})

const assemble = (who: typeof A, siteId: string) => assembleMerchantSiteSpecFromDb({ db, session: who as never, siteId, activeLocale: 'en' })

describe('SEO saves reach the published site', () => {
  it('page meta, title template and redirects are in the next release; other workspaces are not', async () => {
    await updatePageSeoMeta(db, A as never, homeA, { locale: 'en', title: 'Saved Title', description: 'Saved description' })
    await updateSiteSeoSettings(db, A as never, siteA, { locale: 'en', titleTemplate: '{{pageTitle}} ~ {{siteName}}' })
    await createSiteRedirect(db, A as never, siteA, { from: '/old', to: '/about' })

    const a = await assemble(A, siteA)
    expect(siteSettingsSchema.safeParse(a.siteSpec.settings).error?.issues ?? []).toEqual([])
    for (const page of a.siteSpec.pages) expect(pageDocumentSchema.safeParse(page.document).error?.issues ?? []).toEqual([])
    const home = a.siteSpec.pages.find((p) => p.type === 'HOME')
    const props = (page: typeof home) => (page?.document as { locales: { en?: { root: { props: unknown } } } } | undefined)?.locales.en?.root.props
    expect(props(home)).toMatchObject({ title: 'Saved Title', description: 'Saved description' })
    const about = a.siteSpec.pages.find((p) => p.route === '/about')
    expect(props(about)).toMatchObject({ title: 'Legacy About', description: 'Old save' })
    expect(a.authoredSpecPages.every((p) => !('seo' in (p.document as object)))).toBe(true)
    expect(a.siteSpec.settings.seo.titleTemplate.en).toBe('%s ~ Acme')
    expect(a.redirectMap).toEqual({ '/old': '/about' })

    const b = await assemble(B, siteB)
    expect(b.redirectMap).toEqual({})
    expect(b.siteSpec.settings.seo.titleTemplate.en).toBe('%s · Acme')
  })

  it('takes what the /seo/redirects screen sends: create, edit and a pasted batch', async () => {
    const post = async (body: unknown) => {
      const origin = 'https://merchant.example.test'
      const res = await postRedirect(
        new Request(`${origin}/api/sites/current/redirects`, {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ siteId: 'current' }) },
      )
      const json = (await res.json()) as { rules?: { id: string; from: string; to: string }[] }
      return { status: res.status, rules: json.rules ?? [] }
    }
    const created = await post({ mode: 'create', from: '/form-old', to: '/about', statusCode: 301 })
    expect(created.status).toBe(201)
    const id = created.rules.find((r) => r.from === '/form-old')?.id
    const edited = await post({ mode: 'update', id, previousFrom: '/form-old', from: '/form-old', to: '/', statusCode: 301 })
    expect(edited.status).toBe(200)
    expect(edited.rules.filter((r) => r.from === '/form-old')).toEqual([expect.objectContaining({ id, to: '/' })])
    const batch = await post({
      mode: 'batch',
      items: [
        { from: '/b1', to: '/about', statusCode: 301 },
        { from: '/b2', to: '/about', statusCode: 301 },
      ],
    })
    expect(batch.status).toBe(201)
    expect(batch.rules.map((r) => r.from)).toEqual(expect.arrayContaining(['/b1', '/b2']))
    // one bad row saves nothing
    const refused = await post({
      mode: 'batch',
      items: [
        { from: '/b3', to: '/about' },
        { from: '/b1', to: '/about' },
      ],
    })
    expect(refused.status).toBe(400)
    expect((await assemble(A, siteA)).redirectMap).not.toHaveProperty('/b3')
    expect((await assemble(B, siteB)).redirectMap).toEqual({})
  })
})
