// I3-01: putting a brand site online or taking it offline is a publish action and appears in the workspace's own audit log.
// Real /api/brands and /api/audit/events handlers, a real published main site in a temp static root, real migrations.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { GET as auditEvents } from '@/app/api/audit/events/route'
import { POST as brands } from '@/app/api/brands/route'
import { publishReleaseAction } from '@/app/editor/publish-action'
import { resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'

const ORIGIN = 'https://admin.neutral-host.test'
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpEqQAAAABJRU5ErkJggg==', 'base64'))

describe('I3-01 brand site publishing in the merchant audit log', () => {
  let tdb: TestDb
  let root: string
  let a: { tenantId: string; userId: string }
  let b: { tenantId: string; userId: string }
  let viewer: { tenantId: string; userId: string }

  const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const one = async (text: string, params: unknown[] = []) => String((await sql<{ id: string }>(text, params))[0]?.id)
  const member = async (tenantId: string, email: string, role: string) => {
    const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [email])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
    return { tenantId, userId }
  }
  const tenant = (slug: string) =>
    one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug],
    )
  const act = async (who: typeof a, fields: Record<string, string | Blob>) => {
    mocks.session.mockResolvedValue(who)
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) form.set(k, v)
    const res = await brands(new Request(`${ORIGIN}/api/brands`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
    return new URL(res.headers.get('location') ?? ORIGIN).search
  }
  /** Brand entries one workspace sees under the page's "Site releases" filter, oldest first */
  const seenBy = async (who: typeof a) => {
    mocks.session.mockResolvedValue(who)
    const res = await auditEvents(new Request(`${ORIGIN}/api/audit/events?category=SITE_RELEASE`))
    expect(res.status).toBe(200)
    const { events } = (await res.json()) as { events: { action: string; actorId: string; targetId: string }[] }
    return events
      .filter((e) => e.action.startsWith('site.brand_'))
      .map((e) => [e.action, e.actorId, e.targetId])
      .reverse()
  }

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'brand-audit-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'sites.neutral-host.test')
    resetDefaultStorefrontPublishBundle()
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    a = await member(await tenant('brand-audit-a'), 'owner@brand-a.test', 'OWNER')
    viewer = await member(a.tenantId, 'viewer@brand-a.test', 'VIEWER')
    b = await member(await tenant('brand-audit-b'), 'owner@brand-b.test', 'OWNER')

    const siteId = await one("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) RETURNING id", [a.tenantId])
    const home = {
      root: { props: { title: 'Home' } },
      content: [{ type: 'Hero', props: { id: 'hero', _v: 1, headline: 'Published headline', align: 'start', media: { kind: 'none' } } }],
    }
    const pageId = await one(
      "INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_version, draft_data) VALUES ($1, $2, '/', 'HOME', 'DRAFT', 1, $3::jsonb) RETURNING id",
      [a.tenantId, siteId, JSON.stringify({ schemaVersion: 1, locales: { en: home } })],
    )
    mocks.session.mockResolvedValue(a)
    const live = await publishReleaseAction(home, 'en', { siteId, pageId, expectedDraftVersion: 1 })
    expect(live, JSON.stringify(live)).toMatchObject({ ok: true })
  }, 180_000)

  afterAll(async () => {
    await tdb?.close()
    vi.unstubAllEnvs()
    resetDefaultStorefrontPublishBundle()
    await rm(root, { recursive: true, force: true })
  })

  it('records who put which brand site online and offline, and nothing for a refused attempt', async () => {
    const saved = await act(a, {
      action: 'save',
      tone: 'TECHNICAL',
      logoFile: new File([PNG], 'logo.png', { type: 'image/png' }),
      brandName: 'Northlight',
      siteSlug: 'northlight-audit',
    })
    expect(saved).toBe('?done=saved')
    const brandId = await one("SELECT id FROM tenant_brand_profile WHERE brand_name = 'Northlight'")
    expect(await seenBy(a)).toEqual([])

    expect(await act(b, { action: 'publish', brandId })).toBe('?error=not_found')
    expect(await act(viewer, { action: 'publish', brandId })).toBe('?error=forbidden')
    expect(await seenBy(a)).toEqual([])

    expect(await act(a, { action: 'publish', brandId })).toBe('?done=published')
    expect(await seenBy(a)).toEqual([['site.brand_published', a.userId, brandId]])
    expect(await act(a, { action: 'unpublish', brandId })).toBe('?done=unpublished')
    expect(await seenBy(a)).toEqual([
      ['site.brand_published', a.userId, brandId],
      ['site.brand_unpublished', a.userId, brandId],
    ])
    // A second click on a site that is already offline changes nothing
    await act(a, { action: 'unpublish', brandId })
    expect(await seenBy(a)).toHaveLength(2)
    expect(await seenBy(b)).toEqual([])
  }, 90_000)
})
