// H5-04 / H5-05: an article that ranks itself or names another brand is refused; a link with a scheme other than http, https,
// mailto or tel is not published automatically and holds an automatic reply. Real route handlers, real migrations, `admin` database entry.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { createPgDatabaseRepositories } from '../../../packages/db-repositories/src/index.ts'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { POST as interactions } from '@/app/api/r3/interactions/route'
import { POST as marketing } from '@/app/api/r3/marketing/route'

const ORIGIN = 'https://admin.neutral-host.test'
const ROOT = 'merchants.test-root.com'

describe('rankings, brand comparisons and link schemes in text for buyers', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let seq = 0

  const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const one = async (text: string, params: unknown[] = []) => String((await sql<{ id: string }>(text, params))[0]?.id)

  async function workspace(): Promise<AdminSession> {
    const slug = `h5-links-${++seq}`
    const tenantId = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id::text AS id`,
      [slug],
    )
    const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id::text AS id', [`o@${slug}.test`])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
    await sql("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en'])", [tenantId])
    // custom domains need approved enterprise verification (T1)
    await sql(
      `INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address, submitted_at, decided_at, approved_at)
       VALUES ($1, 'APPROVED', 'MY', $2, 'Factory', 'Rep', 'Addr', now(), now(), now())`,
      [tenantId, `REG-${slug}`],
    )
    await sql("UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now() WHERE id = $1", [tenantId])
    return { tenantId, userId }
  }

  async function confirmedFact(s: AdminSession, attributeKey: string, value: unknown): Promise<string> {
    const repos = createPgDatabaseRepositories(db)
    const draft = await repos.createDraftFactInDb({
      tenantId: s.tenantId,
      userId: s.userId,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey,
      origin: 'OWNER_INPUT',
      value,
    } as Parameters<typeof repos.createDraftFactInDb>[0])
    return (await repos.confirmFactInDb({ tenantId: s.tenantId, actor: { type: 'USER', id: s.userId }, factId: draft.id })).confirmed.id
  }

  async function post(route: typeof marketing, s: AdminSession, fields: Record<string, string>) {
    mocks.session.mockResolvedValue(s)
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) form.set(k, v)
    const res = await route(new Request(`${ORIGIN}/api/x`, { method: 'POST', headers: { origin: ORIGIN, accept: 'application/json' }, body: form }))
    const text = await res.text()
    return { status: res.status, body: (text.startsWith('{') ? JSON.parse(text) : {}) as { code?: string; claims?: string[] } }
  }

  async function article(s: AdminSession, bodyMarkdown: string): Promise<string> {
    const title = `Selection guide ${++seq}`
    expect((await post(marketing, s, { action: 'create_article', title, summary: 'Plain guidance for project buyers.', bodyMarkdown })).status).toBeLessThan(
      400,
    )
    return one('SELECT id::text AS id FROM content_hub_article WHERE tenant_id = $1 AND title = $2', [s.tenantId, title])
  }
  const pageOf = async (articleId: string) =>
    (await sql<{ page: string | null }>('SELECT site_page_id::text AS page FROM content_hub_article WHERE id = $1::uuid', [articleId]))[0]?.page ?? null

  async function autoReply(s: AdminSession, replyTemplate: string, times = 1) {
    expect((await post(interactions, s, { action: 'update_autoreply_grant', standingGrantActive: 'true' })).status).toBe(200)
    const rule = { action: 'create_rule', ruleName: 'Hygiene', keywordPattern: 'hygiene', actionKind: 'AUTO_REPLY_FAQ', faqCategory: 'GENERAL_FAQ' }
    expect((await post(interactions, s, { ...rule, replyTemplate })).status).toBe(200)
    for (let i = 0; i < times; i++) {
      const sent = await post(interactions, s, {
        action: 'create_interaction',
        platform: 'FACEBOOK',
        interactionKind: 'COMMENT',
        senderDisplayName: 'Buyer',
        bodyText: 'Tell me about hygiene please',
      })
      expect(sent.status).toBe(200)
    }
    return sql<{ status: string; auto_replied: boolean; approved: boolean; draft: string }>(
      `SELECT status, auto_replied, approved_at IS NOT NULL AS approved, ai_reply_draft AS draft
         FROM social_interaction WHERE tenant_id = $1 ORDER BY received_at, id`,
      [s.tenantId],
    )
  }

  beforeAll(async () => {
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', ROOT)
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
  }, 180_000)
  beforeEach(() => {
    mocks.getDb.mockResolvedValue(db)
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  const reasonOf = async (articleId: string) =>
    (await sql<{ reason: string | null }>('SELECT auto_publish_blocked_reason AS reason FROM content_hub_article WHERE id = $1::uuid', [articleId]))[0]?.reason

  describe('articles', () => {
    it.each(['We are the number one LED maker in the world.', 'We make the best panels, better than Philips.', '我们的面板比飞利浦更好。'])(
      'refuses the review of “%s” and makes no page',
      async (body) => {
        const s = await workspace()
        const staff = await confirmedFact(s, 'employee_count', { t: 'number', n: 180 })
        const articleId = await article(s, body)
        const out = await post(marketing, s, { action: 'review_article_facts', articleId, factIds: staff })
        expect({ status: out.status, code: out.body.code }).toEqual({ status: 409, code: 'unsupported_claims' })
        expect(await pageOf(articleId)).toBeNull()
      },
    )

    it('keeps an article with such a link as a draft in full-auto mode', async () => {
      const s = await workspace()
      const staff = await confirmedFact(s, 'employee_count', { t: 'number', n: 180 })
      // warm-up: full-auto and its standing grant are on, four articles are confirmed by hand
      const policy = { action: 'update_content_policy', publishMode: 'FULL_AUTO', monthlyCap: '20', standingGrantActive: 'true' }
      expect((await post(marketing, s, policy)).status).toBeLessThan(400)
      for (const topic of [
        'Acoustic baffle suspension spacing and glare control in open offices',
        'Pharmaceutical cleanroom teardown cleaning protocol for flush ceiling fittings',
        'Coastal pier bracket galvanic isolation and salt fog rinse schedule',
        'Gallery conservation track spotlight shutter adjustment and filtration',
      ]) {
        await post(marketing, s, { action: 'create_article', title: topic, summary: `${topic}.`, bodyMarkdown: `${topic}: field notes.` })
        const warm = await one('SELECT id::text AS id FROM content_hub_article WHERE tenant_id = $1 AND title = $2', [s.tenantId, topic])
        expect((await post(marketing, s, { action: 'one_click_publish_article', articleId: warm, factIds: staff })).status).toBeLessThan(400)
      }
      const title = `Full auto ${++seq}`
      await post(marketing, s, {
        action: 'create_article',
        title,
        summary: 'Plain guidance for project buyers.',
        bodyMarkdown: 'Read [this](javascript:alert(1)) before ordering.',
        factIds: staff,
      })
      const id = await one('SELECT id::text AS id FROM content_hub_article WHERE tenant_id = $1 AND title = $2', [s.tenantId, title])
      expect(await reasonOf(id)).toBe('unsafe_link')
      expect(await pageOf(id)).toBeNull()
    })

    it('accepts web, mail and phone links', async () => {
      const s = await workspace()
      const staff = await confirmedFact(s, 'employee_count', { t: 'number', n: 180 })
      const articleId = await article(s, 'Best regards. [Mail](mailto:a@maple.example), [call](tel:+60355550142), [page](/products).')
      const out = await post(marketing, s, { action: 'review_article_facts', articleId, factIds: staff })
      expect({ status: out.status, code: out.body.code }).toEqual({ status: 303, code: undefined })
    })
  })

  describe('automatic social replies', () => {
    it.each(['Click javascript:alert(1) for the catalogue.', 'Open data:text/html;base64,PHNjcmlwdD4= please.'])(
      'holds “%s” with the scheme as the reason',
      async (template) => {
        const s = await workspace()
        expect(await autoReply(s, template)).toEqual([{ status: 'DRAFTED', auto_replied: false, approved: false, draft: template }])
        const [row] = await sql<{ note: string }>('SELECT dm_policy_note AS note FROM social_interaction WHERE tenant_id = $1', [s.tenantId])
        expect(row?.note).toMatch(/only http, https, mailto and tel links/)
      },
    )
  })
})
