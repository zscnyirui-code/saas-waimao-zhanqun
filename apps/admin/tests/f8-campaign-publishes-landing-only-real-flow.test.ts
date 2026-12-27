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
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error('redirect'), { url })
  },
}))

import { POST } from '@/app/api/r3/marketing/route'
import { publishReleaseAction } from '@/app/editor/actions'
import { publishLanguagesAction } from '@/app/site/languages/actions'
import { configureStorefrontPublishTarget, getDefaultStorefrontPublishBundle, resetDefaultStorefrontPublishBundle } from '@/server/editor-publish'
import { confirmMerchantDraftFact, createMerchantDraftFact, createMerchantProduct, updateMerchantProductBasic } from '@/server/merchant-catalog-ledger'
import { createHomeDraft, loadHomeDraft } from '@/server/pages'
import { loadSiteTranslation, savePageTranslation } from '@/server/site-translation'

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

const raw = async (owner: AdminSession, releaseId: string, name: string): Promise<string> => {
  const stored = await getDefaultStorefrontPublishBundle()?.storage.getObject({
    tenantId: owner.tenantId,
    path: `releases/${owner.tenantId}/${releaseId}/${name}`,
  })
  return stored ? new TextDecoder().decode(stored.body) : ''
}

const releaseSpec = async (releaseId: string) =>
  (
    await sql<{ spec: string }>('SELECT v.spec::text AS spec FROM site_release r JOIN site_spec_version v ON v.id = r.spec_version_id WHERE r.id = $1', [
      releaseId,
    ])
  )[0]?.spec ?? ''

async function product(owner: AdminSession, nameZh: string, slug: string) {
  const made = await createMerchantProduct(db, owner, { nameZh, slug, sku: slug.toUpperCase() })
  const spec = await createMerchantDraftFact(db, owner, {
    subjectType: 'PRODUCT',
    subjectId: made.id,
    attributeKey: 'wattage',
    value: { t: 'number', n: 150, unit: 'W' },
  })
  await confirmMerchantDraftFact(db, owner, spec.id)
  await updateMerchantProductBasic(db, owner, made.id, { status: 'ACTIVE' })
  return { id: made.id, specId: spec.id }
}

it('keeps saved product and company edits off the live site until the site is published', async () => {
  const ash = await shop('ash')
  const lamp = await product(ash.owner, 'Highbay One', 'highbay')
  const first = await publishSite(ash)
  const pages = ['/products/highbay', '/products', '/contact', '']
  const before = await Promise.all(pages.map((page) => file(ash.owner, first, page)))
  expect(before[0]).toContain('Highbay One')
  expect(before[1]).toContain('Highbay One')

  // saved, not published: a new name and address for a live product, a new product, a new company name
  await updateMerchantProductBasic(db, ash.owner, lamp.id, { nameZh: 'Highbay Two', slug: 'highbay-two' })
  await product(ash.owner, 'Floodlight', 'flood')
  await sql("UPDATE tenant SET legal_name = 'Cedar Lighting' WHERE id = $1", [ash.owner.tenantId])

  const campaign = await createCampaign(ash.owner, 'Spring launch')
  expect(campaign.status).toBe('ACTIVE')
  const second = await liveRelease(ash.owner)
  expect(second).not.toBe(first)
  const landing = await file(ash.owner, second, campaign.route)
  expect(landing).toContain('Spring launch headline')
  for (const asset of [...String(landing).matchAll(/(?:href|src)="\/(assets\/[^"]+)"/g)].map((m) => String(m[1]))) {
    expect(await raw(ash.owner, second, asset), asset).not.toBe('')
  }
  // every page visitors had is the same file as before, and nothing new appears beside it
  expect(await Promise.all(pages.map((page) => file(ash.owner, second, page)))).toEqual(before)
  expect(await file(ash.owner, second, '/products/flood')).toBeNull()
  expect(await file(ash.owner, second, '/products/highbay-two')).toBeNull()
  for (const name of ['sitemap.xml', 'search-index.en.json']) {
    const [was, is] = [await raw(ash.owner, first, name), await raw(ash.owner, second, name)]
    expect(is).not.toMatch(/Highbay Two|highbay-two|flood/i)
    expect(was.match(/<loc>[^<]+/g)?.every((loc) => is.includes(loc)) ?? true).toBe(true)
  }
  expect((await raw(ash.owner, second, 'sitemap.xml')).split(campaign.route).length - 1).toBeLessThanOrEqual(1)
  expect(await releaseSpec(second)).toContain('Highbay One')
  expect(await releaseSpec(second)).not.toMatch(/Highbay Two|Floodlight/)
  // the campaign's own new page names the company as it is today; nothing visitors already had may
  const spec = JSON.parse(await releaseSpec(second)) as { pages: { route: string }[] }
  const others = spec.pages.filter((page) => page.route !== campaign.route)
  expect(others.length).toBe(spec.pages.length - 1)
  expect(JSON.stringify({ ...spec, pages: others })).not.toMatch(/Cedar/)

  const third = await publishSite(ash)
  expect(await file(ash.owner, third, '/products/highbay-two')).toContain('Highbay Two')
  expect(await file(ash.owner, third, '/products/flood')).toContain('Floodlight')
  expect(await releaseSpec(third)).toContain('Highbay Two')
  expect(await file(ash.owner, third, campaign.route)).toContain('Spring launch headline')
})

it('asks for a site publish first when a live product page shows a spec that is no longer confirmed', async () => {
  const fir = await shop('fir')
  const lamp = await product(fir.owner, 'Highbay One', 'highbay')
  const first = await publishSite(fir)
  await sql("UPDATE fact SET valid_until = '2026-01-01' WHERE id = $1", [lamp.specId])
  const campaign = await createCampaign(fir.owner, 'Spring launch')
  expect(campaign).toMatchObject({ status: 'DRAFT', notice: 'draft_saved_publish_site_first' })
  expect(await liveRelease(fir.owner)).toBe(first)
})

it('publishes the landing page of a site that also has Arabic, and leaves the Arabic pages as they are', async () => {
  const yew = await shop('yew')
  await product(yew.owner, 'Highbay One', 'highbay')
  await publishSite(yew)
  // every text of the site gets an Arabic version, as on /site/languages
  await sql("UPDATE site SET locales = ARRAY['en', 'ar']::text[] WHERE id = $1", [yew.siteId])
  for (const page of (await loadSiteTranslation(db, yew.owner))?.pages ?? []) {
    const values = Object.fromEntries(page.strings.map((s) => [s.key, 'نص عربي'.slice(0, s.maxLength)]))
    expect(await savePageTranslation(db, yew.owner, { pageKey: page.key, values })).toMatchObject({ ok: true })
  }
  await expect(publishLanguagesAction()).rejects.toMatchObject({ url: expect.stringContaining('done=published') })
  const first = await liveRelease(yew.owner)
  const pages = ['', '/ar', '/ar/products', '/ar/products/highbay', '/ar/contact', '/ar/inquiry']
  const before = await Promise.all(pages.map((page) => file(yew.owner, first, page)))
  expect(before[1]).toContain('نص عربي')
  expect(before).not.toContain(null)

  const campaign = await createCampaign(yew.owner, 'Spring launch')
  expect(campaign.status).toBe('ACTIVE')
  const second = await liveRelease(yew.owner)
  const landing = await file(yew.owner, second, campaign.route)
  expect(landing).toContain('Spring launch headline')
  // the page is written in English only, so it offers no Arabic version
  expect(landing).not.toContain(`/ar${campaign.route}`)
  expect(await file(yew.owner, second, `/ar${campaign.route}`)).toBeNull()
  expect(await Promise.all(pages.map((page) => file(yew.owner, second, page)))).toEqual(before)
  expect(await raw(yew.owner, second, 'search-index.ar.json')).toBe(await raw(yew.owner, first, 'search-index.ar.json'))
  expect((await sql('SELECT locales FROM site WHERE id = $1', [yew.siteId]))[0]?.locales).toEqual(['en', 'ar'])

  // a second campaign still builds on the whole live site
  const autumn = await createCampaign(yew.owner, 'Autumn launch')
  const third = await liveRelease(yew.owner)
  expect(await file(yew.owner, third, autumn.route)).toContain('Autumn launch headline')
  expect(await file(yew.owner, third, campaign.route)).toContain('Spring launch headline')
  expect(await file(yew.owner, third, '/ar')).toBe(before[1])
})
