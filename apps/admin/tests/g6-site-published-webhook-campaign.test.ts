// G6-03: campaign landing publish pushes the subscribed site.published webhook (real migrations, real route).
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { sessionRef, getDbMock } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDbMock: vi.fn<() => Promise<Db>>(),
}))

vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/session', () => ({
  currentSession: async () => sessionRef.current,
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('unauthenticated')
    return sessionRef.current
  },
}))

import { POST } from '@/app/api/r3/marketing/route'
import { configureStorefrontPublishTarget, resetDefaultStorefrontPublishBundle } from '@/server/editor-publish'

const ORIGIN = 'https://admin.neutral-host.test'

// G6-03: a campaign landing page goes live outside the editor's publish button and must still push site.published
describe('campaign publish pushes the site.published webhook', () => {
  let fixture: TestDb
  let db: Db
  let staticRoot = ''
  const owner: AdminSession = { tenantId: randomUUID(), userId: randomUUID() }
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
      `INSERT INTO tenant_webhook_endpoint (tenant_id, target_url, subscribed_events, signing_secret_ref)
       VALUES ($1::uuid, 'https://hooks.example.com/in', ARRAY['site.published'], 'test-signing-ref')`,
      [owner.tenantId],
    )
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await fixture?.close()
    if (staticRoot) await rm(staticRoot, { recursive: true, force: true })
  }, 60_000)

  it('delivers site.published with the new release', async () => {
    const send = vi.fn(async (_url: string, _init?: RequestInit) => new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', send)
    sessionRef.current = owner
    const form = new FormData()
    for (const [k, v] of Object.entries({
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
    }))
      form.set(k, v)
    const res = await POST(new Request(`${ORIGIN}/api/r3/marketing`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
    expect(res.status).toBe(303)
    const [campaign] = await sql<{ activated_release_id: string | null }>('SELECT activated_release_id::text AS activated_release_id FROM marketing_campaign')
    expect(campaign?.activated_release_id).toBeTruthy()
    await vi.waitFor(async () => {
      const rows = await sql<{ event_type: string; delivery_status: string }>('SELECT event_type, delivery_status FROM tenant_webhook_delivery')
      expect(rows).toEqual([{ event_type: 'site.published', delivery_status: 'DELIVERED' }])
    }, 15_000)
    const sent = JSON.parse(String(send.mock.calls[0]?.[1]?.body)) as { event: string; data: { releaseId: string } }
    expect(sent).toMatchObject({ event: 'site.published', data: { releaseId: campaign?.activated_release_id } })
  }, 120_000)
})
