// B3-09: two brand sites of one tenant served by the real storefront runtime from a temp static root; another tenant gets nowhere.
import { mkdtemp, rm } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { POST } from '@/app/api/brands/route'
import BrandsPage from '@/app/brands/page'
import { publishReleaseAction } from '@/app/editor/publish-action'
import { resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'

// Loaded by a computed path: the storefront server's Node types are checked by its own package, not the admin tsconfig
const STOREFRONT_SERVER = path.resolve(__dirname, '../../storefront-worker/src/server-runtime.ts')
interface RunningStorefrontServer {
  url: string
  close(): Promise<void>
}

const ORIGIN = 'https://admin.neutral-host.test'
const ROOT = 'sites.neutral-host.test'
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpEqQAAAABJRU5ErkJggg==', 'base64'))

describe('B3-09 brand sites', () => {
  let tdb: TestDb
  let root: string
  let server: RunningStorefrontServer
  let a: Awaited<ReturnType<typeof workspace>>
  let b: Awaited<ReturnType<typeof workspace>>

  async function sql<T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> {
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  }
  const one = async (text: string, params: readonly unknown[] = []): Promise<string> => String((await sql<{ id: string }>(text, params))[0]?.id)

  async function workspace(slug: string, name: string) {
    const tenantId = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug, name],
    )
    const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id', [`owner@${slug}.test`, name])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
    const siteId = await one(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) RETURNING id`, [tenantId])
    const home = {
      root: { props: { title: 'Home' } },
      content: [{ type: 'Hero', props: { id: 'hero', _v: 1, headline: 'Published headline', align: 'start', media: { kind: 'none' } } }],
    }
    const pageId = await one(
      `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_version, draft_data)
       VALUES ($1, $2, '/', 'HOME', 'DRAFT', 1, $3::jsonb) RETURNING id`,
      [tenantId, siteId, JSON.stringify({ schemaVersion: 1, locales: { en: home } })],
    )
    return { tenantId, userId, siteId, pageId, home }
  }

  /** The editor's own publish button: real database release, static artifacts and route. */
  async function publishMain(ws: Awaited<ReturnType<typeof workspace>>, headline: string) {
    const hero = ws.home.content[0]
    const doc = { ...ws.home, content: [{ ...hero, props: { ...hero?.props, headline } }] }
    const [row] = await sql<{ draft_version: number }>(
      `UPDATE page SET draft_data = $2::jsonb, draft_version = draft_version + 1 WHERE id = $1 RETURNING draft_version`,
      [ws.pageId, JSON.stringify({ schemaVersion: 1, locales: { en: doc } })],
    )
    as(ws)
    const out = await publishReleaseAction(doc, 'en', { siteId: ws.siteId, pageId: ws.pageId, expectedDraftVersion: row?.draft_version })
    expect(out, JSON.stringify(out)).toMatchObject({ ok: true, artifactMode: 'static_root' })
  }

  const as = (ws: { tenantId: string; userId: string }) => mocks.session.mockResolvedValue({ tenantId: ws.tenantId, userId: ws.userId })
  async function act(fields: Record<string, string | Blob>): Promise<string> {
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) form.set(k, v)
    const res = await POST(new Request(`${ORIGIN}/api/brands`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
    return new URL(res.headers.get('location') ?? ORIGIN).search
  }
  const save = (fields: Record<string, string | Blob>) =>
    act({ action: 'save', tone: 'TECHNICAL', logoFile: new File([PNG], 'logo.png', { type: 'image/png' }), ...fields })
  const brandId = (name: string) => one('SELECT id FROM tenant_brand_profile WHERE brand_name = $1', [name])

  function visit(host: string, url = '/', init: { method?: string; body?: string } = {}): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = httpRequest(
        `${server.url}${url}`,
        {
          method: init.method ?? 'GET',
          headers: {
            host,
            ...(init.body ? { origin: `https://${host}`, 'content-type': 'application/x-www-form-urlencoded' } : {}),
          },
        },
        (res) => {
          let body = ''
          res.on('data', (c) => (body += c))
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
        },
      )
      req.on('error', reject)
      req.end(init.body)
    })
  }

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'brand-sites-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', ROOT)
    resetDefaultStorefrontPublishBundle()
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    a = await workspace('acme-light', 'Acme Lighting Sdn Bhd')
    b = await workspace('rival-co', 'Rival Co')
    const { startStorefrontServer } = await import(/* @vite-ignore */ STOREFRONT_SERVER)
    server = await startStorefrontServer({
      staticRootDir: root,
      env: { APP_PROFILE: 'local' },
      platformSiteRootDomain: ROOT,
      pgEdge: { edgeDb: createEntryDb(tdb.appDriver, 'edge') },
    })
  }, 120_000)

  afterAll(async () => {
    await server?.close()
    await tdb?.close()
    vi.unstubAllEnvs()
    resetDefaultStorefrontPublishBundle()
    await rm(root, { recursive: true, force: true })
  })

  it('serves two brands of one tenant with their own name, logo and tone, taking inquiries for that tenant', async () => {
    as(a)
    expect(await save({ brandName: 'Northlight', siteSlug: 'northlight', tone: 'PREMIUM' })).toBe('?done=saved')
    expect(await save({ brandName: 'Workbeam', siteSlug: 'workbeam', tone: 'FRIENDLY', tagline: 'Bright work' })).toBe('?done=saved')
    expect(await act({ action: 'publish', brandId: await brandId('Northlight') })).toBe('?error=main_site_unpublished')
    await publishMain(a, 'Published headline')
    // Unpublished drafts must not reach a brand site
    await sql(
      `UPDATE page SET draft_data = replace(draft_data::text, 'Published headline', 'Secret draft')::jsonb, draft_version = draft_version + 1 WHERE id = $1`,
      [a.pageId],
    )
    expect(await act({ action: 'publish', brandId: await brandId('Northlight') })).toBe('?done=published')
    expect(await act({ action: 'publish', brandId: await brandId('Workbeam') })).toBe('?done=published')

    const north = await visit(`northlight.${ROOT}`)
    const work = await visit(`workbeam.${ROOT}`)
    expect(north.status).toBe(200)
    expect(north.body).toContain('Northlight')
    expect(north.body).toContain('Arrange a Consultation')
    expect(north.body).toContain('Published headline')
    expect(north.body).not.toContain('Secret draft')
    expect(north.body).not.toContain('Workbeam')
    expect(work.body).toContain('Workbeam')
    expect(work.body).toContain('Bright work')
    expect(work.body).toContain('Let&#39;s Talk')
    const logo = /src="(\/assets\/brand\/logo\.[0-9a-f]+\.png)"/.exec(north.body)?.[1] ?? 'missing'
    expect((await visit(`northlight.${ROOT}`, logo)).status).toBe(200)

    const posted = await visit(`northlight.${ROOT}`, '/_api/inquiry', {
      method: 'POST',
      body: new URLSearchParams({
        name: 'Buyer',
        email: 'buyer@example.com',
        message: 'Need 200 pcs',
        consent: 'on',
        'cf-turnstile-response': 'test-turnstile-pass',
      }).toString(),
    })
    expect(posted.status, posted.body).toBe(202)
    const inquiries = await sql<{ tenant_id: string; landing_url: string | null }>('SELECT tenant_id, landing_url FROM inquiry')
    expect(inquiries).toHaveLength(1)
    expect(inquiries[0]?.tenant_id).toBe(a.tenantId)

    const page = renderToStaticMarkup(createElement('div', null, await BrandsPage({ searchParams: Promise.resolve({}) })))
    expect(page).toContain(`https://northlight.${ROOT}/`)
  }, 90_000)

  it('keeps another tenant out: no read, edit, publish, shared address or workspace slug', async () => {
    as(b)
    const theirs = await brandId('Northlight')
    const page = renderToStaticMarkup(createElement('div', null, await BrandsPage({ searchParams: Promise.resolve({}) })))
    expect(page).not.toContain('Northlight')
    expect(await act({ action: 'publish', brandId: theirs })).toBe('?error=not_found')
    expect(await act({ action: 'unpublish', brandId: theirs })).toBe('?error=not_found')
    expect(await save({ brandId: theirs, brandName: 'Taken over', siteSlug: 'northlight' })).toBe('?error=not_found')
    expect(await save({ brandName: 'Copycat', siteSlug: 'northlight' })).toBe('?error=address_taken')
    expect(await save({ brandName: 'Copycat', siteSlug: 'acme-light' })).toBe('?error=address_taken')
    await expect(sql(`UPDATE tenant SET slug = 'workbeam' WHERE id = $1`, [b.tenantId])).rejects.toThrow()
    expect((await visit(`northlight.${ROOT}`)).body).toContain('Northlight')
  }, 60_000)

  it('refreshes live brand sites after the main site changes, edits and unpublishes them', async () => {
    as(a)
    await publishMain(a, 'Second release')
    expect((await visit(`northlight.${ROOT}`)).body).toContain('Second release')

    const id = await brandId('Northlight')
    // A live site keeps its address; saving other changes republishes it at once
    expect(await save({ brandId: id, brandName: 'Northlight', siteSlug: 'north-two' })).toBe('?error=address_locked')
    expect(await save({ brandId: id, brandName: 'Northlight Pro', siteSlug: 'northlight' })).toBe('?done=published')
    expect((await visit(`northlight.${ROOT}`)).body).toContain('Northlight Pro')

    // the brand's own tagline is merchant text like any other: no certification without a checked certificate
    const refused = await save({ brandId: id, brandName: 'Northlight Pro', siteSlug: 'northlight', tagline: 'ETL certified lighting' })
    const answer = new URLSearchParams(refused)
    expect(answer.get('error')).toBe('unchecked_claim')
    expect(answer.get('detail')).toContain('ETL certified lighting')
    expect((await visit(`northlight.${ROOT}`)).body).not.toContain('ETL certified')
    const shown = renderToStaticMarkup(createElement('div', null, await BrandsPage({ searchParams: Promise.resolve(Object.fromEntries(answer)) })))
    expect(shown).toContain('ETL certified lighting')

    expect(await act({ action: 'unpublish', brandId: id })).toBe('?done=unpublished')
    expect((await visit(`northlight.${ROOT}`)).status).toBe(404)
    expect((await visit(`workbeam.${ROOT}`)).status).toBe(200)
  }, 60_000)
})
