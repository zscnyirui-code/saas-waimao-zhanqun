// F6 article formatting, F8-02 template choice, F8-03 per-campaign figures.
// Real route handlers, all migrations on PGlite and a real publish; only session, database handle and shell are replaced.
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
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
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { POST } from '@/app/api/r3/marketing/route'
import MarketingCampaignsPage from '@/app/marketing/campaigns/page'
import { configureStorefrontPublishTarget, getDefaultStorefrontPublishBundle, resetDefaultStorefrontPublishBundle } from '@/server/editor-publish'
import { loadF8CampaignsWorkspace } from '@/server/r3-marketing-store'

type Row = Record<string, unknown>
type Fields = Record<string, string | readonly string[]>

const ORIGIN = 'https://admin.neutral-host.test'

interface TenantFixture {
  readonly tenantId: string
  readonly slug: string
  readonly siteId: string
  readonly hostname: string
  readonly owner: AdminSession
  readonly staffFactId: string
  readonly warrantyFactId: string
}

describe('F6 article text and F8 campaign figures, real database and real publish', () => {
  let fixture: TestDb
  let db: Db
  let staticRoot = ''

  async function sql<T extends Row = Row>(text: string, params: readonly unknown[] = []): Promise<T[]> {
    return fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  }

  async function confirmedFact(owner: AdminSession, attributeKey: string, value: unknown): Promise<string> {
    const repos = createPgDatabaseRepositories(db)
    const draft = await repos.createDraftFactInDb({
      tenantId: owner.tenantId,
      userId: owner.userId,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey,
      origin: 'OWNER_INPUT',
      value,
    } as Parameters<typeof repos.createDraftFactInDb>[0])
    const factId = (await repos.confirmFactInDb({ tenantId: owner.tenantId, actor: { type: 'USER', id: owner.userId }, factId: draft.id })).confirmed.id
    // B2-09: a certification backs a claim only once a staff member has checked its file
    if (attributeKey.includes('cert')) {
      const [file] = await sql(
        `INSERT INTO source_file (tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key, uploaded_by, scan_status)
         VALUES ($1, 'PDF', 'certificate.pdf', 'application/pdf', 12, $2, $3, $4, 'CLEAN') RETURNING id`,
        [owner.tenantId, factId.replaceAll('-', '').padEnd(64, '0'), `intake/${factId}.pdf`, owner.userId],
      )
      await sql(
        `INSERT INTO fact_evidence (tenant_id, fact_id, kind, source_file_id, check_status, check_result, checked_at, created_by)
         VALUES ($1, $2, 'TEST_REPORT', $3, 'PASSED', '{}', now(), $4)`,
        [owner.tenantId, factId, file?.id, owner.userId],
      )
    }
    return factId
  }

  async function seedTenant(
    prefix: string,
    packCode: 'lighting' | 'small_appliance' = 'lighting',
    siteLocales: readonly string[] = ['en', 'zh-CN'],
  ): Promise<TenantFixture> {
    const tenantId = randomUUID()
    const ownerId = randomUUID()
    const siteId = randomUUID()
    const slug = `${prefix}-${tenantId.slice(0, 8)}`
    const hostname = `${slug}.residential-agent.com`

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, $2, 'Track4 Upgrade Mfg Ltd', '内容与活动升级制造有限公司', 'MY', $3, '1.0', 'ACTIVE')`,
        [tenantId, slug, packCode],
      )
      await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, $2, $3)', [ownerId, `owner-${slug}@example.test`, 'Owner'])
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')`, [tenantId, ownerId])
      await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1::uuid, $2::uuid, 'en', $3::text[])`, [
        siteId,
        tenantId,
        [...siteLocales],
      ])
      await tx.query(
        `INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status)
         VALUES ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY')`,
        [hostname, tenantId, siteId],
      )
    })

    const owner: AdminSession = { tenantId, userId: ownerId }
    const staffFactId = await confirmedFact(owner, 'employee_count', { t: 'number', n: 220 })
    const warrantyFactId = await confirmedFact(owner, 'warranty_months', { t: 'number', n: 36, unit: 'months' })
    return { tenantId, slug, siteId, hostname, owner, staffFactId, warrantyFactId }
  }

  async function post(
    session: AdminSession,
    fields: Fields,
    extraHeaders?: Record<string, string>,
  ): Promise<{ status: number; location: string | null; body: Record<string, unknown> | null }> {
    sessionRef.current = session
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) {
      if (typeof v === 'string') form.append(k, v)
      else for (const item of v) form.append(k, item)
    }
    const res = await POST(
      new Request(`${ORIGIN}/api/r3/marketing`, {
        method: 'POST',
        headers: { origin: ORIGIN, ...extraHeaders },
        body: form,
      }),
    )
    const isJson = (res.headers.get('content-type') ?? '').includes('application/json')
    return {
      status: res.status,
      location: res.headers.get('location'),
      body: isJson ? ((await res.json()) as Record<string, unknown>) : null,
    }
  }

  const renderHtml = async (node: Promise<ReactNode>): Promise<string> => renderToStaticMarkup(createElement('div', null, await node))

  beforeAll(async () => {
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: true })
    db = createEntryDb(fixture.appDriver, 'admin')
    staticRoot = await mkdtemp(path.join(os.tmpdir(), 'track4-f6f8-upgrade-'))
  }, 180_000)

  beforeEach(async () => {
    // every test reuses the same article text; the similarity check against other sites is not under test here
    await sql("UPDATE content_hub_article SET shingles = '{}'")
    getDbMock.mockReset().mockResolvedValue(db)
    sessionRef.current = null
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'residential-agent.com')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    configureStorefrontPublishTarget(null)
    resetDefaultStorefrontPublishBundle()
  })

  afterEach(() => {
    configureStorefrontPublishTarget(null)
    resetDefaultStorefrontPublishBundle()
    vi.unstubAllEnvs()
  })

  afterAll(async () => {
    await fixture?.close()
    if (staticRoot) await rm(staticRoot, { recursive: true, force: true })
  }, 60_000)

  const compiledHtml = async (ws: TenantFixture, releaseId: string, route: string): Promise<string> => {
    const file = await getDefaultStorefrontPublishBundle()?.storage.getObject({
      tenantId: ws.tenantId,
      path: `releases/${ws.tenantId}/${releaseId}${route}/index.html`,
    })
    if (!file) throw new Error(`${route} is not in release ${releaseId}`)
    return new TextDecoder().decode(file.body)
  }

  // ---------------------------------------------------------------- F6: article body

  const SUMMARY = 'Explains how site teams route control wiring for recessed office luminaires.'
  const BODY = [
    '## Before you start',
    'Read the **wiring diagram** and the *room schedule* first.',
    '- Keep control pairs away from mains cable',
    '- Leave service access above the ceiling',
    '1. Isolate the circuit',
    '2. Connect the earth conductor',
    'See the [cable table](https://standards.example.org/cable-table) or [this](javascript:alert) note.',
  ].join('\n')

  const createArticle = async (ws: TenantFixture, title: string, extra: Fields = {}): Promise<{ id: string; slug: string }> => {
    const res = await post(ws.owner, {
      action: 'create_article',
      contentKind: 'APPLICATION_GUIDE',
      locale: 'en',
      title,
      summary: SUMMARY,
      bodyMarkdown: BODY,
      factIds: [ws.staffFactId],
      ...extra,
    })
    expect([res.status, res.body]).toEqual([303, null])
    const rows = await sql<{ id: string; slug: string }>('SELECT id::text AS id, slug FROM content_hub_article WHERE tenant_id = $1::uuid AND title = $2', [
      ws.tenantId,
      title,
    ])
    expect(rows).toHaveLength(1)
    return rows[0] as { id: string; slug: string }
  }

  const publishArticle = async (ws: TenantFixture, articleId: string, extra: Fields = { factIds: [ws.staffFactId] }): Promise<string> => {
    const res = await post(ws.owner, { action: 'one_click_publish_article', articleId, ...extra })
    expect([res.status, res.body]).toEqual([303, null])
    const [row] = await sql<{ status: string; release_id: string }>(
      'SELECT status, published_release_id::text AS release_id FROM content_hub_article WHERE id = $1::uuid',
      [articleId],
    )
    expect(row?.status).toBe('PUBLISHED')
    return String(row?.release_id)
  }

  it('F6: the buyer page shows Markdown lists, bold, italics and links as formatting, not as raw symbols', async () => {
    const ws = await seedTenant('f6-markdown', 'lighting', ['en'])
    const article = await createArticle(ws, 'Control Wiring Guide for Office Luminaires')
    const html = await compiledHtml(ws, await publishArticle(ws, article.id), `/resources/${article.slug}`)

    expect(html).toMatch(/<h2[^>]*>Before you start<\/h2>/)
    expect(html).toContain('<ul><li>Keep control pairs away from mains cable</li><li>Leave service access above the ceiling</li></ul>')
    expect(html).toContain('<ol><li>Isolate the circuit</li><li>Connect the earth conductor</li></ol>')
    expect(html).toContain('<strong>wiring diagram</strong>')
    expect(html).toContain('<em>room schedule</em>')
    expect(html).toMatch(/<a href="https:\/\/standards\.example\.org\/cable-table"[^>]*>cable table<\/a>/)
    expect(html).not.toContain('**wiring diagram**')
    // an unsafe address never becomes a link, and does not stop the article from being published
    expect(html).not.toMatch(/href="javascript:/i)
  })

  it('F6: a gated article still keeps its body off the public page', async () => {
    const ws = await seedTenant('f6-gated', 'lighting', ['en'])
    const article = await createArticle(ws, 'Gated Control Wiring Handbook', { gatedDownload: 'on' })
    const html = await compiledHtml(ws, await publishArticle(ws, article.id), `/resources/${article.slug}`)
    expect(html).toContain(SUMMARY)
    expect(html).not.toContain('Keep control pairs away from mains cable')
  })

  it('F6-06: social posts split from an article carry plain text, not Markdown symbols', async () => {
    const ws = await seedTenant('f6-posts', 'lighting', ['en'])
    const article = await createArticle(ws, 'Control Wiring Notes for Social Teams')
    expect((await post(ws.owner, { action: 'repurpose_article_to_posts', articleId: article.id })).status).toBe(303)
    const posts = await sql<{ platform: string; post_copy: string }>(
      'SELECT platform, post_copy FROM content_article_social_post WHERE tenant_id = $1::uuid AND article_id = $2::uuid ORDER BY platform',
      [ws.tenantId, article.id],
    )
    expect(posts.map((p) => p.platform)).toEqual(['FACEBOOK', 'LINKEDIN', 'X'])
    expect(posts.find((p) => p.platform === 'LINKEDIN')?.post_copy).toContain('Read the wiring diagram and the room schedule first.')
    for (const p of posts) expect(p.post_copy).not.toContain('**')
  })

  it('F6: an article whose page was built before the formatting change can still be published', async () => {
    const ws = await seedTenant('f6-older-page', 'lighting', ['en'])
    const article = await createArticle(ws, 'Older Draft Wiring Guide')
    const reviewed = await post(ws.owner, { action: 'review_article_facts', articleId: article.id, factIds: [ws.staffFactId] })
    expect(reviewed.status).toBe(303)
    const olderBlocks = [
      { type: 'p', children: [{ text: SUMMARY }] },
      { type: 'h', level: 2, children: [{ text: 'Before you start' }] },
      ...BODY.split('\n')
        .slice(1)
        .map((text) => ({ type: 'p', children: [{ text }] })),
    ]
    const [page] = await sql<{ id: string; draft_data: { locales: { en: { content: { props: Record<string, unknown> }[] } } } }>(
      'SELECT p.id::text AS id, p.draft_data FROM page p JOIN content_hub_article a ON a.site_page_id = p.id WHERE a.id = $1::uuid',
      [article.id],
    )
    const draft = page?.draft_data
    const text = draft?.locales.en.content.find((b) => b.props.id === 'article-content')
    if (!page || !draft || !text) throw new Error('fixture: article page not found')
    text.props.content = { blocks: olderBlocks }
    await sql('UPDATE page SET draft_data = $2::jsonb, draft_version = draft_version + 1 WHERE id = $1::uuid', [page.id, JSON.stringify(draft)])

    await publishArticle(ws, article.id, {})
  })

  // ---------------------------------------------------------------- F6: claims written with formatting marks

  const PLAIN_BODY = 'Read the wiring diagram and the room schedule before the first site visit.'

  const expectNothingPublished = async (ws: TenantFixture, articleId: string): Promise<void> => {
    expect(
      await sql(
        `SELECT a.status, a.fact_verified, a.published_release_id, a.site_page_id, s.current_release_id
           FROM content_hub_article a JOIN site s ON s.tenant_id = a.tenant_id WHERE a.tenant_id = $1::uuid AND a.id = $2::uuid`,
        [ws.tenantId, articleId],
      ),
    ).toEqual([{ status: 'DRAFT', fact_verified: false, published_release_id: null, site_page_id: null, current_release_id: null }])
  }

  it.each<[string, Fields, string]>([
    ['bold number in the body', { bodyMarkdown: 'Standard orders start at MOQ **500** pcs per model.' }, '500 pcs'],
    ['bold digits of a rating', { bodyMarkdown: 'The housing is IP**67** for outdoor walls.' }, 'IP67'],
    ['bold standard number', { bodyMarkdown: 'Production follows ISO **9001** at every step.' }, 'ISO 9001'],
    ['bold and italic together', { bodyMarkdown: 'Standard orders start at MOQ ***500*** pcs per model.' }, '500 pcs'],
    ['italic inside bold', { bodyMarkdown: 'Standard orders: **MOQ *500* pcs per model**.' }, '500 pcs'],
    ['bold inside a link', { bodyMarkdown: 'Orders start at MOQ [**500**](https://standards.example.org/moq) pcs.' }, '500 pcs'],
    ['bold number in a list item', { bodyMarkdown: `${PLAIN_BODY}\n- MOQ **500** pcs` }, '500 pcs'],
    ['Chinese article', { locale: 'zh-CN', summary: '介绍办公灯具的布线方法。', bodyMarkdown: '本系列起订量 **500** 件，可混装。' }, '起订量 500 件'],
    ['title', { title: 'Outdoor Guide for IP**67** Luminaires', bodyMarkdown: PLAIN_BODY }, 'IP67'],
    ['summary', { summary: 'Explains site wiring for orders from MOQ **500** pcs.', bodyMarkdown: PLAIN_BODY }, '500 pcs'],
  ])('F6: an unconfirmed claim is refused when part of it is marked up: %s', async (_name, fields, claim) => {
    const ws = await seedTenant('f6-marked-claim')
    const { title = 'Outdoor Wiring Guide', ...rest } = fields
    const article = await createArticle(ws, String(title), rest)
    // asking again, or by the separate review step, changes nothing
    for (const action of ['one_click_publish_article', 'one_click_publish_article', 'review_article_facts']) {
      const res = await post(ws.owner, { action, articleId: article.id, factIds: [ws.staffFactId] })
      expect([res.status, res.body?.code]).toEqual([409, 'unsupported_claims'])
      expect(res.body?.claims).toContain(claim)
      await expectNothingPublished(ws, article.id)
    }
  })

  it.each<[string, Fields, string, unknown, string]>([
    [
      'order quantity',
      { bodyMarkdown: 'Standard orders start at MOQ **500** pcs per model.' },
      'moq',
      { t: 'number', n: 500, unit: 'pcs' },
      '<strong>500</strong>',
    ],
    ['rating', { bodyMarkdown: 'The housing is IP**67** for outdoor walls.' }, 'ip_rating', { t: 'text', text: 'IP67', lang: 'en' }, 'IP<strong>67</strong>'],
    [
      'standard',
      { bodyMarkdown: 'Production follows ISO **9001** at every step.' },
      'certification',
      { t: 'text', text: 'ISO 9001', lang: 'en' },
      '<strong>9001</strong>',
    ],
    [
      'Chinese order quantity',
      { locale: 'zh-CN', summary: '介绍办公灯具的布线方法。', bodyMarkdown: '本系列起订量 **500** 件，可混装。' },
      'moq',
      { t: 'text', text: '起订量 500 件', lang: 'zh-CN' },
      '<strong>500</strong>',
    ],
  ])('F6: the same marked-up claim is published once its own fact is confirmed and cited: %s', async (_name, fields, key, value, shown) => {
    const ws = await seedTenant('f6-marked-ok')
    const factId = await confirmedFact(ws.owner, key, value)
    const article = await createArticle(ws, 'Outdoor Wiring Guide', fields)
    // confirmed but not cited is not enough
    const uncited = await post(ws.owner, { action: 'one_click_publish_article', articleId: article.id, factIds: [ws.staffFactId] })
    expect([uncited.status, uncited.body?.code]).toEqual([409, 'unsupported_claims'])
    await expectNothingPublished(ws, article.id)

    const release = await publishArticle(ws, article.id, { factIds: [factId] })
    const prefix = fields.locale === 'zh-CN' ? '/zh-CN' : ''
    expect(await compiledHtml(ws, release, `${prefix}/resources/${article.slug}`)).toContain(shown)
  })

  it('F6: a fact confirmed by another workspace does not support a marked-up claim', async () => {
    const [ws, other] = [await seedTenant('f6-marked-own'), await seedTenant('f6-marked-other')]
    const foreignFact = await confirmedFact(other.owner, 'moq', { t: 'number', n: 500, unit: 'pcs' })
    const article = await createArticle(ws, 'Outdoor Wiring Guide', { bodyMarkdown: 'Standard orders start at MOQ **500** pcs per model.' })
    const res = await post(ws.owner, { action: 'one_click_publish_article', articleId: article.id, factIds: [foreignFact] })
    expect([res.status, res.body?.code]).toEqual([409, 'fact_not_confirmed'])
    await expectNothingPublished(ws, article.id)
  })

  it.each([
    ['bold word', '**Durable** design for busy offices.', '<strong>Durable</strong> design'],
    ['asterisks between numbers', '5*3*2 rows are listed in the room schedule.', '5*3*2 rows are listed'],
  ])('F6: marks around ordinary words need no extra fact: %s', async (_name, bodyMarkdown, shown) => {
    const ws = await seedTenant('f6-marked-plain', 'lighting', ['en'])
    const article = await createArticle(ws, 'Outdoor Wiring Guide', { bodyMarkdown })
    expect(await compiledHtml(ws, await publishArticle(ws, article.id), `/resources/${article.slug}`)).toContain(shown)
  })

  // ---------------------------------------------------------------- F8: campaigns

  const campaign = (campaignName: string, extra: Fields = {}): Fields => ({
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
    // what the form fills in when the merchant leaves the field alone
    utmCampaign: 'q1-product-launch',
    ...extra,
  })

  const figures = async (session: AdminSession) =>
    Object.fromEntries((await loadF8CampaignsWorkspace(session)).map((c) => [c.campaignName, [c.visitsCount, c.inquiriesCount, c.wonDealsCount]]))

  it('F8-03: two campaigns with the same utm_campaign each count only their own landing page', async () => {
    const ws = await seedTenant('f8-shared-utm', 'lighting', ['en'])
    const other = await seedTenant('f8-shared-other', 'lighting', ['en'])
    for (const name of ['Spring launch', 'Autumn launch']) expect((await post(ws.owner, campaign(name))).status).toBe(303)
    expect((await post(other.owner, campaign('Other workspace launch'))).status).toBe(303)

    // the generated slug ends in a random-looking suffix; use fixed ones so the paths below are readable
    for (const [name, slug] of [
      ['Spring launch', 'lp-q1-spring'],
      ['Autumn launch', 'lp-q1-autumn'],
    ]) {
      await sql('UPDATE marketing_campaign SET landing_slug = $3 WHERE tenant_id = $1::uuid AND campaign_name = $2', [ws.tenantId, name, slug])
    }

    const utm = JSON.stringify({ source: 'linkedin', medium: 'cpc', campaign: 'q1-product-launch' })
    for (const [hash, pagePath] of [
      ['a', '/lp/lp-q1-spring'],
      ['b', '/lp/lp-q1-spring'],
      ['c', '/lp/lp-q1-autumn'],
    ]) {
      await sql(
        `INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path, utm) VALUES ($1::uuid, 'PAGE_VIEW', repeat($2, 64), $3, $4::jsonb)`,
        [ws.tenantId, hash, pagePath, utm],
      )
    }
    const [lead] = await sql<{ id: string }>(
      `INSERT INTO inquiry (tenant_id, channel, buyer_name, message, landing_url, utm, is_test, status)
       VALUES ($1::uuid, 'WEB_FORM', 'Spring Buyer', 'RFQ', $2, $3::jsonb, false, 'NEW') RETURNING id::text AS id`,
      [ws.tenantId, `https://${ws.hostname}/lp/lp-q1-spring?utm_source=linkedin&utm_medium=cpc&utm_campaign=q1-product-launch`, utm],
    )
    await sql(`INSERT INTO deal (tenant_id, title, stage, inquiry_id) VALUES ($1::uuid, 'Spring order', 'WON', $2::uuid)`, [ws.tenantId, lead?.id])

    expect(await figures(ws.owner)).toEqual({ 'Spring launch': [2, 1, 1], 'Autumn launch': [1, 0, 0] })
    // same tracking code in another workspace: nothing leaks over
    expect(await figures(other.owner)).toEqual({ 'Other workspace launch': [0, 0, 0] })

    sessionRef.current = ws.owner
    const html = await renderHtml(MarketingCampaignsPage())
    expect(/Campaign Landing Visits<\/p><p[^>]*>(\d+)</.exec(html)?.[1]).toBe('3')
  })

  it('F8-03: a tagged link to another page still counts for the campaign that owns the code', async () => {
    const ws = await seedTenant('f8-utm-other-page', 'lighting', ['en'])
    expect((await post(ws.owner, campaign('Booth invite', { utmCampaign: 'booth-invite' }))).status).toBe(303)
    expect((await post(ws.owner, campaign('Spring launch'))).status).toBe(303)
    await sql(
      `INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path, utm)
       VALUES ($1::uuid, 'PAGE_VIEW', repeat('d', 64), '/contact', '{"campaign":"booth-invite"}'::jsonb)`,
      [ws.tenantId],
    )
    expect(await figures(ws.owner)).toEqual({ 'Booth invite': [1, 0, 0], 'Spring launch': [0, 0, 0] })
  })

  /** What a browser submits for a select nobody touched: the selected option, else the first one. */
  const untouchedSelect = (html: string, id: string): string => {
    const select = new RegExp(`<select[^>]*id="${id}"[^>]*>([\\s\\S]*?)</select>`).exec(html)?.[1]
    if (select === undefined) throw new Error(`select ${id} not found`)
    const options = [...select.matchAll(/<option([^>]*)>/g)].map((m) => m[1] ?? '')
    const chosen = options.find((o) => /\sselected=/.test(o)) ?? options[0] ?? ''
    return /value="([^"]*)"/.exec(chosen)?.[1] ?? ''
  }

  it.each([
    ['TRADE_SHOW', 'TRADE_SHOW_BOOTH', 'Book Trade Show Booth Appointment'],
    ['PROMOTION', 'SEASONAL_PROMO', 'Request Promotional Quotation'],
    ['NEW_PRODUCT', 'PRODUCT_LAUNCH', 'Request New Product Sample'],
  ])('F8-02: picking only the type %s in the form publishes its own landing page', async (campaignType, templateKey, formTitle) => {
    const ws = await seedTenant('f8-template', 'lighting', ['en'])
    sessionRef.current = ws.owner
    const formHtml = await renderHtml(MarketingCampaignsPage())
    const res = await post(
      ws.owner,
      campaign('Hall Six meeting', { campaignType, templateKey: untouchedSelect(formHtml, 'f8-template-key'), autoCreateLanding: 'true' }),
    )
    expect(res.status).toBe(303)
    const [saved] = await loadF8CampaignsWorkspace(ws.owner)
    expect(saved?.templateKey).toBe(templateKey)
    const [row] = await sql<{ release_id: string }>('SELECT activated_release_id::text AS release_id FROM marketing_campaign WHERE id = $1::uuid', [saved?.id])
    expect(await compiledHtml(ws, String(row?.release_id), `/lp/${saved?.landingSlug}`)).toContain(formTitle)
  })

  it('F8-02: a template the merchant picks on purpose is kept', async () => {
    const ws = await seedTenant('f8-template-own', 'lighting', ['en'])
    expect((await post(ws.owner, campaign('Hall Six launch', { campaignType: 'TRADE_SHOW', templateKey: 'PRODUCT_LAUNCH' }))).status).toBe(303)
    expect((await loadF8CampaignsWorkspace(ws.owner))[0]?.templateKey).toBe('PRODUCT_LAUNCH')
  })
})
