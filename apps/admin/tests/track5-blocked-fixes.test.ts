// Track 5 regressions reproduced against #1867: real migrations, the real `admin` database entry, and the actual route handlers.
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))

import { GET, POST } from '@/app/api/r3r4/growth/route'
import { requiredBlockIdsOf } from '@/app/editor/demo-page'
import { toPuckData } from '@/editor/puck-data'
import { runPublishRelease } from '@/server/editor-publish'
import { createHomeDraft, saveDraft } from '@/server/pages'
import { loadG5SearchWorkspace } from '@/server/r3r4-growth-store'

type Row = Record<string, unknown>
type Fields = Record<string, string | readonly string[]>
interface Workspace {
  readonly tenantId: string
  readonly userId: string
  readonly showId: string
}

const ORIGIN = 'https://admin.neutral-host.test'

function homePage(factId: string): PageData {
  return {
    root: { props: { title: 'Export Home', description: 'Industrial lighting manufacturer' } },
    content: [
      { type: 'Hero', props: { id: 'hero', _v: 1, headline: 'Export Home', subheadline: 'Industrial lighting', media: { kind: 'none' }, align: 'start' } },
      { type: 'FactoryStats', props: { id: 'stats', _v: 1, title: 'Factory', items: [{ label: 'Team', value: { $fact: factId } }] } },
      {
        type: 'InquiryForm',
        props: {
          id: 'form',
          _v: 1,
          title: 'Request a quote',
          extraFields: ['company', 'country'],
          submitLabel: 'Send',
          consentText: 'We use your contact details only to reply to your inquiry.',
          successMessage: 'Thank you.',
        },
      },
    ],
  }
}

describe('Track 5 blocked fixes (admin entry)', () => {
  let tdb: TestDb
  let db: Db
  let staticRoot = ''
  let a: Workspace
  let b: Workspace

  async function sql<T extends Row = Row>(text: string, params: readonly unknown[] = []): Promise<T[]> {
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  }
  const id = async (text: string, params: readonly unknown[] = []): Promise<string> => String((await sql<{ id: string }>(text, params))[0]?.id)
  const count = async (table: string, ws: Workspace): Promise<number> =>
    Number((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1::uuid`, [ws.tenantId]))[0]?.n)

  async function seed(slug: string): Promise<Workspace> {
    const tenantId = await id(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'Track Five Co Ltd', '增长验收有限公司', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug],
    )
    const userId = await id("INSERT INTO user_account (email, display_name) VALUES ($1, 'Owner') RETURNING id", [`owner@${slug}.test`])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
    const showId = await id(
      "INSERT INTO trade_show_event (tenant_id, show_name, city_country, booth_no, checkin_slug) VALUES ($1, 'Fair', 'Berlin DE', 'A1', 'fair') RETURNING id",
      [tenantId],
    )
    return { tenantId, userId, showId }
  }

  async function post(ws: Workspace, fields: Fields): Promise<{ status: number; body: Row }> {
    mocks.session.mockResolvedValue({ tenantId: ws.tenantId, userId: ws.userId })
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) for (const item of typeof v === 'string' ? [v] : v) form.append(k, item)
    const res = await POST(new Request(`${ORIGIN}/api/r3r4/growth`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
    return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? ((await res.json()) as Row) : {} }
  }
  const exportWith = (key: string, dataset: string): Promise<Response> =>
    GET(new Request(`${ORIGIN}/api/r3r4/growth?export=${dataset}`, { headers: { authorization: `Bearer ${key}` } }))

  const lead = (ws: Workspace, email: string, extra: Fields = {}): Fields => ({
    action: 'create_show_lead',
    showId: ws.showId,
    buyerName: 'Anna Buyer',
    buyerCompany: 'Buyer GmbH',
    buyerEmail: email,
    sourceMethod: 'BOOTH_QR',
    ...extra,
  })
  const optedIn = { buyerCountry: 'DE', countryVerified: 'true', outreachConsent: 'true' }

  async function activate(ws: Workspace, audienceSource: string): Promise<{ status: number; row: Row }> {
    const sequenceName = `${audienceSource} ${Math.random()}`
    await post(ws, { action: 'create_sequence', sequenceName, audienceSource, firstMessageDraft: 'Hello, following up on your request.' })
    const sequenceId = await id('SELECT id FROM outreach_sequence WHERE sequence_name = $1', [sequenceName])
    await post(ws, { action: 'approve_sequence_first_message', sequenceId, confirmFirstMessageApproved: 'true' })
    const { status } = await post(ws, { action: 'toggle_sequence', sequenceId, status: 'ACTIVE' })
    return { status, row: (await sql('SELECT status, enrolled_count, eligible_contacts_count FROM outreach_sequence WHERE id = $1', [sequenceId]))[0] ?? {} }
  }

  beforeAll(async () => {
    process.env.FIELD_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64') // webhook signing secrets are stored encrypted
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    mocks.getDb.mockResolvedValue(db)
    staticRoot = await mkdtemp(path.join(os.tmpdir(), 'track5-static-'))
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    a = await seed('t5-fix-a')
    b = await seed('t5-fix-b')
  }, 90_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb.close()
    await rm(staticRoot, { recursive: true, force: true })
  })

  describe('F7 eligibility', () => {
    const inquiry = (ws: Workspace, email: string, subject: string): Promise<string> =>
      id(
        "INSERT INTO inquiry (tenant_id, channel, buyer_name, buyer_email, buyer_country, subject, message) VALUES ($1, 'WEB_FORM', 'Buyer', $2, 'DE', $3, 'hello') RETURNING id",
        [ws.tenantId, email, subject],
      )
    async function capture(ws: Workspace, email: string): Promise<void> {
      const inquiryId = await inquiry(ws, email, '[Gated Content] Guide')
      const articleId = await id(
        `INSERT INTO content_hub_article (tenant_id, content_kind, slug, title, summary, body_markdown, gated_download)
         VALUES ($1, 'WHITEPAPER', $2, 'Guide', 's', 'b', true) RETURNING id`,
        [ws.tenantId, `g-${email.split('@')[0]}`],
      )
      await sql('INSERT INTO content_gated_lead_capture (tenant_id, article_id, buyer_email_norm, inquiry_id) VALUES ($1, $2, $3, $4)', [
        ws.tenantId,
        articleId,
        email,
        inquiryId,
      ])
    }

    it('a web form with a matching subject but no capture and no opt-in cannot activate', async () => {
      const ws = await seed('t5-f7-prefix')
      await inquiry(ws, 'stranger@example.test', '[Gated Content] Guide')
      expect(await activate(ws, 'GATED_WHITEPAPER_LEADS')).toEqual({ status: 422, row: { status: 'DRAFT', enrolled_count: 0, eligible_contacts_count: 0 } })
    })

    it('a real gated capture without outreach opt-in cannot activate; with an opt-in it can', async () => {
      const ws = await seed('t5-f7-capture')
      await capture(ws, 'reader@example.test')
      expect((await activate(ws, 'GATED_WHITEPAPER_LEADS')).status).toBe(422)
      expect((await post(ws, lead(ws, 'reader@example.test', optedIn))).status).toBe(303)
      expect(await activate(ws, 'GATED_WHITEPAPER_LEADS')).toEqual({ status: 303, row: { status: 'ACTIVE', enrolled_count: 1, eligible_contacts_count: 1 } })
    })

    it('an existing buyer with a sent quote but no opt-in cannot activate', async () => {
      const ws = await seed('t5-f7-buyer')
      const inquiryId = await inquiry(ws, 'customer@example.test', 'RFQ')
      await sql("INSERT INTO quote (tenant_id, inquiry_id, kind, status, currency) VALUES ($1, $2, 'QUOTE', 'DRAFT', 'USD')", [ws.tenantId, inquiryId])
      await tdb.admin.transaction(async (tx) => {
        await tx.query('ALTER TABLE quote DISABLE TRIGGER USER')
        await tx.query('SET LOCAL ROLE app_platform')
        await tx.query(
          "UPDATE quote SET status = 'SENT', number_seq = 1, number_year = 2026, approved_by = $2, sent_at = now(), valid_until = current_date + 30 WHERE tenant_id = $1",
          [ws.tenantId, ws.userId],
        )
        await tx.query('RESET ROLE')
        await tx.query('ALTER TABLE quote ENABLE TRIGGER USER')
      })
      expect((await activate(ws, 'EXISTING_BUYERS')).status).toBe(422)
    })

    it('unsubscribed contacts are neither counted nor enrolled', async () => {
      const ws = await seed('t5-f7-suppressed')
      await post(ws, lead(ws, 'yes@example.test', optedIn))
      await post(ws, lead(ws, 'gone@example.test', optedIn))
      await sql("INSERT INTO suppression_list (tenant_id, email, reason) VALUES ($1, 'gone@example.test', 'UNSUBSCRIBE')", [ws.tenantId])
      expect(await activate(ws, 'TRADE_SHOW_OPTIN')).toEqual({ status: 303, row: { status: 'ACTIVE', enrolled_count: 1, eligible_contacts_count: 1 } })
    })
  })

  describe('D6 capture retry', () => {
    it('the same capture submitted twice stays one lead, one inquiry, count 1; another source is a new record', async () => {
      const ws = await seed('t5-d6')
      const form = lead(ws, 'retry@example.test')
      expect((await post(ws, form)).status).toBe(303)
      expect((await post(ws, form)).status).toBe(303)
      const state = async () => [
        await count('trade_show_lead', ws),
        await count('inquiry', ws),
        Number((await sql('SELECT leads_count FROM trade_show_event WHERE id = $1', [ws.showId]))[0]?.leads_count),
      ]
      expect(await state()).toEqual([1, 1, 1])
      expect((await post(ws, { ...form, sourceMethod: 'MANUAL_IMPORT' })).status).toBe(303)
      expect(await state()).toEqual([2, 2, 2])
    })
  })

  describe('G5 search provenance', () => {
    const metric = (extra: Fields): Fields => ({ action: 'seed_search_queries', queryText: 'led downlight', impressions: '100', clicks: '1', ...extra })

    it('a form cannot claim provider verification', async () => {
      const ws = await seedLiveSite('t5-g5-claim')
      for (const telemetryProvenance of ['GSC_VERIFIED', 'BING_VERIFIED']) {
        expect((await post(ws, metric({ pagePath: '/', telemetryProvenance }))).status).toBe(400)
      }
      expect(await count('search_query_metric', ws)).toBe(0)
    })

    it('binds only to a page in the live release; a draft-only page is refused', async () => {
      const ws = await seedLiveSite('t5-g5-live')
      expect((await post(ws, metric({ pagePath: '/draft-only' }))).status).toBe(422)
      expect(await count('search_query_metric', ws)).toBe(0)
      expect((await post(ws, metric({ pagePath: '/en' }))).status).toBe(303)
      expect(await count('search_query_metric', ws)).toBe(1)
      expect((await post(ws, metric({ queryText: 'ranked', pagePath: '/', avgPosition: '6.4' }))).status).toBe(303)
      const rows = await loadG5SearchWorkspace({ tenantId: ws.tenantId, userId: ws.userId } as never)
      const [unranked, ranked] = ['led downlight', 'ranked'].map((q) => rows.find((r) => r.queryText === q))
      expect(unranked).toMatchObject({ avgPositionTenths: null, telemetryProvenance: 'MANUAL_UNVERIFIED' })
      expect(unranked?.boundPageId).toBeTruthy()
      expect(unranked?.optimizationHint).not.toContain('ENEC')
      expect(ranked?.avgPositionTenths).toBe(64)
      expect(ranked?.optimizationHint).toContain('#6.4')
    })

    it('a page referenced by a metric can still be deleted (1110 foreign key)', async () => {
      const ws = await seedLiveSite('t5-g5-delete')
      const pageId = await id('SELECT id FROM page WHERE tenant_id = $1 AND route = $2', [ws.tenantId, '/draft-only'])
      await sql("INSERT INTO search_query_metric (tenant_id, query_text, page_path, bound_page_id) VALUES ($1, 'q', '/draft-only', $2)", [ws.tenantId, pageId])
      await sql('DELETE FROM page WHERE id = $1', [pageId])
      expect(await sql('SELECT tenant_id, bound_page_id FROM search_query_metric WHERE tenant_id = $1', [ws.tenantId])).toEqual([
        { tenant_id: ws.tenantId, bound_page_id: null },
      ])
    })

    it('one tenant cannot hold two sites, so cross-site matching inside a tenant has no reachable case', async () => {
      const ws = await seedLiveSite('t5-g5-onesite')
      await expect(sql("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en'])", [ws.tenantId])).rejects.toThrow(
        /unique|duplicate/i,
      )
    })

    /** Publishes the home page through the real pipeline, then adds a page that exists only as a draft */
    async function seedLiveSite(slug: string): Promise<Workspace> {
      const ws = await seed(slug)
      const owner = { tenantId: ws.tenantId, userId: ws.userId }
      const siteId = await id("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) RETURNING id", [ws.tenantId])
      await sql("INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2, $3, NULL, 'SUBDOMAIN_ONLY')", [
        `${slug}.sites.neutral-host.test`,
        ws.tenantId,
        siteId,
      ])
      const repos = createPgDatabaseRepositories(db)
      const draft = await repos.createDraftFactInDb({
        ...owner,
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey: 'employee_count',
        origin: 'OWNER_INPUT',
        value: { t: 'number', n: 185 },
      } as Parameters<typeof repos.createDraftFactInDb>[0])
      const fact = (await repos.confirmFactInDb({ tenantId: ws.tenantId, actor: { type: 'USER', id: ws.userId }, factId: draft.id })).confirmed.id
      const page = homePage(fact)
      const home = await createHomeDraft(db, owner, siteId, 'en', page)
      const saved = await saveDraft(db, owner, {
        pageId: home.pageId,
        locale: 'en',
        baseVersion: home.draftVersion,
        data: toPuckData(page),
        requiredBlockIds: requiredBlockIdsOf(page),
      })
      if (!saved.ok) throw new Error('fixture: draft not saved')
      mocks.session.mockResolvedValue(owner)
      const published = await runPublishRelease(toPuckData(page), 'en', {
        hasExplicitTarget: true,
        target: { siteId, pageId: home.pageId, expectedDraftVersion: saved.draftVersion },
      })
      if (!published.ok) throw new Error(`fixture: publish failed ${JSON.stringify(published)}`)
      await sql("INSERT INTO page (tenant_id, site_id, route, page_type) VALUES ($1, $2, '/draft-only', 'CUSTOM')", [ws.tenantId, siteId])
      return ws
    }
  })

  describe('G6 API keys', () => {
    const issue = (ws: Workspace, scopes: readonly string[]) => post(ws, { action: 'create_api_key', keyLabel: 'ERP sync', scopes })

    it('empty, unknown or partly unknown scopes are refused and store no key', async () => {
      for (const scopes of [[], ['everything'], ['inquiries:read', 'everything']]) expect((await issue(a, scopes)).status).toBe(400)
      expect(await count('tenant_open_api_key', a)).toBe(0)
    })

    it('a scoped key exports only its own tenant through the admin entry, only its scope, and stops working when revoked', async () => {
      for (const ws of [a, b]) {
        await post(ws, lead(ws, `lead-${ws === a ? 'a' : 'b'}@example.test`))
        await sql("INSERT INTO product (tenant_id, sku, name_zh, slug, status) VALUES ($1, $2, '筒灯', 'p', 'ACTIVE')", [
          ws.tenantId,
          ws === a ? 'SKU-A' : 'SKU-B',
        ])
        await sql("INSERT INTO quote (tenant_id, kind, status, currency) VALUES ($1, 'QUOTE', 'DRAFT', $2)", [ws.tenantId, ws === a ? 'USD' : 'EUR'])
      }
      const cases = [
        ['inquiries:read', 'inquiries', 'Buyer GmbH', null],
        ['products:read', 'products', 'SKU-A', 'SKU-B'],
        ['quotes:read', 'quotes', 'USD', 'EUR'],
        ['trade_show_leads:read', 'trade-show-leads', 'lead-a@', 'lead-b@'],
      ] as const
      for (const [scope, dataset, mine, theirs] of cases) {
        const issued = await issue(a, [scope])
        expect(issued.status).toBe(201)
        expect(issued.body.scopes).toEqual([scope])
        const key = String(issued.body.apiKeyOnce)
        for (const [, other] of cases) expect((await exportWith(key, other)).status, `${scope} -> ${other}`).toBe(other === dataset ? 200 : 403)
        const csv = await (await exportWith(key, dataset)).text()
        expect(csv).toContain(mine)
        expect(csv.split('\n')).toHaveLength(2)
        if (theirs) expect(csv).not.toContain(theirs)
        // Same bytes as the signed-in member export
        mocks.session.mockResolvedValue({ tenantId: a.tenantId, userId: a.userId })
        expect(csv).toBe(await (await GET(new Request(`${ORIGIN}/api/r3r4/growth?export=${dataset}`))).text())
        await post(a, { action: 'revoke_api_key', keyId: String(issued.body.keyId) })
        expect((await exportWith(key, dataset)).status).toBe(401)
      }
    })
  })

  it('the webhook dry run is presented as a local signature check, not a receipt', async () => {
    await post(a, { action: 'create_webhook', targetUrl: 'https://erp.example.test/hook' })
    const webhookId = await id('SELECT id FROM tenant_webhook_endpoint WHERE tenant_id = $1', [a.tenantId])
    const form = new FormData()
    form.set('action', 'dry_run_webhook_signature')
    form.set('webhookId', webhookId)
    const html = await (
      await POST(new Request(`${ORIGIN}/api/r3r4/growth`, { method: 'POST', headers: { origin: ORIGIN, accept: 'text/html' }, body: form }))
    ).text()
    expect(html).not.toMatch(/receipt|回执/i)
    expect(html).toMatch(/nothing was sent/i)
  })
})
