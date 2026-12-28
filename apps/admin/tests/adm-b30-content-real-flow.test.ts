// Batch 30, lane C: publishing an article or a trade show on a site with an untranslated second language says so and
// keeps the work; a refused article draft can be changed or deleted. Real handlers, migrations (PGlite) and publish.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'
import { GET as products } from '../src/app/api/merchant/products/route'
import { POST as marketing } from '../src/app/api/r3/marketing/route'
import { POST as operations } from '../src/app/api/r3r4/d6-f7/route'
import { POST as releases } from '../src/app/api/releases/route'
import TradeShowsPage from '../src/app/customers/trade-shows/page'
import { publishReleaseAction } from '../src/app/editor/actions'
import ContentHubPage from '../src/app/marketing/content-hub/page'
import { planProductName } from '../src/app/marketing/plans/plan-settings'
import { publishLanguagesAction } from '../src/app/site/languages/actions'
import SiteLanguagesPage from '../src/app/site/languages/page'
import { ScheduledPublishPanel } from '../src/app/site/releases/scheduled-publish-panel'
import { createSitePage } from '../src/server/editor-lifecycle'
import { configureStorefrontPublishTarget } from '../src/server/editor-publish'
import { getDefaultStorefrontPublishBundle } from '../src/server/merchant-site-compile'
import { generateOnboardingDraft } from '../src/server/onboarding-generate'
import { loadHomeDraft } from '../src/server/pages'
import { executeScheduledPublish } from '../src/server/scheduled-publish-execute'
import { loadSiteTranslation, savePageTranslation, setSecondLocale } from '../src/server/site-translation'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('next/navigation', async (original) => ({
  ...(await original<object>()),
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`)
  },
}))

const ORIGIN = 'https://admin.neutral-host.test'
type Seller = { tenantId: string; userId: string; siteId: string; host: string; factId: string }

let fx: TestDb
let db: Db
let root = ''
let stepMs = Date.parse('2026-12-20T10:00:00.000Z')
let worker: ReturnType<typeof createStorefrontWorker>
let runtime: ReturnType<typeof createPlatformBackendRuntime>
let A: Seller

const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, params)).rows
  })
const owner = (s: Seller) => ({ tenantId: s.tenantId, userId: s.userId })

async function translateEverything(s: Seller) {
  const state = await loadSiteTranslation(db, owner(s))
  for (const page of state?.pages ?? []) {
    const values = Object.fromEntries(page.strings.map((t, i) => [t.key, `ترجمة ${i}`]))
    expect(await savePageTranslation(db, owner(s), { pageKey: page.key, values })).toEqual({ ok: true })
  }
}

async function publishHome(s: Seller) {
  stepMs += 60_000
  currentSession.mockResolvedValue(owner(s))
  const home = await loadHomeDraft(db, owner(s), 'en')
  if (home.status !== 'ok' || !home.page) throw new Error('no home draft')
  const receipt = await publishReleaseAction(home.page, 'en')
  if (!receipt.ok) throw new Error(`publish failed: ${JSON.stringify(receipt)}`)
}

/** A site in English and Arabic, published once, with one confirmed product fact. */
async function seller(slug: string, arabic = true): Promise<Seller> {
  const s = { tenantId: randomUUID(), userId: randomUUID(), siteId: randomUUID(), host: '', factId: '' }
  s.host = runtime.siteEngine.allocatePlatformSubdomain(s.tenantId, slug)
  await sql(
    `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, 'Birch Lighting', '樺木照明', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [s.tenantId, slug],
  )
  await sql('INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, $3)', [s.userId, `${s.userId}@birch.test`, 'Owner'])
  await sql("INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [s.tenantId, s.userId])
  await sql("INSERT INTO site(id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en'])", [s.siteId, s.tenantId])
  await sql("INSERT INTO edge_route(hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2, $3, NULL, 'SUBDOMAIN_ONLY')", [
    s.host,
    s.tenantId,
    s.siteId,
  ])
  await generateOnboardingDraft(db, owner(s), { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-studio', locale: 'en' })
  if (arabic) {
    await setSecondLocale(db, owner(s), 'ar')
    await translateEverything(s)
    await publishHome(s)
    stepMs += 60_000
    await expect(publishLanguagesAction()).rejects.toThrow('redirect:/site/languages?done=published')
    expect((await worker.fetch(new Request(`https://${s.host}/ar`))).status).toBe(200)
  } else await publishHome(s)
  const repos = createPgDatabaseRepositories(db)
  const fact = await repos.createDraftFactInDb({
    ...owner(s),
    subjectType: 'COMPANY',
    subjectId: null,
    attributeKey: 'founded_year',
    value: { t: 'text', text: '2012' },
    origin: 'OWNER_INPUT',
  } as never)
  s.factId = (fact as { id: string }).id
  await repos.confirmFactInDb({ tenantId: s.tenantId, actor: { type: 'USER', id: s.userId }, factId: s.factId })
  return s
}

async function send(handler: typeof marketing, at: string, s: Seller, fields: Record<string, string | string[]>) {
  stepMs += 60_000
  currentSession.mockResolvedValue(owner(s))
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) for (const item of [v].flat()) form.append(k, item)
  const res = await handler(new Request(`${ORIGIN}${at}`, { method: 'POST', headers: { origin: ORIGIN, accept: 'text/html' }, body: form }))
  return new URL(res.headers.get('location') ?? `${ORIGIN}/?status=${res.status}`, ORIGIN)
}

const post = (s: Seller, fields: Record<string, string | string[]>) =>
  send(marketing, '/api/r3/marketing', s, { returnTo: '/marketing/content-hub', ...fields })

async function hub(s: Seller, search?: URL) {
  currentSession.mockResolvedValue(owner(s))
  const searchParams = Promise.resolve(Object.fromEntries(search?.searchParams ?? []))
  return renderToStaticMarkup(createElement('div', null, await ContentHubPage({ searchParams })))
}

async function article(s: Seller, title: string, summary = 'Wiring routes for site teams.') {
  await post(s, { action: 'create_article', contentKind: 'APPLICATION_GUIDE', locale: 'en', title, summary, factIds: [s.factId] })
  const [row] = await sql<{ id: string }>('SELECT id FROM content_hub_article WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1', [s.tenantId])
  return row?.id ?? ''
}

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'b30-content-'))
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fx.appDriver, 'admin')
  getDb.mockResolvedValue(db)
  const now = () => new Date(stepMs)
  runtime = createPlatformBackendRuntime({ now })
  configureStorefrontPublishTarget({
    siteEngine: runtime.siteEngine,
    edgeKv: runtime.adapters.edgeKv,
    now,
    storage: getDefaultStorefrontPublishBundle()?.storage,
  })
  worker = createStorefrontWorker({ runtime, nowMs: () => stepMs })
  A = await seller('b30-content')
}, 180_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  configureStorefrontPublishTarget(undefined as never)
  await fx?.close()
  if (root) rmSync(root, { recursive: true, force: true })
})

describe('publishing on a site with a second language', () => {
  it('an article says the translation is missing, keeps its page listed there, and publishes once translated', async () => {
    const id = await article(A, 'Wiring a warehouse')
    const failed = await post(A, { action: 'one_click_publish_article', articleId: id, factIds: [A.factId] })
    expect(failed.searchParams.get('error')).toBe('translation_missing')
    const screen = await hub(A, failed)
    expect(screen).toContain('no Arabic translation yet')
    expect(screen).toContain('/resources/')
    expect(screen).toContain('href="/site/languages"')
    expect(screen).not.toContain('complete site setup')
    const state = await loadSiteTranslation(db, owner(A))
    const listed = state?.pages.find((p) => p.route.startsWith('/resources/'))
    expect(listed).toBeTruthy()

    await translateEverything(A)
    await post(A, { action: 'one_click_publish_article', articleId: id })
    const [row] = await sql<{ status: string }>('SELECT status FROM content_hub_article WHERE id = $1', [id])
    expect(row?.status).toBe('PUBLISHED')
    expect((await worker.fetch(new Request(`https://${A.host}/ar${listed?.route}`))).status).toBe(200)
  }, 180_000)

  it('a trade show says the same, and publishes once translated', async () => {
    const failed = await send(operations, '/api/r3r4/d6-f7', A, {
      action: 'create_show',
      returnTo: '/customers/trade-shows',
      showName: 'Light Expo',
      cityCountry: 'Berlin, DE',
      boothNo: 'B12',
      startsOn: '2027-03-01',
      endsOn: '2027-03-04',
    })
    currentSession.mockResolvedValue(owner(A))
    const screen = renderToStaticMarkup(
      createElement('div', null, await TradeShowsPage({ searchParams: Promise.resolve(Object.fromEntries(failed.searchParams)) })),
    )
    expect(failed.searchParams.get('notice')).toBe('translation_missing')
    expect(screen).toContain('no Arabic translation yet')
    expect(screen).toContain('href="/site/languages"')
    expect(screen).not.toContain('complete company facts')

    await translateEverything(A)
    const [show] = await sql<{ id: string }>('SELECT id FROM trade_show_event WHERE tenant_id = $1', [A.tenantId])
    const again = await send(operations, '/api/r3r4/d6-f7', A, {
      action: 'sync_show_to_site',
      returnTo: '/customers/trade-shows',
      showId: String(show?.id),
    })
    expect(again.searchParams.get('notice')).toBeNull()
    expect((await sql('SELECT 1 FROM trade_show_event WHERE tenant_id = $1 AND synced_to_site_at IS NOT NULL', [A.tenantId])).length).toBe(1)
  }, 180_000)
})

describe('a refused article draft', () => {
  const rows = () =>
    sql<{ id: string; title: string; fact_verified: boolean; page: string | null }>(
      'SELECT id, title, fact_verified, site_page_id::text AS page FROM content_hub_article WHERE tenant_id = $1',
      [A.tenantId],
    )

  it('can be reworded, then deleted; a published one cannot', async () => {
    const id = await article(A, 'Our best luminaires', 'We are the number one supplier with CE and UL certificates.')
    const refused = await post(A, { action: 'one_click_publish_article', articleId: id, factIds: [A.factId] })
    expect(refused.searchParams.get('error')).toBe('unsupported_claims')
    const screen = await hub(A)
    expect(screen).toContain('value="update_article_draft"')
    expect(screen).toContain('value="delete_article_draft"')

    const saved = await post(A, { action: 'update_article_draft', articleId: id, title: 'Our luminaires', summary: 'Wiring notes for installers.' })
    expect(saved.searchParams.get('error')).toBeNull()
    expect((await rows()).find((r) => r.id === id)).toMatchObject({ title: 'Our luminaires', fact_verified: false })

    await post(A, { action: 'delete_article_draft', articleId: id })
    expect((await rows()).find((r) => r.id === id)).toBeUndefined()

    const published = (await rows())[0]?.id ?? ''
    for (const action of ['delete_article_draft', 'update_article_draft']) {
      const res = await post(A, { action, articleId: published, title: 'Changed', summary: 'Changed text here.' })
      expect(res.searchParams.get('error')).toBe('article_published')
    }
    expect((await rows()).find((r) => r.id === published)?.title).toBe('Wiring a warehouse')
  }, 180_000)
})

describe('product names in content', () => {
  it('the evidence list names the product of a fact, and the English plan lists the English name', async () => {
    const productId = randomUUID()
    await sql("INSERT INTO product(id, tenant_id, model_no, sku, name_zh, slug) VALUES ($1, $2, 'HB-100', 'HB-100', '工矿灯', 'hb-100')", [
      productId,
      A.tenantId,
    ])
    await sql("INSERT INTO product_copy(tenant_id, product_id, locale, title, author_type) VALUES ($1, $2, 'en', 'High Bay Light', 'SYSTEM')", [
      A.tenantId,
      productId,
    ])
    const repos = createPgDatabaseRepositories(db)
    const fact = (await repos.createDraftFactInDb({
      ...owner(A),
      subjectType: 'PRODUCT',
      subjectId: productId,
      attributeKey: 'power',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 100, unit: 'W' },
    } as never)) as { id: string }
    await repos.confirmFactInDb({ tenantId: A.tenantId, actor: { type: 'USER', id: A.userId }, factId: fact.id })

    expect(await hub(A)).toContain('High Bay Light · Power: 100 W')
    currentSession.mockResolvedValue(owner(A))
    const listed = (await (await products(new Request(`${ORIGIN}/api/merchant/products`))).json()) as {
      products: Parameters<typeof planProductName>[0][]
    }
    expect(listed.products.map((p) => planProductName(p, 'en'))).toEqual(['High Bay Light'])
    expect(listed.products.map((p) => planProductName(p, 'zh-CN'))).toEqual(['工矿灯'])
  }, 180_000)
})

describe('the release console and the scheduled publish', () => {
  const releaseCount = async (s: Seller = A) =>
    Number((await sql<{ n: number }>('SELECT count(*)::int AS n FROM site_release WHERE tenant_id = $1', [s.tenantId]))[0]?.n)
  const consolePublish = () => {
    stepMs += 60_000
    currentSession.mockResolvedValue(owner(A))
    return releases(
      new Request(`${ORIGIN}/api/releases`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ locale: 'en' }),
      }),
    )
  }
  const state = async (id: string) => (await sql<{ status: string }>('SELECT status FROM content_hub_article WHERE id = $1', [id]))[0]?.status
  let id = ''

  it('the hub ticks no fact for the merchant and names facts as the product forms do', async () => {
    const repos = createPgDatabaseRepositories(db)
    const fact = (await repos.createDraftFactInDb({
      ...owner(A),
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'moq',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 50 },
    } as never)) as { id: string }
    await repos.confirmFactInDb({ tenantId: A.tenantId, actor: { type: 'USER', id: A.userId }, factId: fact.id })
    id = await article(A, 'Commissioning a warehouse')
    const custom = (await repos.createDraftFactInDb({
      ...owner(A),
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'x_mounting',
      origin: 'OWNER_INPUT',
      value: { t: 'text', text: 'Wall bracket' },
    } as never)) as { id: string }
    await repos.confirmFactInDb({ tenantId: A.tenantId, actor: { type: 'USER', id: A.userId }, factId: custom.id })
    await sql(
      `INSERT INTO custom_attribute_def(tenant_id, key, names, value_type, created_by) VALUES ($1, 'x_mounting', '{"en":"Mounting type"}', 'text', $2)`,
      [A.tenantId, A.userId],
    )
    const screen = await hub(A)
    expect(screen).toContain('Mounting type: Wall bracket')
    expect(screen).not.toMatch(/<input[^>]*name="factIds"[^>]*checked=""[^>]*class="size-4 shrink-0"/)
    expect(screen).not.toContain('Moq')
    expect(screen).toContain('Minimum Order Quantity (MOQ): 50')
  }, 180_000)

  it('neither publishes a page without its translation, and both say which; a held article draft holds nothing up', async () => {
    await post(A, { action: 'review_article_facts', articleId: id, factIds: [A.factId] })
    await createSitePage(db, owner(A), {
      route: '/installer-training',
      pageType: 'CUSTOM',
      locale: 'en',
      title: 'Installer training',
      templatePage: {
        root: { props: { title: 'Installer training' } },
        content: [{ type: 'Hero', props: { id: 'hero-training', _v: 1, headline: 'Training days', media: { kind: 'none' }, align: 'start' } }],
      },
    })
    const before = await releaseCount()

    const res = await consolePublish()
    expect(res.status).toBe(422)
    const body = (await res.json()) as { findings: { code: string; message: string; fixUrl: string }[] }
    expect(body.findings[0]).toMatchObject({ code: 'translation_missing', fixUrl: '/site/languages' })
    expect(body.findings[0]?.message).toContain('/installer-training')
    expect(body.findings[0]?.message).not.toContain('/resources/commissioning')
    expect(body.findings[0]?.message).toContain('Arabic')

    const [row] = await sql<{ id: string }>(
      `INSERT INTO scheduled_publish(tenant_id, requested_by, scheduled_at, time_zone, locale, status)
       VALUES ($1, $2, now(), 'UTC', 'en', 'RUNNING') RETURNING id`,
      [A.tenantId, A.userId],
    )
    currentSession.mockResolvedValue(owner(A))
    const attempt = await executeScheduledPublish(db, { ...owner(A), scheduleId: String(row?.id) })
    expect(attempt).toMatchObject({ kind: 'blocked' })
    if (attempt.kind !== 'blocked') return
    const panel = renderToStaticMarkup(
      createElement(ScheduledPublishPanel, {
        lang: 'en',
        initialView: {
          canManage: true,
          runnerAlive: true,
          timeZone: 'UTC',
          lastRunAt: null,
          items: [
            {
              id: String(row?.id),
              status: 'BLOCKED',
              scheduledAt: '2026-12-20T10:00:00.000Z',
              scheduledBy: 'Owner',
              note: null,
              reasonCode: attempt.code,
              reasonDetail: attempt.detail,
              versionNumber: null,
            },
          ],
        } as never,
      }),
    )
    expect(panel).toContain('/installer-training')
    expect(panel).not.toContain('/resources/commissioning')
    expect(panel).toContain('Arabic')
    expect(panel).toContain('href="/site/languages"')
    expect(await releaseCount()).toBe(before)

    currentSession.mockResolvedValue(owner(A))
    const languages = renderToStaticMarkup(createElement('div', null, await SiteLanguagesPage({})))
    expect(languages).toMatch(/Commissioning a warehouse <span[^>]*>\/resources\/commissioning/)
    expect(languages).toMatch(/Installer training <span[^>]*>\/installer-training/)
  }, 180_000)

  it('a console publish leaves the article draft off the site; the hub puts it up in both languages at once', async () => {
    await translateEverything(A)
    expect((await consolePublish()).status).toBe(200)
    expect((await worker.fetch(new Request(`https://${A.host}/installer-training`))).status).toBe(200)
    expect(await state(id)).toBe('DRAFT')
    const [row] = await sql<{ slug: string }>('SELECT slug FROM content_hub_article WHERE id = $1', [id])
    const at = `/resources/${row?.slug}`
    const text = async (route: string) => (await worker.fetch(new Request(`https://${A.host}${route}`))).text()
    expect((await worker.fetch(new Request(`https://${A.host}${at}`))).status).toBe(404)
    expect(await text('/resources')).not.toContain(at)

    const before = await releaseCount()
    await post(A, { action: 'one_click_publish_article', articleId: id })
    expect(await releaseCount()).toBe(before + 1)
    expect(await state(id)).toBe('PUBLISHED')
    for (const prefix of ['', '/ar']) {
      expect((await worker.fetch(new Request(`https://${A.host}${prefix}${at}`))).status).toBe(200)
      expect(await text(`${prefix}/resources`)).toContain(at)
    }
    const screen = await hub(A)
    expect(screen).not.toContain('value="delete_article_draft"')
    expect(screen).not.toContain('Mark as Published')

    // reviewed again after publishing: it stays on the site through an ordinary publish and is published again
    await post(A, { action: 'review_article_facts', articleId: id, factIds: [A.factId] })
    expect(await state(id)).toBe('DRAFT')
    expect((await consolePublish()).status).toBe(200)
    expect(await state(id)).toBe('PUBLISHED')
    for (const prefix of ['', '/ar']) expect(await text(`${prefix}/resources`)).toContain(at)
  }, 180_000)

  it('the hub publish button makes a release when the live page lacks the translation', async () => {
    // a page that went live before the site had its second language
    const B = await seller('b30-late', false)
    const late = await article(B, 'Dimming a warehouse')
    await post(B, { action: 'one_click_publish_article', articleId: late, factIds: [B.factId] })
    expect(await state(late)).toBe('PUBLISHED')
    await sql("UPDATE content_hub_article SET status = 'DRAFT', published_at = NULL, published_release_id = NULL WHERE id = $1", [late])
    await setSecondLocale(db, owner(B), 'ar')
    await translateEverything(B)
    const before = await releaseCount(B)
    await post(B, { action: 'one_click_publish_article', articleId: late })
    expect(await releaseCount(B)).toBe(before + 1)
    expect(await state(late)).toBe('PUBLISHED')
  }, 180_000)
})

describe('reaching the monthly cap', () => {
  it('keeps every draft page with its translation, and raising the cap publishes it in one press', async () => {
    const C = await seller('b32-cap')
    const cap = (monthlyCap: number) => post(C, { action: 'update_content_policy', publishMode: 'ONE_CLICK_CONFIRM', monthlyCap: String(monthlyCap) })
    const row = async (id: string) =>
      (await sql<{ status: string; page: string | null }>('SELECT status, site_page_id::text AS page FROM content_hub_article WHERE id = $1', [id]))[0]
    await cap(2)
    const [a, b, c, d] = [
      await article(C, 'School classrooms', 'Glare limits and dimming groups for teaching rooms with tall windows.'),
      await article(C, 'Hotel corridors', 'Night setback, emergency spacing and quiet drivers along guest floors.'),
      await article(C, 'Harbour yards', 'Salt spray, mast height and surge protection around open quays.'),
      await article(C, 'Library stacks', 'Vertical illuminance on spines, occupancy sensing between narrow shelves.'),
    ] as const
    for (const id of [a, b, c]) await post(C, { action: 'review_article_facts', articleId: id, factIds: [C.factId] })
    await translateEverything(C)
    await post(C, { action: 'one_click_publish_article', articleId: a })
    expect((await row(a))?.status).toBe('PUBLISHED')
    const pageB = (await row(b))?.page
    expect(pageB).toBeTruthy()

    // publishing C reaches the cap
    await post(C, { action: 'one_click_publish_article', articleId: c })
    expect((await row(c))?.status).toBe('PUBLISHED')
    expect((await row(b))?.page).toBe(pageB)
    // the cap saved at the number already published, then publish and review pressed at the cap
    await cap(2)
    for (const action of ['one_click_publish_article', 'review_article_facts']) {
      const refused = await post(C, { action, articleId: b, factIds: [C.factId] })
      expect(refused.searchParams.get('error')).toBe('monthly_article_cap_reached')
    }
    expect((await row(b))?.page).toBe(pageB)
    const [{ slug } = { slug: '' }] = await sql<{ slug: string }>('SELECT slug FROM content_hub_article WHERE id = $1', [b])
    expect((await worker.fetch(new Request(`https://${C.host}/resources/${slug}`))).status).toBe(404)

    // a reviewed article that has no page offers no editor link
    await sql(
      'UPDATE content_hub_article SET fact_verified = true, fact_verified_at = now(), fact_verified_by = $2, reviewed_content_sha256 = content_sha256 WHERE id = $1',
      [d, C.userId],
    )
    expect((await row(d))?.page).toBeNull()
    expect(await hub(C)).not.toContain('href="/editor"')

    await cap(5)
    await post(C, { action: 'one_click_publish_article', articleId: b })
    expect((await row(b))?.status).toBe('PUBLISHED')
    for (const prefix of ['', '/ar']) expect((await worker.fetch(new Request(`https://${C.host}${prefix}/resources/${slug}`))).status).toBe(200)
    expect(await (await worker.fetch(new Request(`https://${C.host}/ar/resources/${slug}`))).text()).toContain('ترجمة')
  }, 180_000)
})
