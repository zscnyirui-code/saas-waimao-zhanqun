// ADMIN:/seo/meta-persist (#87): saving a page's SEO title/description must leave a draft the editor can save and publish,
// and the published page must carry that text. Real migrations, the `admin` entry role, the real /editor page loader,
// the real editor actions and a real static storefront root.
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { type PageData, pageDocumentSchema } from '@platform/sitespec'
import type { Data } from '@puckeditor/core'
import { isValidElement, type ReactNode } from 'react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { PATCH as patchPageMeta } from '@/app/api/merchant/pages/[pageId]/meta/route'
import { GET as getSeoInventory } from '@/app/api/merchant/pages/meta/route'
import { POST as postTradeShow } from '@/app/api/r3r4/d6-f7/route'
import { POST as postRelease } from '@/app/api/releases/route'
import { saveDraftAction } from '@/app/editor/actions'
import EditorPage from '@/app/editor/page'
import { publishReleaseAction } from '@/app/editor/publish-action'
import { toPuckData } from '@/editor/puck-data'
import { resetDefaultStorefrontPublishBundle } from '@/server/editor-publish'
import { createHomeDraft } from '@/server/pages'

const ORIGIN = 'https://admin.neutral-host.test'
const OLD_TITLE = 'Plain Old Home'
const OLD_DESCRIPTION = 'Plain old description'

interface Shop {
  readonly tenantId: string
  readonly userId: string
  readonly siteId: string
  readonly slug: string
  readonly homeId: string
  readonly factId: string
}
interface EditorState {
  readonly page: PageData
  readonly siteId: string
  readonly pageId: string
  readonly draftVersion: number
}
type Doc = { schemaVersion: number; locales: Record<string, PageData> }

const pageBody = (factId: string, title = OLD_TITLE): PageData => ({
  root: { props: { title, description: OLD_DESCRIPTION } },
  content: [
    { type: 'Hero', props: { id: 'hero-1', _v: 1, headline: 'Factory direct valves', subheadline: 'OEM supply', media: { kind: 'none' }, align: 'start' } },
    { type: 'FactoryStats', props: { id: 'stats-1', _v: 1, title: 'Factory Scale', items: [{ label: 'Team', value: { $fact: factId } }] } },
    {
      type: 'InquiryForm',
      props: {
        id: 'form-1',
        _v: 1,
        title: 'Request a quotation',
        extraFields: ['company', 'country'],
        submitLabel: 'Send RFQ',
        consentText: 'We use your contact details solely to reply to this inquiry.',
        successMessage: 'Thank you. We will reply soon.',
      },
    },
  ],
})

/** The shape the old SEO save wrote: a `seo` object beside root/content. */
const withLegacySeo = (page: PageData, title: string, description: string) => ({
  ...page,
  seo: { title, description, canonicalPath: '/', robots: 'index, follow', noindex: false },
})

describe('SEO text saved for a page survives editor save and publish', () => {
  let tdb: TestDb
  let db: Db
  let staticRoot = ''

  const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  const insert = async (text: string, params: readonly unknown[]) => String((await sql<{ id: string }>(`${text} RETURNING id::text AS id`, params))[0]?.id)
  const signIn = (shop: Shop) => mocks.session.mockResolvedValue({ tenantId: shop.tenantId, userId: shop.userId })

  async function openShop(slug: string): Promise<Shop> {
    const tenantId = await insert(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'DE', 'lighting', '1.0', 'ACTIVE')`,
      [slug],
    )
    const userId = await insert('INSERT INTO user_account (email, display_name) VALUES ($1, $2)', [`owner@${slug}.test`, slug])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenantId, userId])
    const siteId = await insert("INSERT INTO site (tenant_id, default_locale, locales, status) VALUES ($1::uuid, 'en', ARRAY['en','zh-CN'], 'DRAFT')", [
      tenantId,
    ])
    await sql("INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY')", [
      `${slug}.sites.neutral-host.test`,
      tenantId,
      siteId,
    ])
    const repos = createPgDatabaseRepositories(db)
    const draft = await repos.createDraftFactInDb({
      tenantId,
      userId,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'employee_count',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 210 },
    })
    const factId = (await repos.confirmFactInDb({ tenantId, actor: { type: 'USER', id: userId }, factId: draft.id })).confirmed.id
    const { pageId } = await createHomeDraft(db, { tenantId, userId }, siteId, 'en', pageBody(factId))
    return { slug, tenantId, userId, siteId, homeId: pageId, factId }
  }

  async function row(pageId: string): Promise<{ draft_version: number; draft_data: Doc }> {
    const found = (await sql<{ draft_version: number; draft_data: Doc }>('SELECT draft_version, draft_data FROM page WHERE id = $1::uuid', [pageId]))[0]
    if (!found) throw new Error('page row missing')
    return found
  }
  /** Store a draft exactly as an earlier version of the app left it. */
  const storeDraft = (pageId: string, doc: unknown) =>
    sql('UPDATE page SET draft_data = $2::jsonb, draft_version = draft_version + 1 WHERE id = $1::uuid', [pageId, JSON.stringify(doc)])

  const saveSeo = (pageId: string, body: Record<string, unknown>) =>
    patchPageMeta(
      new Request(`${ORIGIN}/api/merchant/pages/${pageId}/meta`, {
        method: 'PATCH',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ pageId }) },
    )

  async function seoPageShows(pageId: string, locale = 'en') {
    const res = await getSeoInventory(new Request(`${ORIGIN}/api/merchant/pages/meta`))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { pages: { pageId: string; locales: Record<string, { title: string; description: string; noindex: boolean }> }[] }
    const { title, description, noindex } = body.pages.find((p) => p.pageId === pageId)?.locales[locale] ?? {}
    return { title, description, noindex }
  }

  /** What /editor hands to the canvas, taken from the server-rendered page itself. */
  async function openEditor(pageId?: string): Promise<EditorState> {
    const tree = await EditorPage({ searchParams: Promise.resolve({ locale: 'en', ...(pageId ? { pageId } : {}) }) })
    const find = (node: ReactNode): EditorState | null => {
      if (Array.isArray(node)) {
        for (const child of node) {
          const hit = find(child)
          if (hit) return hit
        }
        return null
      }
      if (!isValidElement<{ initialPage?: PageData; persisted?: Omit<EditorState, 'page'>; children?: ReactNode }>(node)) return null
      const { initialPage, persisted, children } = node.props
      return initialPage && persisted ? { ...persisted, page: initialPage } : find(children)
    }
    const state = find(tree)
    if (!state) throw new Error('/editor did not open the saved page')
    return state
  }
  const publish = (e: EditorState, data: Data = toPuckData(e.page)) =>
    publishReleaseAction(data, 'en', { siteId: e.siteId, pageId: e.pageId, expectedDraftVersion: e.draftVersion })

  /** <title> and meta description of one page inside one published release. */
  async function publishedHead(releaseId: unknown, pagePath = ''): Promise<{ title: string; description: string; ogDescription: string; robots: string }> {
    const files = (await readdir(staticRoot, { recursive: true })).map((f) => f.split(path.sep).join('/'))
    const suffixes = [`${releaseId}/${pagePath}index.html`, `${releaseId}/en/${pagePath}index.html`]
    const file = files.find((f) => suffixes.some((s) => f.endsWith(s)))
    if (!file) throw new Error(`release ${releaseId} has no page /${pagePath}`)
    const html = await readFile(path.join(staticRoot, file), 'utf8')
    return {
      title: /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? '',
      description: /<meta name="description" content="([^"]*)"/.exec(html)?.[1] ?? '',
      ogDescription: /<meta property="og:description" content="([^"]*)"/.exec(html)?.[1] ?? '',
      robots: /<meta name="robots" content="([^"]*)"/.exec(html)?.[1] ?? '',
    }
  }

  async function syncShow(shop: Shop) {
    const showId = await insert(
      `INSERT INTO trade_show_event (tenant_id, show_name, city_country, booth_no, checkin_slug, booth_cost_minor, starts_on, ends_on)
       VALUES ($1::uuid, 'Berlin Expo', 'Berlin, DE', 'Hall 1-A1', $2, 0, '2027-03-01', '2027-03-03')`,
      [shop.tenantId, `berlin-expo-${shop.tenantId.slice(0, 8)}`],
    )
    const form = new FormData()
    form.set('action', 'sync_show_to_site')
    form.set('showId', showId)
    // An error thrown by the route handler is the HTTP 500 the merchant sees.
    const res = await postTradeShow(
      new Request(`${ORIGIN}/api/r3r4/d6-f7`, { method: 'POST', headers: { origin: ORIGIN, accept: 'application/json' }, body: form }),
    ).catch((error: unknown) => Response.json({ thrown: String(error) }, { status: 500 }))
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    mocks.getDb.mockResolvedValue(db)
    staticRoot = await mkdtemp(path.join(os.tmpdir(), 'seo-publish-static-'))
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    vi.stubEnv('SESSION_SECRET', 'test-only-seo-publish-secret-0123456789')
    resetDefaultStorefrontPublishBundle()
  }, 120_000)

  afterAll(async () => {
    resetDefaultStorefrontPublishBundle()
    vi.unstubAllEnvs()
    await tdb?.close()
    if (staticRoot) await rm(staticRoot, { recursive: true, force: true })
  })

  it('SEO save, reload, editor draft save and publish all succeed, and the live page carries the saved text', async () => {
    const shop = await openShop('seo-flow')
    signIn(shop)
    const saved = await saveSeo(shop.homeId, { locale: 'en', title: 'Valves for Export', description: 'Industrial valves shipped worldwide', noindex: false })
    expect(saved.status).toBe(200)
    expect(await seoPageShows(shop.homeId)).toEqual({ title: 'Valves for Export', description: 'Industrial valves shipped worldwide', noindex: false })

    const opened = await openEditor()
    expect(opened.pageId).toBe(shop.homeId)
    const edited = toPuckData(opened.page)
    ;(edited.content[0]?.props as Record<string, unknown>).headline = 'Edited after SEO'
    expect(await saveDraftAction(opened.pageId, 'en', opened.draftVersion, edited)).toEqual({ ok: true, draftVersion: opened.draftVersion + 1 })

    const reopened = await openEditor()
    expect(reopened.page.content[0]?.props.headline).toBe('Edited after SEO')
    const released = await publish(reopened)
    expect(released).toMatchObject({ ok: true, status: 'LIVE' })
    const head = await publishedHead(released.ok && released.releaseId)
    expect(head.title).toContain('Valves for Export')
    expect(head.title).not.toContain(OLD_TITLE)
    expect(head.description).toBe('Industrial valves shipped worldwide')
    expect(await seoPageShows(shop.homeId)).toEqual({ title: 'Valves for Export', description: 'Industrial valves shipped worldwide', noindex: false })
  })

  it('publishing from the releases page right after an SEO save also carries the saved text', async () => {
    const shop = await openShop('seo-releases')
    signIn(shop)
    expect((await saveSeo(shop.homeId, { locale: 'en', title: 'Released Title', description: 'Released description' })).status).toBe(200)
    const res = await postRelease(
      new Request(`${ORIGIN}/api/releases`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ locale: 'en' }),
      }),
    )
    expect(res.status).toBe(200)
    // This route records the release without a static upload here, so check the page document frozen into the live release.
    const live = await sql<{ document: PageData }>(
      `SELECT entry -> 'document' AS document
         FROM site_release r
         JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
        CROSS JOIN LATERAL jsonb_array_elements(v.spec -> 'pages') AS entry
        WHERE r.tenant_id = $1::uuid AND r.status = 'LIVE' AND entry ->> 'route' = '/' AND entry ->> 'locale' = 'en'`,
      [shop.tenantId],
    )
    expect(live).toHaveLength(1)
    expect(live[0]?.document.root.props).toMatchObject({ title: 'Released Title', description: 'Released description' })
    expect(live[0]?.document).not.toHaveProperty('seo')
  })

  it('saving again changes only the title and description of that language and stays a valid page document', async () => {
    const shop = await openShop('seo-again')
    signIn(shop)
    const en = pageBody(shop.factId)
    const before: Doc = {
      schemaVersion: 1,
      locales: {
        en: { ...en, root: { props: { ...en.root.props, noindex: true, ogImage: { assetId: '5b1f6a52-0c55-4d1c-8f0e-3a9d6c1b2e44', alt: 'Workshop' } } } },
        'zh-CN': pageBody(shop.factId, '中文首页'),
      },
    }
    await storeDraft(shop.homeId, before)
    const start = (await row(shop.homeId)).draft_version

    const texts = [
      ['First title', 'First description'],
      ['Second title', 'Second description'],
      ['Second title', 'Second description'],
    ] as const
    for (const [i, [title, description]] of texts.entries()) {
      expect((await saveSeo(shop.homeId, { locale: 'en', title, description })).status).toBe(200)
      const after = await row(shop.homeId)
      expect(after.draft_version).toBe(start + i + 1)
      const expected = structuredClone(before)
      Object.assign(expected.locales.en?.root.props ?? {}, { title, description })
      expect(after.draft_data).toEqual(expected)
      expect(pageDocumentSchema.safeParse(after.draft_data).error?.issues ?? []).toEqual([])
    }
    expect(await seoPageShows(shop.homeId)).toEqual({ title: 'Second title', description: 'Second description', noindex: true })
    expect((await seoPageShows(shop.homeId, 'zh-CN')).title).toBe('中文首页')
  })

  it('an SEO save on a draft that already holds the rejected key replaces the old text and removes the key', async () => {
    const shop = await openShop('seo-legacy-resave')
    signIn(shop)
    const page = pageBody(shop.factId)
    await storeDraft(shop.homeId, { schemaVersion: 1, locales: { en: withLegacySeo(page, 'Legacy SEO title', 'Legacy SEO description') } })
    expect((await saveSeo(shop.homeId, { locale: 'en', title: 'Newer title', description: 'Newer description', noindex: false })).status).toBe(200)
    const stored = (await row(shop.homeId)).draft_data.locales.en
    expect(stored).not.toHaveProperty('seo')
    expect(stored?.root.props).toMatchObject({ title: 'Newer title', description: 'Newer description' })
    expect(stored?.content).toEqual(page.content)
    expect(await seoPageShows(shop.homeId)).toEqual({ title: 'Newer title', description: 'Newer description', noindex: false })
  })

  it('a home draft that already holds the rejected `seo` key publishes from the editor and keeps its SEO text', async () => {
    const shop = await openShop('seo-legacy-home')
    signIn(shop)
    await storeDraft(shop.homeId, { schemaVersion: 1, locales: { en: withLegacySeo(pageBody(shop.factId), 'Legacy SEO title', 'Legacy SEO description') } })
    expect(await seoPageShows(shop.homeId)).toEqual({ title: 'Legacy SEO title', description: 'Legacy SEO description', noindex: false })

    const direct = await publish(await openEditor())
    expect(direct).toMatchObject({ ok: true, status: 'LIVE' })
    const head = await publishedHead(direct.ok && direct.releaseId)
    expect(head.title).toContain('Legacy SEO title')
    expect(head.description).toBe('Legacy SEO description')

    // Saving from the editor must not fall back to the older root title either.
    const opened = await openEditor()
    expect(await saveDraftAction(opened.pageId, 'en', opened.draftVersion, toPuckData(opened.page))).toEqual({
      ok: true,
      draftVersion: opened.draftVersion + 1,
    })
    expect(pageDocumentSchema.safeParse((await row(shop.homeId)).draft_data).error?.issues ?? []).toEqual([])
    expect(await seoPageShows(shop.homeId)).toEqual({ title: 'Legacy SEO title', description: 'Legacy SEO description', noindex: false })
  })

  it('a custom page draft that already holds the rejected key can be saved and published with its SEO text', async () => {
    const shop = await openShop('seo-legacy-custom')
    signIn(shop)
    const doc = { schemaVersion: 1, locales: { en: withLegacySeo(pageBody(shop.factId, 'Old campaign'), 'Campaign SEO title', 'Campaign SEO description') } }
    const pageId = await insert(
      "INSERT INTO page (tenant_id, site_id, route, page_type, draft_data, draft_version) VALUES ($1::uuid, $2::uuid, '/campaign', 'CUSTOM', $3::jsonb, 1)",
      [shop.tenantId, shop.siteId, JSON.stringify(doc)],
    )
    // Publishing the home page takes this page along: it must go live with its SEO text, not the older root title.
    const viaHome = await publish(await openEditor())
    expect(viaHome).toMatchObject({ ok: true, status: 'LIVE' })
    const carried = await publishedHead(viaHome.ok && viaHome.releaseId, 'campaign/')
    expect(carried).toMatchObject({ title: expect.stringContaining('Campaign SEO title'), description: 'Campaign SEO description' })

    const opened = await openEditor(pageId)
    expect(await saveDraftAction(pageId, 'en', opened.draftVersion, toPuckData(opened.page))).toEqual({ ok: true, draftVersion: opened.draftVersion + 1 })
    const released = await publish(await openEditor(pageId))
    expect(released).toMatchObject({ ok: true, status: 'LIVE' })
    const head = await publishedHead(released.ok && released.releaseId, 'campaign/')
    expect(head.title).toContain('Campaign SEO title')
    expect(head.description).toBe('Campaign SEO description')
  })

  it.each(['after an SEO save', 'on a draft that already holds the rejected key'])('sync_show_to_site answers 200 and keeps the SEO text %s', async (when) => {
    const legacy = when.startsWith('on a draft')
    const shop = await openShop(legacy ? 'seo-sync-legacy' : 'seo-sync')
    signIn(shop)
    if (legacy) await storeDraft(shop.homeId, { schemaVersion: 1, locales: { en: withLegacySeo(pageBody(shop.factId), 'Synced title', 'Synced description') } })
    else expect((await saveSeo(shop.homeId, { locale: 'en', title: 'Synced title', description: 'Synced description' })).status).toBe(200)

    const synced = await syncShow(shop)
    expect(synced).toMatchObject({ status: 200, body: { ok: true, draftSaved: true, syncedToSite: true } })
    const head = await publishedHead(synced.body.releaseId)
    expect(head.title).toContain('Synced title')
    expect(head.description).toBe('Synced description')
    expect(await seoPageShows(shop.homeId)).toMatchObject({ title: 'Synced title', description: 'Synced description' })
  })

  it.each(['an SEO save', 'an old stored entry'])('an empty description from %s publishes the site default description', async (source) => {
    const legacy = source === 'an old stored entry'
    const shop = await openShop(legacy ? 'seo-empty-legacy' : 'seo-empty')
    signIn(shop)
    const page: PageData = { ...pageBody(shop.factId), root: { props: { title: OLD_TITLE } } }
    await storeDraft(shop.homeId, { schemaVersion: 1, locales: { en: page } })
    // The site default is whatever this site publishes for a page that never had a description.
    const first = await publish(await openEditor())
    expect(first).toMatchObject({ ok: true, status: 'LIVE' })
    const siteDefault = (await publishedHead(first.ok && first.releaseId)).description
    expect(siteDefault).toContain(shop.slug)

    if (legacy) await storeDraft(shop.homeId, { schemaVersion: 1, locales: { en: withLegacySeo(page, 'Title only', '') } })
    else expect((await saveSeo(shop.homeId, { locale: 'en', title: 'Title only', description: '' })).status).toBe(200)
    const released = await publish(await openEditor())
    expect(released).toMatchObject({ ok: true, status: 'LIVE' })
    const head = await publishedHead(released.ok && released.releaseId)
    expect(head.title).toContain('Title only')
    expect(head).toMatchObject({ description: siteDefault, ogDescription: siteDefault })
  })

  it('an old stored entry with noindex false does not lift the noindex set on the page itself', async () => {
    const shop = await openShop('seo-noindex-legacy')
    signIn(shop)
    // A site that search engines may index, so the page's own setting is what decides.
    await sql(
      `INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address, submitted_at, decided_at, approved_at)
       VALUES ($1::uuid, 'APPROVED', 'CN', '9144030088880001', 'Noindex Export Co., Ltd.', 'Rep A', 'Shenzhen', now(), now(), now())`,
      [shop.tenantId],
    )
    await sql("UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now(), site_status = 'NORMAL' WHERE id = $1::uuid", [shop.tenantId])
    const page = pageBody(shop.factId)
    const open = await publish(await openEditor())
    expect(open).toMatchObject({ ok: true, status: 'LIVE' })
    expect((await publishedHead(open.ok && open.releaseId)).robots).toBe('index, follow')

    const hidden: PageData = { ...page, root: { props: { ...page.root.props, noindex: true } } }
    await storeDraft(shop.homeId, { schemaVersion: 1, locales: { en: withLegacySeo(hidden, 'Hidden page', 'Hidden description') } })
    const released = await publish(await openEditor())
    expect(released).toMatchObject({ ok: true, status: 'LIVE' })
    const head = await publishedHead(released.ok && released.releaseId)
    expect(head.title).toContain('Hidden page')
    expect(head.robots).toContain('noindex')
  })

  it('another workspace can neither write the SEO text nor save or publish the page', async () => {
    const shop = await openShop('seo-owner-a')
    const other = await openShop('seo-owner-b')
    const before = await row(shop.homeId)

    signIn(other)
    const res = await saveSeo(shop.homeId, { locale: 'en', title: 'Taken over', description: 'Taken over' })
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ code: 'not_found' })
    expect(await saveDraftAction(shop.homeId, 'en', before.draft_version, toPuckData(pageBody(other.factId, 'Taken over')))).toMatchObject({ ok: false })
    expect(await publish({ page: pageBody(shop.factId), siteId: shop.siteId, pageId: shop.homeId, draftVersion: before.draft_version })).toMatchObject({
      ok: false,
      code: 'validation_failed',
      issues: ['Target site does not exist or does not belong to the authorized workspace.'],
    })
    expect(await row(shop.homeId)).toEqual(before)
    expect(await sql('SELECT id FROM site_release WHERE tenant_id = $1::uuid', [shop.tenantId])).toEqual([])
  })
})
