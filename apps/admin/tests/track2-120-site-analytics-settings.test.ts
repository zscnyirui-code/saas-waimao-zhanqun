// Page item #120 /site/pages/live: the analytics card reads the workspace's own site settings. Real handler and database.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session }))

import { GET } from '@/app/api/merchant/sites/[siteId]/analytics-settings/route'
import { normalizeAnalyticsSettingsPayload } from '@/app/site/pages/live/site-pages-live-model'

describe('#120 site analytics settings', () => {
  let tdb: TestDb
  const who: Record<string, { tenantId: string; userId: string }> = {}
  const sites: Record<string, string> = {}
  const get = (siteId: string) => GET(new Request('https://admin.neutral-host.test/x'), { params: Promise.resolve({ siteId }) })

  beforeAll(async () => {
    tdb = await createTestDb()
    env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const slug of ['acme', 'other']) {
        const t = await tx.query<{ id: string }>(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
          [slug],
        )
        const u = await tx.query<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`o@${slug}.test`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [t.rows[0]?.id, u.rows[0]?.id])
        who[slug] = { tenantId: String(t.rows[0]?.id), userId: String(u.rows[0]?.id) }
        const settings = {
          schemaVersion: 1,
          theme: { id: 'lighting-studio' },
          defaultLocale: 'en',
          locales: ['en'],
          analytics: { ga4MeasurementId: 'G-ABCD1234' },
        }
        const site = await tx.query<{ id: string }>(
          "INSERT INTO site (tenant_id, default_locale, locales, settings) VALUES ($1, 'en', ARRAY['en'], $2::jsonb) RETURNING id",
          [t.rows[0]?.id, JSON.stringify(settings)],
        )
        sites[slug] = String(site.rows[0]?.id)
      }
    })
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('shows the configured tag to its own workspace only', async () => {
    env.session = who.acme ?? null
    expect(normalizeAnalyticsSettingsPayload(await (await get(String(sites.acme))).json())).toMatchObject({
      firstPartyStatus: 'disabled',
      thirdPartyConfigured: true,
      consentBannerStatus: 'enforced',
    })
    expect((await get(String(sites.other))).status).toBe(404)
    env.session = null
    expect((await get(String(sites.acme))).status).toBe(401)
  })
})
