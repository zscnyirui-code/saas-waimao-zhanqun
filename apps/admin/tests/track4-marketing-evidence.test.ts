// Track 4（F5 互动 / F6 内容中心 / F8 活动）独立验收：真实 PGlite 全部迁移 + 线上同款 admin 入口 + 真实站点发布。
// 只替换 '@/server/db' 与 '@/server/session'；上线一律经 runPublishRelease，不伪造 site_release。
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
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

import { GET, POST } from '@/app/api/r3/marketing/route'
import { requiredBlockIdsOf } from '@/app/editor/demo-page'
import { toPuckData } from '@/editor/puck-data'
import { configureStorefrontPublishTarget, resetDefaultStorefrontPublishBundle, runPublishRelease } from '@/server/editor-publish'
import { createHomeDraft, saveDraft } from '@/server/pages'
import { loadF8CampaignsWorkspace } from '@/server/r3-marketing-store'

type Row = Record<string, unknown>
type Fields = Record<string, string | readonly string[]>

interface Workspace {
  readonly tenantId: string
  readonly siteId: string | null
  readonly hostname: string
  readonly owner: AdminSession
  readonly sales: AdminSession
  readonly viewer: AdminSession
  /** 已确认：employee_count = 185 */
  readonly staffFactId: string
  readonly home: { readonly pageId: string; readonly draftVersion: number; readonly page: PageData } | null
}

const ORIGIN = 'https://admin.neutral-host.test'

function homePage(headline: string, staffFactId: string): PageData {
  return {
    root: { props: { title: headline, description: `${headline} official export manufacturing storefront` } },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'hero-track4-1',
          _v: 1,
          headline,
          subheadline: 'Factory-direct industrial lighting solutions',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      {
        type: 'FactoryStats',
        props: { id: 'stats-track4-1', _v: 1, title: 'Factory Scale', items: [{ label: 'Team Size', value: { $fact: staffFactId } }] },
      },
      {
        type: 'InquiryForm',
        props: {
          id: 'inq-track4-1',
          _v: 1,
          title: 'Request Quotation',
          extraFields: ['company', 'country'],
          submitLabel: 'Send Inquiry',
          consentText: 'We process contact details solely to reply to your inquiry.',
          successMessage: 'Thank you. Our team will respond shortly.',
        },
      },
    ],
  }
}

describe('Track 4 营销：证据、真实发布与归因', () => {
  let fixture: TestDb
  let db: Db
  let staticRoot = ''

  // ---------------------------------------------------------------- 夹具

  /** 平台角色直查直写：只用于造前置数据和核对落库结果 */
  async function sql<T extends Row = Row>(text: string, params: readonly unknown[] = []): Promise<T[]> {
    return fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  }

  async function one<T extends Row = Row>(text: string, params: readonly unknown[] = []): Promise<T> {
    const rows = await sql<T>(text, params)
    expect(rows).toHaveLength(1)
    return rows[0] as T
  }

  const countOf = async (table: string, tenantId: string): Promise<number> =>
    Number((await one<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1::uuid`, [tenantId])).n)

  async function draftFact(owner: AdminSession, attributeKey: string, value: unknown, validUntil?: string): Promise<string> {
    const repos = createPgDatabaseRepositories(db)
    const fact = await repos.createDraftFactInDb({
      tenantId: owner.tenantId,
      userId: owner.userId,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey,
      origin: 'OWNER_INPUT',
      value,
      ...(validUntil ? { validUntil } : {}),
    } as Parameters<typeof repos.createDraftFactInDb>[0])
    return fact.id
  }

  async function confirmedFact(owner: AdminSession, attributeKey: string, value: unknown, validUntil?: string): Promise<string> {
    const factId = await draftFact(owner, attributeKey, value, validUntil)
    const repos = createPgDatabaseRepositories(db)
    return (await repos.confirmFactInDb({ tenantId: owner.tenantId, actor: { type: 'USER', id: owner.userId }, factId })).confirmed.id
  }

  const warrantyFact = (owner: AdminSession, months = 36) => confirmedFact(owner, 'warranty_months', { t: 'number', n: months, unit: 'months' })

  async function seedWorkspace(prefix: string, options: { readonly withSite?: boolean } = {}): Promise<Workspace> {
    const withSite = options.withSite !== false
    const tenantId = randomUUID()
    const [ownerId, salesId, viewerId, siteId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
    const slug = `${prefix}-${tenantId.slice(0, 8)}`
    const hostname = `${slug}.sites.neutral-host.test`
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, $2, 'Track Four Luminaire Co Ltd', '营销验收照明有限公司', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId, slug],
      )
      for (const [userId, role] of [
        [ownerId, 'OWNER'],
        [salesId, 'SALES'],
        [viewerId, 'VIEWER'],
      ] as const) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, $2, $3)', [
          userId,
          `${role.toLowerCase()}-${slug}@example.test`,
          `Workspace ${role}`,
        ])
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE')`, [tenantId, userId, role])
      }
      if (withSite) {
        await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1::uuid, $2::uuid, 'en', ARRAY['en', 'zh-CN']::text[])`, [
          siteId,
          tenantId,
        ])
        await tx.query(
          `INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status)
           VALUES ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY')`,
          [hostname, tenantId, siteId],
        )
      }
    })

    const owner: AdminSession = { tenantId, userId: ownerId }
    const staffFactId = await confirmedFact(owner, 'employee_count', { t: 'number', n: 185 })
    let home: Workspace['home'] = null
    if (withSite) {
      const page = homePage('Raylight Export Home', staffFactId)
      const created = await createHomeDraft(db, owner, siteId, 'en', page)
      const saved = await saveDraft(db, owner, {
        pageId: created.pageId,
        locale: 'en',
        baseVersion: created.draftVersion,
        data: toPuckData(page),
        requiredBlockIds: requiredBlockIdsOf(page),
      })
      if (!saved.ok) throw new Error(`fixture: home draft not saved ${JSON.stringify(saved)}`)
      home = { pageId: created.pageId, draftVersion: saved.draftVersion, page }
    }
    return {
      tenantId,
      siteId: withSite ? siteId : null,
      hostname,
      owner,
      sales: { tenantId, userId: salesId },
      viewer: { tenantId, userId: viewerId },
      staffFactId,
      home,
    }
  }

  /** 真实发布一次，返回当前线上版本号；发布失败直接抛错（夹具问题，不是断言） */
  async function publishSite(ws: Workspace): Promise<string> {
    if (!ws.home || !ws.siteId) throw new Error('fixture: workspace has no site')
    const previous = sessionRef.current
    sessionRef.current = ws.owner
    try {
      const result = await runPublishRelease(toPuckData(ws.home.page), 'en', {
        hasExplicitTarget: true,
        target: { siteId: ws.siteId, pageId: ws.home.pageId, expectedDraftVersion: ws.home.draftVersion },
      })
      if (!result.ok) throw new Error(`fixture: publish failed ${JSON.stringify(result)}`)
      const site = await one<{ current_release_id: string }>('SELECT current_release_id FROM site WHERE id = $1::uuid', [ws.siteId])
      if (site.current_release_id !== result.releaseId) throw new Error('fixture: current_release_id not advanced')
      return result.releaseId
    } finally {
      sessionRef.current = previous
    }
  }

  async function releaseRoutes(releaseId: string): Promise<string[]> {
    const row = await one<{ spec: { pages?: { route?: string }[] } }>(
      `SELECT v.spec FROM site_release r JOIN site_spec_version v ON v.id = r.spec_version_id AND v.tenant_id = r.tenant_id WHERE r.id = $1::uuid`,
      [releaseId],
    )
    return (row.spec.pages ?? []).map((p) => String(p.route))
  }

  async function post(session: AdminSession, fields: Fields): Promise<{ status: number; code: string | null }> {
    sessionRef.current = session
    const form = new FormData()
    for (const [key, value] of Object.entries(fields)) {
      if (typeof value === 'string') form.append(key, value)
      else for (const item of value) form.append(key, item)
    }
    const res = await POST(new Request(`${ORIGIN}/api/r3/marketing`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
    const isJson = (res.headers.get('content-type') ?? '').includes('application/json')
    return { status: res.status, code: isJson ? String(((await res.json()) as { code?: unknown }).code) : null }
  }

  const OK = { status: 303, code: null }
  const refused = (status: number, code: string) => ({ status, code })

  async function snapshot(session: AdminSession): Promise<Record<'interactions' | 'rules' | 'articles' | 'campaigns', Row[]>> {
    sessionRef.current = session
    const res = await GET()
    expect(res.status).toBe(200)
    return (await res.json()) as Record<'interactions' | 'rules' | 'articles' | 'campaigns', Row[]>
  }

  async function createArticle(ws: Workspace, fields: Fields): Promise<string> {
    const title = String(fields.title)
    expect(
      await post(ws.owner, { action: 'create_article', contentKind: 'TECHNICAL_ARTICLE', summary: 'Plain guidance for project buyers.', ...fields }),
    ).toEqual(OK)
    return (await one<{ id: string }>('SELECT id FROM content_hub_article WHERE tenant_id = $1::uuid AND title = $2', [ws.tenantId, title])).id
  }

  const articleRow = (id: string) => one('SELECT * FROM content_hub_article WHERE id = $1::uuid', [id])

  /** 事实审核通过的前置步骤；成功本身由断言把关 */
  async function reviewedArticle(ws: Workspace, fields: Fields, factIds: readonly string[] = [ws.staffFactId]): Promise<string> {
    const id = await createArticle(ws, fields)
    expect(await post(ws.owner, { action: 'review_article_facts', articleId: id, factIds })).toEqual(OK)
    return id
  }

  const CAMPAIGN: Record<string, string> = {
    action: 'create_campaign',
    campaignName: 'DACH Sample Campaign',
    channel: 'LINKEDIN_ADS',
    campaignType: 'PAID_SOCIAL',
    objective: 'SAMPLE_REQUEST',
    budgetUsd: '1200',
    startDate: '2027-07-01',
    endDate: '2027-07-31',
  }

  async function createCampaign(ws: Workspace, campaignName: string): Promise<{ id: string; slug: string }> {
    expect(await post(ws.owner, { ...CAMPAIGN, campaignName, utmCampaign: campaignName })).toEqual(OK)
    const row = await one<{ id: string; landing_slug: string }>(
      'SELECT id, landing_slug FROM marketing_campaign WHERE tenant_id = $1::uuid AND campaign_name = $2',
      [ws.tenantId, campaignName],
    )
    return { id: row.id, slug: row.landing_slug }
  }

  const campaignRow = (id: string) => one('SELECT * FROM marketing_campaign WHERE id = $1::uuid', [id])

  async function insertInquiry(tenantId: string, landingUrl: string | null, extra: { isTest?: boolean; status?: string } = {}): Promise<string> {
    return (
      await one<{ id: string }>(
        `INSERT INTO inquiry (tenant_id, channel, buyer_name, message, landing_url, is_test, status)
         VALUES ($1::uuid, 'WEB_FORM', 'Landing Buyer', 'Please quote.', $2, $3, $4) RETURNING id`,
        [tenantId, landingUrl, extra.isTest ?? false, extra.status ?? 'NEW'],
      )
    ).id
  }

  const insertDeal = (tenantId: string, stage: string, inquiryId: string | null) =>
    sql(`INSERT INTO deal (tenant_id, title, stage, inquiry_id) VALUES ($1::uuid, 'Track 4 deal', $2, $3::uuid)`, [tenantId, stage, inquiryId])

  const insertPageView = (tenantId: string, pagePath: string) =>
    sql(`INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path) VALUES ($1::uuid, 'PAGE_VIEW', repeat('a', 64), $2)`, [
      tenantId,
      pagePath,
    ])

  const num = (v: unknown): number | null | undefined => (v === null || v === undefined ? v : Number(v))

  /** 同一活动在 GET 与页面读模型里的三个指标；两处必须一致，所以一起返回 */
  async function metrics(ws: Workspace, campaignId: string) {
    const api = (await snapshot(ws.owner)).campaigns.find((c) => c.id === campaignId)
    const store = (await loadF8CampaignsWorkspace(ws.owner)).find((c) => c.id === campaignId) as unknown as Row | undefined
    expect(api).toBeDefined()
    expect(store).toBeDefined()
    return {
      api: { visits: num(api?.visits_count), inquiries: num(api?.inquiries_count), won: num(api?.won_deals_count) },
      store: { visits: num(store?.visitsCount), inquiries: num(store?.inquiriesCount), won: num(store?.wonDealsCount) },
    }
  }
  const both = (expected: { visits: number | null; inquiries: number; won: number }) => ({ api: expected, store: expected })

  beforeAll(async () => {
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: true })
    db = createEntryDb(fixture.appDriver, 'admin')
    staticRoot = await mkdtemp(path.join(os.tmpdir(), 'track4-marketing-static-'))
  }, 180_000)

  beforeEach(() => {
    getDbMock.mockReset().mockResolvedValue(db)
    sessionRef.current = null
    vi.stubEnv('APP_PROFILE', 'local')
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

  it('夹具自检：真实发布可连续成功两次，线上版本随之切换', async () => {
    const ws = await seedWorkspace('t4-fixture')
    const first = await publishSite(ws)
    const second = await publishSite(ws)
    expect(second).not.toBe(first)
    expect(await releaseRoutes(second)).toContain('/')
  })

  // ---------------------------------------------------------------- F5 互动

  describe('F5 互动', () => {
    const interaction = async (ws: Workspace, bodyText: string) => {
      expect(await post(ws.owner, { action: 'create_interaction', platform: 'LINKEDIN', senderDisplayName: 'Henrik Buyer', bodyText })).toEqual(OK)
      return one<{ id: string; status: string; intent_tier: string; ai_reply_draft: string | null }>(
        'SELECT id, status, intent_tier, ai_reply_draft FROM social_interaction WHERE tenant_id = $1::uuid AND body_text = $2',
        [ws.tenantId, bodyText],
      )
    }
    const createRule = async (ws: Workspace, fields: Record<string, string>) => {
      expect(await post(ws.owner, { action: 'create_rule', ...fields })).toEqual(OK)
      return (
        await one<{ id: string }>('SELECT id FROM social_interaction_rule WHERE tenant_id = $1::uuid AND rule_name = $2', [
          ws.tenantId,
          String(fields.ruleName),
        ])
      ).id
    }

    it('回复草稿不声称规格或参数已核验', async () => {
      const ws = await seedWorkspace('t4-draft', { withSite: false })
      const row = await interaction(ws, 'What price for IP65 downlights?')
      expect(row.status).toBe('DRAFTED')
      expect(String(row.ai_reply_draft ?? '').trim()).not.toBe('')
      expect(row.ai_reply_draft).not.toMatch(/\bverified\b|\bcertified\b|fact ledger|已核验|已验证/i)
    })

    it.each([
      ['Nice series, we like the finish', false],
      ['Do the batteries last long', false],
      ['A priceless exhibition photo', false],
      ['What is the MOQ for this model', true],
      ['Send me your price please', true],
    ])('高意向按整词匹配：%s → %s', async (body, high) => {
      const ws = await seedWorkspace('t4-intent', { withSite: false })
      expect((await interaction(ws, body)).intent_tier === 'HIGH_INTENT').toBe(high)
    })

    it('HIDE_SPAM 规则每日上限为 2 时第 3 条不再隐藏，且命中次数按租户分别计算', async () => {
      const [a, b] = [await seedWorkspace('t4-cap-a', { withSite: false }), await seedWorkspace('t4-cap-b', { withSite: false })]
      const rule = { ruleName: 'Crypto spam', keywordPattern: 'crypto', actionKind: 'HIDE_SPAM', dailyCap: '2' }
      await createRule(a, rule)
      await createRule(b, rule)
      const hidden: boolean[] = []
      for (const n of ['first', 'second', 'third']) hidden.push((await interaction(a, `crypto offer ${n}`)).status === 'HIDDEN')
      expect(hidden).toEqual([true, true, false])
      expect((await interaction(b, 'crypto offer first')).status).toBe('HIDDEN')
    })

    it('停用的规则与别的租户的规则都不生效', async () => {
      const [a, b] = [await seedWorkspace('t4-rule-a', { withSite: false }), await seedWorkspace('t4-rule-b', { withSite: false })]
      const ruleId = await createRule(a, { ruleName: 'Crypto spam', keywordPattern: 'crypto', actionKind: 'HIDE_SPAM', dailyCap: '30' })
      expect((await interaction(a, 'crypto enabled')).status).toBe('HIDDEN')
      expect((await interaction(b, 'crypto other tenant')).status).toBe('DRAFTED')
      expect(await post(a.owner, { action: 'toggle_rule', ruleId, enabled: 'false' })).toEqual(OK)
      expect((await interaction(a, 'crypto disabled')).status).toBe('DRAFTED')
    })

    it('删除由互动转来的询盘不报错，互动行保留且 converted_inquiry_id 变 null', async () => {
      const ws = await seedWorkspace('t4-inq-del', { withSite: false })
      const row = await interaction(ws, 'Please call me about downlights')
      expect(await post(ws.owner, { action: 'convert_to_inquiry', interactionId: row.id })).toEqual(OK)
      const inquiry = await one<{ id: string }>('SELECT id FROM inquiry WHERE tenant_id = $1::uuid', [ws.tenantId])
      const error = await sql('DELETE FROM inquiry WHERE id = $1::uuid', [inquiry.id]).then(
        () => null,
        (e: Error) => e.message,
      )
      expect(error).toBeNull()
      expect(await countOf('inquiry', ws.tenantId)).toBe(0)
      expect(await one('SELECT tenant_id, converted_inquiry_id FROM social_interaction WHERE id = $1::uuid', [row.id])).toEqual({
        tenant_id: ws.tenantId,
        converted_inquiry_id: null,
      })
    })
  })

  // ---------------------------------------------------------------- F6 内容中心

  describe('F6 内容中心', () => {
    it('五种内容类型都能存并读回，初次保存一律是未核验的草稿', async () => {
      const ws = await seedWorkspace('t4-kinds', { withSite: false })
      const kinds = ['TECHNICAL_ARTICLE', 'APPLICATION_NOTE', 'CASE_STUDY', 'WHITEPAPER', 'FAQ_CLUSTER']
      for (const contentKind of kinds) await createArticle(ws, { contentKind, title: `Guide ${contentKind}`, bodyMarkdown: `Body of ${contentKind}` })
      const { articles } = await snapshot(ws.owner)
      expect(articles.map((a) => a.content_kind).sort()).toEqual([...kinds].sort())
      for (const a of articles) {
        expect(a).toMatchObject({ title: `Guide ${String(a.content_kind)}`, locale: 'en', status: 'DRAFT', fact_verified: false, published_at: null })
      }
    })

    it('语言可选 en 或 zh-CN，其他值拒绝且不落库', async () => {
      const ws = await seedWorkspace('t4-locale', { withSite: false })
      const id = await createArticle(ws, { title: 'Chinese buyer guide', locale: 'zh-CN' })
      expect((await articleRow(id)).locale).toBe('zh-CN')
      for (const locale of ['fr', 'xx', 'zh']) {
        expect(await post(ws.owner, { action: 'create_article', title: 'Rejected guide', summary: 'Plain guidance.', locale })).toEqual(
          refused(400, 'invalid_locale'),
        )
      }
      expect(await countOf('content_hub_article', ws.tenantId)).toBe(1)
    })

    it('内容完全相同的重复保存只有一行；正文不同则另存；别的租户不受影响', async () => {
      const [a, b] = [await seedWorkspace('t4-dup-a', { withSite: false }), await seedWorkspace('t4-dup-b', { withSite: false })]
      const fields = { action: 'create_article', contentKind: 'CASE_STUDY', title: 'Warehouse retrofit', summary: 'Plain guidance.', bodyMarkdown: 'Body one' }
      for (let i = 0; i < 3; i++) {
        expect(await post(a.owner, fields)).toEqual(OK)
        await new Promise((r) => setTimeout(r, 5))
      }
      expect(await countOf('content_hub_article', a.tenantId)).toBe(1)
      expect(await post(a.owner, { ...fields, bodyMarkdown: 'Body two' })).toEqual(OK)
      expect(await countOf('content_hub_article', a.tenantId)).toBe(2)
      expect(await post(b.owner, fields)).toEqual(OK)
      expect(await countOf('content_hub_article', b.tenantId)).toBe(1)
    })

    /** 审核被拒：响应逐项符合，且文章整行与页面数都不变 */
    async function expectReviewRefused(
      ws: Workspace,
      session: AdminSession,
      articleId: string,
      factIds: string | readonly string[] | null,
      status: number,
      code: string,
    ) {
      const before = { article: await articleRow(articleId), pages: await countOf('page', ws.tenantId) }
      const res = await post(session, { action: 'review_article_facts', articleId, ...(factIds === null ? {} : { factIds }) })
      expect(res).toEqual(refused(status, code))
      expect({ article: await articleRow(articleId), pages: await countOf('page', ws.tenantId) }).toEqual(before)
    }

    it('事实审核：没带事实或编号格式不对 → fact_evidence_required', async () => {
      const ws = await seedWorkspace('t4-fact-req')
      const id = await createArticle(ws, { title: 'Selection guide' })
      for (const factIds of [null, '', 'not-a-uuid', [ws.staffFactId, 'not-a-uuid']])
        await expectReviewRefused(ws, ws.owner, id, factIds, 400, 'fact_evidence_required')
    })

    it('事实审核：不存在、别的租户、未确认、已过期的事实 → fact_not_confirmed', async () => {
      const [ws, other] = [await seedWorkspace('t4-fact-bad'), await seedWorkspace('t4-fact-other', { withSite: false })]
      const id = await createArticle(ws, { title: 'Selection guide' })
      const draft = await draftFact(ws.owner, 'production_lines', { t: 'number', n: 6 })
      const expired = await confirmedFact(ws.owner, 'warranty_months', { t: 'number', n: 36, unit: 'months' }, '2099-01-01')
      // 状态仍是 CONFIRMED、有效期已过：到期任务还没跑到的那段时间
      await sql(`UPDATE fact SET valid_until = (now() AT TIME ZONE 'UTC')::date - 1 WHERE id = $1::uuid`, [expired])
      expect((await one('SELECT status FROM fact WHERE id = $1::uuid', [expired])).status).toBe('CONFIRMED')
      for (const bad of [randomUUID(), other.staffFactId, draft, expired]) {
        await expectReviewRefused(ws, ws.owner, id, bad, 409, 'fact_not_confirmed')
        await expectReviewRefused(ws, ws.owner, id, [ws.staffFactId, bad], 409, 'fact_not_confirmed')
      }
    })

    it('事实审核：标题、摘要、正文里所选事实支持不了的认证或数值 → unsupported_claims', async () => {
      const ws = await seedWorkspace('t4-claims')
      // 账本里有质保事实但没有选中，也不能算支持
      await warrantyFact(ws.owner)
      const cases: Fields[] = [
        { title: 'ISO 9001 factory guide' },
        { title: 'Guide with summary claim', summary: 'Backed by 36 months warranty.' },
        { title: 'Guide with body claim', bodyMarkdown: 'Our plant holds ISO 9001.' },
        { title: 'Guide with body number', bodyMarkdown: 'Every luminaire ships with 36 months warranty.' },
      ]
      for (const fields of cases) {
        await expectReviewRefused(ws, ws.owner, await createArticle(ws, fields), ws.staffFactId, 409, 'unsupported_claims')
      }
    })

    it('事实审核：选中的事实数值对不上 → unsupported_claims，对得上 → 通过', async () => {
      const ws = await seedWorkspace('t4-claim-match')
      const factId = await warrantyFact(ws.owner, 36)
      const wrong = await createArticle(ws, { title: 'Long warranty guide', bodyMarkdown: 'Every luminaire ships with 60 months warranty.' })
      await expectReviewRefused(ws, ws.owner, wrong, factId, 409, 'unsupported_claims')
      // 数字相同但说的是另一件事：质保 36 个月不能支持交期 36 个月
      const otherMatter = await createArticle(ws, { title: 'Lead time guide', bodyMarkdown: 'Plan for 36 months lead time.' })
      await expectReviewRefused(ws, ws.owner, otherMatter, factId, 409, 'unsupported_claims')
      await reviewedArticle(ws, { title: 'Real warranty guide', bodyMarkdown: 'Every luminaire ships with 36 months warranty.' }, [factId])
    })

    it('事实审核：没有站点 → site_required', async () => {
      const ws = await seedWorkspace('t4-nosite', { withSite: false })
      await expectReviewRefused(ws, ws.owner, await createArticle(ws, { title: 'Selection guide' }), ws.staffFactId, 409, 'site_required')
    })

    it('事实审核：SALES 与 VIEWER 没有发布权限 → forbidden_review_role', async () => {
      const ws = await seedWorkspace('t4-review-role')
      const id = await createArticle(ws, { title: 'Selection guide' })
      for (const session of [ws.sales, ws.viewer]) await expectReviewRefused(ws, session, id, ws.staffFactId, 403, 'forbidden_review_role')
    })

    it('事实审核成功：记下审核人与事实快照、建好站点页面、仍是草稿；重放不重复建', async () => {
      const [ws, other] = [await seedWorkspace('t4-review-ok'), await seedWorkspace('t4-review-peek', { withSite: false })]
      const warranty = await warrantyFact(ws.owner)
      const factIds = [ws.staffFactId, warranty]
      const id = await reviewedArticle(ws, { title: 'Buyer warranty handbook', summary: 'How cover works for project buyers.' }, factIds)

      const row = await articleRow(id)
      expect(row).toMatchObject({ fact_verified: true, fact_verified_by: ws.owner.userId, status: 'DRAFT', published_at: null })
      expect(row.fact_verified_at).toBeTruthy()
      expect(row.site_page_id).toBeTruthy()
      const page = await one('SELECT site_id, route, draft_data FROM page WHERE tenant_id = $1::uuid AND id = $2::uuid', [ws.tenantId, row.site_page_id])
      expect(page).toMatchObject({ site_id: ws.siteId, route: `/resources/${String(row.slug)}` })
      expect(JSON.stringify(page.draft_data)).toContain('Buyer warranty handbook')

      const evidence = () =>
        sql(
          'SELECT fact_id, attribute_key, value_snapshot FROM content_article_fact WHERE tenant_id = $1::uuid AND article_id = $2::uuid ORDER BY attribute_key',
          [ws.tenantId, id],
        )
      const expected = [
        { fact_id: ws.staffFactId, attribute_key: 'employee_count', value_snapshot: { t: 'number', n: 185 } },
        { fact_id: warranty, attribute_key: 'warranty_months', value_snapshot: { t: 'number', n: 36, unit: 'months' } },
      ]
      expect(await evidence()).toEqual(expected)

      const pages = await countOf('page', ws.tenantId)
      await post(ws.owner, { action: 'review_article_facts', articleId: id, factIds })
      expect(await countOf('page', ws.tenantId)).toBe(pages)
      expect(await evidence()).toEqual(expected)

      // 行级安全：不带租户条件的查询，本租户看得到自己的两行，别的租户一行也看不到
      const visibleTo = (s: AdminSession) =>
        db.asTenant({ tenantId: s.tenantId, userId: s.userId, actor: 'MEMBER', readOnly: true }, async (tx) =>
          Number((await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM content_article_fact')).rows[0]?.n),
        )
      expect(await visibleTo(ws.owner)).toBe(2)
      expect(await visibleTo(other.owner)).toBe(0)
    })

    async function expectPublishRefused(session: AdminSession, articleId: string, status: number, code: string, extra: Fields = {}) {
      const before = await articleRow(articleId)
      expect(await post(session, { action: 'review_publish_article', articleId, ...extra })).toEqual(refused(status, code))
      expect(await articleRow(articleId)).toEqual(before)
    }

    it('发布文章：没做过事实审核时，勾选 confirmFactVerified 也不行 → fact_review_required', async () => {
      const ws = await seedWorkspace('t4-pub-noreview')
      const id = await createArticle(ws, { title: 'Selection guide' })
      await publishSite(ws)
      await expectPublishRefused(ws.owner, id, 409, 'fact_review_required')
      await expectPublishRefused(ws.owner, id, 409, 'fact_review_required', { confirmFactVerified: 'true' })
    })

    it('发布文章：线上版本里没有这篇（普通首页发布也不夹带草稿文章） → article_release_required；内容中心真实发布之后 → PUBLISHED 并记下线上版本', async () => {
      const ws = await seedWorkspace('t4-pub-ok')
      const id = await reviewedArticle(ws, { title: 'Selection guide' }, [ws.staffFactId])
      const articleRoute = `/resources/${String((await articleRow(id)).slug)}`
      await expectPublishRefused(ws.owner, id, 409, 'article_release_required', { confirmFactVerified: 'true' })

      const homeReleaseId = await publishSite(ws)
      expect(await releaseRoutes(homeReleaseId)).not.toContain(articleRoute)
      expect((await articleRow(id)).status).toBe('DRAFT')
      await expectPublishRefused(ws.owner, id, 409, 'article_release_required')
      for (const session of [ws.sales, ws.viewer]) await expectPublishRefused(session, id, 403, 'forbidden_review_role')

      expect(await post(ws.owner, { action: 'one_click_publish_article', articleId: id })).toEqual(OK)
      const published = await articleRow(id)
      const releaseId = String(published.published_release_id)
      expect(await releaseRoutes(releaseId)).toContain(articleRoute)
      expect(published).toMatchObject({ status: 'PUBLISHED', fact_verified: true, published_release_id: releaseId })
      expect(published.published_at).toBeTruthy()

      expect(await post(ws.owner, { action: 'review_publish_article', articleId: id })).toEqual(OK)
      expect(await articleRow(id)).toMatchObject({ status: 'PUBLISHED', published_release_id: releaseId, published_at: published.published_at })
    })

    it('发布文章：审核之前就在线的旧版本不算数 → article_release_required', async () => {
      const ws = await seedWorkspace('t4-pub-old')
      await publishSite(ws)
      const id = await reviewedArticle(ws, { title: 'Selection guide' })
      await expectPublishRefused(ws.owner, id, 409, 'article_release_required')
    })

    it('发布文章：审核过的事实后来被替代 → fact_evidence_stale', async () => {
      const ws = await seedWorkspace('t4-pub-stale')
      const factId = await warrantyFact(ws.owner, 36)
      const id = await reviewedArticle(ws, { title: 'Warranty guide' }, [factId])
      await publishSite(ws)
      await warrantyFact(ws.owner, 24)
      expect((await one('SELECT status FROM fact WHERE id = $1::uuid', [factId])).status).toBe('SUPERSEDED')
      await expectPublishRefused(ws.owner, id, 409, 'fact_evidence_stale')
    })

    const leadCounts = async (ws: Workspace, articleId: string) => ({
      inquiries: await countOf('inquiry', ws.tenantId),
      captures: await countOf('content_gated_lead_capture', ws.tenantId),
      counter: Number((await articleRow(articleId)).lead_capture_count),
    })
    const NO_LEADS = { inquiries: 0, captures: 0, counter: 0 }

    it('留资：非门禁文章与未发布文章都拒绝，零询盘零留资', async () => {
      const ws = await seedWorkspace('t4-lead-early')
      const releaseId = await publishSite(ws)
      const open = await createArticle(ws, { title: 'Open guide', gatedDownload: 'false' })
      const gated = await createArticle(ws, { title: 'Gated guide', contentKind: 'WHITEPAPER', gatedDownload: 'true' })
      const lead = { action: 'capture_article_lead', buyerEmail: 'lars@nordic.example', releaseId }
      expect(await post(ws.owner, { ...lead, articleId: open })).toEqual(refused(400, 'article_not_gated'))
      expect(await post(ws.owner, { ...lead, articleId: gated })).toEqual(refused(409, 'article_not_published'))
      expect(await leadCounts(ws, open)).toEqual(NO_LEADS)
      expect(await leadCounts(ws, gated)).toEqual(NO_LEADS)
    })

    it('留资：必须带当前线上版本；同一邮箱重放多次只有一条询盘、一条留资、计数 1', async () => {
      const [ws, other] = [await seedWorkspace('t4-lead-ok'), await seedWorkspace('t4-lead-foreign')]
      const foreignRelease = await publishSite(other)
      const id = await reviewedArticle(ws, { title: 'Gated guide', contentKind: 'WHITEPAPER', gatedDownload: 'true' })
      const oldRelease = await publishSite(ws)
      expect(await post(ws.owner, { action: 'one_click_publish_article', articleId: id })).toEqual(OK)
      const releaseId = String((await articleRow(id)).published_release_id)
      const lead = { action: 'capture_article_lead', articleId: id, buyerEmail: 'lars@nordic.example', buyerName: 'Lars Buyer' }

      expect(await post(ws.owner, lead)).toEqual(refused(400, 'invalid_release_id'))
      expect(await post(ws.owner, { ...lead, releaseId: 'not-a-uuid' })).toEqual(refused(400, 'invalid_release_id'))
      for (const wrong of [oldRelease, foreignRelease, randomUUID()]) {
        expect(await post(ws.owner, { ...lead, releaseId: wrong })).toEqual(refused(409, 'article_not_in_release'))
      }
      expect(await leadCounts(ws, id)).toEqual(NO_LEADS)

      expect(await post(ws.owner, { ...lead, releaseId })).toEqual(OK)
      expect(await post(ws.owner, { ...lead, releaseId })).toEqual(OK)
      expect(await post(ws.owner, { ...lead, releaseId, buyerEmail: ' Lars@Nordic.Example ' })).toEqual(OK)
      expect(await leadCounts(ws, id)).toEqual({ inquiries: 1, captures: 1, counter: 1 })
      const capture = await one('SELECT release_id, buyer_email_norm, inquiry_id FROM content_gated_lead_capture WHERE tenant_id = $1::uuid', [ws.tenantId])
      const inquiry = await one<{ id: string }>('SELECT id FROM inquiry WHERE tenant_id = $1::uuid', [ws.tenantId])
      expect(capture).toEqual({ release_id: releaseId, buyer_email_norm: 'lars@nordic.example', inquiry_id: inquiry.id })

      expect(await post(ws.owner, { ...lead, releaseId, buyerEmail: 'second@nordic.example' })).toEqual(OK)
      expect(await leadCounts(ws, id)).toEqual({ inquiries: 2, captures: 2, counter: 2 })
    })

    it('数据库约束：没有审核或没有线上版本依据，直接改成 PUBLISHED 会被拒绝', async () => {
      const ws = await seedWorkspace('t4-db-guard', { withSite: false })
      const id = await createArticle(ws, { title: 'Selection guide' })
      const before = await articleRow(id)
      const codeOf = (assignments: string) =>
        sql(`UPDATE content_hub_article SET ${assignments} WHERE id = $1::uuid`, [id]).then(
          () => 'accepted',
          (e: { code?: string }) => e.code,
        )
      expect(await codeOf(`status = 'PUBLISHED'`)).toBe('23514')
      expect(await codeOf(`status = 'PUBLISHED', published_at = now()`)).toBe('23514')
      expect(
        await codeOf(`status = 'PUBLISHED', published_at = now(), fact_verified = true, fact_verified_at = now(), fact_verified_by = '${ws.owner.userId}'`),
      ).toBe('23514')
      expect(await articleRow(id)).toEqual(before)
    })
  })

  // ---------------------------------------------------------------- F8 活动

  describe('F8 活动', () => {
    it.each([
      ['campaignType', 'invalid_campaign_type'],
      ['objective', 'invalid_campaign_objective'],
    ])('新建活动：%s 缺失、空白、未知 → %s，零行', async (field, code) => {
      const ws = await seedWorkspace('t4-camp-bad', { withSite: false })
      const { [field]: _omitted, ...missing } = CAMPAIGN
      expect(await post(ws.owner, missing)).toEqual(refused(400, code))
      for (const value of ['', '   ', 'SOMETHING_ELSE']) expect(await post(ws.owner, { ...CAMPAIGN, [field]: value })).toEqual(refused(400, code))
      expect(await countOf('marketing_campaign', ws.tenantId)).toBe(0)
    })

    it('新建活动：合法输入存成草稿', async () => {
      const ws = await seedWorkspace('t4-camp-ok', { withSite: false })
      expect(await post(ws.owner, CAMPAIGN)).toEqual(OK)
      expect((await snapshot(ws.owner)).campaigns).toMatchObject([
        { status: 'DRAFT', campaign_type: 'PAID_SOCIAL', objective: 'SAMPLE_REQUEST', start_date: '2027-07-01', end_date: '2027-07-31' },
      ])
    })

    const createLanding = (session: AdminSession, campaignId: string) => post(session, { action: 'create_campaign_landing', campaignId })
    const setStatus = (session: AdminSession, campaignId: string, status: string) => post(session, { action: 'update_campaign_status', campaignId, status })

    it('落地页：建站点页面 /lp/<slug> 并关联活动；重复 → landing_exists；没有站点 → site_required', async () => {
      const [ws, bare] = [await seedWorkspace('t4-lp'), await seedWorkspace('t4-lp-bare', { withSite: false })]
      const campaign = await createCampaign(ws, 'landing-campaign')
      expect(await createLanding(ws.owner, campaign.id)).toEqual(OK)
      const row = await campaignRow(campaign.id)
      expect(row.landing_page_id).toBeTruthy()
      expect(await one('SELECT site_id, route FROM page WHERE tenant_id = $1::uuid AND id = $2::uuid', [ws.tenantId, row.landing_page_id])).toEqual({
        site_id: ws.siteId,
        route: `/lp/${campaign.slug}`,
      })
      const pages = await countOf('page', ws.tenantId)
      expect(await createLanding(ws.owner, campaign.id)).toEqual(refused(409, 'landing_exists'))
      expect(await countOf('page', ws.tenantId)).toBe(pages)
      expect((await campaignRow(campaign.id)).landing_page_id).toBe(row.landing_page_id)

      const orphan = await createCampaign(bare, 'no-site-campaign')
      const before = await campaignRow(orphan.id)
      expect(await createLanding(bare.owner, orphan.id)).toEqual(refused(409, 'site_required'))
      expect(await campaignRow(orphan.id)).toEqual(before)
    })

    it('启用活动：线上版本里没有落地页 → landing_release_required；真实发布后 → ACTIVE 并记下版本；可暂停', async () => {
      const ws = await seedWorkspace('t4-activate')
      const campaign = await createCampaign(ws, 'activation-campaign')
      const refuse = async () => {
        const before = await campaignRow(campaign.id)
        expect(before.status).toBe('DRAFT')
        expect(await setStatus(ws.owner, campaign.id, 'ACTIVE')).toEqual(refused(409, 'landing_release_required'))
        expect(await campaignRow(campaign.id)).toEqual(before)
      }
      await publishSite(ws)
      await refuse() // 站点在线，但还没有落地页
      expect(await createLanding(ws.owner, campaign.id)).toEqual(OK)
      await refuse() // 有落地页，但只在草稿里

      const releaseId = await publishSite(ws)
      expect(await releaseRoutes(releaseId)).toContain(`/lp/${campaign.slug}`)
      for (const session of [ws.sales, ws.viewer]) {
        expect(await setStatus(session, campaign.id, 'ACTIVE')).toEqual(refused(403, 'forbidden_campaign_role'))
        expect((await campaignRow(campaign.id)).status).toBe('DRAFT')
      }
      expect(await setStatus(ws.owner, campaign.id, 'ACTIVE')).toEqual(OK)
      expect(await campaignRow(campaign.id)).toMatchObject({ status: 'ACTIVE', activated_release_id: releaseId })
      expect(await setStatus(ws.owner, campaign.id, 'PAUSED')).toEqual(OK)
      expect((await campaignRow(campaign.id)).status).toBe('PAUSED')
    })

    it('启用活动：类型、目标、日期缺失的旧行 → campaign_incomplete，仍是草稿', async () => {
      const ws = await seedWorkspace('t4-incomplete')
      const campaign = await createCampaign(ws, 'legacy-campaign')
      expect(await createLanding(ws.owner, campaign.id)).toEqual(OK)
      await publishSite(ws)
      const complete = await campaignRow(campaign.id)
      for (const column of ['start_date', 'end_date', 'campaign_type', 'objective']) {
        const cleared = await sql(`UPDATE marketing_campaign SET ${column} = NULL WHERE id = $1::uuid`, [campaign.id]).then(
          () => 'cleared',
          (e: { code?: string }) => e.code,
        )
        // 类型与目标：要么库里不允许缺失（23502，旧行不可能存在），要么启用时被挡下
        if (cleared === '23502' && (column === 'campaign_type' || column === 'objective')) continue
        expect(cleared, column).toBe('cleared')
        expect(await setStatus(ws.owner, campaign.id, 'ACTIVE'), column).toEqual(refused(409, 'campaign_incomplete'))
        expect((await campaignRow(campaign.id)).status, column).toBe('DRAFT')
        await sql(`UPDATE marketing_campaign SET ${column} = $2 WHERE id = $1::uuid`, [campaign.id, complete[column]])
      }
      expect(await setStatus(ws.owner, campaign.id, 'ACTIVE')).toEqual(OK)
    })

    it('询盘按落地页路径归因到活动，排除测试、垃圾、别的租户与相似路径', async () => {
      const [ws, other] = [await seedWorkspace('t4-attr', { withSite: false }), await seedWorkspace('t4-attr-other', { withSite: false })]
      const a = await createCampaign(ws, 'campaign-a')
      const b = await createCampaign(ws, 'campaign-b')
      const base = `https://${ws.hostname}`
      await insertInquiry(ws.tenantId, `${base}/en/lp/${a.slug}?utm_source=linkedin`)
      await insertInquiry(ws.tenantId, `${base}/lp/${a.slug}`, { isTest: true })
      await insertInquiry(ws.tenantId, `${base}/lp/${a.slug}`, { status: 'SPAM' })
      await insertInquiry(ws.tenantId, `${base}/lp/${a.slug}-extra`)
      await insertInquiry(ws.tenantId, `${base}/contact?next=/lp/${a.slug}`)
      await insertInquiry(ws.tenantId, null)
      await insertInquiry(other.tenantId, `${base}/lp/${a.slug}`)
      expect(await metrics(ws, a.id)).toEqual(both({ visits: null, inquiries: 1, won: 0 }))
      expect(await metrics(ws, b.id)).toEqual(both({ visits: null, inquiries: 0, won: 0 }))

      await insertInquiry(ws.tenantId, `${base}/lp/${a.slug}`)
      expect(await metrics(ws, a.id)).toEqual(both({ visits: null, inquiries: 2, won: 0 }))
    })

    it('成交数只算归因到该活动、且阶段为 WON 的商机', async () => {
      const ws = await seedWorkspace('t4-won', { withSite: false })
      const a = await createCampaign(ws, 'campaign-a')
      const b = await createCampaign(ws, 'campaign-b')
      const wonInquiry = await insertInquiry(ws.tenantId, `https://${ws.hostname}/lp/${a.slug}`)
      const openInquiry = await insertInquiry(ws.tenantId, `https://${ws.hostname}/lp/${a.slug}`)
      const unrelated = await insertInquiry(ws.tenantId, `https://${ws.hostname}/contact`)
      await insertDeal(ws.tenantId, 'WON', wonInquiry)
      await insertDeal(ws.tenantId, 'NEGOTIATING', openInquiry)
      await insertDeal(ws.tenantId, 'WON', unrelated)
      await insertDeal(ws.tenantId, 'WON', null)
      expect(await metrics(ws, a.id)).toEqual(both({ visits: null, inquiries: 2, won: 1 }))
      expect(await metrics(ws, b.id)).toEqual(both({ visits: null, inquiries: 0, won: 0 }))
    })

    it('没有任何站点统计事件时访问数是 null；有了统计之后按落地页计数，没人访问的是 0', async () => {
      const [ws, other] = [await seedWorkspace('t4-visits', { withSite: false }), await seedWorkspace('t4-visits-other', { withSite: false })]
      const a = await createCampaign(ws, 'campaign-a')
      const b = await createCampaign(ws, 'campaign-b')
      await insertPageView(other.tenantId, `/lp/${a.slug}`)
      expect(await metrics(ws, a.id)).toEqual(both({ visits: null, inquiries: 0, won: 0 }))
      await insertPageView(ws.tenantId, `/lp/${a.slug}`)
      expect(await metrics(ws, a.id)).toEqual(both({ visits: 1, inquiries: 0, won: 0 }))
      expect(await metrics(ws, b.id)).toEqual(both({ visits: 0, inquiries: 0, won: 0 }))
    })
  })

  // ---------------------------------------------------------------- 租户隔离

  it('租户隔离：租户 B 操作租户 A 的文章与活动一律 404，A 的数据零改动', async () => {
    const [a, b] = [await seedWorkspace('t4-iso-a'), await seedWorkspace('t4-iso-b')]
    const articleId = await createArticle(a, { title: 'Gated guide', contentKind: 'WHITEPAPER', gatedDownload: 'true' })
    const campaign = await createCampaign(a, 'tenant-a-campaign')
    const releaseId = await publishSite(a)
    await publishSite(b)

    const state = async () => ({
      article: await articleRow(articleId),
      campaign: await campaignRow(campaign.id),
      pages: [await countOf('page', a.tenantId), await countOf('page', b.tenantId)],
      inquiries: [await countOf('inquiry', a.tenantId), await countOf('inquiry', b.tenantId)],
      captures: [await countOf('content_gated_lead_capture', a.tenantId), await countOf('content_gated_lead_capture', b.tenantId)],
    })
    const before = await state()
    const attempts: [Fields, string][] = [
      [{ action: 'review_article_facts', articleId, factIds: b.staffFactId }, 'article_not_found'],
      [{ action: 'review_publish_article', articleId, confirmFactVerified: 'true' }, 'article_not_found'],
      [{ action: 'capture_article_lead', articleId, buyerEmail: 'lars@nordic.example', releaseId }, 'article_not_found'],
      [{ action: 'create_campaign_landing', campaignId: campaign.id }, 'campaign_not_found'],
      [{ action: 'update_campaign_status', campaignId: campaign.id, status: 'ACTIVE' }, 'campaign_not_found'],
      [{ action: 'update_campaign_status', campaignId: campaign.id, status: 'PAUSED' }, 'campaign_not_found'],
    ]
    const results: unknown[] = []
    for (const [fields] of attempts) results.push({ action: fields.action, ...(await post(b.owner, fields)) })
    expect(results).toEqual(attempts.map(([fields, code]) => ({ action: fields.action, status: 404, code })))
    expect(await state()).toEqual(before)
  })
})
