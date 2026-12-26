// B3-09: /brands promises brand sites "built from the published pages of your main site". Publishing or rolling back from
// the Releases console (POST /api/releases, POST /api/releases/:id/rollback) must therefore reach the brand sites that are online.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
import { executeEditorAtomicPublish } from '@/app/editor/static-root-publish'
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

  const routeFile = (slug: string) => path.join(root, 'routes', `${slug}.${ROOT}.json`)
  const publishNow = () => postRelease(json('/api/releases', { locale: 'en' }))
  const saveDraft = (shop: Shop, headline: string) =>
    sql('UPDATE page SET draft_data = $2::jsonb, draft_version = draft_version + 1 WHERE id = $1', [shop.pageId, draft(headline)])
  /** The request is checked while the person works in `checked`; every later look at the session finds `later`. */
  const switchWorkspaceAfterCheck = (checked: { tenantId: string; userId: string }, later: { tenantId: string; userId: string }) => {
    mocks.session.mockReset()
    mocks.session.mockResolvedValueOnce({ tenantId: checked.tenantId, userId: checked.userId })
    mocks.session.mockResolvedValue({ tenantId: later.tenantId, userId: later.userId })
  }

  it.each(['publish', 'rollback'] as const)(
    'a workspace switch during a %s still updates the brand sites of the workspace that was checked, and no others',
    async (action) => {
      const mine = await openShop(`switch-a-${action}`)
      const other = await openShop(`switch-b-${action}`)
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')", [other.tenantId, mine.userId])
      const wanted = await consolePublish(mine, 'Wanted offer')
      if (action === 'rollback') await consolePublish(mine, 'Withdrawn offer')
      await openBrand(mine, 'Homeward', `homeward-${action}`)
      await consolePublish(other, 'Other offer')
      await openBrand(other, 'Elsewhere', `elsewhere-${action}`)
      const otherRoute = await readFile(routeFile(`elsewhere-${action}`), 'utf8')

      if (action === 'publish') await saveDraft(mine, 'Newest offer')
      switchWorkspaceAfterCheck(mine, { tenantId: other.tenantId, userId: mine.userId })
      const res = action === 'publish' ? await publishNow() : await rollback(wanted)
      expect(res.status).toBe(200)

      const expected = action === 'publish' ? 'Newest offer' : 'Wanted offer'
      expect(await served(mine.slug)).toContain(expected)
      // every build gets its own release, so an unchanged route file means the site was not rebuilt
      expect({
        mineHasNewContent: (await served(`homeward-${action}`))?.includes(expected),
        otherRebuilt: (await readFile(routeFile(`elsewhere-${action}`), 'utf8')) !== otherRoute,
      }).toEqual({ mineHasNewContent: true, otherRebuilt: false })
    },
    120_000,
  )

  it('a workspace switch during an editor publish keeps the release, the brand sites and the webhook in the workspace where it began', async () => {
    const other = await openShop('editor-switch-b')
    const mine = await openShop('editor-switch-a')
    // May publish in both: nothing but the session decides which workspace is written to
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'ADMIN', 'ACTIVE')", [other.tenantId, mine.userId])
    await consolePublish(other, 'Other offer')
    await openBrand(other, 'Faraway', 'faraway-editor')
    await consolePublish(mine, 'Old offer')
    await openBrand(mine, 'Nearby', 'nearby-editor')
    const otherRoutes = () => Promise.all([other.slug, 'faraway-editor'].map((slug) => readFile(routeFile(slug), 'utf8')))
    const releasesOf = (shop: Shop) =>
      sql<{ id: string; status: string }>('SELECT id::text AS id, status FROM site_release WHERE tenant_id = $1 ORDER BY id', [shop.tenantId])
    const routesBefore = await otherRoutes()
    const releasesBefore = await releasesOf(other)

    // Both workspaces subscribe, so an event sent for the wrong one is recorded there
    for (const shop of [mine, other]) {
      await sql(
        `INSERT INTO tenant_webhook_endpoint (tenant_id, target_url, subscribed_events, signing_secret_ref)
         VALUES ($1, 'https://hooks.example.com/' || $2, ARRAY['site.published'], 'test-signing-ref')`,
        [shop.tenantId, shop.slug],
      )
    }
    const send = vi.fn(async (_url: string, _init?: RequestInit) => new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', send)
    try {
      await saveDraft(mine, 'Editor offer')
      switchWorkspaceAfterCheck(mine, { tenantId: other.tenantId, userId: mine.userId })
      const outcome = await executeEditorAtomicPublish(JSON.parse(draft('Editor offer')).locales.en, 'en')
      if (!outcome.ok) throw new Error(JSON.stringify(outcome))
      expect(outcome).toMatchObject({ artifactMode: 'static_root', hostname: `${mine.slug}.${ROOT}` })

      expect(await releasesOf(mine)).toContainEqual({ id: outcome.releaseId, status: 'LIVE' })
      expect(await releasesOf(other)).toEqual(releasesBefore)
      expect(await served(mine.slug)).toContain('Editor offer')
      expect(await served('nearby-editor')).toContain('Editor offer')
      expect(await otherRoutes()).toEqual(routesBefore)

      const events = () =>
        sql<{ tenant_id: string; event_type: string; delivery_status: string }>(
          `SELECT tenant_id::text AS tenant_id, event_type, delivery_status FROM tenant_webhook_delivery WHERE payload->'data'->>'releaseId' = $1`,
          [outcome.releaseId],
        )
      await vi.waitFor(async () => expect(await events()).not.toHaveLength(0), 15_000)
      // a second event for the same release would have arrived well within this
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(await events()).toEqual([{ tenant_id: mine.tenantId, event_type: 'site.published', delivery_status: 'DELIVERED' }])
      expect(await sql('SELECT id FROM tenant_webhook_delivery WHERE tenant_id = $1', [other.tenantId])).toEqual([])
      expect(send.mock.calls.map(([url]) => url)).not.toContain(`https://hooks.example.com/${other.slug}`)
    } finally {
      vi.unstubAllGlobals()
    }
  }, 120_000)

  it.each(['publish', 'rollback'] as const)(
    'a %s names the brand sites it could not update, updates the others, and stops naming them once they work',
    async (action) => {
      const shop = await openShop(`partial-${action}`)
      const rival = await openShop(`partial-rival-${action}`)
      const first = await consolePublish(shop, 'First offer')
      await consolePublish(shop, 'Second offer')
      const noLogo = await openBrand(shop, 'Logoless', `logoless-${action}`)
      await openBrand(shop, 'Steady', `steady-${action}`)
      await openBrand(shop, 'Blocked & Co', `blocked-${action}`)
      await consolePublish(rival, 'Rival offer')
      const rivalBrand = await openBrand(rival, 'Rival brand', `rival-brand-${action}`)

      // Three brands that cannot be rebuilt: two of this workspace, for different reasons, and one of another workspace
      const [logo] = await sql<{ id: string }>('SELECT logo_asset_id AS id FROM tenant_brand_profile WHERE id = $1', [noLogo])
      await sql('UPDATE tenant_brand_profile SET logo_asset_id = NULL WHERE id = ANY($1::uuid[])', [[noLogo, rivalBrand]])
      const blockedRoute = routeFile(`blocked-${action}`)
      await rm(blockedRoute)
      await mkdir(blockedRoute)
      await writeFile(path.join(blockedRoute, 'in-the-way'), '')

      signIn(shop)
      const run = async (headline: string) => {
        if (action === 'publish') await saveDraft(shop, headline)
        const res = action === 'publish' ? await publishNow() : await rollback(first)
        const text = await res.text()
        return { status: res.status, text, body: JSON.parse(text) as { ok?: boolean; release?: { status: string }; failedBrandSites?: string[] } }
      }

      for (let attempt = 1; attempt <= 2; attempt++) {
        const expected = action === 'publish' ? `Offer ${attempt}` : 'First offer'
        const { status, text, body } = await run(expected)
        expect(status).toBe(200)
        expect(body.ok).toBe(true)
        expect(body.release?.status).toBe('LIVE')
        expect(await served(shop.slug)).toContain(expected)
        expect(await served(`steady-${action}`)).toContain(expected)
        expect([...(body.failedBrandSites ?? [])].sort(), `attempt ${attempt}`).toEqual(['Blocked & Co', 'Logoless'])
        for (const secret of [root, 'routes/', 'objects/', rival.tenantId, 'Rival brand', 'logo_required', 'ENOTEMPTY', 'EISDIR', 'EPERM', 'rename']) {
          expect(text).not.toContain(secret)
        }
      }

      await sql('UPDATE tenant_brand_profile SET logo_asset_id = $2 WHERE id = $1', [noLogo, logo?.id])
      await rm(blockedRoute, { recursive: true })
      const repaired = await run('Repaired offer')
      expect(repaired.status).toBe(200)
      expect(repaired.body.failedBrandSites ?? []).toEqual([])
      const expected = action === 'publish' ? 'Repaired offer' : 'First offer'
      expect(await served(`logoless-${action}`)).toContain(expected)
      expect(await served(`blocked-${action}`)).toContain(expected)
    },
    120_000,
  )

  it('a workspace without an online brand site gets no failed names from publish or rollback', async () => {
    const shop = await openShop('no-brand')
    signIn(shop)
    await saveDraft(shop, 'Only offer')
    const published = await publishNow()
    expect(published.status).toBe(200)
    const body = (await published.json()) as { ok: boolean; release: { id: string }; failedBrandSites?: string[] }
    expect(body.ok).toBe(true)
    expect(body.failedBrandSites ?? []).toEqual([])
    await consolePublish(shop, 'Later offer')
    const back = await rollback(body.release.id)
    expect(back.status).toBe(200)
    expect(((await back.json()) as { failedBrandSites?: string[] }).failedBrandSites ?? []).toEqual([])
  }, 60_000)
})
