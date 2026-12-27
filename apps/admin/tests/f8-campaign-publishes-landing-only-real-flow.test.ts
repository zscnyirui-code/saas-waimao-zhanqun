// D-86: creating a campaign puts its landing page live and nothing else. Whatever is still unfinished elsewhere (the home
// page draft, a page that was never published, the theme) stays as visitors see it. Real route, migrations and publish.
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { sessionRef, getDbMock } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDbMock: vi.fn<() => Promise<Db>>(),
}))
vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/session', () => ({ currentSession: async () => sessionRef.current, requireSession: async () => sessionRef.current }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { POST } from '@/app/api/r3/marketing/route'
import { publishReleaseAction } from '@/app/editor/actions'
import { configureStorefrontPublishTarget, getDefaultStorefrontPublishBundle, resetDefaultStorefrontPublishBundle } from '@/server/editor-publish'
import { createHomeDraft, loadHomeDraft } from '@/server/pages'

const ORIGIN = 'https://admin.neutral-host.test'
let fixture: TestDb
let db: Db
let staticRoot = ''

const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []) =>
  fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, [...params])).rows
  })

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: true })
  db = createEntryDb(fixture.appDriver, 'admin')
  staticRoot = await mkdtemp(path.join(os.tmpdir(), 'd86-'))
}, 180_000)
beforeEach(() => {
  getDbMock.mockReset().mockResolvedValue(db)
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'residential-agent.com')
  vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
  configureStorefrontPublishTarget(null)
  resetDefaultStorefrontPublishBundle()
})
afterAll(async () => {
  configureStorefrontPublishTarget(null)
  resetDefaultStorefrontPublishBundle()
  vi.unstubAllEnvs()
  await fixture?.close()
  if (staticRoot) await rm(staticRoot, { recursive: true, force: true })
}, 60_000)

interface Shop {
  readonly owner: AdminSession
  readonly siteId: string
}

async function shop(name: string): Promise<Shop> {
  const [tenantId, userId, siteId] = [randomUUID(), randomUUID(), randomUUID()]
  const slug = `${name}-${tenantId.slice(0, 8)}`
  await sql(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, 'Birch Lighting', '桦木照明', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [tenantId, slug],
  )
  await sql("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Owner')", [userId, `owner@${slug}.test`])
  await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
  await sql("INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en']::text[])", [siteId, tenantId])
  await sql("INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2, $3, NULL, 'SUBDOMAIN_ONLY')", [
    `${slug}.residential-agent.com`,
    tenantId,
    siteId,
  ])
  const owner = { tenantId, userId }
  sessionRef.current = owner
  await createHomeDraft(db, owner, siteId, 'en', {
    root: { props: { title: 'Birch Lighting', description: 'Commercial luminaires for offices and schools.' } },
    content: [
      { type: 'Hero', props: { id: 'home-hero', _v: 1, headline: 'Finished headline', media: { kind: 'none' }, align: 'start' } },
      {
        type: 'InquiryForm',
        props: {
          id: 'home-inquiry',
          _v: 1,
          title: 'Request Quotation',
          extraFields: ['company', 'country'],
          submitLabel: 'Send Inquiry',
          consentText: 'Used solely to reply to your inquiry.',
          successMessage: 'Inquiry received.',
        },
      },
    ],
  })
  return { owner, siteId }
}

async function publishSite({ owner }: Shop): Promise<string> {
  const home = await loadHomeDraft(db, owner, 'en')
  if (home.status !== 'ok' || !home.page) throw new Error('no home draft')
  expect(await publishReleaseAction(home.page, 'en')).toMatchObject({ ok: true })
  return liveRelease(owner)
}

/** What the merchant is still working on when the campaign is created. */
async function startUnfinishedWork({ owner, siteId }: Shop) {
  await sql(
    `UPDATE page SET draft_data = replace(draft_data::text, 'Finished headline', 'Unfinished headline')::jsonb, draft_version = draft_version + 1
      WHERE tenant_id = $1 AND route = '/'`,
    [owner.tenantId],
  )
  await sql(
    `INSERT INTO page (tenant_id, site_id, page_type, route, draft_data)
     SELECT tenant_id, site_id, 'CUSTOM', '/not-ready', draft_data FROM page WHERE tenant_id = $1 AND route = '/'`,
    [owner.tenantId],
  )
  await sql(`UPDATE site SET settings = coalesce(settings, '{}'::jsonb) || $2::jsonb WHERE id = $1`, [
    siteId,
    JSON.stringify({
      schemaVersion: 1,
      defaultLocale: 'en',
      locales: ['en'],
      theme: { id: 'lighting-precision', overrides: { color: { primary: '#aa1155', onPrimary: '#ffffff' } } },
    }),
  ])
}

const liveRelease = async (owner: AdminSession) =>
  String((await sql<{ id: string | null }>('SELECT current_release_id::text AS id FROM site WHERE tenant_id = $1', [owner.tenantId]))[0]?.id)

const file = async (owner: AdminSession, releaseId: string, route: string): Promise<string | null> => {
  const stored = await getDefaultStorefrontPublishBundle()?.storage.getObject({
    tenantId: owner.tenantId,
    path: `releases/${owner.tenantId}/${releaseId}${route}/index.html`,
  })
  return stored ? new TextDecoder().decode(stored.body) : null
}

const stylesheet = (html: string | null) => /href="([^"]+\.css)"/.exec(html ?? '')?.[1]

async function send(fields: Record<string, string>, accept = 'text/html') {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.append(k, v)
  return POST(new Request(`${ORIGIN}/api/r3/marketing`, { method: 'POST', headers: { origin: ORIGIN, accept, 'sec-fetch-mode': 'navigate' }, body: form }))
}

const createCampaign = async (owner: AdminSession, campaignName: string) => {
  const res = await send({
    action: 'create_campaign',
    campaignName,
    channel: 'LINKEDIN_ADS',
    campaignType: 'NEW_PRODUCT',
    objective: 'RFQ_LEAD_GEN',
    targetInquiries: '15',
    startDate: '2027-09-01',
    endDate: '2027-09-30',
    headline: `${campaignName} headline`,
    utmSource: 'linkedin',
    utmMedium: 'cpc',
    utmCampaign: 'spring',
    autoCreateLanding: 'on',
  })
  expect(res.status).toBe(303)
  const [row] = await sql<{ id: string; status: string; route: string }>(
    `SELECT c.id::text AS id, c.status, '/lp/' || c.landing_slug AS route FROM marketing_campaign c WHERE c.tenant_id = $1 AND c.campaign_name = $2`,
    [owner.tenantId, campaignName],
  )
  if (!row) throw new Error('campaign missing')
  return { ...row, notice: new URL(res.headers.get('location') ?? '', ORIGIN).searchParams.get('notice') }
}

it('puts only the landing page live and leaves unfinished pages and the theme as visitors see them', async () => {
  const birch = await shop('birch')
  const first = await publishSite(birch)
  const homeBefore = await file(birch.owner, first, '')
  expect(homeBefore).toContain('Finished headline')
  await startUnfinishedWork(birch)

  const campaign = await createCampaign(birch.owner, 'Spring launch')
  const second = await liveRelease(birch.owner)
  expect(second).not.toBe(first)
  expect(campaign.status).toBe('ACTIVE')

  expect(await file(birch.owner, second, campaign.route)).toContain('Spring launch headline')
  const homeAfter = await file(birch.owner, second, '')
  expect(homeAfter).toContain('Finished headline')
  expect(homeAfter).not.toContain('Unfinished headline')
  // the stylesheet is named by its content, so the same name means the same colours
  expect(stylesheet(homeAfter)).toBe(stylesheet(homeBefore))
  expect(await file(birch.owner, second, '/not-ready')).toBeNull()

  // the unfinished work is still there, and goes live when the merchant publishes the site
  const [draft] = await sql<{ d: string }>(`SELECT draft_data::text AS d FROM page WHERE tenant_id = $1 AND route = '/'`, [birch.owner.tenantId])
  expect(draft?.d).toContain('Unfinished headline')
  const third = await publishSite(birch)
  expect(await file(birch.owner, third, '')).toContain('Unfinished headline')
  expect(stylesheet(await file(birch.owner, third, ''))).not.toBe(stylesheet(homeBefore))
  expect(await file(birch.owner, third, '/not-ready')).not.toBeNull()
  // and the landing page is still there afterwards
  expect(await file(birch.owner, third, campaign.route)).toContain('Spring launch headline')
})

it('keeps an earlier landing page live when a second campaign is created', async () => {
  const oak = await shop('oak')
  await publishSite(oak)
  const spring = await createCampaign(oak.owner, 'Spring launch')
  await startUnfinishedWork(oak)
  const autumn = await createCampaign(oak.owner, 'Autumn launch')
  const live = await liveRelease(oak.owner)
  expect(await file(oak.owner, live, spring.route)).toContain('Spring launch headline')
  expect(await file(oak.owner, live, autumn.route)).toContain('Autumn launch headline')
  expect(await file(oak.owner, live, '')).not.toContain('Unfinished headline')
})

it('saves the campaign as a draft when the site was never published, and says to publish the site first', async () => {
  const elm = await shop('elm')
  const campaign = await createCampaign(elm.owner, 'Spring launch')
  expect(campaign).toMatchObject({ status: 'DRAFT', notice: 'draft_saved_publish_site_first' })
  expect(await sql('SELECT 1 FROM site_release WHERE tenant_id = $1', [elm.owner.tenantId])).toEqual([])

  await publishSite(elm)
  await startUnfinishedWork(elm)
  const res = await send({ action: 'publish_and_activate_campaign', campaignId: campaign.id }, 'application/json')
  expect(res.status).toBe(303)
  const live = await liveRelease(elm.owner)
  expect(await file(elm.owner, live, campaign.route)).toContain('Spring launch headline')
  expect(await file(elm.owner, live, '')).not.toContain('Unfinished headline')
})
