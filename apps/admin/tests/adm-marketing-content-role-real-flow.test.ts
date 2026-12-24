// F6-02/F6-03/F8-02/F8-03/G5-01/G5-02: only members who may edit pages change articles, campaigns and search data.
// Real route handlers and migrations on the `admin` database entry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))

import { POST as marketing } from '@/app/api/r3/marketing/route'
import { POST as growth } from '@/app/api/r3r4/growth/route'

const ORIGIN = 'https://admin.neutral-host.test'
type Session = { tenantId: string; userId: string }

describe('content, campaign and search writes need page.edit', () => {
  let tdb: TestDb
  const who = {} as Record<'owner' | 'sales' | 'viewer' | 'editor' | 'other', Session>
  const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const one = async (text: string, params: unknown[] = []) => String((await sql<{ id: string }>(text, params))[0]?.id)
  const post = async (route: typeof marketing, session: Session, fields: Record<string, string>) => {
    mocks.session.mockResolvedValue(session)
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) form.set(k, v)
    const res = await route(new Request(`${ORIGIN}/api/x`, { method: 'POST', headers: { origin: ORIGIN, accept: 'application/json' }, body: form }))
    return res.status
  }
  const state = async () => ({
    articles: await sql('SELECT title, status FROM content_hub_article ORDER BY title'),
    social: await sql('SELECT platform, created_at::text FROM content_article_social_post ORDER BY platform'),
    campaigns: await sql('SELECT campaign_name, status, landing_page_id FROM marketing_campaign ORDER BY campaign_name'),
    search: await sql('SELECT query_text FROM search_query_metric ORDER BY query_text'),
  })
  const article = (title: string) => ({ action: 'create_article', title, summary: 'Plain guidance for project buyers.', contentKind: 'TECHNICAL_ARTICLE' })
  const campaign = (campaignName: string) => ({
    action: 'create_campaign',
    campaignName,
    channel: 'LINKEDIN_ADS',
    campaignType: 'PAID_SOCIAL',
    objective: 'SAMPLE_REQUEST',
    startDate: '2027-07-01',
    endDate: '2027-07-31',
    utmCampaign: campaignName,
  })
  const search = (queryText: string) => ({
    action: 'seed_search_queries',
    queryText,
    pagePath: '/old',
    indexingStatus: 'NOT_FOUND_404',
    impressions: '100',
    clicks: '3',
  })
  const csv = { action: 'import_search_csv', csvText: 'query,page,impressions,clicks\nimported term,/old,10,1', defaultIndexingStatus: 'NOT_FOUND_404' }

  beforeAll(async () => {
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const slug of ['acme', 'globex']) {
      const tenantId = await one(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
      for (const role of slug === 'acme' ? ['OWNER', 'SALES', 'VIEWER', 'EDITOR'] : ['OWNER']) {
        const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${role}@${slug}.test`])
        await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
        who[slug === 'acme' ? (role.toLowerCase() as 'owner') : 'other'] = { tenantId, userId }
      }
      const siteId = await one(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) RETURNING id`, [tenantId])
      await sql(
        `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_version, draft_data)
         VALUES ($1, $2, '/', 'HOME', 'DRAFT', 1, '{"schemaVersion":1,"locales":{}}')`,
        [tenantId, siteId],
      )
    }
  })
  afterAll(async () => {
    await tdb?.close()
  })

  it('older inbox actions on this route refuse a viewer and leave rows unchanged', async () => {
    expect(await post(marketing, who.owner, { action: 'create_interaction', senderDisplayName: 'Buyer', bodyText: 'What is the MOQ?' })).toBeLessThan(400)
    expect(await post(marketing, who.owner, { action: 'create_rule', ruleName: 'Price', keywordPattern: 'price' })).toBeLessThan(400)
    const interactionId = await one('SELECT id FROM social_interaction')
    const ruleId = await one('SELECT id FROM social_interaction_rule')
    const inbox = async () => [
      await sql('SELECT status, ai_reply_draft FROM social_interaction'),
      await sql('SELECT rule_name, enabled FROM social_interaction_rule'),
      await sql('SELECT id FROM inquiry'),
    ]
    const before = await inbox()
    const refused: Record<string, string>[] = [
      { action: 'approve_reply', interactionId, replyDraft: 'viewer text' },
      { action: 'create_rule', ruleName: 'Viewer rule', keywordPattern: 'moq' },
      { action: 'toggle_rule', ruleId, enabled: 'false' },
      { action: 'capture_article_lead', articleId: interactionId, buyerEmail: 'viewer@example.test' },
    ]
    for (const fields of refused) {
      expect([fields.action, await post(marketing, who.viewer, fields)]).toEqual([fields.action, 403])
    }
    expect(await inbox()).toEqual(before)
    expect(await post(marketing, who.sales, { action: 'approve_reply', interactionId, replyDraft: 'Sales reply.' })).toBeLessThan(400)
  })

  it('editors can write; sales and viewers cannot; another workspace cannot touch these rows', async () => {
    expect(await post(marketing, who.editor, article('Editor guide'))).toBeLessThan(400)
    expect(await post(marketing, who.editor, campaign('editor-campaign'))).toBeLessThan(400)
    expect(await post(growth, who.editor, search('editor term'))).toBeLessThan(400)
    const articleId = await one('SELECT id FROM content_hub_article')
    const campaignId = await one('SELECT id FROM marketing_campaign')
    const before = await state()
    expect([before.articles.length, before.campaigns.length, before.search.length]).toEqual([1, 1, 1])

    for (const role of ['sales', 'viewer'] as const) {
      for (const [route, fields] of [
        [marketing, article(`${role} guide`)],
        [marketing, { action: 'repurpose_article_to_posts', articleId }],
        [marketing, campaign(`${role}-campaign`)],
        [marketing, { action: 'create_campaign_landing', campaignId }],
        [marketing, { action: 'update_campaign_status', campaignId, status: 'COMPLETED' }],
        [growth, search(`${role} term`)],
        [growth, csv],
      ] as const) {
        const status = await post(route, who[role], fields)
        expect([role, fields.action, status]).toEqual([role, fields.action, 403])
      }
    }
    expect(await state()).toEqual(before)

    expect(await post(marketing, who.other, { action: 'repurpose_article_to_posts', articleId })).toBe(404)
    expect(await post(marketing, who.other, { action: 'update_campaign_status', campaignId, status: 'COMPLETED' })).toBe(404)
    expect(await state()).toEqual(before)
  })
})
