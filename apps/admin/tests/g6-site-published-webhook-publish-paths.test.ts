// G6-03: every publish outside the editor button pushes the subscribed site.published webhook (real migrations, real routes).
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { sessionRef, getDbMock } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDbMock: vi.fn<() => Promise<Db>>(),
}))

vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/server/session', () => ({
  currentSession: async () => sessionRef.current,
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('unauthenticated')
    return sessionRef.current
  },
}))

import { POST as postBrand } from '@/app/api/brands/route'
import { POST } from '@/app/api/r3/marketing/route'
import { POST as postShow } from '@/app/api/r3r4/d6-f7/route'
import { POST as rollback } from '@/app/api/releases/[releaseId]/rollback/route'
import { POST as siteRollback } from '@/app/api/site/releases/[releaseId]/rollback/route'
import { configureStorefrontPublishTarget, resetDefaultStorefrontPublishBundle } from '@/server/editor-publish'

const ORIGIN = 'https://admin.neutral-host.test'

// G6-03: these pages go live outside the editor's publish button and must still push site.published
// 1x1 PNG: a brand site needs its own logo
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpEqQAAAABJRU5ErkJggg==', 'base64'))

describe('publishes outside the editor push the site.published webhook', () => {
  let fixture: TestDb
  let db: Db
  let staticRoot = ''
  const owner: AdminSession = { tenantId: randomUUID(), userId: randomUUID() }
  const other = { tenantId: randomUUID() }
  const send = vi.fn(async (_url: string, _init?: RequestInit) => new Response('ok', { status: 200 }))
  const form = (fields: Record<string, string>) => {
    const body = new FormData()
    for (const [k, v] of Object.entries(fields)) body.set(k, v)
    if (fields.action === 'save') body.set('logoFile', new File([PNG], 'logo.png', { type: 'image/png' }))
    return new Request(`${ORIGIN}/api/x`, { method: 'POST', headers: { origin: ORIGIN, accept: 'application/json' }, body })
  }
  const json = (path: string) =>
    new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: '{}' })
  const deliveries = () =>
    sql<{ tenant_id: string; event_type: string; delivery_status: string; data: Record<string, unknown> }>(
      `SELECT tenant_id::text AS tenant_id, event_type, delivery_status, payload->'data' AS data FROM tenant_webhook_delivery ORDER BY created_at`,
    )
  const delivered = async (count: number) => {
    await vi.waitFor(async () => expect(await deliveries()).toHaveLength(count), 15_000)
    const rows = await deliveries()
    for (const row of rows) expect(row).toMatchObject({ tenant_id: owner.tenantId, event_type: 'site.published', delivery_status: 'DELIVERED' })
    return rows[count - 1]?.data
  }
  const releases = async () => (await sql<{ id: string }>('SELECT id::text AS id FROM site_release ORDER BY created_at')).map((r) => r.id)
  const sql = <T>(text: string, params: unknown[] = []) =>
    fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  beforeAll(async () => {
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: true })
    db = createEntryDb(fixture.appDriver, 'admin')
    staticRoot = await mkdtemp(path.join(os.tmpdir(), 'g6-03-'))
    getDbMock.mockResolvedValue(db)
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'residential-agent.com')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    configureStorefrontPublishTarget(null)
    resetDefaultStorefrontPublishBundle()
    const siteId = randomUUID()
    const slug = `g603-${owner.tenantId.slice(0, 8)}`
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1::uuid, $2, 'Hook Mfg Ltd', '推送测试', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [owner.tenantId, slug],
    )
    await sql('INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, $2, $3)', [owner.userId, `${slug}@example.test`, 'Owner'])
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')`, [owner.tenantId, owner.userId])
    await sql(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1::uuid, $2::uuid, 'en', ARRAY['en'])`, [siteId, owner.tenantId])
    await sql(
      `INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status)
       VALUES ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY')`,
      [`${slug}.residential-agent.com`, owner.tenantId, siteId],
    )
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1::uuid, 'other-hook', 'Other Ltd', '另一家', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [other.tenantId],
    )
    for (const tenantId of [owner.tenantId, other.tenantId]) {
      await sql(
        `INSERT INTO tenant_webhook_endpoint (tenant_id, target_url, subscribed_events, signing_secret_ref)
         VALUES ($1::uuid, 'https://hooks.example.com/in', ARRAY['site.published'], 'test-signing-ref')`,
        [tenantId],
      )
    }
    vi.stubGlobal('fetch', send)
    sessionRef.current = owner
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await fixture?.close()
    if (staticRoot) await rm(staticRoot, { recursive: true, force: true })
  }, 60_000)

  it('campaign landing publish', async () => {
    const res = await POST(
      form({
        action: 'create_campaign',
        campaignName: 'Hook Launch',
        channel: 'LINKEDIN_ADS',
        campaignType: 'NEW_PRODUCT',
        objective: 'RFQ_LEAD_GEN',
        startDate: '2027-09-01',
        endDate: '2027-09-30',
        headline: 'Hook launch headline',
        utmCampaign: 'hook-launch',
        autoCreateLanding: 'true',
      }),
    )
    expect(res.status).toBeLessThan(400)
    expect(await delivered(1)).toMatchObject({ releaseId: (await releases())[0] })
    expect(send).toHaveBeenCalledTimes(1)
  }, 120_000)

  it('trade-show publish, and nothing when the publish fails', async () => {
    const res = await postShow(
      form({ action: 'create_show', showName: 'Hall Six', cityCountry: 'Frankfurt, DE', boothNo: '6.1', startsOn: '2027-03-01', endsOn: '2027-03-05' }),
    )
    const body = (await res.json()) as { showId: string; syncedToSite: boolean; releaseId: string }
    expect(body.syncedToSite).toBe(true)
    expect(await delivered(2)).toMatchObject({ releaseId: body.releaseId })

    vi.stubEnv('APP_PROFILE', 'production')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', '')
    resetDefaultStorefrontPublishBundle()
    const failed = await postShow(form({ action: 'sync_show_to_site', showId: body.showId }))
    expect(await failed.json()).toMatchObject({ syncedToSite: false })
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    resetDefaultStorefrontPublishBundle()
    // the failed publish would have been delivered well within this
    await new Promise((resolve) => setTimeout(resolve, 1_000))
    expect(await deliveries()).toHaveLength(2)
  }, 120_000)

  it('both rollback routes', async () => {
    const [first, second] = await releases()
    const res = await rollback(json(`/api/releases/${first}/rollback`), { params: Promise.resolve({ releaseId: String(first) }) })
    expect(res.status).toBe(200)
    expect(await delivered(3)).toMatchObject({ rollbackOfReleaseId: first })

    const again = await siteRollback(json(`/api/site/releases/${second}/rollback`), { params: Promise.resolve({ releaseId: String(second) }) })
    expect(again.status).toBe(200)
    expect(await delivered(4)).toMatchObject({ rollbackOfReleaseId: second })
  }, 120_000)

  it('brand site publish', async () => {
    const saved = await postBrand(form({ action: 'save', brandName: 'Northlight', siteSlug: 'northlight-hook', tone: 'PREMIUM' }))
    expect(saved.headers.get('location')).toContain('done=saved')
    const [brand] = await sql<{ id: string }>('SELECT id::text AS id FROM tenant_brand_profile')
    const res = await postBrand(form({ action: 'publish', brandId: String(brand?.id) }))
    expect(res.headers.get('location')).toContain('done=published')
    expect(await delivered(5)).toMatchObject({ brandId: brand?.id })
  }, 120_000)
})
