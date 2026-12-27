// The editor AI checks a proposal against the page being edited, not against the home page. Real server action, editor page,
// migrations and `admin` database entry; only the model provider is stubbed.
import { isValidElement, type ReactNode } from 'react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn(), ui: 'en' }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => who.ui,
  getTranslations: async () => (key: string) => key,
  getRequestConfig: (config: unknown) => config,
}))

import { aiProposeAction } from '@/app/editor/actions'
import { demoHomePage, requiredBlockIdsOf } from '@/app/editor/demo-page'
import EditorPage from '@/app/editor/page'
import { toPuckData } from '@/editor/puck-data'
import { createHomeDraft } from '@/server/pages'

type Page = ReturnType<typeof demoHomePage>

// Same blocks as the home page under other ids, so a home baseline cannot be satisfied by this page
const aboutPage = (): Page => {
  const page = demoHomePage('en')
  return JSON.parse(JSON.stringify(page), (key, value) => (key === 'id' && typeof value === 'string' ? `about-${value}` : value)) as Page
}

describe('the editor AI uses the edited page as its baseline', () => {
  let tdb: TestDb
  const people: Record<string, { tenantId: string; userId: string }> = {}
  let homeId = ''
  let aboutId = ''
  let foreignId = ''
  let calls = 0
  let ops: unknown[] = []
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const id = async (text: string, values: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id::text AS id`, values))[0]?.id ?? ''

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('AI_GATEWAY_API_KEY', 'x'.repeat(8))
    vi.stubEnv('AI_GATEWAY_BASE_URL', 'https://models.neutral-host.test/v1')
    vi.stubEnv('AI_GATEWAY_MODEL', 'neutral-text')
    vi.stubEnv('AI_GATEWAY_DATA_REGION', 'SG')
    vi.stubGlobal('fetch', async () => {
      calls++
      const content = JSON.stringify({ ops, summary: 's' })
      return Response.json({ choices: [{ message: { content } }], usage: { prompt_tokens: 1000, completion_tokens: 500 } })
    })
    tdb = await createTestDb()
    who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const staffId = await id("INSERT INTO user_account (email, display_name) VALUES ('staff@x.test', 'staff')", [])
    await sql("INSERT INTO staff_account (user_id, role) VALUES ($1::uuid, 'PLATFORM_ADMIN')", [staffId])
    for (const [name, slug] of [
      ['boss', 'acme'],
      ['other', 'other'],
    ] as const) {
      const tenantId = await id(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [slug],
      )
      const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${name}@x.test`])
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenantId, userId])
      people[name] = { tenantId, userId }
      await sql("INSERT INTO wallet (tenant_id, currency) VALUES ($1::uuid, 'USD') ON CONFLICT DO NOTHING", [tenantId])
      await sql(
        "INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key) VALUES ($1::uuid, 'USD', 1000000, 'launch credit', $2::uuid, $3)",
        [tenantId, staffId, `g-${slug}`],
      )
    }
    const list = await id("INSERT INTO price_list (version, status, markup_bps, effective_from, change_note) VALUES (1, 'DRAFT', 3000, now(), 't')", [])
    const endpoint = await id(
      `INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data, enabled)
       VALUES ('neutral-text', 'neutral', 'neutral-text', 'https://models.neutral-host.test/v1', 'VENDOR', 'SG', false, true)`,
      [],
    )
    await sql(
      `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region,
         input_cost_per_mtok_micros, output_cost_per_mtok_micros, cached_cost_per_mtok_micros,
         input_price_per_mtok_micros, output_price_per_mtok_micros, cached_price_per_mtok_micros)
       VALUES ($1::uuid, 3000, 'MODEL', 'neutral-text', 'TOKEN', $2::uuid, 'neutral', 'neutral-text', 'SG',
         1000000, 2000000, 200000, 1300000, 2600000, 260000)`,
      [list, endpoint],
    )
    await sql("UPDATE price_list SET status = 'PUBLISHED', published_by = $2::uuid, effective_from = now() WHERE id = $1::uuid", [list, staffId])
    const db = createEntryDb(tdb.appDriver, 'admin')
    const addSite = async (name: string) => {
      const who = people[name] as { tenantId: string; userId: string }
      const siteId = await id("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1::uuid, 'en', ARRAY['en']::text[])", [who.tenantId])
      const home = (await createHomeDraft(db, who, siteId, 'en', demoHomePage('en'))).pageId
      const about = await id(
        "INSERT INTO page (tenant_id, site_id, route, page_type, draft_data, draft_version) VALUES ($1::uuid, $2::uuid, '/about', 'CUSTOM', $3::jsonb, 1)",
        [who.tenantId, siteId, JSON.stringify({ schemaVersion: 1, locales: { en: aboutPage() } })],
      )
      return { home, about }
    }
    ;({ home: homeId, about: aboutId } = await addSite('boss'))
    ;({ about: foreignId } = await addSite('other'))
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  const headline = [{ op: 'replace', path: '/root/props/title', value: 'X' }]
  const removeInquiry = (page: Page) => [
    { op: 'remove', path: `/content/${page.content.findIndex((b) => requiredBlockIdsOf(page).includes(String(b.props.id)))}` },
  ]
  const propose = async (page: Page, patch: unknown[], pageId?: unknown) => {
    who.session = people.boss ?? null
    ops = patch
    const before = calls
    const res = await aiProposeAction(toPuckData(page), 'Change the headline to X', 'en', ...(pageId === undefined ? [] : [pageId]))
    return { res, called: calls - before }
  }
  const written = async () =>
    (
      await sql<Record<string, string>>(
        `SELECT (SELECT count(*) FROM hold)::text AS holds, (SELECT count(*) FROM model_call)::text AS calls,
                (SELECT count(*) FROM audit_log WHERE action = 'editor.ai_patch_proposed')::text AS audits,
                (SELECT sum(available_micros) FROM balance_gate)::text AS balance`,
      )
    )[0]

  it('proposes a change for the about page', async () => {
    expect(requiredBlockIdsOf(aboutPage())).not.toEqual([])
    const { res, called } = await propose(aboutPage(), headline, aboutId)
    expect(res).toMatchObject({ ok: true, mode: 'gateway', rootChanged: true })
    expect(called).toBe(1)
  })

  it.each([
    ['home without an id', () => demoHomePage('en'), (): string | undefined => undefined],
    ['home by id', () => demoHomePage('en'), () => homeId],
    ['about', aboutPage, () => aboutId],
  ] as const)('still refuses to remove the inquiry block: %s', async (_, page, pageId) => {
    const { res, called } = await propose(page(), removeInquiry(page()), pageId())
    expect(res).toMatchObject({ ok: false })
    expect(JSON.stringify(res)).toContain(requiredBlockIdsOf(page())[0])
    expect(called).toBe(1)
  })

  it('refuses another workspace page, an unknown page and a malformed id without a call or a write', async () => {
    const before = await written()
    for (const bad of [foreignId, '00000000-0000-4000-8000-0000000000ff', 'not-a-page', 7]) {
      const { res, called } = await propose(aboutPage(), headline, bad)
      expect(res).toEqual({ ok: false, issues: ['page not found'] })
      expect(called).toBe(0)
    }
    expect(await written()).toEqual(before)
  })

  const status = async (ui: string, pageId?: string) => {
    who.session = people.boss ?? null
    who.ui = ui
    const find = (node: ReactNode): string | null => {
      if (Array.isArray(node)) return node.map((child: ReactNode): string | null => find(child)).find((v) => v !== null) ?? null
      if (!isValidElement(node)) return null
      const props = node.props as { role?: string; children?: ReactNode }
      return props.role === 'status' ? String(props.children) : find(props.children)
    }
    try {
      return find(await EditorPage(pageId ? { searchParams: Promise.resolve({ pageId }) } : undefined))
    } finally {
      who.ui = 'en'
    }
  }

  it('names the page being edited in the header', async () => {
    expect(await status('en', aboutId)).toBe('Editing the saved draft of page /about.')
    expect(await status('zh-CN', aboutId)).toBe('正在编辑已入库的页面草稿：/about。')
    expect(await status('en', homeId)).toBe('dbMode')
    expect(await status('en')).toBe('dbMode')
  })
})
