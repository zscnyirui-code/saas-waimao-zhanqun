// B3-09: /brands promises brand sites "built from the published pages of your main site". Publishing or rolling back from
// the Releases console (POST /api/releases, POST /api/releases/:id/rollback) must therefore reach the brand sites that are online.
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))

import { POST as postBrand } from '@/app/api/brands/route'
import { POST as postRollback } from '@/app/api/releases/[releaseId]/rollback/route'
import { POST as postRelease } from '@/app/api/releases/route'
import { resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'

const ORIGIN = 'https://admin.neutral-host.test'
const ROOT = 'sites.neutral-host.test'
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpEqQAAAABJRU5ErkJggg==', 'base64'))

interface Shop {
  readonly slug: string
  readonly tenantId: string
  readonly userId: string
  readonly pageId: string
}

describe('brand sites follow a release made in the Releases console', () => {
  let tdb: TestDb
  let root = ''

  const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  const one = async (text: string, params: readonly unknown[] = []): Promise<string> => String((await sql<{ id: string }>(text, params))[0]?.id)
  const signIn = (who: { tenantId: string; userId: string }) => mocks.session.mockResolvedValue({ tenantId: who.tenantId, userId: who.userId })

  const draft = (headline: string) =>
    JSON.stringify({
      schemaVersion: 1,
      locales: {
        en: {
          root: { props: { title: 'Home' } },
          content: [{ type: 'Hero', props: { id: 'hero', _v: 1, headline, align: 'start', media: { kind: 'none' } } }],
        },
      },
    })

  async function member(tenantId: string, email: string, role: string): Promise<string> {
    const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [email])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
    return userId
  }

  async function openShop(slug: string): Promise<Shop> {
    const tenantId = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug],
    )
    const userId = await member(tenantId, `owner@${slug}.test`, 'OWNER')
    const siteId = await one(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) RETURNING id`, [tenantId])
    const pageId = await one(
      `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_version, draft_data)
       VALUES ($1, $2, '/', 'HOME', 'DRAFT', 1, $3::jsonb) RETURNING id`,
      [tenantId, siteId, draft('Nothing yet')],
    )
    return { slug, tenantId, userId, pageId }
  }

  const json = (route: string, payload: unknown) =>
    new Request(`${ORIGIN}${route}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(payload) })
  const rollback = (releaseId: string) => postRollback(json(`/api/releases/${releaseId}/rollback`, {}), { params: Promise.resolve({ releaseId }) })

  /** Saves a new home draft and presses "Publish" in the Releases console; returns the release id. */
  async function consolePublish(shop: Shop, headline: string): Promise<string> {
    signIn(shop)
    await sql('UPDATE page SET draft_data = $2::jsonb, draft_version = draft_version + 1 WHERE id = $1', [shop.pageId, draft(headline)])
    const res = await postRelease(json('/api/releases', { locale: 'en' }))
    const body = (await res.json()) as { release?: { id: string } }
    expect(res.status, JSON.stringify(body)).toBe(200)
    return body.release?.id ?? ''
  }

  async function brandAction(fields: Record<string, string | Blob>): Promise<string> {
    const form = new FormData()
    for (const [key, value] of Object.entries(fields)) form.set(key, value)
    const res = await postBrand(new Request(`${ORIGIN}/api/brands`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
    return new URL(res.headers.get('location') ?? ORIGIN).search
  }

  async function openBrand(shop: Shop, brandName: string, siteSlug: string): Promise<string> {
    signIn(shop)
    const logoFile = new File([PNG], 'logo.png', { type: 'image/png' })
    expect(await brandAction({ action: 'save', brandName, siteSlug, tone: 'PREMIUM', logoFile })).toBe('?done=saved')
    const id = await one('SELECT id FROM tenant_brand_profile WHERE tenant_id = $1 AND site_slug = $2', [shop.tenantId, siteSlug])
    expect(await brandAction({ action: 'publish', brandId: id })).toBe('?done=published')
    return id
  }

  /** The home page a visitor of <slug>.<root> is served: route file, then the object it points at. Null when offline. */
  async function served(slug: string): Promise<string | null> {
    const route = await readFile(path.join(root, 'routes', `${slug}.${ROOT}.json`), 'utf8').catch(() => null)
    if (route === null) return null
    const { storagePrefix } = JSON.parse(route) as { storagePrefix: string }
    return readFile(path.join(root, 'objects', storagePrefix, 'index.html'), 'utf8')
  }

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'brand-console-'))
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', ROOT)
    vi.stubEnv('SESSION_SECRET', 'test-only-brand-secret-0123456789')
    resetDefaultStorefrontPublishBundle()
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    resetDefaultStorefrontPublishBundle()
    await tdb?.close()
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('publishing from the console updates the brand site that is online', async () => {
    const shop = await openShop('console-pub')
    await consolePublish(shop, 'Spring range')
    await openBrand(shop, 'Northlight', 'northlight')
    expect(await served('northlight')).toContain('Spring range')

    await consolePublish(shop, 'Summer range')
    expect(await served('console-pub')).toContain('Summer range')
    const brand = await served('northlight')
    expect(brand).toContain('Summer range')
    expect(brand).not.toContain('Spring range')
    // still the brand's own edition, not a copy of the main site
    expect(brand).toContain('Northlight')
    expect(brand).toContain('Arrange a Consultation')
  }, 90_000)

  it('rolling back takes the withdrawn content off online brand sites only, and repeating it changes nothing', async () => {
    const shop = await openShop('console-back')
    const rival = await openShop('rival-back')
    const good = await consolePublish(shop, 'Correct offer')
    await consolePublish(shop, 'Wrong offer')
    await openBrand(shop, 'Workbeam', 'workbeam')
    const offline = await openBrand(shop, 'Dimmed', 'dimmed')
    expect(await brandAction({ action: 'unpublish', brandId: offline })).toBe('?done=unpublished')
    await consolePublish(rival, 'Rival offer')
    await openBrand(rival, 'Rivalry', 'rivalry')
    const rivalBefore = await served('rivalry')
    expect(await served('workbeam')).toContain('Wrong offer')

    // Refused callers change nothing: another tenant's owner, then a member who may not publish
    signIn(rival)
    expect((await rollback(good)).status).toBe(404)
    signIn({ tenantId: shop.tenantId, userId: await member(shop.tenantId, 'sales@console-back.test', 'SALES') })
    expect((await rollback(good)).status).toBe(403)
    expect(await served('workbeam')).toContain('Wrong offer')

    signIn(shop)
    for (let attempt = 1; attempt <= 2; attempt++) {
      expect((await rollback(good)).status).toBe(200)
      expect(await served('console-back')).toContain('Correct offer')
      const brand = await served('workbeam')
      expect(brand, `attempt ${attempt}`).toContain('Correct offer')
      expect(brand).not.toContain('Wrong offer')
      expect(brand).toContain('Workbeam')
      expect(await served('dimmed')).toBeNull()
      expect(await served('rivalry')).toBe(rivalBefore)
    }
  }, 120_000)
})
